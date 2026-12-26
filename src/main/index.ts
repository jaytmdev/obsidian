/// <reference types="electron-vite/node" />
import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell } from 'electron'
import { existsSync, renameSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
// Not from resources/, which the installed app doesn't have.
import trayOnDark from './tray-on-dark.png?asset'
import trayOnLight from './tray-on-light.png?asset'
import { parseEnv } from '../shared/launch-support'
import type {
  AppState, Game, GameOptions, HelperId, HelperStatus, MetaPatch, Settings, ShopId, StoreAccountId, TaskKind,
  ViewBounds
} from '../shared/types'
import { StoreAccounts } from './accounts'
import { checkMeta, checkSettings, DataStore, readWhenFree, SavedFile } from './data'
import { HelperInstaller } from './helper-install'
import { installUri, storePage, uninstallUri } from './launch'
import { freeSpace, Library } from './library'
import { createNotifier } from './notify'
import { clearLeftovers } from './move'
import { scanFolder } from './scan-folder'
import { PAGE_SCHEME, PAGE_URL, servePage } from './page'
import { afterGame, checkStep, finishPlaying, lostGame, playGame, type PlayHooks } from './play'
import { backupSaves, restoreSaves, detectSavePath, hasBackup } from './saves'
import { SessionTracker } from './sessions'
import { Shop } from './shop'
import { checkJob, HELPER_DOWNLOADS, HELPER_STORE, Helpers } from './stores/helpers'
import { queuedBytes, readOptions, TaskQueue } from './tasks'
import { HIDDEN_ARG, recentGames, setStartWithWindows, showWindow, startsHidden, TrayControl } from './tray'
import { canUpdate, Updater } from './updater'
import { lockOwnSession } from './web-session'

const IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']
const HELPER_IDS: HelperId[] = ['legendary', 'gogdl', 'nile']

// Lets tests and portable setups keep their data somewhere else.
if (process.env['OBSIDIAN_DATA_DIR']) app.setPath('userData', process.env['OBSIDIAN_DATA_DIR'])
// Must match build.appId: Windows files notifications and the start-up entry under it.
app.setAppUserModelId(app.isPackaged ? 'app.obsidian.launcher' : process.execPath)

// Websites have no need to know which app is showing them.
app.userAgentFallback = app.userAgentFallback.replace(/ (?:Obsidian\s?[^\s/]*|Electron)\/\S+/gi, '')

protocol.registerSchemesAsPrivileged([
  { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'obsidian-art', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

let window: BrowserWindow | null = null
/** Obsidian is on its way out. Opening it again meanwhile has to wait for this copy to go. */
let closing = false
let reopen = false

/** For work nobody is waiting for. */
const background = (work: Promise<unknown>): void =>
  void work.catch((err: unknown) => console.error('Background work failed:', err))

const THEME_BG: Record<string, string> = { obsidian: '#0d0817', daylight: '#f0ecf7', blackout: '#000000' }

function createWindow(theme: Settings['theme']): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: 'Obsidian',
    frame: false,
    backgroundColor: THEME_BG[theme] ?? THEME_BG['obsidian'],
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  win.on('maximize', () => win.webContents.send('maximized-change', true))
  win.on('unmaximize', () => win.webContents.send('maximized-change', false))

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl && !app.isPackaged) void win.loadURL(devUrl)
  else void win.loadURL(PAGE_URL)
  return win
}

async function start(): Promise<void> {
  const store = await DataStore.open(app.getPath('userData'), {
    theme: 'obsidian',
    coverSize: 168,
    installDir: join(app.getPath('home'), 'Games'),
    minimizeOnLaunch: true,
    closeToTray: false,
    startWithWindows: false,
    notifications: true,
    language: 'system',
    helperPaths: {},
    saveBackupDir: ''
  }, (message) => send('notice', message))
  // Programs Obsidian starts get this as their current folder, wherever Obsidian itself was started from.
  process.chdir(store.dir)
  lockOwnSession(session.defaultSession)
  servePage(join(import.meta.dirname, '../renderer'))
  const settings = store.data.settings
  const helperInstalls: AppState['helperInstalls'] = {}
  let helperUpdates: AppState['helperUpdates'] = {}
  const installer = new HelperInstaller({
    dir: store.dir,
    fetch: (...args) => fetch(...args), // Not Electron's, which hides redirects from the host check.
    onProgress: (id, percent) => {
      if (percent === null) delete helperInstalls[id]
      else helperInstalls[id] = percent
      pushState()
    }
  })
  const helpers = new Helpers(store.dir, (id) => {
    const custom = settings.helperPaths[id]
    return custom && existsSync(custom) ? custom : (installer.installedPath(id) ?? undefined)
  })
  const shop = new Shop(() => window)
  const accounts = await StoreAccounts.open(store.dir, () => window)
  const library = new Library(store, helpers, accounts)
  let helperStatus: HelperStatus[] = HELPER_IDS.map((id) => ({ id, path: null, account: null }))
  let scanning: Promise<void> | null = null
  let markScanned = (): void => {}
  /** Until then no store's games are known. */
  const firstScan = new Promise<void>((done) => { markScanned = done })
  let scannedOnce = false

  function send(channel: string, payload: unknown): void {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
  }
  /** Local art is served by game id, so the page never sees or chooses file paths. */
  const withArtUrls = (g: Game): Game => {
    const url = (kind: 'cover' | 'hero' | 'logo'): string | undefined => {
      const src = g[kind]
      if (!src || src.startsWith('https://')) return src
      return `obsidian-art://art/${encodeURIComponent(g.id)}/${kind}?v=${encodeURIComponent(src.slice(-40).toWellFormed())}`
    }
    return { ...g, cover: url('cover'), hero: url('hero'), logo: url('logo') }
  }
  const state = (): AppState => ({
    update: updater.status,
    helperInstalls,
    helperUpdates,
    systemLanguage: app.getLocale(),
    version: app.getVersion(),
    games: library.games().map(withArtUrls),
    running: sessions.state(),
    settings,
    helpers: helperStatus,
    storeAccounts: accounts.status(),
    drives: library.drives,
    scanning: scanning !== null,
    scanErrors: library.errors
  })
  const pushState = (): void => send('state', state())

  const known = (id: string): Game | undefined => library.games().find((g) => g.id === id)
  /** Games whose closing step or save sync is still going. */
  const tidying = new Set<string>()
  /** Minutes each open game has run, in case Obsidian closes first. A timer stands still while the PC sleeps. */
  const openMinutes = new Map<string, number>()
  let playtimeKept = false
  setInterval(() => {
    for (const [id, status] of Object.entries(sessions.state())) {
      if (status === 'running') openMinutes.set(id, (openMinutes.get(id) ?? 0) + 1)
    }
  }, 60_000)
  const addPlaytime = (id: string, minutes: number, endedAt: number): void => {
    const meta = store.meta(id)
    meta.playtimeMin = (meta.playtimeMin ?? 0) + minutes
    meta.lastPlayed = endedAt
  }
  /** Obsidian won't see these games close. */
  const keepOpenPlaytime = (): void => {
    playtimeKept = true
    if (!openMinutes.size) return
    for (const [id, minutes] of openMinutes) addPlaytime(id, minutes, Date.now())
    openMinutes.clear()
    store.save()
  }
  const hooks: PlayHooks = {
    syncSaves: (game) => helpers.syncSaves(game),
    backupSaves: async (game) => {
      const { saveBackupDir } = settings
      if (!saveBackupDir) return
      const savePath = game.savePath || await detectSavePath(game.title, game.installPath)
      if (savePath) await backupSaves(savePath, saveBackupDir, game.id)
    },
    restoreSaves: async (game) => {
      const { saveBackupDir } = settings
      if (!saveBackupDir) return
      const savePath = game.savePath || await detectSavePath(game.title, game.installPath)
      if (savePath && await hasBackup(saveBackupDir, game.id)) await restoreSaves(savePath, saveBackupDir, game.id)
    },
    report: (_game, message) => {
      showWindow(window) // The game has closed, so this interrupts nothing.
      send('notice', message)
    }
  }
  const sessions = new SessionTracker({
    onChange: () => {
      pushState()
      setImmediate(() => tasks.wake()) // After onEnd, which may still need the game's files.
    },
    installPaths: () =>
      library.games().filter((g) => g.installed && g.store !== 'manual' && g.installPath).map((g) => g.installPath!),
    onLost: (id) => {
      const game = known(id)
      // It may well be running all the same, so don't put Obsidian in front of it.
      if (game) lostGame(game, { ...hooks, report: (_game, message) => send('notice', message) })
    },
    onEnd: (id, startedAt, endedAt) => {
      openMinutes.delete(id)
      if (!playtimeKept) addPlaytime(id, Math.round((endedAt - startedAt) / 60_000), endedAt)
      store.save()
      if (window && !window.isDestroyed() && window.isMinimized()) window.restore()
      background(refresh(false))
      const game = known(id)
      if (!game) return
      tidying.add(id)
      background(afterGame(game, hooks).finally(() => {
        tidying.delete(id)
        tasks.wake()
      }))
    }
  })

  const queueFile = join(store.dir, 'queue.json')
  const savedQueue = new SavedFile(queueFile)
  const sizes = new Map<string, number>()
  const notifySettled = createNotifier({
    enabled: () => settings.notifications,
    focused: () => !!window && !window.isDestroyed() && window.isFocused(),
    onOpen: () => showWindow(window)
  })
  const tasks = new TaskQueue({
    command: async (task) => {
      await firstScan
      return helpers.prepareJob(library.get(task.gameId), task.kind, task.target, task.options)
    },
    held: ({ gameId }) => gameId in sessions.state() || tidying.has(gameId),
    onChange: (list) => send('tasks', list),
    onFinished: async (task, output) => {
      await helpers.finishJob(library.get(task.gameId), task.kind, output, task.options)
      if (task.kind === 'install' || task.kind === 'update') {
        store.meta(task.gameId).updatedAt = Date.now()
        store.save()
      }
      background(rescan())
    },
    onSettled: (task) => {
      if (task.status === 'failed') background(rescan()) // It may have changed something before it failed.
      notifySettled(task)
    },
    save: (list) => savedQueue.save(JSON.stringify(list))
  })
  const updater = new Updater({
    available: canUpdate({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, execPath: process.execPath }),
    onChange: pushState,
    canInstall: () => !tasks.busy && !tidying.size && Object.keys(sessions.state()).length === 0
  })
  const tray = new TrayControl({
    icon: { onDark: trayOnDark, onLight: trayOnLight },
    hintFile: join(store.dir, 'tray-hint-shown'),
    onOpen: () => showWindow(window),
    onLaunch: (id) =>
      void startGame(id).catch((err: Error) => {
        showWindow(window)
        send('notice', err.message)
      }),
    onQuit: () => app.quit(),
    recent: () => recentGames(library.games())
  })
  // Test and portable copies share this PC with an installed one, whose start-up entry isn't theirs.
  const applyStartup = (): void => {
    if (!process.env['OBSIDIAN_DATA_DIR']) setStartWithWindows(settings.startWithWindows)
  }

  async function startGame(id: string, skipSetup?: boolean): Promise<void> {
    if (sessions.state()[id]) throw new Error('That game is already open.')
    const game = library.get(id)
    if (tasks.isUsing(id)) {
      throw new Error(`Obsidian is still working on ${game.title}. Wait for it to finish, or pause it on the Downloads page.`)
    }
    if (game.setupPending && !skipSetup) {
      throw new Error(`${game.title} hasn't been set up yet. Open its page and choose Set up.`)
    }
    sessions.prepare(game) // Shows "starting" while saves sync and the step before runs.
    try {
      await playGame(game, helpers, hooks)
    } catch (err) {
      sessions.cancel(id)
      throw err
    }
    sessions.begin(game)
    store.meta(id).lastPlayed = Date.now()
    store.save()
    // Minimising a window that is hidden in the tray would bring it back when the game closes.
    if (settings.minimizeOnLaunch && window?.isVisible()) window.minimize()
  }

  /** Looks for newer store tools without holding anything up. Offline just means no answer. */
  async function checkHelperUpdates(): Promise<void> {
    const found = await Promise.all(
      HELPER_IDS.map(async (id) => [id, await installer.newerVersion(id).catch(() => null)] as const)
    )
    helperUpdates = Object.fromEntries(found.filter(([, version]) => version))
    pushState()
  }

  const readHelpers = async (): Promise<void> => {
    helperStatus = await Promise.all(HELPER_IDS.map((id) => helpers.status(id)))
  }

  /** Scans again after a change that a scan already under way may have missed. */
  async function rescan(online = false): Promise<void> {
    await scanning?.catch(() => {})
    // Another scan may have been waiting too, and one that skips the stores wouldn't do.
    if (online) while (scanning) await (scanning as Promise<void>).catch(() => {})
    await refresh(online)
  }

  /** Rescans this PC, and with `online` also asks signed-in stores for new purchases. */
  function refresh(online: boolean): Promise<void> {
    if (scanning) return scanning
    scanning = (async () => {
      const syncErrors: AppState['scanErrors'] = {}
      await readHelpers()
      const signedIn = online ? helperStatus.filter((s) => s.path && s.account) : []
      const stores = online ? accounts.signedIn() : []
      if ((signedIn.length || stores.length) && !scannedOnce) {
        // The stores can take minutes to answer, and what is on this PC can be played meanwhile.
        await library.scan()
        scannedOnce = true
        markScanned()
        pushState()
      }
      const askingStores = stores.map((id) =>
        accounts.sync(id).catch((err: Error) => {
          syncErrors[id] = err.message
        })
      )
      for (const h of signedIn) {
        await helpers.syncLibrary(h.id).catch((err: Error) => {
          syncErrors[HELPER_STORE[h.id]] = err.message
        })
      }
      await Promise.all(askingStores)
      await library.scan()
      library.errors = { ...syncErrors, ...library.errors }
    })().finally(() => {
      scanning = null
      scannedOnce = true
      markScanned() // Even after a failure, so that a waiting job can say what is wrong.
      pushState()
      void sessions.detectRunning(library.games())
    })
    pushState() // After the assignment, so the page is told a scan is under way.
    return scanning
  }

  protocol.handle('obsidian-art', (request) => {
    const [id, kind] = new URL(request.url).pathname.slice(1).split('/').map(decodeURIComponent)
    const game = library.games().find((g) => g.id === id)
    const file = kind === 'cover' || kind === 'hero' || kind === 'logo' ? game?.[kind] : undefined
    const allowed = file && isAbsolute(file) && IMAGE_TYPES.includes(extname(file).slice(1).toLowerCase())
    return allowed ? net.fetch(pathToFileURL(file).href) : new Response(null, { status: 404 })
  })

  /** Only our own window may call in. */
  const handle = <A extends unknown[]>(channel: string, fn: (...args: A) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== window?.webContents || event.senderFrame?.parent) throw new Error('Unknown caller.')
      return fn(...(args as A))
    })
  }

  /** Files and folders the user chose in a Windows dialog. The page can't name any others by itself. */
  const picked = new Set<string>()
  const needPicked = (path: string | undefined, ...alsoFine: (string | undefined)[]): void => {
    if (path && !picked.has(path) && !alsoFine.includes(path)) {
      throw new Error('Choose that file or folder with the button next to it.')
    }
  }
  const needHelper = (id: HelperId): void => {
    if (!HELPER_IDS.includes(id)) throw new Error("Obsidian doesn't know that tool.")
  }

  handle('getState', state)
  handle('getTasks', () => tasks.list())
  handle('refresh', () => {
    void checkHelperUpdates()
    return refresh(true)
  })
  handle('launch', startGame)
  handle('patchGame', (id: string, patch: MetaPatch) => {
    const game = library.get(id)
    const { favorite, hidden, collections, title, cover, args, options } = checkMeta(patch)
    const wanted = { favorite, hidden, collections, title, cover, args, options: options && cleanOptions(options) }
    needPicked(cover, game.cover)
    needPicked(wanted.options?.before, game.options.before)
    needPicked(wanted.options?.after, game.options.after)
    Object.assign(
      store.meta(id),
      Object.fromEntries(Object.entries(wanted).filter(([, v]) => v !== undefined))
    )
    store.save()
    pushState()
  })
  handle('openFolder', async (id: string) => {
    const path = library.get(id).installPath
    if (!path) throw new Error('This game has no folder yet.')
    // Opening a file would run it.
    if (!(await stat(path).catch(() => null))?.isDirectory()) throw new Error(`Obsidian can't find the folder ${path}.`)
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  })
  handle('openStorePage', async (id: string) => {
    const url = storePage(library.get(id))
    if (url) await shell.openExternal(url)
  })
  handle('uninstallViaStore', (id: string) => shell.openExternal(uninstallUri(library.get(id))))
  handle('installViaStore', async (id: string) => {
    const uri = installUri(library.get(id))
    if (!uri) throw new Error("Obsidian can't open that store's app. Install the game from there.")
    await shell.openExternal(uri).catch(() => {
      throw new Error("Windows couldn't open that store's app. Install the app first, then try again.")
    })
  })
  handle('addManual', async (input: { title: string; exe: string; args: string; cover?: string }) => {
    checkMeta({ title: input.title, args: input.args, cover: input.cover })
    if (!input.title.trim()) throw new Error('Give the game a name.')
    if (!isAbsolute(input.exe) || extname(input.exe).toLowerCase() !== '.exe') {
      throw new Error("Choose the game's .exe file.")
    }
    needPicked(input.cover)
    if (!picked.has(input.exe)) {
      const { response } = await dialog.showMessageBox(window!, {
        type: 'question',
        title: 'Obsidian',
        message: 'Add this program to your library?',
        detail: input.exe,
        buttons: ['Add', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      })
      if (response !== 0) throw new Error("The program wasn't added.")
    }
    const id = library.addManual({ title: input.title.trim(), exe: input.exe, args: input.args, cover: input.cover })
    pushState()
    return id
  })
  handle('removeManual', (id: string) => {
    library.removeManual(id)
    pushState()
  })
  handle('installSize', async (id: string) => {
    const size = await helpers.installSize(library.get(id))
    const bytes = size.diskBytes ?? size.downloadBytes
    if (bytes) sizes.set(id, bytes)
    return size
  })
  /** Leaves out the room that games already in the queue will take. */
  handle('freeSpace', async (folder: string) => {
    needPicked(folder, settings.installDir)
    const free = await freeSpace(folder)
    return free === null ? null : Math.max(0, free - queuedBytes(tasks.list(), folder))
  })
  handle('enqueue', (id: string, kind: TaskKind, chosen?: string, options?: unknown) => {
    const game = library.get(id)
    // DLC goes where the game is.
    const target = kind === 'install' && game.installed && game.installPath ? dirname(game.installPath) : chosen
    if (sessions.state()[id]) throw new Error(`Close ${game.title} first.`)
    const choices = readOptions(options)
    if (kind === 'sync') {
      if (target !== undefined && target !== 'local' && target !== 'cloud') throw new Error('Choose which saves to keep.')
    } else if (kind === 'install') {
      if (target === chosen) needPicked(target, settings.installDir)
    } else needPicked(target, kind === 'import' ? game.installPath : undefined)
    checkJob(game, kind, target, choices)
    tasks.add(id, game.title, kind, target, choices, kind === 'install' && !game.installed ? sizes.get(id) : undefined)
  })
  handle('pauseTask', (id: string) => tasks.pause(id))
  handle('resumeTask', (id: string) => tasks.resume(id))
  handle('dismissTask', (id: string) => tasks.dismiss(id))
  handle('pick', async (kind: 'exe' | 'program' | 'image' | 'folder') => {
    const result = await dialog.showOpenDialog(window!, {
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
      filters:
        kind === 'exe' ? [{ name: 'Programs', extensions: ['exe'] }]
        : kind === 'program' ? [{ name: 'Programs and scripts', extensions: ['exe', 'bat', 'cmd', 'ps1'] }]
        : kind === 'image' ? [{ name: 'Images', extensions: IMAGE_TYPES }]
        : []
    })
    const path = result.canceled ? null : (result.filePaths[0] ?? null)
    if (path) picked.add(path)
    return path
  })
  handle('updateSettings', async (input: Partial<Settings>) => {
    const patch = checkSettings(input)
    const current = Object.values(settings.helperPaths)
    if (Object.values(patch.helperPaths ?? {}).some((path) => !picked.has(path) && !current.includes(path))) {
      throw new Error('Use the Locate button on the Accounts page to choose that program.')
    }
    needPicked(patch.installDir, settings.installDir)
    Object.assign(settings, patch)
    store.save()
    if (patch.closeToTray !== undefined) tray.apply(settings.closeToTray)
    if (patch.startWithWindows !== undefined) applyStartup()
    if (patch.helperPaths) {
      await readHelpers() // Now, as a scan under way may be waiting for a store for minutes.
      background(rescan())
    }
    pushState()
  })
  handle('openHelperDownload', (id: HelperId) => {
    needHelper(id)
    return shell.openExternal(HELPER_DOWNLOADS[id])
  })
  handle('installHelper', async (id: HelperId) => {
    needHelper(id)
    if (tasks.busy) throw new Error('Wait for the current download to finish, or pause it, then try again.')
    await installer.install(id)
    delete settings.helperPaths[id] // The user asked for Obsidian's copy, so an older choice must not win.
    delete helperUpdates[id]
    store.save()
    await rescan(true)
  })
  handle('checkForUpdate', () => updater.check())
  handle('installUpdate', () => updater.install())
  handle('openShop', (id: ShopId, bounds: ViewBounds) => shop.open(id, bounds))
  handle('moveShop', (bounds: ViewBounds) => shop.move(bounds))
  handle('shopNavigate', (action: 'back' | 'forward' | 'reload' | 'home') => shop.navigate(action))
  handle('closeShop', () => shop.close())
  handle('beginLogin', async (id: HelperId) => {
    needHelper(id)
    const url = await helpers.beginLogin(id)
    if (!url.startsWith('https://')) throw new Error('The sign-in address was not secure.')
    await shell.openExternal(url)
  })
  handle('finishLogin', async (id: HelperId, code: string) => {
    needHelper(id)
    if (typeof code !== 'string') throw new Error('Paste the code or address first.')
    await helpers.finishLogin(id, code)
    await rescan(true)
  })
  handle('logout', async (id: HelperId) => {
    needHelper(id)
    await helpers.logout(id)
    await rescan()
  })
  handle('storeSignIn', async (id: StoreAccountId) => {
    if (await accounts.signIn(id)) await rescan()
  })
  handle('storeSignOut', async (id: StoreAccountId) => {
    await accounts.signOut(id)
    await rescan()
  })
  handle('scanFolder', (folder: string) => {
    needPicked(folder)
    return scanFolder(folder)
  })
  handle('windowControl', (action: 'minimize' | 'maximize' | 'close') => {
    if (!window || window.isDestroyed()) return
    if (action === 'minimize') window.minimize()
    else if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize()
    else window.close()
  })
  handle('isMaximized', () => !!window && !window.isDestroyed() && window.isMaximized())

  handle('backupSaves', async (id: string) => {
    const game = library.get(id)
    const { saveBackupDir } = settings
    if (!saveBackupDir) throw new Error('Set a backup folder in Settings first.')
    const savePath = game.savePath || await detectSavePath(game.title, game.installPath)
    if (!savePath) throw new Error(`Obsidian couldn't find saves for ${game.title}. Set the save folder on its page.`)
    await backupSaves(savePath, saveBackupDir, game.id)
  })

  handle('restoreSaves', async (id: string) => {
    const game = library.get(id)
    const { saveBackupDir } = settings
    if (!saveBackupDir) throw new Error('Set a backup folder in Settings first.')
    if (!await hasBackup(saveBackupDir, game.id)) throw new Error(`No backup found for ${game.title}.`)
    const savePath = game.savePath || await detectSavePath(game.title, game.installPath)
    if (!savePath) throw new Error(`Obsidian couldn't find saves for ${game.title}. Set the save folder on its page.`)
    await restoreSaves(savePath, saveBackupDir, game.id)
  })

  handle('detectSavePath', async (id: string) => {
    const game = library.get(id)
    return detectSavePath(game.title, game.installPath)
  })

  handle('importGames', (games: { title: string; exe: string }[]) => {
    if (!Array.isArray(games) || games.length === 0 || games.length > 500) {
      throw new Error('Choose between 1 and 500 games to import.')
    }
    const ids: string[] = []
    for (const { title, exe } of games) {
      if (typeof title !== 'string' || !title.trim()) throw new Error('Every game needs a name.')
      if (!isAbsolute(exe) || extname(exe).toLowerCase() !== '.exe') {
        throw new Error("Every game needs an .exe file.")
      }
      if (![...picked].some((p) => exe.toLowerCase().startsWith(resolve(p).toLowerCase() + '\\'))) {
        throw new Error('Choose that file or folder with the button next to it.')
      }
      ids.push(library.addManual({ title: title.trim(), exe, args: '' }))
    }
    pushState()
    return ids
  })

  /** Asks before closing would leave a job half done. */
  let agreed = false
  let asking = false
  const mayClose = (): boolean => {
    const job = tasks.unstoppable
    if (!job || agreed) return true
    if (asking) return false
    asking = true
    showWindow(window)
    background(
      dialog.showMessageBox(window!, {
        type: 'warning',
        title: 'Obsidian',
        message: `Obsidian is still working on ${job.title}.`,
        detail: "This job can't be paused. If you close Obsidian now it may be left half done, with unfinished files on the drive.",
        buttons: ['Keep Obsidian open', 'Close anyway'],
        defaultId: 0,
        cancelId: 0
      }).then(({ response }) => {
        asking = false
        agreed = response === 1
        if (agreed) app.quit()
      })
    )
    return false
  }

  const queueText = await readWhenFree(queueFile)
  window = createWindow(settings.theme)
  tray.attach(window)
  window.on('close', (event) => {
    if (!tray.active && !mayClose()) event.preventDefault()
  })
  window.on('closed', () => app.quit()) // A store page being read out of sight would keep Obsidian going.
  window.on('session-end', keepOpenPlaytime) // Windows is shutting down, so before-quit won't come.
  tray.apply(settings.closeToTray) // Before startsHidden, which needs the icon.
  applyStartup()
  if (!startsHidden(process.argv, tray)) window.once('ready-to-show', () => window?.show())
  if (queueText !== null) {
    try {
      tasks.restore(JSON.parse(queueText))
    } catch (err) {
      console.error('The saved job queue could not be read:', err)
      renameSync(queueFile, `${queueFile}.damaged-${Date.now()}`)
    }
  }
  // A move that was cut short can leave a huge unfinished copy behind.
  const moveTargets = tasks.list().flatMap((t) => (t.kind === 'move' && t.target ? [t.target] : []))
  for (const folder of new Set([settings.installDir, ...moveTargets])) background(clearLeftovers(folder))
  if (store.warning) background(dialog.showMessageBox({ type: 'warning', title: 'Obsidian', message: store.warning }))
  let stopped = false
  app.on('before-quit', (event) => {
    if (stopped) return
    event.preventDefault()
    if (closing || !mayClose()) return
    closing = true
    tray.quit() // Otherwise closing the window would only hide it.
    keepOpenPlaytime()
    if (tidying.size) send('notice', 'Obsidian will close when it has finished with your game and its saves.')
    void Promise.allSettled([tasks.stopAll(), finishPlaying()])
      .then(() => Promise.all([store.settle(), savedQueue.settle(), accounts.settle()]))
      .finally(() => {
        stopped = true
        if (reopen) relaunch()
        app.quit()
      })
  })
  background(refresh(true))
  background(checkHelperUpdates())
  background(updater.check())
  void firstScan.then(() => {
    setInterval(() => void sessions.detectRunning(library.games()), 30_000)
  })
}

/** Starts Obsidian once this copy has gone, with its window showing. */
function relaunch(): void {
  const args = process.argv.slice(1).filter((arg) => arg !== HIDDEN_ARG)
  const portable = process.env['PORTABLE_EXECUTABLE_FILE'] // This copy's own files go when it closes.
  app.relaunch(portable ? { args, execPath: portable } : { args })
}

/** Checks launch options as they arrive, so a mistake shows up now and not at the next start. */
function cleanOptions(raw: GameOptions): GameOptions {
  if (typeof raw !== 'object') throw new Error('Those options are not valid.')
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)
  const env = text(raw.env)
  const before = text(raw.before)
  const after = text(raw.after)
  if (env) parseEnv(env)
  return {
    env,
    before: before && checkStep(before, 'before'),
    after: after && checkStep(after, 'after'),
    runAsAdmin: raw.runAsAdmin === true || undefined,
    autoSync: raw.autoSync === true || undefined
  }
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (closing) reopen = true
    else showWindow(window)
  })
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(start).catch((err: unknown) => {
    // Without a window, Obsidian would sit there unseen and keep every new copy from starting.
    dialog.showErrorBox("Obsidian couldn't start", err instanceof Error ? err.message : String(err))
    app.exit(1)
  })
}
