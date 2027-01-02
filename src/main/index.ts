/// <reference types="electron-vite/node" />
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, screen, session, shell } from 'electron'
import { existsSync, renameSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
// Not from resources/, which the installed app doesn't have.
import trayOnDark from './tray-on-dark.png?asset'
import trayOnLight from './tray-on-light.png?asset'
// Built in, so "What's new" needs no connection and is about exactly this copy.
import changelog from '../../CHANGELOG.md?raw'
import { notesSince } from '../shared/changelog'
import type { WindowsPage } from '../shared/checkup'
import { FIRST_COLOURS } from '../shared/custom-theme'
import { dayKey } from '../shared/days'
import { DISCORD_APP_ID } from '../shared/discord'
import { setLanguage, t } from '../shared/i18n'
import { DEFAULT_VIEW } from '../shared/library-view'
import { parseEnv } from '../shared/launch-support'
import { noteLinks, plainNotes } from '../shared/release-notes'
import {
  STORE_NAMES, type AppState, type Game, type GameOptions, type HelperId, type HelperStatus, type MetaPatch,
  type SaveFolderInfo, type ScanCandidate, type Settings, type ShopId, type StoreAccountId, type StoreId, type TaskKind, type ThemeId,
  type BulkResult, type ViewBounds
} from '../shared/types'
import { StoreAccounts } from './accounts'
import { trackAchievements } from './achievements'
import { AchievementCache } from './achievements/cache'
import { AchievementFill } from './achievements/fill'
import { trophyOverview } from './achievements/overview'
import { Activity } from './activity'
import { recordChange, takeBack, type BulkChange } from './bulk-undo'
import { Checkup, drivesNow, isReachable, missingGames, WINDOWS_ADDRESSES } from './checkup'
import { askWindows } from './checkup/windows-facts'
import { Covers, IMAGE_TYPES } from './covers'
import {
  applyPatch, ART, checkBulk, checkMeta, checkSettings, collectionName, DataStore, LocalCopies, playedSeconds, playtimeOf, readWhenFree, SavedFile
} from './data'
import { DiscordPresence, presenceFor } from './discord'
import { FRAME_TOOL, HelperInstaller } from './helper-install'
import { PlayHistory } from './history'
import { OpenPlays, type OpenPlay } from './open-play'
import { JumpList } from './jump-list'
import { Hotkey } from './hotkey'
import { installUri, storePage, uninstallUri } from './launch'
import { isPlayArg, playArg, readPlay } from './launch-args'
import { freeSpace, Library } from './library'
import { LibraryImport, saveLibrary } from './library-backup'
import { redact, startLog, withoutName } from './log'
import { Journal } from './log-lines'
import { createMessenger, createNotifier, updatesMessage, type NotifierOptions } from './notify'
import { registerMods } from './mods/ipc'
import { clearLeftovers } from './move'
import { scanFolder } from './scan-folder'
import { PAGE_SCHEME, PAGE_URL, servePage } from './page'
import { Performance } from './performance'
import { afterGame, checkStep, finishPlaying, isBusy, lostGame, playGame, whileBusy, type PlayHooks } from './play'
import { allowReload } from './reload'
import { problemReport, REPORT_LINES } from './report'
import {
  backupSaves, checkSaveFolder, detectSavePath, hasBackup, listSaveBackups, measureFolder, moveBackups, overlaps, recoverRestores,
  restoreSaves, usualPlaces, within
} from './saves'
import { SessionTracker } from './sessions'
import { Shop } from './shop'
import { createShortcut } from './shortcut'
import { checkJob, HELPER_DOWNLOADS, HELPER_STORE, Helpers } from './stores/helpers'
import { queuedBytes, readOptions, readSavedJobs, TaskQueue } from './tasks'
import { HIDDEN_ARG, recentGames, setStartWithWindows, showWindow, startsHidden, TrayControl } from './tray'
import { canUpdate, Updater } from './updater'
import { lockOwnSession, refuseCertificates } from './web-session'
import { fitBounds, keepPlace, MIN_HEIGHT, MIN_WIDTH, onceVisible, type WindowPlace } from './window-place'
import { applyView, smallestSize } from './window-view'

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
/** Starts a game asked for on the command line. Set once Obsidian is ready for that. */
let playAsked: ((id: string) => void) | null = null
/** One asked for before that, or while this copy is closing. */
let playLater: string | null = null

/** How often to look for updates while Obsidian stays open, counted in tries of half an hour each. */
const TRY_REFRESH_MS = 30 * 60_000
const TRIES_PER_REFRESH = 12
/** Once the start is over, when the PC has less to do. */
const TROPHIES_AFTER_MS = 20_000

/** For work nobody is waiting for. */
const background = (work: Promise<unknown>): void =>
  void work.catch((err: unknown) => console.error('Background work failed:', err))

/** Each theme's --bg in style.css, for the moment before the page has drawn. */
const THEME_BG: Record<ThemeId, string> = {
  obsidian: '#0d0817', midnight: '#0a101c', ember: '#14100d', evergreen: '#0b1411', neon: '#120a1e', blackout: '#000000',
  aurora: '#081622', rosewood: '#1c1019', graphite: '#141517',
  daylight: '#f0ecf7', frost: '#eef3f8', parchment: '#f7f2e7'
}

const loadPage = (win: BrowserWindow): void => {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  void win.loadURL(devUrl && !app.isPackaged ? devUrl : PAGE_URL)
}

/** Brings the page back when it crashes. Games, downloads and the tray icon don't depend on it. */
function watchPage(win: BrowserWindow, beforeReload: () => void): void {
  let reloads: number[] = []
  let asking = false
  const reload = (): void => {
    if (closing || win.isDestroyed()) return
    beforeReload()
    reloads.push(Date.now())
    loadPage(win) // Doesn't show the window, so one that is in the tray stays there.
  }
  win.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (reason === 'clean-exit' || closing) return
    console.error(`The page has gone: ${reason}, exit code ${exitCode}.`)
    if (allowReload(reloads, Date.now())) return reload()
    if (asking) return
    asking = true
    beforeReload() // A shop page would cover a window that is of no use.
    background(
      dialog.showMessageBox({
        type: 'error',
        title: 'Obsidian',
        message: t('dialog.pageCrashed'),
        buttons: [t('dialog.tryAgain'), t('dialog.quit')],
        defaultId: 0,
        cancelId: 0
      }).then(({ response }) => {
        asking = false
        if (response === 1) return app.quit()
        reloads = []
        reload()
      })
    )
  })
  win.on('unresponsive', () => console.error('The page has stopped answering.'))
}

function createWindow({ theme, customTheme = FIRST_COLOURS, uiScale }: Settings, place: WindowPlace | undefined, beforeReload: () => void): BrowserWindow {
  const displays = screen.getAllDisplays().map((d) => d.workArea)
  // Small text allows a smaller window. For large text applyView makes room later.
  const room = { width: Math.max(MIN_WIDTH, ...displays.map((d) => d.width)), height: Math.max(MIN_HEIGHT, ...displays.map((d) => d.height)) }
  const least = smallestSize(Math.min(1, uiScale), room)
  const bounds = fitBounds(place, displays, least)
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    ...bounds,
    minWidth: least.width,
    minHeight: least.height,
    show: false,
    title: 'Obsidian',
    frame: false,
    backgroundColor: theme === 'custom' ? customTheme.background : THEME_BG[theme],
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      zoomFactor: uiScale // So the first picture of the page has the right size already.
    }
  })

  if (bounds) win.setBounds(bounds) // Again, as Electron gets the size wrong at first on a display with another scale.
  win.on('maximize', () => win.webContents.send('maximized-change', true))
  win.on('unmaximize', () => win.webContents.send('maximized-change', false))

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => {
    if (e.url !== win.webContents.getURL()) e.preventDefault() // The page may only load itself again.
  })
  refuseCertificates(win.webContents) // The hosts of covers can ask for one too.
  watchPage(win, beforeReload)
  loadPage(win)
  return win
}

async function start(): Promise<void> {
  const log = startLog(app.getPath('userData'))
  log.note(`Obsidian ${app.getVersion()} started on Windows ${release()}.`)
  const journal = new Journal(log.note)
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
    saveBackupDir: '',
    pauseWhilePlaying: false,
    keepAwake: true,
    autoUpdate: false,
    welcomed: false,
    globalShortcut: '',
    uiScale: 1,
    startFullScreen: false,
    library: DEFAULT_VIEW,
    savedFilters: [],
    showOneCopy: false,
    discordPresence: false,
    discordAppId: '',
    discordShowPlaytime: false,
    seenVersion: app.getVersion() // Nothing is new to someone who has just installed Obsidian.
  }, (message) => send('notice', message))
  // Programs Obsidian starts get this as their current folder, wherever Obsidian itself was started from.
  process.chdir(store.dir)
  lockOwnSession(session.defaultSession)
  servePage(join(import.meta.dirname, '../renderer'))
  const settings = store.data.settings
  setLanguage(settings.language, app.getLocale())
  /** Worked out once, as the page changes the version it has seen when it shows them. */
  const versionNotes = plainNotes(notesSince(changelog, app.getVersion(), settings.seenVersion))
  await recoverRestores(store.dir) // Before a game can be started on saves that aren't there.
  const history = await PlayHistory.open(store.dir, (message) => send('notice', message))
  const helperInstalls: AppState['helperInstalls'] = {}
  let helperUpdates: AppState['helperUpdates'] = {}
  let frameToolInstall: number | undefined
  const installer = new HelperInstaller({
    dir: store.dir,
    fetch: (...args) => fetch(...args), // Not Electron's, which hides redirects from the host check.
    onProgress: (id, percent) => {
      if (id === 'presentmon') frameToolInstall = percent ?? undefined
      else if (percent === null) delete helperInstalls[id]
      else helperInstalls[id] = percent
      pushState()
    }
  })
  const helpers = new Helpers(store.dir, (id) => {
    const custom = settings.helperPaths[id]
    return custom && existsSync(custom) ? custom : (installer.installedPath(id) ?? undefined)
  }, journal.tools())
  const shop = new Shop(() => window)
  const accounts = await StoreAccounts.open(store.dir, () => window)
  const library = new Library(store, helpers, accounts, (from, to) => {
    history.move(from, to)
    background(achievements.move(from, to))
    if (!settings.saveBackupDir) return
    const waiting = (store.data.backupMoves ?? []).map((m) => (m.to === from ? { ...m, to } : m))
    store.data.backupMoves = [{ dir: settings.saveBackupDir, from, to }, ...waiting]
    background(followGames()) // The scan saves the data.
  })
  /** Lets save backups follow their games to new ids. Those that can't be reached now are tried again when they are needed. */
  const followGames = async (): Promise<void> => {
    for (const { dir, from, to } of store.data.backupMoves ?? []) {
      if (dir !== settings.saveBackupDir) continue
      try {
        await moveBackups(dir, from, to)
      } catch (err) {
        console.error(`The save backups of ${from} can't follow it to ${to} yet:`, err)
        continue
      }
      const left = (store.data.backupMoves ?? []).filter((m) => m.dir !== dir || m.from !== from)
      if (left.length) store.data.backupMoves = left
      else delete store.data.backupMoves
      store.save()
    }
  }
  const covers = new Covers(store.dir)
  let helperStatus: HelperStatus[] = HELPER_IDS.map((id) => ({ id, path: null, account: null }))
  /** A store tool may name the account in an error, and what the console shows gets copied into reports. */
  const accountNames = (): string[] => helperStatus.flatMap(({ account }) => (account && account !== 'Signed in' ? [account] : []))
  log.hide(accountNames)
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
  const state = (games = library.games()): AppState => ({
    update: updater.status,
    helperInstalls,
    helperUpdates,
    systemLanguage: app.getLocale(),
    version: app.getVersion(),
    ...(versionNotes && { versionNotes }),
    games: games.map(withArtUrls),
    running: sessions.state(),
    played: sessions.played(),
    opened: sessions.opened(),
    measuring: performance.measuring(),
    frameToolInstall,
    settings,
    helpers: helperStatus,
    storeAccounts: accounts.status(),
    drives: library.drives,
    tidying: [...tidying],
    scanning: scanning !== null,
    scanErrors: library.errors,
    checkupProblems: checkup.problems
  })
  const jumpList = new JumpList()
  const pushState = (): void => {
    // A closed window has nothing to send to; an open one shares the same snapshot as the taskbar.
    const showing = window !== null && !window.isDestroyed()
    const games = showing || scannedOnce ? library.games() : []
    if (showing) send('state', state(games))
    showPresence()
    if (scannedOnce) void jumpList.update(games) // Until then the games of stores are missing.
  }

  const known = (id: string): Game | undefined => library.find(id)
  /** The game that was opened last, of those that are open. */
  const latestOpen = (show: (game: Game) => boolean = () => true): { game: Game; since: number } | undefined => {
    let latest: { game: Game; since: number } | undefined
    for (const [id, since] of Object.entries(sessions.opened())) {
      const game = known(id)
      if (game && show(game) && (!latest || since >= latest.since)) latest = { game, since }
    }
    return latest
  }
  const performance = new Performance({
    dir: store.dir,
    settings,
    systemLanguage: () => app.getLocale(),
    game: () => latestOpen()?.game ?? null,
    pids: (id) => sessions.pids(id),
    played: (id) => sessions.played()[id] ?? 0,
    tool: () => installer.installedPath('presentmon'),
    toolHash: FRAME_TOOL.sha256,
    window: () => ({
      visible: !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
      focused: !!window && !window.isDestroyed() && window.isFocused()
    }),
    send: (gameId, readings) => send('readings', { gameId, readings }),
    onChange: () => pushState(),
    note: (line) => log.note(line)
  })
  background(performance.clearLeftover())
  const presence = new DiscordPresence()
  /** Tells Discord about the game that was started last. Hidden games are nobody else's business. */
  const showPresence = (): void => {
    const appId = settings.discordPresence ? settings.discordAppId || DISCORD_APP_ID : ''
    // The tracker says when each running game opened, so the clock Discord shows never starts again.
    const latest = appId ? latestOpen((game) => !game.hidden) : undefined
    if (!latest) return presence.set(appId, null)
    // The total has this session in it as of now. Discord takes few changes, so it isn't told again for the seconds alone.
    const playedSec = latest.game.playtimeSec + (sessions.played()[latest.game.id] ?? 0)
    presence.set(appId, presenceFor(latest.game, latest.since, { showPlaytime: settings.discordShowPlaytime, playedSec }))
  }
  /** Games whose closing step or save sync is still going. */
  const tidying = new Set<string>()
  let playtimeKept = false
  const addPlaytime = (id: string, seconds: number, endedAt: number): void => {
    const meta = store.meta(id)
    Object.assign(meta, playtimeOf(playedSeconds(meta) + Math.max(0, Math.round(seconds))))
    meta.lastPlayed = endedAt
  }
  /** The games that are open and how long for, as of now. */
  const openNow = (): OpenPlay[] => {
    const now = Date.now()
    const opened = sessions.opened()
    return Object.entries(sessions.played(now)).map(([gameId, seconds]) =>
      ({ gameId, start: opened[gameId] ?? now - seconds * 1000, at: now, seconds }))
  }
  /** Written every so often while a game is open. Should Obsidian be gone before the game, the next start counts it. */
  const openPlays = new OpenPlays(join(store.dir, 'playing.json'))
  const CHECKPOINT_TICKS = 30
  let ticks = 0
  const checkpoint = (): void => {
    if (!playtimeKept) openPlays.write(openNow())
  }
  const lastRun = openPlays.read()
  for (const { gameId, start, at, seconds } of lastRun) {
    addPlaytime(gameId, seconds, at)
    history.add(gameId, start, at, seconds)
  }
  if (lastRun.length) {
    store.save()
    openPlays.write([]) // After the save, as counting it twice is the lesser evil.
  }
  /** Obsidian won't see these games close. */
  const keepOpenPlaytime = (): void => {
    if (playtimeKept) return
    const open = openNow().filter((p) => p.seconds >= 1)
    playtimeKept = true
    for (const { gameId, start, at, seconds } of open) {
      addPlaytime(gameId, seconds, at)
      history.add(gameId, start, at, seconds, Date.now(), performance.finish(gameId))
    }
    if (open.length) store.save()
    openPlays.write([])
  }
  const places = usualPlaces({
    home: app.getPath('home'), documents: app.getPath('documents'), roaming: app.getPath('appData')
  })
  const usableSaveFolder = (path: string, game: Game): Promise<string> =>
    checkSaveFolder(path, { places, dataDir: store.dir, backupDir: settings.saveBackupDir, installPath: game.installPath })
  const findSaveFolder = (game: Game): Promise<string | null> =>
    detectSavePath(game.title, game.installPath, places, (path) => usableSaveFolder(path, game))
  /** Only folders the user agreed to are read or replaced. Checked each time, as links can change. */
  const saveFolders = async (game: Game): Promise<{ folder: string; backupDir: string }> => {
    if (!settings.saveBackupDir) throw new Error('Choose a backup folder in Settings first.')
    if (!game.savePath) throw new Error(`Choose the folder where ${game.title} keeps its saves on its page first.`)
    return { folder: await usableSaveFolder(game.savePath, game), backupDir: settings.saveBackupDir }
  }
  const hooks: PlayHooks = {
    syncSaves: (game) => helpers.syncSaves(game),
    backupSaves: async (game) => {
      const { folder, backupDir } = await saveFolders(game)
      await followGames()
      await backupSaves(folder, backupDir, game.id)
    },
    note: (_game, message) => send('notice', message),
    calledOff: ({ id }) => starting.get(id) === 'called off',
    report: (_game, message) => {
      showWindow(window) // The game has closed, so this interrupts nothing.
      send('notice', message)
    }
  }
  const titleOf = (id: string): string => known(id)?.title ?? 'A game'
  const sessions = new SessionTracker({
    onTick: () => {
      // A window nobody sees has no use for it, and hears within a second of being shown.
      if (window && !window.isDestroyed() && window.isVisible() && !window.isMinimized()) send('played', sessions.played())
      if (++ticks % CHECKPOINT_TICKS === 0) checkpoint()
    },
    onChange: () => {
      journal.sessions(sessions.state(), titleOf)
      pushState()
      performance.update()
      achievements.follow(Object.keys(sessions.state()))
      setImmediate(() => { // After onEnd, which may still need the game's files.
        void holdDownloads()
        tasks.wake()
        if (scannedOnce) background(trophyFill.go()) // It stopped for the game.
      })
    },
    installPaths: () =>
      library.games().filter((g) => g.installed && g.store !== 'manual' && g.installPath).map((g) => g.installPath!),
    onLost: (id) => {
      journal.sessionLost(titleOf(id))
      const game = known(id)
      // It may well be running all the same, so don't put Obsidian in front of it.
      if (game) lostGame(game, { ...hooks, report: (_game, message) => send('notice', message) })
    },
    onEnd: (id, startedAt, endedAt, openedAt) => {
      journal.sessionEnded(titleOf(id), endedAt - startedAt)
      if (!playtimeKept) {
        const seconds = (endedAt - startedAt) / 1000
        addPlaytime(id, seconds, endedAt)
        history.add(id, openedAt, endedAt, seconds, Date.now(), performance.finish(id))
        checkpoint() // Without this one, so that it isn't counted again after a crash.
      }
      store.save()
      if (window && !window.isDestroyed() && window.isMinimized()) window.restore()
      background(refresh(false))
      const game = known(id)
      if (!game) return
      tidying.add(id)
      pushState()
      background(afterGame(game, hooks).finally(() => {
        tidying.delete(id)
        pushState()
        void holdDownloads()
        tasks.wake()
      }))
    }
  })

  /**
   * With the setting on, downloads stop for as long as any game is open or starting, or has its saves
   * synced after closing. Resolves once a download that had to stop is really gone.
   */
  const holdDownloads = async (): Promise<void> => {
    if (settings.pauseWhilePlaying && (Object.keys(sessions.state()).length || tidying.size)) await tasks.suspend()
    else tasks.unsuspend()
  }

  const queueFile = join(store.dir, 'queue.json')
  const queueProblem = (message: string): void => send('notice', message)
  const queueCopies = new LocalCopies(queueFile, queueProblem)
  const savedQueue = new SavedFile(queueFile, queueProblem, queueCopies)
  const sizes = new Map<string, number>()
  const notifying: NotifierOptions = {
    enabled: () => settings.notifications,
    focused: () => !!window && !window.isDestroyed() && window.isFocused(),
    onOpen: () => showWindow(window)
  }
  const notifySettled = createNotifier(notifying)
  const tell = createMessenger(notifying)
  const achievementCache = new AchievementCache(store.dir)
  const achievements = trackAchievements({
    cache: achievementCache,
    helpers,
    account: (id) => helperStatus.find((h) => h.id === id && h.path)?.account ?? null,
    game: known,
    popups: () => settings.achievementPopups !== false,
    tell,
    visible: () => !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
    send: (change) => send('achievements', change)
  })
  const trophyFill = new AchievementFill({
    games: () => library.games(),
    busy: () => closing || Object.keys(sessions.state()).length > 0,
    read: (game) => achievements.renew(game)
  })
  /** Games whose last update failed. Obsidian doesn't try those again by itself. */
  const failedUpdates = new Set<string>()
  const tasks = new TaskQueue({
    command: async (task) => {
      await firstScan
      return helpers.prepareJob(library.get(task.gameId), task.kind, task.target, task.options)
    },
    held: ({ gameId }) => gameId in sessions.state() || tidying.has(gameId) || isBusy(gameId),
    onChange: (list) => {
      journal.tasks(list)
      send('tasks', list)
      activity.update(list)
    },
    onFinished: async (task, output) => {
      await helpers.finishJob(library.get(task.gameId), task.kind, output, task.options)
      if (task.kind === 'install' || task.kind === 'update') {
        store.meta(task.gameId).updatedAt = Date.now()
        store.save()
      }
      background(rescan())
    },
    onSettled: (task) => {
      if (task.kind === 'update') failedUpdates[task.status === 'failed' ? 'add' : 'delete'](task.gameId)
      if (task.status === 'failed') {
        console.error(`The ${task.kind} job for ${task.title} failed: ${task.error}`)
        background(rescan()) // It may have changed something before it failed.
        recount()
      } else journal.taskDone(task)
      notifySettled(task)
    },
    save: (list) => savedQueue.save(JSON.stringify(list))
  })
  const checkup = new Checkup({
    file: join(store.dir, 'checkup.json'),
    windows: () => askWindows(),
    onProblems: () => pushState(),
    obsidian: async () => {
      const games = library.games()
      const folder = settings.saveBackupDir
      const reachable = !!folder && (await isReachable(folder))
      const withSaves = games.filter((g) => g.savePath)
      // One that can't be looked at isn't said to be missing.
      const backedUp = await Promise.all(withSaves.map((g) => !reachable || hasBackup(folder, g.id).catch(() => true)))
      return {
        version: app.getVersion(), update: updater.status, scanned: scannedOnce, scanErrors: library.errors,
        expired: accounts.status().filter((a) => a.status === 'expired').map((a) => a.id),
        tools: HELPER_IDS.map((id) => ({
          id, ready: !!helperStatus.find((h) => h.id === id)?.path, newer: helperUpdates[id],
          needed: scannedOnce && (!!settings.helperPaths[id] || games.some((g) => g.installed && g.helper === id))
        })),
        missing: await missingGames(games),
        failedJobs: tasks.list().filter((task) => task.status === 'failed').map(({ id, title, error }) => ({ id, title, error: error ?? '' })),
        drives: await drivesNow(library.drives, settings.installDir),
        backup: folder ? { reachable } : null,
        withSaves: withSaves.length, withoutBackup: withSaves.filter((_, i) => !backedUp[i])
      }
    }
  })
  /** Keeps the badge right. Only what Obsidian can see itself, as asking Windows starts a program. */
  const recount = (): void => background(checkup.run('obsidian'))
  const updater = new Updater({
    available: canUpdate({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, execPath: process.execPath }),
    onChange: (status) => {
      journal.updateChanged(status)
      pushState()
    },
    canInstall: () => !tasks.busy && !tidying.size && !isBusy() && Object.keys(sessions.state()).length === 0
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
  const activity = new Activity({ window: () => window, tray, keepAwake: () => settings.keepAwake })
  const hotkey = new Hotkey({
    playing: () => Object.keys(sessions.state()).length > 0,
    onPress: () => {
      if (closing) return
      showWindow(window)
      send('open-palette', null)
    }
  })
  const overlayKeys = new Hotkey({ playing: () => false, onPress: () => performance.toggle() })
  app.on('will-quit', () => {
    hotkey.stop()
    overlayKeys.stop()
  })
  // Test and portable copies share this PC with an installed one, whose start-up entry isn't theirs.
  const applyStartup = (): void => {
    if (!process.env['OBSIDIAN_DATA_DIR']) setStartWithWindows(settings.startWithWindows)
  }

  /** Games on their way from being asked for to having been started. Stop can call them off until then. */
  const starting = new Map<string, 'wanted' | 'called off'>()

  async function startGame(id: string, skipSetup?: boolean): Promise<void> {
    if (sessions.state()[id]) throw new Error('That game is already open.')
    const game = library.get(id)
    if (tasks.isUsing(id)) {
      throw new Error(`Obsidian is still working on ${game.title}. Wait for it to finish, or pause it on the Downloads page.`)
    }
    if (isBusy(id) || starting.has(id)) throw new Error(`Obsidian is still busy with ${game.title}. Try again in a moment.`)
    if (game.setupPending && !skipSetup) {
      throw new Error(`${game.title} hasn't been set up yet. Open its page and choose Set up.`)
    }
    starting.set(id, 'wanted')
    sessions.prepare(game) // Shows "starting" while saves sync and the step before runs.
    try {
      if (!(await library.hasProgram(id))) {
        throw new Error(`Obsidian can't find ${game.exe}. Connect the drive, or choose the program again on the game's page.`)
      }
      // Saves can't sync during an Epic download, so one that is being held back has to be gone first.
      await Promise.race([holdDownloads(), sleep(10_000)])
      await playGame(game, helpers, hooks)
      if (starting.get(id) === 'called off') return // Too late to keep it from starting. It is found if it runs.
    } catch (err) {
      if (starting.get(id) === 'called off') return // What the user wanted, so nothing went wrong.
      sessions.cancel(id)
      throw err
    } finally {
      starting.delete(id)
      tasks.wake() // A job for this game may have been waiting for a start that was called off.
    }
    sessions.begin(game)
    store.meta(id).lastPlayed = Date.now()
    store.save()
    // Minimising a window that is hidden in the tray would bring it back when the game closes.
    if (settings.minimizeOnLaunch && window?.isVisible()) window.minimize()
  }

  /** The page has begun to listen. What is sent before that is lost. */
  let markPageReady = (): void => {}
  const pageReady = new Promise<void>((done) => { markPageReady = done })
  const asked = new Set<string>()
  /** Starts a game for a shortcut or the taskbar, and shows the window only when that doesn't work. */
  async function playFromOutside(wanted: string): Promise<void> {
    if (asked.has(wanted)) return // A double click too many.
    asked.add(wanted)
    let id = wanted
    try {
      await firstScan
      // The shortcut may be older than the game's present id.
      if (!known(id) && Object.hasOwn(store.data.links, id)) id = store.data.links[id]!
      if (sessions.state()[id]) return
      await startGame(id)
    } catch (err) {
      if (closing) return
      showWindow(window)
      await pageReady
      send('notice', err instanceof Error ? err.message : String(err))
      if (known(id)) send('open-game', id)
    } finally {
      asked.delete(wanted)
    }
  }

  /** Queues the updates Obsidian can do itself, leaving out those that have to wait. */
  function queueUpdates(leaveOut: ReadonlySet<string> = new Set()): { queued: number; skipped: string[] } {
    let queued = 0
    const skipped: string[] = []
    for (const game of library.games()) {
      if (!game.installed || !game.helper || !game.updateAvailable || leaveOut.has(game.id)) continue
      const job = tasks.list().find((task) => task.gameId === game.id && task.status !== 'done' && task.status !== 'failed')
      if (job?.kind === 'update') continue // On its way already.
      try {
        if (job || sessions.state()[game.id]) throw new Error('It is in use.')
        checkJob(game, 'update')
        tasks.add(game.id, game.title, 'update')
        queued++
      } catch (err) {
        console.error(`${game.title} can't be updated now:`, err)
        skipped.push(game.title)
      }
    }
    return { queued, skipped }
  }

  /** Games known to have an update. Null until the stores were first asked, as nothing is news before that. */
  let withUpdate: Set<string> | null = null
  function noteUpdates(online: boolean): void {
    const games = library.games().filter((g) => g.installed && g.updateAvailable)
    if (withUpdate) {
      for (const id of withUpdate) if (!games.some((g) => g.id === id)) withUpdate.delete(id)
    }
    if (!online) return
    const before = withUpdate
    withUpdate = new Set(games.map((g) => g.id))
    const fresh = before ? games.filter((g) => !before.has(g.id) && !g.hidden) : []
    journal.gameUpdates(fresh.map((g) => g.title))
    if (fresh.length) tell(updatesMessage(fresh.map((g) => g.title)))
  }
  /** The stores were asked, but it wasn't known then whether a game was open. */
  let updatesOwed = false
  /** Looks for open games, and only then updates the others, as one started elsewhere must not change underneath. */
  const lookAndUpdate = async (): Promise<void> => {
    if (!(await sessions.detectRunning(library.games())) || !updatesOwed) return
    updatesOwed = false
    if (!settings.autoUpdate || closing || Object.keys(sessions.state()).length) return
    for (const task of tasks.list()) if (task.kind === 'update' && task.status === 'paused' && task.cutOff) tasks.resume(task.id)
    queueUpdates(failedUpdates)
  }

  /** Looks for newer store tools without holding anything up. Offline just means no answer. */
  async function checkHelperUpdates(): Promise<void> {
    const found = await Promise.all(
      HELPER_IDS.map(async (id) => [id, await installer.newerVersion(id).catch(() => null)] as const)
    )
    helperUpdates = Object.fromEntries(found.filter(([, version]) => version))
    journal.toolUpdates(helperUpdates)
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

  /** Scans happen after every game, so each problem is only logged when it is new. */
  let loggedErrors: AppState['scanErrors'] = {}
  const logScanErrors = (errors: AppState['scanErrors']): void => {
    for (const [id, error] of Object.entries(errors)) {
      if (loggedErrors[id as StoreId] !== error) console.error(`${STORE_NAMES[id as StoreId]} could not be read: ${error}`)
    }
    loggedErrors = errors
  }

  /** Rescans this PC, and with `online` also asks signed-in stores for new purchases. */
  function refresh(online: boolean): Promise<void> {
    if (scanning) return scanning
    scanning = (async () => {
      const startedAt = Date.now()
      journal.scanStarted(online)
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
      logScanErrors(library.errors)
      journal.scanFinished(library.games(), Date.now() - startedAt)
    })().finally(() => {
      scanning = null
      scannedOnce = true
      markScanned() // Even after a failure, so that a waiting job can say what is wrong.
      pushState()
      noteUpdates(online)
      recount()
      updatesOwed ||= online
      background(lookAndUpdate())
    })
    pushState() // After the assignment, so the page is told a scan is under way.
    return scanning
  }

  protocol.handle('obsidian-art', (request) => {
    const [id, kind] = new URL(request.url).pathname.slice(1).split('/').map(decodeURIComponent)
    const file = id && (kind === 'cover' || kind === 'hero' || kind === 'logo') ? library.art(id, kind) : undefined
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
  const needExe = (exe: unknown): void => {
    if (typeof exe !== 'string' || !isAbsolute(exe) || extname(exe).toLowerCase() !== '.exe') {
      throw new Error("Choose the game's .exe file.")
    }
  }
  const needPicked = (path: string | undefined, ...alsoFine: (string | undefined)[]): void => {
    if (path && !picked.has(path) && !alsoFine.includes(path)) {
      throw new Error('Choose that file or folder with the button next to it.')
    }
  }
  /** For where a folder has to be given, as needPicked lets none at all through. */
  const needFolder = (path: unknown, ...alsoFine: string[]): void => {
    if (typeof path !== 'string' || !path) throw new Error('Choose a folder first.')
    needPicked(path, ...alsoFine)
  }
  const needHelper = (id: HelperId): void => {
    if (!HELPER_IDS.includes(id)) throw new Error("Obsidian doesn't know that tool.")
  }

  /** Keys another program had at the start. The page is told once it listens, which it does before it asks for the state. */
  let keysTaken = ''
  handle('getState', () => {
    markPageReady()
    if (keysTaken) send('notice', `Another program already uses ${keysTaken}, so it won't open Obsidian. Choose other keys in Settings.`)
    keysTaken = ''
    return state()
  })
  handle('getTasks', () => tasks.list())
  handle('refresh', () => {
    void checkHelperUpdates()
    return refresh(true)
  })
  handle('launch', startGame)
  handle('patchGame', async (id: string, patch: MetaPatch) => {
    const game = library.get(id)
    const { options, ...rest } = checkMeta(patch)
    const wanted: MetaPatch = { ...rest, options: options && cleanOptions(options) }
    const { savePath } = wanted
    for (const kind of ART) needPicked(wanted[kind])
    needPicked(wanted.options?.before, game.options.before)
    needPicked(wanted.options?.after, game.options.after)
    needPicked(wanted.options?.gameExe, game.options.gameExe)
    if (wanted.options?.gameExe && wanted.options.gameExe !== game.options.gameExe) needExe(wanted.options.gameExe)
    if (savePath && savePath !== game.savePath) {
      if (!picked.has(savePath)) needPicked(savePath, (await findSaveFolder(game)) ?? undefined)
      await usableSaveFolder(savePath, game)
    }
    const added: string[] = []
    try {
      for (const kind of ART) {
        const image = wanted[kind]
        if (image) added.push((wanted[kind] = await covers.add(image)))
      }
      library.get(id) // It may have been removed meanwhile.
    } catch (err) {
      for (const copy of added) await covers.remove(copy)
      throw err
    }
    const meta = store.meta(id)
    const unused = ART.filter((kind) => wanted[kind] !== undefined).map((kind) => meta[kind])
    if (wanted.cover === '') unused.push(library.dropManualCover(id))
    const counted = game.options.gameExe
    applyPatch(meta, wanted)
    store.save()
    if (wanted.options && wanted.options.gameExe !== counted) sessions.retarget(library.get(id))
    pushState()
    for (const image of unused) await covers.remove(image)
  })
  /** The last change to many games, kept here so that the page can only ask for it back and not say what it was. */
  let lastBulk: { undo: number; change: BulkChange | null } | undefined
  handle('patchGames', (ids: string[], patch: unknown): BulkResult => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 10_000) throw new Error('Choose between 1 and 10,000 games.')
    const inLibrary = new Set(library.games().map((g) => g.id))
    if (!ids.every((id) => inLibrary.has(id))) throw new Error('One of those games is no longer in your library, so nothing was changed.')
    const { addCollection, removeCollection, ...rest } = checkBulk(patch)
    const add = addCollection === undefined ? undefined : collectionName(addCollection, isCollection)
    const change = recordChange(store.data.meta, ids, () => {
      for (const id of new Set(ids)) {
        const meta = store.meta(id)
        applyPatch(meta, rest)
        if (add === undefined && removeCollection === undefined) continue
        const kept = (meta.collections ?? []).filter((c) => c !== removeCollection)
        meta.collections = add === undefined || kept.includes(add) ? kept : [...kept, add]
      }
    })
    if (change.size) lastBulk = { undo: (lastBulk?.undo ?? 0) + 1, change }
    store.save()
    pushState()
    return { changed: change.size, undo: change.size ? lastBulk!.undo : null }
  })
  handle('undoGames', (undo: unknown) => {
    if (!lastBulk?.change || lastBulk.undo !== undo) throw new Error("That change can't be taken back any more.")
    const restored = takeBack(store.data.meta, lastBulk.change)
    lastBulk.change = null // Once only.
    store.save()
    pushState()
    return restored
  })

  /** Games that aren't in the library now count too, as they may come back. */
  const isCollection = (name: string): boolean => Object.values(store.data.meta).some((m) => m.collections?.includes(name))
  /** Goes through every game in a collection with one save. */
  const changeCollection = (name: string, change: (collections: string[]) => string[]): void => {
    for (const meta of Object.values(store.data.meta)) {
      if (meta.collections?.includes(name)) meta.collections = change(meta.collections)
    }
    store.save()
    pushState()
  }
  const needCollection = (name: unknown): void => {
    if (typeof name !== 'string' || !isCollection(name)) throw new Error('That collection is no longer there.')
  }
  handle('renameCollection', (from: string, to: string) => {
    needCollection(from)
    const name = collectionName(to, isCollection)
    settings.savedFilters = settings.savedFilters.map((f) => (f.collection === from ? { ...f, collection: name } : f))
    // A set keeps the first of two that are now the same.
    changeCollection(from, (all) => [...new Set(all.map((c) => (c === from ? name : c)))])
  })
  handle('deleteCollection', (name: string) => {
    needCollection(name)
    settings.savedFilters = settings.savedFilters.filter((f) => f.collection !== name) // They would stay empty for good.
    changeCollection(name, (all) => all.filter((c) => c !== name))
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
    needExe(input.exe)
    needPicked(input.cover)
    if (!picked.has(input.exe)) {
      const { response } = await dialog.showMessageBox(window!, {
        type: 'question',
        title: 'Obsidian',
        message: t('dialog.addProgram'),
        detail: input.exe,
        buttons: [t('dialog.add'), t('common.cancel')],
        defaultId: 1,
        cancelId: 1
      })
      if (response !== 0) throw new Error("The program wasn't added.")
    }
    const cover = input.cover ? await covers.add(input.cover) : undefined
    const id = library.addManual({ title: input.title.trim(), exe: input.exe, args: input.args, cover })
    pushState()
    return id
  })
  handle('removeManual', async (id: string) => {
    const unused = library.removeManual(id)
    if (!sessions.state()[id]) sessions.cancel(id) // Obsidian may still be looking out for it.
    if (!known(id)) history.remove(id) // A store's game stays, and so does what was played.
    pushState()
    for (const image of unused) await covers.remove(image)
  })
  handle('setManualExe', (id: string, exe: string) => {
    const game = library.get(id)
    needExe(exe)
    needPicked(exe)
    if (sessions.state()[id]) throw new Error(`Close ${game.title} first.`)
    library.setManualExe(id, exe)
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
    needFolder(folder, settings.installDir)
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
  handle('resumeTask', (id: string) => {
    tasks.resume(id)
    recount() // One that had failed is tried again.
  })
  handle('dismissTask', (id: string) => {
    tasks.dismiss(id)
    recount()
  })
  handle('moveTask', (id: string, to: unknown) => {
    if (to !== 'first' && to !== 'up' && to !== 'down') throw new Error('Choose where to move that job.')
    tasks.move(id, to)
  })
  handle('pauseAllTasks', () => tasks.pauseAll())
  handle('updateAll', () => queueUpdates())
  handle('stopGame', async (id: unknown, force: unknown) => {
    if (typeof id !== 'string' || !Object.hasOwn(sessions.state(), id)) throw new Error('That game is no longer open.')
    if (typeof force !== 'boolean') throw new Error('Choose how to stop that game.')
    const title = known(id)?.title ?? 'the game'
    const was = starting.get(id)
    const gone = await sessions.stop(id, force)
    // Nothing ran yet, so what still happens before the start is called off too.
    if (gone && was && starting.has(id) && !sessions.state()[id]) starting.set(id, 'called off')
    if (force && !gone) throw new Error(`Windows couldn't end ${title}. Close it in Task Manager, or restart the PC.`)
    return gone
  })
  handle('getHistory', (id?: unknown) => {
    if (id !== undefined && typeof id !== 'string') throw new Error('Choose a game first.')
    return history.read(id)
  })
  handle('clearHistory', () => history.clear())
  handle('getAchievements', (id: string) => achievements.get(library.get(id)))
  handle('getTrophies', async () => {
    background(trophyFill.go())
    return trophyOverview(await achievementCache.all(), new Set(library.games().filter((g) => g.hidden).map((g) => g.id)))
  })
  handle('watchReadings', (on: unknown) => performance.watch(on === true))
  handle('installFrameTool', async () => {
    await performance.releaseTool()
    await installer.install('presentmon')
    pushState()
  })
  handle('removeFrameTool', async () => {
    await performance.releaseTool()
    await installer.remove('presentmon')
    pushState()
  })
  handle('createShortcut', (id: string) => createShortcut(library.get(id)))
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
    needPicked(patch.saveBackupDir, settings.saveBackupDir)
    if (patch.saveBackupDir) {
      // A backup would then hold itself, or a restore would replace the backups.
      for (const { savePath } of Object.values(store.data.meta)) {
        if (savePath && (await overlaps(savePath, patch.saveBackupDir))) {
          throw new Error(`The backup folder can't be inside a game's save folder, or hold one. Choose another folder than ${patch.saveBackupDir}.`)
        }
      }
    }
    const next = { ...settings, ...patch }
    if (next.globalShortcut && next.globalShortcut === next.overlayShortcut && (patch.globalShortcut !== undefined || patch.overlayShortcut !== undefined)) {
      throw new Error(`Obsidian already uses ${next.globalShortcut} for something else. Choose other keys.`)
    }
    // Last of the checks, as these take effect at once. Keys are only taken from other programs while there is an overlay to show.
    const overlayWants = next.overlay ? (next.overlayShortcut ?? '') : ''
    if ((patch.overlay !== undefined || patch.overlayShortcut !== undefined) && !overlayKeys.set(overlayWants)) {
      throw new Error(`Another program already uses ${overlayWants}. Choose other keys.`)
    }
    if (patch.globalShortcut !== undefined && !hotkey.set(patch.globalShortcut)) {
      throw new Error(`Another program already uses ${patch.globalShortcut}. Choose other keys.`)
    }
    Object.assign(settings, patch)
    store.save()
    if (Object.keys(patch).some((key) => key.startsWith('overlay') || key === 'liveReadings')) performance.update()
    if (patch.language !== undefined) setLanguage(settings.language, app.getLocale())
    if (patch.pauseWhilePlaying !== undefined) void holdDownloads()
    if (patch.keepAwake !== undefined || patch.language !== undefined) activity.update()
    if (patch.closeToTray !== undefined) tray.apply(settings.closeToTray)
    if (patch.startWithWindows !== undefined) applyStartup()
    if (patch.uiScale !== undefined && window) applyView(window, settings.uiScale)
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
  handle('openNotesLink', async (url: string) => {
    const update = updater.status
    // The page can't send the browser anywhere by itself: only where notes that Obsidian gave it lead.
    const shown = [versionNotes, 'notes' in update ? update.notes : undefined].flatMap((notes) => (notes ? noteLinks(notes) : []))
    if (!shown.includes(url)) throw new Error("That link isn't in the release notes.")
    await shell.openExternal(url)
  })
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
  /** However a path was written, as Windows ignores capitals and takes either slash. */
  const pathKey = (path: string): string => resolve(path).toLowerCase()
  const programsInUse = (): Set<string> => new Set(library.games().flatMap((g) => (g.exe ? [pathKey(g.exe)] : [])))
  handle('scanFolder', async (folder: string): Promise<ScanCandidate[]> => {
    needFolder(folder)
    const found = await scanFolder(folder)
    const programs = programsInUse()
    const folders = library.games().flatMap((g) => (g.store !== 'manual' && g.installed && g.installPath ? [g.installPath] : []))
    return found.map((c) => {
      if ([c.exe, ...c.otherExes].some((exe) => programs.has(pathKey(exe)))) return { ...c, alreadyIn: 'exe' }
      return folders.some((of) => within(c.folder, of)) ? { ...c, alreadyIn: 'folder' } : c
    })
  })
  handle('windowControl', (action: 'minimize' | 'maximize' | 'fullscreen' | 'close') => {
    if (!window || window.isDestroyed()) return
    if (action === 'minimize') window.minimize()
    else if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize()
    else if (action === 'fullscreen') window.setFullScreen(!window.isFullScreen())
    else if (action === 'close') window.close()
    else throw new Error('Unknown window button.')
  })
  handle('isMaximized', () => !!window && !window.isDestroyed() && window.isMaximized())
  handle('isFullScreen', () => !!window && !window.isDestroyed() && window.isFullScreen())

  /** Works on a game's saves while nothing else can: no launch, no job and no second backup. */
  const withSaves = async <T>(id: string, fn: (game: Game) => Promise<T>): Promise<T> => {
    const game = library.get(id)
    if (sessions.state()[id]) throw new Error(`Close ${game.title} first.`)
    if (tasks.isUsing(id) || tidying.has(id)) {
      throw new Error(`Obsidian is still working on ${game.title}. Wait for it to finish, then try again.`)
    }
    try {
      return await whileBusy(id, () => fn(game))
    } finally {
      tasks.wake() // A job for this game may have been held back meanwhile.
    }
  }
  handle('backupSaves', (id: string) =>
    withSaves(id, async (game) => {
      const { folder, backupDir } = await saveFolders(game)
      await followGames()
      const result = await backupSaves(folder, backupDir, game.id)
      if (result === 'empty') throw new Error(`There are no files in ${folder}, so nothing was backed up. Choose the folder that has the saves.`)
      return result
    }))
  handle('listSaveBackups', async (id: string) => {
    const game = library.get(id)
    if (!settings.saveBackupDir) return []
    await followGames()
    return listSaveBackups(settings.saveBackupDir, game.id)
  })
  handle('restoreSaves', (id: string, backupId: string) =>
    withSaves(id, async (game) => {
      const { folder, backupDir } = await saveFolders(game)
      await followGames()
      const list = await listSaveBackups(backupDir, game.id)
      if (typeof backupId !== 'string' || !list.some((b) => b.id === backupId)) {
        throw new Error('That backup is no longer there. Choose another one.')
      }
      await restoreSaves(folder, backupDir, game.id, backupId, store.dir)
    }))
  handle('saveFolderInfo', async (id: string, folder?: string): Promise<SaveFolderInfo> => {
    const game = library.get(id)
    if (folder !== undefined && typeof folder !== 'string') throw new Error('Choose a folder first.')
    needPicked(folder, game.savePath)
    const path = folder || game.savePath || null
    const detected = path ? null : await findSaveFolder(game)
    const at = path ?? detected
    // A deleted directory is recoverable from backup. A denied, blocked or unmeasurable
    // target is not "missing" or an empty verified folder: let the Saves page show the error.
    const item = at ? await stat(at).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    }) : null
    if (item && !item.isDirectory()) throw new Error(`The save location is not a folder: ${at}`)
    const size = at && item ? await measureFolder(at) : { bytes: 0, files: 0, tooBig: false }
    return { path, detected, missing: !!at && !item, ...size }
  })

  registerMods({
    handle,
    dir: store.dir,
    game: (id) => library.get(id),
    games: () => library.games(),
    whileFree: withSaves, // A game's files are as much off limits as its saves while it is open or being worked on.
    isPicked: (path) => picked.has(path),
    openPage: (url) => shell.openExternal(url),
    pickArchive: async () => {
      const result = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters: [{ name: 'Zip archives', extensions: ['zip'] }] })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    shared: () => [
      places.home, places.documents, places.roaming, places.local, join(places.home, 'Desktop'), join(places.home, 'Downloads'),
      settings.installDir, process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['ProgramData']
    ].filter((folder): folder is string => !!folder),
    own: () => [process.env['SystemRoot'] ?? 'C:\\Windows', store.dir],
    fetch: (...args) => fetch(...args),
    version: app.getVersion(),
    minecraft: join(places.roaming, '.minecraft')
  })

  handle('getCheckup', (part: unknown, again: unknown) => {
    if (part !== 'obsidian' && part !== 'windows') throw new Error('Choose what to check.')
    return checkup.run(part, again === true)
  })
  handle('dismissCheck', (key: unknown, dismissed: unknown) => {
    if (typeof key !== 'string') throw new Error('Choose a finding first.')
    checkup.dismiss(key, dismissed === true)
  })
  handle('openWindowsPage', async (page: unknown) => {
    if (typeof page !== 'string' || !Object.hasOwn(WINDOWS_ADDRESSES, page)) throw new Error("Obsidian doesn't know that page of Windows.")
    await shell.openExternal(WINDOWS_ADDRESSES[page as WindowsPage])
  })

  const openOwnFolder = async (path: string): Promise<void> => {
    await mkdir(path, { recursive: true }).catch(() => {}) // On a full or read-only drive, opening it says so.
    const error = await shell.openPath(path)
    if (error) throw new Error(`Windows couldn't open ${path}: ${error}`)
  }
  handle('openLogs', () => openOwnFolder(log.dir))
  handle('getLog', () => log.entries())
  handle('openDataFolder', () => openOwnFolder(store.dir))
  /** What someone who helps has to know about this copy of Obsidian. */
  const about = (): string[] => {
    const counts = new Map<string, number>()
    for (const { store: id } of library.games()) counts.set(STORE_NAMES[id], (counts.get(STORE_NAMES[id]) ?? 0) + 1)
    return [
      `Obsidian ${app.getVersion()}, Windows ${release()}, Electron ${process.versions['electron']}`,
      `Language: ${settings.language} (Windows: ${app.getLocale()}), theme: ${settings.theme}`,
      `Games: ${[...counts].map(([name, count]) => `${name} ${count}`).join(', ') || 'none'}`,
      `Tools set up: ${helperStatus.filter((h) => h.path).map((h) => h.id).join(', ') || 'none'}`,
      ...Object.entries(library.errors).map(([id, error]) => `${STORE_NAMES[id as StoreId]}: ${error}`)
    ]
  }
  handle('copyDiagnostics', async () => {
    // The lines about what Obsidian was doing come between the problems.
    const text = redact([...about(), '', ...log.tail(100)].join('\n'))
    await clipboard.writeText(accountNames().reduce(withoutName, text))
  })
  handle('saveProblemReport', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(window!, {
      defaultPath: join(app.getPath('documents'), `Obsidian problem ${dayKey(Date.now())}.txt`), filters: [{ name: 'Text', extensions: ['txt'] }]
    })
    if (canceled || !filePath) return false
    if (within(filePath, store.dir)) throw new Error("Choose a folder outside Obsidian's own data folder.")
    const checks = (await Promise.all([checkup.run('obsidian'), checkup.run('windows')])).flat()
    const text = problemReport({ about: about(), checks, tasks: tasks.list(), log: log.tail(REPORT_LINES), at: Date.now(), names: accountNames() })
    await writeFile(filePath, text)
    return true
  })

  const needIdle = (): void => {
    if (tasks.busy) throw new Error('Wait for the current job to finish, or pause it, then try again.')
    if (Object.keys(sessions.state()).length || tidying.size || isBusy()) {
      throw new Error('Close your game, and wait for Obsidian to finish with its saves, then try again.')
    }
  }
  /** For when other data has taken the place of what this copy of Obsidian holds. */
  const startAgain = (): void => {
    reopen = true
    agreed = true // Nothing is saved any more, so staying open for a job that began meanwhile would lose changes.
    app.quit()
  }
  handle('listDataCopies', () => store.copies())
  handle('restoreDataCopy', async (id: string) => {
    needIdle()
    const data = await store.readCopy(id)
    needIdle() // Reading took a moment.
    await store.replaceAndFreeze(data)
    startAgain()
  })

  const libraryFiles = [{ name: 'Obsidian library', extensions: ['json'] }]
  const libraryImport = new LibraryImport(store, history, covers, achievementCache)
  handle('exportLibrary', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(window!, {
      defaultPath: join(app.getPath('documents'), `Obsidian library ${dayKey(Date.now())}.json`), filters: libraryFiles
    })
    if (canceled || !filePath) return null
    // It could take the place of a file Obsidian is using.
    if (within(filePath, store.dir)) throw new Error("Choose a folder outside Obsidian's own data folder.")
    return { skippedImages: await saveLibrary(filePath, store.data, history.read(), await achievementCache.all()) }
  })
  handle('readLibraryFile', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters: libraryFiles })
    return canceled || !filePaths[0] ? null : libraryImport.read(filePaths[0])
  })
  handle('applyLibraryFile', async (choice: unknown) => {
    await libraryImport.apply(choice, needIdle)
    startAgain()
  })

  handle('importGames', (games: { title: string; exe: string }[]) => {
    if (!Array.isArray(games) || games.length === 0 || games.length > 500) {
      throw new Error('Choose between 1 and 500 games to import.')
    }
    // All are checked before any is added, so a mistake never leaves half of them in the library.
    const checked = games.map((game: unknown) => {
      const { title, exe } = (game && typeof game === 'object' ? game : {}) as { title?: unknown; exe?: unknown }
      if (typeof title !== 'string' || !title.trim()) throw new Error('Every game needs a name.')
      checkMeta({ title }) // A title too long to be read back would lose the game at the next start.
      if (typeof exe !== 'string' || !isAbsolute(exe) || extname(exe).toLowerCase() !== '.exe') {
        throw new Error('Every game needs an .exe file.')
      }
      const program = resolve(exe) // So that ".." can't lead out of the picked folder.
      if (![...picked].some((folder) => within(program, folder))) throw new Error('Choose that file or folder with the button next to it.')
      return { title: title.trim(), exe: program, args: '' }
    })
    const programs = programsInUse()
    const fresh = checked.filter(({ exe }) => {
      const key = pathKey(exe)
      if (programs.has(key)) return false
      programs.add(key) // The list may name it twice.
      return true
    })
    if (!fresh.length) return []
    const ids = library.addManuals(fresh)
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
        message: t('dialog.stillWorking', { title: job.title }),
        detail: t('dialog.stillWorkingDetail'),
        buttons: [t('dialog.keepOpen'), t('dialog.closeAnyway')],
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
  const primaryJobs = readSavedJobs(queueText)
  const backupJobs = primaryJobs === null ? readSavedJobs(await readWhenFree(`${queueFile}.bak`, 0).catch((err: unknown) => {
    console.error('The local job queue backup could not be read:', err)
    return null
  })) : null
  if (primaryJobs !== null) queueCopies.record(queueText!)
  if (queueText !== null && primaryJobs === null) {
    console.error('The saved job queue could not be read.')
    renameSync(queueFile, `${queueFile}.damaged-${Date.now()}`)
  }
  // Its reload, zoom and developer tools aren't for users. Text boxes copy, paste and undo without it.
  if (app.isPackaged) Menu.setApplicationMenu(null)
  if (!hotkey.set(settings.globalShortcut)) keysTaken = settings.globalShortcut
  const { overlayShortcut = '' } = settings
  if (settings.overlay && (overlayShortcut === settings.globalShortcut ? overlayShortcut : !overlayKeys.set(overlayShortcut))) {
    console.error(`Another program already uses ${overlayShortcut}, so those keys do not show the overlay.`)
  }
  const win = (window = createWindow(settings, store.data.window, () => {
    shop.close()
    performance.watch(false) // The page that comes back says so again.
  }))
  // The console's lines, for as long as there is a window to show them in.
  win.on('closed', log.follow((entries) => send('log', entries)))
  keepPlace(win, store.data.window, (place) => {
    store.data.window = place
    store.save()
  })
  const sizeView = (): void => applyView(win, settings.uiScale)
  win.webContents.on('did-finish-load', sizeView)
  win.on('unmaximize', sizeView)
  const onFullScreen = (): void => {
    sizeView()
    send('fullscreen-change', win.isFullScreen())
  }
  win.on('enter-full-screen', onFullScreen)
  win.on('leave-full-screen', onFullScreen)
  // Not before it shows, as full screen would bring up a window that has to stay in the tray.
  if (settings.startFullScreen) {
    onceVisible(win, () => {
      // In the middle of being maximised, the window would forget its own size.
      if (win.isMaximized()) setImmediate(() => { if (!win.isDestroyed()) win.setFullScreen(true) })
      else win.setFullScreen(true)
    })
  }
  tray.attach(window)
  window.on('close', (event) => {
    if (!tray.active && !mayClose()) event.preventDefault()
  })
  window.on('closed', () => app.quit()) // A store page being read out of sight would keep Obsidian going.
  window.on('focus', () => {
    activity.focused()
    performance.update()
  })
  window.on('show', () => activity.shown())
  for (const event of ['blur', 'show', 'hide', 'minimize', 'restore'] as const) win.on(event as 'show', () => performance.update())
  window.on('session-end', keepOpenPlaytime) // Windows is shutting down, so before-quit won't come.
  tray.apply(settings.closeToTray) // Before startsHidden, which needs the icon.
  applyStartup()
  const playFirst = playLater ?? readPlay(process.argv)
  playLater = null
  if (!startsHidden(process.argv, tray)) {
    window.once('ready-to-show', () => {
      // A game was asked for and not Obsidian, so it stays in the taskbar or tray, unless something went wrong.
      if (playFirst === null) {
        if (store.data.window?.maximized) window?.maximize() // Also shows it, without a glimpse of its smaller size.
        window?.show()
      } else if (!tray.active && !window?.isVisible()) window?.minimize()
    })
  }
  if (primaryJobs) tasks.restore(primaryJobs)
  else if (backupJobs) {
    tasks.restore(backupJobs, true)
    if (!tasks.list().length) savedQueue.save('[]')
    else onceVisible(win, () => send('notice', 'Obsidian recovered its job queue from a local backup. Review it in Downloads; nothing was started.'))
  }
  // A move that was cut short can leave a huge unfinished copy behind. Recovered jobs are only for review.
  const moveTargets = primaryJobs ? tasks.list().flatMap((t) => (t.kind === 'move' && t.target ? [t.target] : [])) : []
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
    presence.close() // The game may stay open, but Obsidian no longer knows for how long.
    if (tidying.size || isBusy()) send('notice', 'Obsidian will close when it has finished with your game and its saves.')
    void Promise.allSettled([tasks.stopAll(), finishPlaying(), performance.stop()])
      .then(() => Promise.all([store.settle(), savedQueue.settle(), accounts.settle(), history.settle()]))
      .finally(() => {
        stopped = true
        activity.stop()
        if (reopen) relaunch()
        app.quit()
      })
  })
  background(refresh(true))
  playAsked = (id) => background(playFromOutside(id))
  if (playFirst !== null) playAsked(playFirst)
  let tries = 0
  setInterval(() => {
    if (++tries < TRIES_PER_REFRESH) return
    if (scanning || tasks.busy || Object.keys(sessions.state()).length) return // The next try is in half an hour.
    tries = 0
    background(refresh(true))
  }, TRY_REFRESH_MS)
  background(checkHelperUpdates())
  background(updater.check())
  updater.watch()
  void firstScan.then(() => {
    setInterval(() => background(lookAndUpdate()), 30_000)
    setTimeout(() => background(trophyFill.go()), TROPHIES_AFTER_MS)
  })
}

/** Starts Obsidian once this copy has gone, with its window showing. */
function relaunch(): void {
  const args = process.argv.slice(1).filter((arg) => arg !== HIDDEN_ARG && !isPlayArg(arg))
  if (playLater !== null) args.push(playArg(playLater)) // Asked for while this copy was closing.
  const portable = process.env['PORTABLE_EXECUTABLE_FILE'] // This copy's own files go when it closes.
  app.relaunch(portable ? { args, execPath: portable } : { args })
}

/** Checks launch options as they arrive, so a mistake shows up now and not at the next start. */
function cleanOptions(raw: GameOptions): GameOptions {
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
    gameExe: text(raw.gameExe),
    autoSync: raw.autoSync === true || undefined,
    autoBackupSaves: raw.autoBackupSaves === true || undefined
  }
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, argv: string[] = []) => {
    const id = readPlay(argv)
    if (closing) reopen = true
    if (id === null) {
      if (!closing) showWindow(window)
    } else if (closing || !playAsked) playLater = id
    else playAsked(id)
  })
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(start).catch((err: unknown) => {
    // Without a window, Obsidian would sit there unseen and keep every new copy from starting.
    dialog.showErrorBox("Obsidian couldn't start", err instanceof Error ? err.message : String(err))
    app.exit(1)
  })
}
