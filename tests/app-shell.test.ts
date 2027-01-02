/** The main process put together, with Electron, the stores and the games replaced by stand-ins. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CheckResult } from '../src/shared/checkup'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { ModBatch, ModList, ModManagers, ModPage, ModPlan, ModPreview } from '../src/shared/mods'
import type { AppState, BulkResult, SaveBackup, SavedFilter, ScanCandidate, Settings, Task, TrophyOverview } from '../src/shared/types'
import { MODRINTH_API } from '../src/main/mods/modrinth'
import { SCHEMA_URL } from '../src/main/mods/thunderstore'
import { makeZip } from './make-zip'
import { hit, offerModrinth } from './modrinth-fixtures'
import { fakeWeb, json, redirect, type FakeWeb } from './mods-online'
import { listed, schema, version } from './thunderstore-fixtures'

type Fn = (...args: any[]) => any

const fake = vi.hoisted(() => {
  type Listener = (...args: any[]) => any
  class Emitter {
    listeners: Record<string, Listener[]> = {}
    on(event: string, fn: Listener): this {
      ;(this.listeners[event] ??= []).push(fn)
      return this
    }
    once(event: string, fn: Listener): this { return this.on(event, fn) }
    emit(event: string, ...args: unknown[]): void {
      for (const fn of this.listeners[event] ?? []) fn(...args)
    }
  }
  const s = {
    dir: '', handlers: {} as Record<string, Listener>, sent: [] as [string, any][], app: new Emitter(),
    windows: [] as any[], errors: [] as string[], quits: 0, exits: 0, relaunches: [] as any[],
    answer: 0, asked: 0, picks: [] as string[], opened: [] as string[], folder: '',
    account: null as string | null, sync: async (): Promise<void> => {}, scans: 0, prepares: 0,
    job: async (): Promise<any> => async () => {}, play: async (): Promise<void> => {}, after: async (): Promise<void> => {},
    sessions: null as any, home: '', loads: 0, copied: '', boxes: [] as any[],
    protocols: {} as Record<string, Listener>, store: {} as Record<string, unknown>, stop: async (_id: string, _force: boolean): Promise<boolean> => true,
    focused: true, listed: true, notes: [] as any[], refuses: [] as string[],
    moves: [] as [string, string][], saveTo: '', presence: [] as any[],
    keys: {} as Record<string, () => void>, keysTaken: [] as string[], room: { x: 0, y: 0, width: 1920, height: 1040 },
    version: '1', changelog: '', links: [] as string[],
    updatable: false, looks: 0, found: null as unknown, installs: 0
  }
  class BrowserWindow extends Emitter {
    destroyed = false
    shown = 0
    webContents = Object.assign(new Emitter(), {
      setWindowOpenHandler: () => {}, getURL: () => 'obsidian-app://ui/index.html', send: (c: string, p: unknown) => void s.sent.push([c, p]),
      setZoomFactor: (zoom: number) => { this.zoom = zoom }
    })
    zoom = 0
    least: number[] = []
    bounds = { x: 0, y: 0, width: 1360, height: 860 }
    setFullScreen(on: boolean): void { this.fullScreen = on; this.emit(on ? 'enter-full-screen' : 'leave-full-screen') }
    getBounds = () => this.bounds
    setBounds(bounds: typeof this.bounds): void { this.bounds = bounds }
    setMinimumSize(...size: number[]): void { this.least = size }
    constructor(readonly options: { backgroundColor?: string } = {}) { super(); s.windows.push(this) }
    loadURL = async () => { s.loads++ }
    loadFile = async () => {}
    isDestroyed = () => this.destroyed
    isMinimized = () => false
    isFocused = () => s.focused
    setProgressBar(): void {}
    visible = true
    minimized = 0
    isVisible = () => this.visible
    show(): void { this.shown++; this.emit('show') }
    focus(): void {}
    minimize(): void { this.minimized++ }
    restore(): void {}
    maximized = false
    fullScreen = false
    isMaximized = () => this.maximized
    isFullScreen = () => this.fullScreen
    maximize(): void { this.maximized = true }
    getNormalBounds = () => this.bounds
  }
  const electron = {
    BrowserWindow,
    app: Object.assign(s.app, {
      isPackaged: false, setPath: () => {}, getPath: (name: string) => (name === 'userData' ? s.dir : name === 'home' ? s.home : `${s.home}\\${name}`), setAppUserModelId: () => {},
      getLocale: () => 'en', getVersion: () => s.version, requestSingleInstanceLock: () => true,
      whenReady: async () => {}, quit: () => void s.quits++, exit: () => void s.exits++,
      relaunch: (o: unknown) => void s.relaunches.push(o), userAgentFallback: ''
    }),
    dialog: {
      showErrorBox: (_t: string, m: string) => void s.errors.push(m),
      showMessageBox: async (...args: any[]) => { s.asked++; s.boxes.push(args.at(-1)); return { response: s.answer } },
      showOpenDialog: async () => ({ canceled: false, filePaths: s.picks }),
      showSaveDialog: async () => ({ canceled: !s.saveTo, filePath: s.saveTo })
    },
    screen: { getAllDisplays: () => [{ workArea: s.room }], getDisplayMatching: () => ({ workArea: s.room }) },
    globalShortcut: {
      register: (keys: string, fn: () => void) => (s.keysTaken.includes(keys) ? false : ((s.keys[keys] = fn), true)),
      unregister: (keys: string) => void delete s.keys[keys]
    },
    ipcMain: { handle: (c: string, fn: Listener) => { s.handlers[c] = fn } },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: (scheme: string, fn: Listener) => { s.protocols[scheme] = fn } },
    session: { defaultSession: Object.assign(new Emitter(), {
      setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, setDevicePermissionHandler: () => {},
      webRequest: { onHeadersReceived: () => {} }
    }) },
    clipboard: { writeText: async (text: string) => { s.copied = text } },
    net: { fetch: async (url: string) => url }, shell: { openPath: async (path: string) => { s.opened.push(path); return '' }, openExternal: async (url: string) => void s.links.push(url) }, Tray: class {}, powerSaveBlocker: { start: () => 1, stop: () => {} }, Notification: class { static isSupported = () => true; constructor(readonly o: any) {} on(): void {} show(): void { s.notes.push(this.o) } }, Menu: {}, nativeImage: {}, nativeTheme: { on: () => {} }
  }
  return { s, electron }
})
const s = fake.s

vi.mock('electron', () => fake.electron)
// An installed copy with somewhere to look for updates, when a test says so.
vi.mock('../src/main/updater', async (original) => ({ ...(await original<object>()), canUpdate: () => s.updatable }))
vi.mock('electron-updater', () => ({
  default: {
    autoUpdater: {
      on: () => {}, downloadUpdate: async () => {}, quitAndInstall: () => void s.installs++,
      checkForUpdates: async () => { s.looks++; return s.found }
    }
  }
}))
// Read at each start, as the mock itself is made once for the whole file.
vi.mock('../CHANGELOG.md?raw', () => ({ get default() { return s.changelog } }))
vi.mock('../src/main/helper-install', () => ({
  FRAME_TOOL: { version: '', sha256: '' },
  HelperInstaller: class { installedPath = () => null; newerVersion = async () => null }
}))
vi.mock('../src/main/stores/helpers', () => ({
  HELPER_DOWNLOADS: {}, HELPER_STORE: { legendary: 'epic', gogdl: 'gog', nile: 'amazon' }, checkJob: (g: { id: string }) => { if (s.refuses.includes(g.id)) throw new Error('no') },
  Helpers: class {
    constructor(_dir: string, readonly custom: (id: string) => string | undefined) {}
    status = async (id: string) =>
      ({ id, path: this.custom(id) ?? (id === 'legendary' && s.account ? 'x' : null), account: id === 'legendary' ? s.account : null })
    syncLibrary = () => s.sync()
    prepareJob = () => { s.prepares++; return s.job() }
    finishJob = async () => {}
    finishLogin = async () => {}
    logout = async () => {}
  }
}))
// The real one, except that the stores always have the same two games.
vi.mock('../src/main/library', async (original) => {
  const { Library } = await original<{ Library: any }>()
  return {
    freeSpace: async () => 1,
    Library: class extends Library {
      scan = async () => {
        s.scans++
        await Promise.all(this.store.data.manual.map((m: unknown) => this.look(m)))
        this.scanned = new Map(['a', 'b'].map((id) =>
          [id, { id, appId: id, title: id.toUpperCase(), store: 'epic', installed: true, installPath: s.folder, ...s.store, ...(s.store[id] as object) }]))
        for (const [from, to] of s.moves.splice(0)) this.onMoved(from, to)
        this.store.save()
      }
    }
  }
})
vi.mock('../src/main/play', async (original) => ({
  ...(await original<object>()), playGame: () => s.play(), afterGame: () => s.after(),
  finishPlaying: async () => {}, // The real one closes for good, and the module outlives each start of index.ts.
  lostGame: (g: unknown, hooks: { report: Fn }) => hooks.report(g, 'never seen')
}))
// The real one, except that nothing looks for Discord.
vi.mock('../src/main/discord', async (original) => ({
  ...(await original<object>()),
  DiscordPresence: class {
    set(appId: string, activity: unknown): void { s.presence.push([appId, activity]) }
    close(): void { s.presence.push('closed') }
  }
}))
vi.mock('../src/main/sessions', () => ({
  SessionTracker: class {
    open: Record<string, string> = {}
    /** Seconds each open game has run, as a test says. */
    seconds: Record<string, number> = {}
    /** When each running game opened, by the clock: when it began, unless a test says otherwise. */
    since: Record<string, number> = {}
    constructor(readonly events: any) { s.sessions = this }
    state = () => this.open
    played = () => Object.fromEntries(Object.entries(this.seconds).filter(([id]) => this.open[id] === 'running'))
    opened = () => Object.fromEntries(Object.entries(this.since).filter(([id]) => this.open[id] === 'running'))
    pids = () => []
    prepare(g: { id: string }): void { this.open[g.id] = 'starting'; this.events.onChange() }
    begin(g: { id: string }): void { this.open[g.id] = 'running'; this.since[g.id] ??= Date.now(); this.events.onChange() }
    stop = (id: string, force: boolean) => s.stop(id, force)
    cancel(id: string): void { delete this.open[id]; delete this.seconds[id]; delete this.since[id]; this.events.onChange() }
    /** In the tracker's order: the session is counted before anyone hears that the game closed. */
    end(id: string, from: number, to: number): void {
      delete this.open[id]
      delete this.seconds[id]
      delete this.since[id]
      this.events.onEnd(id, from, to, from)
      this.events.onChange()
    }
    async detectRunning(): Promise<boolean> { return s.listed }
  }
}))

const until = (check: () => unknown): Promise<unknown> => vi.waitFor(async () => { if (!(await check())) throw new Error('not yet') }, 20_000)
const soon = (): Promise<void> => new Promise((r) => setTimeout(r, 50))
const file = (): string => join(s.dir, 'obsidian.json')
const saved = (): any => JSON.parse(readFileSync(file(), 'utf8'))
const call = async (channel: string, ...args: unknown[]): Promise<any> =>
  s.handlers[channel]!({ sender: s.windows.at(-1).webContents }, ...args)
const state = (): Promise<AppState> => call('getState')
const job = async (): Promise<Task | undefined> => ((await call('getTasks')) as Task[])[0]
const close = (): boolean => {
  let stopped = false
  s.windows.at(-1).emit('close', { preventDefault: () => { stopped = true } })
  return !stopped
}
const quit = (): boolean => {
  let stopped = false
  s.app.emit('before-quit', { preventDefault: () => { stopped = true } })
  return !stopped
}

const listeners = (['uncaughtExceptionMonitor', 'unhandledRejection'] as const).map((name) => [name, process.listeners(name as 'exit')] as const)

/** Starts index.ts afresh and waits for its first scan. */
const boot = async (ready: () => unknown = () => s.scans > 0): Promise<void> => {
  vi.resetModules()
  await import('../src/main/index')
  await until(ready)
}

beforeEach(() => {
  s.app.listeners = {}
  Object.assign(s, {
    dir: mkdtempSync(join(tmpdir(), 'obsidian-shell-')), home: realpathSync.native(mkdtempSync(join(tmpdir(), 'obsidian-home-'))),
    loads: 0, copied: '', boxes: [], handlers: {}, sent: [], windows: [], errors: [], quits: 0, exits: 0,
    relaunches: [], answer: 0, asked: 0, picks: [], opened: [], folder: '', account: null, sync: async () => {}, scans: 0, prepares: 0,
    job: async () => async () => {}, play: async () => {}, after: async () => {}, protocols: {}, store: {}, stop: async () => true,
    focused: true, listed: true, notes: [], refuses: [], moves: [], saveTo: '', presence: [],
    keys: {}, keysTaken: [], room: { x: 0, y: 0, width: 1920, height: 1040 }, version: '1', changelog: '', links: [],
    updatable: false, looks: 0, found: { isUpdateAvailable: false, updateInfo: { version: '1' } }, installs: 0
  })
  vi.stubEnv('OBSIDIAN_DATA_DIR', s.dir)
  vi.spyOn(process, 'chdir').mockImplementation(() => {}) // Windows can't delete the current folder.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await soon()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  // Each start of index.ts adds its own.
  for (const [name, kept] of listeners) {
    for (const fn of process.listeners(name as 'exit')) if (!kept.includes(fn)) process.off(name, fn)
  }
  for (const dir of [s.dir, s.home]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const settings: Settings = {
  theme: 'obsidian', coverSize: 168, installDir: 'C:\\Games', minimizeOnLaunch: true, closeToTray: false,
  startWithWindows: false, notifications: true, language: 'system', helperPaths: {}, saveBackupDir: '',
  pauseWhilePlaying: false, keepAwake: true, autoUpdate: false,
  welcomed: true, globalShortcut: '', uiScale: 1, startFullScreen: false,
  library: DEFAULT_VIEW, savedFilters: [], showOneCopy: false,
  discordPresence: false, discordAppId: '', discordShowPlaytime: false, seenVersion: ''
}

const shelf = (n: number, extra: Partial<SavedFilter> = {}): SavedFilter => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name: `Shelf ${n}`, query: '', store: 'all', installed: 'any', genre: '', status: '',
  collection: '', favorites: false, duplicates: false, ...extra
})

describe('the data file', () => {
  const load = async () => (await import('../src/main/data')).DataStore
  const good = { settings: { theme: 'daylight' }, meta: { a: { favorite: true, playtimeMin: 900 } }, manual: [{ id: 'm', title: 'M', exe: 'C:\\m.exe', args: '' }] }

  it('recovers a malformed persisted queue only from a valid local copy, with no automatic restart', async () => {
    const primary = join(s.dir, 'queue.json')
    writeFileSync(primary, '[{}]')
    writeFileSync(`${primary}.bak`, JSON.stringify([{ id: 'recover', gameId: 'a', title: 'A', kind: 'update', status: 'running', cutOff: true }]))
    await boot()
    const tasks = await call('getTasks') as (Task & { cutOff?: boolean })[]
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ id: 'recover', status: 'paused' })
    expect(tasks[0]?.cutOff).toBeUndefined()
    expect(JSON.parse(readFileSync(primary, 'utf8'))).toMatchObject([{ id: 'recover', status: 'paused' }])
    expect(readdirSync(s.dir).some((name) => name.startsWith('queue.json.damaged-'))).toBe(true)
  })

  it('refuses to start over when the file is there but cannot be read', async () => {
    mkdirSync(file()) // Reading a folder fails with something other than "no such file".
    await expect((await load()).open(s.dir, settings, () => {}, 50)).rejects.toThrow(/can't read/)
  })

  it('waits for a file another program is holding', async () => {
    mkdirSync(file())
    const opening = (await load()).open(s.dir, settings, () => {}, 5000)
    await soon()
    rmSync(file(), { recursive: true })
    writeFileSync(file(), JSON.stringify(good))
    expect((await opening).data.meta).toEqual(good.meta)
  })

  it('starts from defaults when there is no file yet', async () => {
    expect((await (await load()).open(s.dir, settings, () => {})).data).toEqual({ settings, meta: {}, manual: [], links: {} })
  })

  it.each([['zeros', '\0'.repeat(300)], ['null', 'null'], ['nothing', '']])(
    'goes back to the last good copy when the file holds %s', async (_name, text) => {
      const DataStore = await load()
      writeFileSync(file(), JSON.stringify(good))
      await DataStore.open(s.dir, settings, () => {})
      writeFileSync(file(), text)
      const store = await DataStore.open(s.dir, settings, () => {})
      expect(store.data).toMatchObject(good)
      expect(store.warning).toMatch(/last good copy/)
      expect(saved()).toMatchObject(good)
      expect(readdirSync(s.dir).some((f) => f.startsWith('obsidian.json.damaged-'))).toBe(true)
    })

  it('drops settings that make no sense and keeps the rest', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { helperPaths: null, theme: 'pink', coverSize: 200 }, meta: [], manual: {} }))
    const { data } = await (await load()).open(s.dir, settings, () => {})
    expect(data).toEqual({ settings: { ...settings, coverSize: 200 }, meta: {}, manual: [], links: {} })
  })

  it('drops only the parts of the library view that make no sense, and saved shelves that do not', async () => {
    const good = shelf(1)
    writeFileSync(file(), JSON.stringify({
      window: { x: 5, y: 5, width: 'wide' },
      settings: {
        library: { sort: 'size', reversed: 'yes', view: 'list', shelf: 'c:'.padEnd(201, 'x'), store: 'toString', installed: 'yes', genre: 5, status: 'unplayed', duplicates: true, x: 1 },
        savedFilters: [good, { ...good }, { ...shelf(2), store: 'x' }, { ...shelf(3), id: '..' }, { ...shelf(4), name: ' ' }, null, shelf(5)]
      }
    }))
    const { data } = await (await load()).open(s.dir, settings, () => {})
    expect(data.settings.library).toEqual({ ...DEFAULT_VIEW, sort: 'size', view: 'list', installed: 'yes', status: 'unplayed', duplicates: true })
    expect(data.settings.savedFilters).toEqual([good, shelf(5)])
    expect(data.window).toBeUndefined()
  })

  it('drops only the details that make no sense, and names that every object has', async () => {
    writeFileSync(file(), `{"meta":{"a":{"favorite":true,"playtimeMin":"lots","title":5,"savePath":"saves","collections":["x"],
      "lastPlayed":7,"options":{"env":"A=1","runAsAdmin":"yes"},"nonsense":1},"b":7,"__proto__":{"favorite":true},"constructor":{"hidden":true}},
      "links":{"x":"y","__proto__":"z"}}`)
    const { data } = await (await load()).open(s.dir, settings, () => {})
    expect(Object.keys(data.meta)).toEqual(['a'])
    expect(data.meta).toEqual({ a: { favorite: true, collections: ['x'], lastPlayed: 7, options: { env: 'A=1' } } })
    expect(Object.keys(data.links)).toEqual(['x'])
    expect(({} as any).favorite).toBeUndefined()
  })

  const copies = (): string[] => readdirSync(join(s.dir, 'backups')).sort()
  const day = (n: number): string => `obsidian-2020-01-0${n}.json`
  /** Copies of earlier days, each with the day as its playtime. */
  const older = (...days: number[]): void => {
    mkdirSync(join(s.dir, 'backups'), { recursive: true })
    for (const n of days) {
      const path = join(s.dir, 'backups', day(n))
      writeFileSync(path, JSON.stringify({ meta: { a: { playtimeMin: n } } }))
      utimesSync(path, new Date(2020, 0, n, 12), new Date(2020, 0, n, 12))
    }
  }

  it('adds up the playtime of a game that goes on under another id', async () => {
    writeFileSync(file(), JSON.stringify({ meta: {
      a: { playtimeMin: 600, lastPlayed: 50, firstSeen: 1, title: 'Old', notes: 'Kept' }, b: { playtimeMin: 120, lastPlayed: 40, firstSeen: 9, title: 'New' }
    } }))
    const store = await (await load()).open(s.dir, settings, () => {})
    store.moveMeta('a', 'b')
    expect(store.data.meta).toEqual({ b: { playtimeMin: 720, playtimeSec: 43_200, lastPlayed: 50, firstSeen: 1, title: 'New', notes: 'Kept' } })
    // Seconds count in full, and minutes that say more than the seconds beside them win.
    store.data.meta = { a: { playtimeMin: 2, playtimeSec: 150 }, b: { playtimeMin: 10, playtimeSec: 45 }, c: { playtimeSec: 30 } }
    store.moveMeta('a', 'b')
    store.moveMeta('c', 'd')
    expect(store.data.meta).toEqual({ b: { playtimeMin: 12, playtimeSec: 750 }, d: { playtimeSec: 30 } })
  })

  it('keeps one copy a day, for seven days', async () => {
    const DataStore = await load()
    older(1, 2, 3, 4, 5, 6, 7)
    writeFileSync(join(s.dir, 'backups', 'mine.json'), '{}')
    writeFileSync(file(), JSON.stringify(good))
    await DataStore.open(s.dir, settings, () => {})
    expect(copies().slice(0, 7)).toEqual(['mine.json', ...[2, 3, 4, 5, 6, 7].map(day)])
    expect(copies()).toHaveLength(8)
    const today = copies()[7]!
    writeFileSync(file(), JSON.stringify({ meta: {} }))
    const store = await DataStore.open(s.dir, settings, () => {})
    expect(JSON.parse(readFileSync(join(s.dir, 'backups', today), 'utf8'))).toMatchObject(good) // From the first start.
    expect(store.copies().map((c) => c.id)).toEqual([today, ...[7, 6, 5, 4, 3, 2].map(day)])
  })

  it('goes back to the newest copy that can be read when the file and its last copy are both damaged', async () => {
    older(1, 2, 3)
    writeFileSync(join(s.dir, 'backups', day(3)), 'damaged')
    for (const name of [file(), `${file()}.bak`]) writeFileSync(name, 'damaged')
    const store = await (await load()).open(s.dir, settings, () => {})
    expect(store.data.meta).toEqual({ a: { playtimeMin: 2 } })
    expect(store.warning).toMatch(/copy from Jan 2, 2020/)
    rmSync(join(s.dir, 'backups'), { recursive: true })
    for (const name of [file(), `${file()}.bak`]) writeFileSync(name, 'damaged')
    expect((await (await load()).open(s.dir, settings, () => {})).warning).toMatch(/usual settings/)
  })

  it('saves nothing more once a copy has taken its place', async () => {
    older(1)
    const cover = join(s.dir, 'gone.png')
    writeFileSync(join(s.dir, 'backups', day(1)), JSON.stringify({ meta: { a: { cover, title: 'Old' } }, manual: [{ id: 'm', title: 'M', exe: 'C:\\m.exe', cover }] }))
    writeFileSync(file(), JSON.stringify(good))
    const store = await (await load()).open(s.dir, settings, () => {})
    for (const bad of ['..', '../obsidian.json', 'mine.json', 5]) await expect(store.readCopy(bad)).rejects.toThrow(/no longer there/)
    await store.replaceAndFreeze(await store.readCopy(day(1)))
    const text = readFileSync(file(), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ meta: { a: { title: 'Old' } }, manual: [{ id: 'm' }] })
    expect(text).not.toContain('gone.png')
    store.meta('a').favorite = false
    store.save()
    await store.settle()
    expect(readFileSync(file(), 'utf8')).toBe(text)
    const kept = copies().filter((name) => name.includes('before-restore'))
    expect(kept).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(s.dir, 'backups', kept[0]!), 'utf8')).meta).toEqual(good.meta)
  })

  it('tries a failed save again instead of throwing', async () => {
    const problems: string[] = []
    const store = await (await load()).open(s.dir, settings, (m) => void problems.push(m))
    mkdirSync(join(file(), 'x'), { recursive: true }) // A folder in the way makes the rename fail.
    store.meta('a').favorite = true
    expect(() => store.save()).not.toThrow()
    rmSync(file(), { recursive: true })
    await store.settle()
    expect(saved().meta.a).toEqual({ favorite: true })
    expect(problems).toEqual([])
  })
})

describe('starting', () => {
  it('says what is wrong, and leaves the data alone, when it cannot be read', async () => {
    mkdirSync(file())
    await boot(() => s.exits)
    expect(s.errors[0]).toMatch(/can't read/)
    expect(s.windows).toHaveLength(0)
  }, 12_000)

  it('lists installed games before asking the stores, and a restored job waits for them', async () => {
    let answer = (): void => {}
    Object.assign(s, { account: 'me', sync: () => new Promise<void>((r) => { answer = r }) })
    writeFileSync(join(s.dir, 'queue.json'), JSON.stringify([{ id: '1', gameId: 'a', title: 'A', kind: 'update', status: 'paused' }]))
    await boot(() => s.handlers['resumeTask'] && s.windows.length)
    await call('resumeTask', '1')
    await until(async () => (await job())?.status === 'done')
    await until(() => s.sent.some(([c, p]) => c === 'state' && p.games.length === 2 && p.scanning))
    expect((await job())?.status).toBe('done')
    answer()
    await until(async () => !(await state()).scanning)
  })

  it('notices a tool the user points to while the stores are being asked', async () => {
    let answer = (): void => {}
    Object.assign(s, { account: 'me', sync: () => new Promise<void>((r) => { answer = r }), picks: [process.execPath] })
    await boot()
    const path = await call('pick', 'exe')
    await call('updateSettings', { helperPaths: { nile: path } })
    expect((await state()).helpers.find((h) => h.id === 'nile')?.path).toBe(process.execPath)
    answer()
  })
})

describe('the welcome', () => {
  const load = async () => (await import('../src/main/data')).DataStore
  const fresh = { ...settings, welcomed: false }
  const welcomed = async (): Promise<boolean> => (await (await load()).open(s.dir, fresh, () => {})).data.settings.welcomed

  it('is for a new data folder only', async () => {
    expect(await welcomed()).toBe(false)
    writeFileSync(file(), JSON.stringify({ settings: { theme: 'ember' } }))
    expect(await welcomed()).toBe(true)
    writeFileSync(file(), JSON.stringify({ settings: { welcomed: 'no' } }))
    expect(await welcomed()).toBe(true)
  })

  it('comes back when Obsidian closed before it was seen', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { welcomed: false } }))
    expect(await welcomed()).toBe(false)
  })

  it('takes a damaged file for that of someone who knows Obsidian', async () => {
    writeFileSync(file(), 'damaged')
    expect(await welcomed()).toBe(true)
  })
})

describe("what's new in this version", () => {
  const log = [
    '# Changelog', '', '## Unreleased', '', '- Not out yet.', '',
    '## 1.4.0', '', '- A banner. See [the guide](https://example.com/guide) or [this](javascript:alert(1)).', '',
    '## 1.3.0', '', '- Shelves.', '', '## 1.2.0', '', '- Older.'
  ].join('\n')
  beforeEach(() => Object.assign(s, { version: '1.4.0', changelog: log }))

  it('is not for someone who has just installed Obsidian', async () => {
    await boot()
    expect((await state()).settings.seenVersion).toBe('1.4.0')
  })

  it('tells someone who updated about every version they skipped, until the page has shown it', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { seenVersion: '1.2.0' } }))
    await boot()
    expect((await state()).settings.seenVersion).toBe('1.2.0')
    expect((await state()).versionNotes).toBe(
      '## 1.4.0\n\n- A banner. See [the guide](https://example.com/guide) or [this](javascript:alert(1)).\n\n## 1.3.0\n\n- Shelves.')
    await call('updateSettings', { seenVersion: '1.4.0' })
    expect(saved().settings.seenVersion).toBe('1.4.0')
    expect((await state()).versionNotes).toMatch(/^## 1\.4\.0/) // Still there to read again until Obsidian closes.
    await soon()
    s.handlers = {}
    await boot(() => s.handlers['getState'])
    expect((await state()).versionNotes).toMatch(/^- A banner/) // Now that one is the only news.
  })

  it('takes data from before this was kept for that of someone who updated', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { theme: 'ember', seenVersion: '<b>' } }))
    await boot()
    expect((await state()).settings.seenVersion).toBe('')
    expect((await state()).versionNotes).toMatch(/^- A banner/)
    await expect(call('updateSettings', { seenVersion: '<b>' })).rejects.toThrow(/can't use that setting/)
    await expect(call('updateSettings', { seenVersion: 14 })).rejects.toThrow(/can't use that setting/)
  })

  it('says nothing about a version the changelog leaves out', async () => {
    s.version = '1.5.0'
    writeFileSync(file(), JSON.stringify({ settings: { seenVersion: '1.4.0' } }))
    await boot()
    expect(await state()).not.toHaveProperty('versionNotes')
  })

  it('opens only the https links that its notes hold', async () => {
    writeFileSync(file(), JSON.stringify({ settings: {} }))
    await boot()
    await call('openNotesLink', 'https://example.com/guide')
    expect(s.links).toEqual(['https://example.com/guide'])
    for (const other of ['https://example.com/', 'https://example.com/guide?x', 'javascript:alert(1)', 'file:///C:/Windows/notepad.exe', '', null, ['https://example.com/guide']]) {
      await expect(call('openNotesLink', other)).rejects.toThrow(/isn't in the release notes/)
    }
    expect(s.links).toHaveLength(1)
  })
})

describe('a new version of Obsidian', () => {
  const FOUR_HOURS = 4 * 60 * 60_000
  const status = async (): Promise<AppState['update']> => (await state()).update
  const ready = async (): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    s.updatable = true
    await boot()
    await until(async () => !(await state()).scanning && (await status()).state !== 'checking')
  }
  /** Lets that much time pass, and everything it sets off come to rest. */
  const pass = async (ms: number): Promise<void> => {
    vi.advanceTimersByTime(ms)
    await soon()
    await until(async () => !(await state()).scanning && (await status()).state !== 'checking')
  }

  it('is looked for at the start and every few hours after, but not during a game or a job', async () => {
    await ready()
    expect(s.looks).toBe(1)
    expect(await status()).toEqual({ state: 'current' })
    await pass(FOUR_HOURS - 60_000)
    expect(s.looks).toBe(1)
    await pass(60_000)
    expect(s.looks).toBe(2)
    await call('launch', 'a')
    await pass(FOUR_HOURS * 2)
    expect(s.looks).toBe(2)
    s.sessions.cancel('a')
    await pass(30 * 60_000)
    expect(s.looks).toBe(3)
    let finish = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    await pass(FOUR_HOURS * 2)
    expect(s.looks).toBe(3)
    finish()
  })

  it('comes with its notes as text, whose links open, and is installed only when nothing is going on', async () => {
    s.found = { isUpdateAvailable: true, updateInfo: { version: '2.0.0', releaseNotes: '<ul><li>New. <a href="https://example.com/new">More</a><script>alert(1)</script></li></ul>' } }
    await ready()
    expect(await status()).toEqual({ state: 'ready', version: '2.0.0', notes: '- New. [More](https://example.com/new)' })
    await call('openNotesLink', 'https://example.com/new')
    expect(s.links).toEqual(['https://example.com/new'])
    await expect(call('openNotesLink', 'https://example.com/other')).rejects.toThrow(/isn't in the release notes/)
    await call('launch', 'a')
    await expect(call('installUpdate')).rejects.toThrow(/Close your game/)
    s.sessions.cancel('a')
    await pass(FOUR_HOURS * 2) // It is ready, so there is nothing more to look for.
    expect(s.looks).toBe(1)
    await call('installUpdate')
    expect(s.installs).toBe(1)
  })

  it('is never looked for by a copy that has nowhere to look', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await boot()
    await until(async () => !(await state()).scanning)
    vi.advanceTimersByTime(FOUR_HOURS * 3)
    await soon()
    await until(async () => !(await state()).scanning)
    expect(s.looks).toBe(0)
    expect(await status()).toEqual({ state: 'unavailable' })
  })
})

describe('text size and full screen', () => {
  const win = (): any => s.windows[0]
  const full = (): unknown[] => s.sent.filter(([c]) => c === 'fullscreen-change').map(([, p]) => p)

  it('takes only the sizes on the list', async () => {
    await boot()
    for (const uiScale of [0, 1.2, 2, '1.5', null]) await expect(call('updateSettings', { uiScale })).rejects.toThrow(/setting/)
    expect((await state()).settings.uiScale).toBe(1)
  })

  it('sizes the page once it has loaded, and when the size changes', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { uiScale: 1.25 } }))
    await boot()
    expect(win().zoom).toBe(0)
    win().webContents.emit('did-finish-load')
    expect(win().zoom).toBe(1.25)
    expect(win().least).toEqual([1075, 700])
    await call('updateSettings', { uiScale: 1.5 })
    expect(win().zoom).toBe(1.5)
    expect(win().least).toEqual([1290, 840])
    expect(win().bounds).toEqual({ x: 0, y: 0, width: 1360, height: 860 }) // Large enough as it was.
  })

  it('makes a small window larger, but no larger than the display, and keeps it on there', async () => {
    s.room = { x: 100, y: 0, width: 1200, height: 700 }
    await boot()
    win().bounds = { x: 420, y: 130, width: 860, height: 560 }
    await call('updateSettings', { uiScale: 1.5 })
    expect(win().least).toEqual([1200, 700])
    expect(win().bounds).toEqual({ x: 100, y: 0, width: 1200, height: 700 })
  })

  it('goes in and out of full screen, larger while it lasts', async () => {
    await boot()
    await call('updateSettings', { uiScale: 1.1 })
    expect(await call('isFullScreen')).toBe(false)
    await call('windowControl', 'fullscreen')
    expect(await call('isFullScreen')).toBe(true)
    expect(win().zoom).toBeCloseTo(1.375)
    await call('windowControl', 'fullscreen')
    expect(win().zoom).toBe(1.1)
    expect(full()).toEqual([true, false])
    await expect(call('windowControl', 'explode')).rejects.toThrow(/Unknown window button/)
  })

  it('starts in full screen when asked to, but not before the window shows', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { startFullScreen: true } }))
    await boot()
    expect(win().fullScreen).toBe(false)
    win().emit('ready-to-show')
    expect(win().fullScreen).toBe(true)
  })
})

describe('the system-wide shortcut', () => {
  it('opens quick launch, except while a game runs, and goes when Obsidian does', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { globalShortcut: 'Ctrl+Alt+O' } }))
    await boot()
    const opened = (): number => s.sent.filter(([c]) => c === 'open-palette').length
    s.keys['Ctrl+Alt+O']!()
    expect([opened(), s.windows[0].shown]).toEqual([1, 1])
    await call('launch', 'a')
    s.keys['Ctrl+Alt+O']!()
    expect(opened()).toBe(1)
    s.app.emit('will-quit')
    expect(s.keys).toEqual({})
  })

  it('says so when another program has the keys, at the start and on a change', async () => {
    s.keysTaken = ['Ctrl+Alt+O', 'Alt+F9']
    writeFileSync(file(), JSON.stringify({ settings: { globalShortcut: 'Ctrl+Alt+O' } }))
    await boot()
    await state()
    await state()
    expect(s.sent.filter(([c]) => c === 'notice').map(([, p]) => p)).toEqual([expect.stringMatching(/already uses Ctrl\+Alt\+O/)])
    await call('updateSettings', { globalShortcut: 'Ctrl+F9' })
    await expect(call('updateSettings', { globalShortcut: 'Alt+F9', theme: 'ember' })).rejects.toThrow(/already uses Alt\+F9/)
    expect((await state()).settings).toMatchObject({ globalShortcut: 'Ctrl+F9', theme: 'obsidian' })
    expect(Object.keys(s.keys)).toEqual(['Ctrl+F9'])
    await call('updateSettings', { globalShortcut: '' })
    expect(s.keys).toEqual({})
  })
})

describe('the themes', () => {
  it('each sets every colour, and the window starts in its background', async () => {
    const { THEMES } = await import('../src/shared/types')
    const css = readFileSync(join(import.meta.dirname, '../src/renderer/src/style.css'), 'utf8')
    const main = readFileSync(join(import.meta.dirname, '../src/main/index.ts'), 'utf8')
    const names = (id: string) => [...css.split(`[data-theme='${id}'] {`)[1]!.split('}')[0]!.matchAll(/^\s*([\w-]+):/gm)].map((m) => m[1])
    for (const id of THEMES) {
      expect(names(id), id).toEqual(names('obsidian'))
      const bg = css.split(`[data-theme='${id}'] {`)[1]!.match(/--bg: (#\w+)/)![1]!
      expect(main, id).toContain(`${id}: '${bg === '#000' ? '#000000' : bg}'`)
    }
  })
})

describe('the custom theme', () => {
  const colours = { background: '#123456', surface: '#234567', text: '#ffffff', accent: '#ffcc00' }

  it('is kept, and the window starts in its background', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { theme: 'custom', customTheme: colours } }))
    await boot()
    expect((await state()).settings).toMatchObject({ theme: 'custom', customTheme: colours })
    expect(s.windows[0].options.backgroundColor).toBe('#123456')
  })

  it('starts in the first colours when those in the file make no sense', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { theme: 'custom', customTheme: { ...colours, text: 'red' } } }))
    await boot()
    expect((await state()).settings).not.toHaveProperty('customTheme')
    expect(s.windows[0].options.backgroundColor).toBe('#0d0817')
    await expect(call('updateSettings', { customTheme: { ...colours, text: 'red' } })).rejects.toThrow(/can't use that setting/)
    await call('updateSettings', { customTheme: colours })
    expect(saved().settings.customTheme).toEqual(colours)
  })
})

describe('what the page may ask for', () => {
  it('refuses settings that make no sense, or a tool the user never chose', async () => {
    await boot()
    for (const bad of [{ helperPaths: null }, { theme: 'x' }, { nonsense: 1 }, null, { coverSize: '9' }]) {
      await expect(call('updateSettings', bad)).rejects.toThrow(/setting/)
    }
    await expect(call('updateSettings', { helperPaths: { nile: '\\\\host\\share\\x.exe' } })).rejects.toThrow(/Locate/)
    await call('updateSettings', { theme: 'blackout' })
    expect(saved().settings).toMatchObject({ theme: 'blackout', helperPaths: {} })
  })

  it('keeps the library view and saved shelves only when every part is right', async () => {
    await boot()
    const good = { ...DEFAULT_VIEW, sort: 'rating', shelf: 'c:RPG' }
    for (const bad of [
      { library: { ...good, sort: 'x' } }, { library: { ...good, query: 'x' } }, { library: { sort: 'title' } }, { library: { ...good, genre: 'x'.repeat(201) } }, { library: null },
      { window: { x: 0, y: 0, width: 900, height: 600, maximized: false } }, { showOneCopy: 1 },
      { savedFilters: {} }, { savedFilters: [{ ...shelf(1), id: '1' }] }, { savedFilters: [shelf(1), shelf(1)] }, { savedFilters: [shelf(1, { name: 'x'.repeat(41) })] },
      { savedFilters: [{ ...shelf(1), extra: 1 }] }, { savedFilters: [shelf(1, { query: 'x'.repeat(201) })] }
    ]) await expect(call('updateSettings', bad), JSON.stringify(bad)).rejects.toThrow(/setting/)
    const many = Array.from({ length: 51 }, (_, i) => shelf(i))
    await expect(call('updateSettings', { savedFilters: many })).rejects.toThrow(/up to 50/)
    await call('updateSettings', { library: good, savedFilters: many.slice(1), showOneCopy: true })
    expect(saved().settings).toMatchObject({ library: good, showOneCopy: true })
    expect(saved().settings.savedFilters).toHaveLength(50)
  })

  it('refuses game details of the wrong kind', async () => {
    await boot()
    for (const bad of [{ title: 5 }, { collections: 'x' }, { collections: [1] }, { favorite: 'yes' }, null, { playtimeMin: 5 }, { nonsense: 1 },
      { options: null }, { options: [] }, { hero: 5 }, { logo: null },
      { developer: 'x'.repeat(201) }, { description: 'x'.repeat(5001) }, { genres: 'RPG' }, { genres: [' '] }, { genres: ['x'.repeat(61)] },
      { genres: Array.from({ length: 21 }, (_, i) => `G${i}`) }, { releasedAt: NaN }, { releasedAt: Date.UTC(2020, 0, 1) + 1 }, { releasedAt: '2020-01-01' },
      { releasedAt: Date.UTC(1949, 11, 31) }, { releasedAt: Date.UTC(2101, 0, 1) }, { status: 'bored' }, { status: null },
      { notes: 'x'.repeat(10_001) }, { rating: 6 }, { rating: 2.5 }, { rating: -1 }, { rating: '3' }, { savePath: 'saves' }, { savePath: `C:\\${'x'.repeat(1000)}` }]) {
      await expect(call('patchGame', 'a', bad)).rejects.toThrow(/aren't valid/)
    }
    await call('patchGame', 'a', { title: 'New', collections: ['x'] })
    expect(saved().meta.a).toEqual({ title: 'New', collections: ['x'] })
    await expect(call('addManual', { title: 'x', exe: 'C:\\x.exe', args: 7 })).rejects.toThrow(/aren't valid/)
  })

  it('keeps what the user says about a game, and forgets it when it is cleared', async () => {
    await boot()
    const game = async () => (await state()).games.find((g) => g.id === 'a')!
    const said = {
      developer: 'Me', description: 'x'.repeat(5000), genres: ['RPG', 'x'.repeat(60)], releasedAt: 0, status: 'backlog', notes: '<b>'.padEnd(10_000, 'x'), rating: 5
    }
    await call('patchGame', 'a', { ...said, genres: [' RPG ', 'rpg', 'x'.repeat(60)] })
    expect(saved().meta.a).toEqual(said)
    expect(await game()).toMatchObject({ ...said, custom: ['developer', 'description', 'genres', 'releasedAt'] })
    await call('patchGame', 'a', { developer: '', description: '', genres: [], releasedAt: null, status: '', notes: '', rating: 0 })
    expect(saved().meta.a).toEqual({})
    expect((await game()).custom).toEqual([])
  })
})

describe('files and folders the page names', () => {
  it('only takes ones the user chose', async () => {
    s.folder = 'D:\\Games\\A'
    await boot()
    const other = 'C:\\other'
    for (const [channel, ...args] of [
      ['enqueue', 'a', 'move', other], ['enqueue', 'a', 'import', other],
      ['enqueue', 'a', 'sync', other], ['enqueue', 'a', 'update', '--flag'], ['freeSpace', '\\\\host\\share'],
      ['updateSettings', { installDir: other }], ['updateSettings', { saveBackupDir: other }], ['patchGame', 'a', { savePath: other }],
      ['saveFolderInfo', 'a', other], ['patchGame', 'a', { cover: '\\\\host\\share\\x.png' }]
    ] as [string, ...unknown[]][]) {
      await expect(call(channel, ...args), channel).rejects.toThrow(/Choose/)
    }
    await call('enqueue', 'a', 'import', 'D:\\Games\\A')
    await call('enqueue', 'b', 'install', other) // Installed, so this adds DLC where the game is.
    expect((await call('getTasks') as Task[]).find((task) => task.gameId === 'b')?.target).toBe('D:\\Games')
    s.picks = [other]
    await call('pick', 'folder')
    await call('updateSettings', { installDir: other })
    expect(saved().settings.installDir).toBe(other)
  })

  it('keeps its own copy of a chosen cover, and only the latest', async () => {
    await boot()
    const image = join(s.dir, 'mine.PNG')
    const copies = (): string[] => readdirSync(join(s.dir, 'covers'))
    const choose = async (text: string): Promise<string> => {
      writeFileSync(image, text)
      s.picks = [image]
      await call('patchGame', 'a', { cover: await call('pick', 'image') })
      return saved().meta.a.cover
    }
    const first = await choose('one')
    expect(first).toBe(join(s.dir, 'covers', copies()[0]!))
    const second = await choose('two')
    expect(second).not.toBe(first)
    expect(copies()).toHaveLength(1)
    rmSync(image)
    expect(readFileSync(second, 'utf8')).toBe('two')
    await expect(call('patchGame', 'a', { cover: image })).rejects.toThrow(/couldn't copy/)
    expect(saved().meta.a.cover).toBe(second)
  })

  const image = (name: string, text = name): string => {
    writeFileSync(join(s.home, name), text)
    return join(s.home, name)
  }
  const pick = async (path: string, kind = 'image'): Promise<string> => {
    s.picks = [path]
    return call('pick', kind)
  }
  const copies = (): string[] => (existsSync(join(s.dir, 'covers')) ? readdirSync(join(s.dir, 'covers')) : [])
  /** What the page gets to see at an address. */
  const served = async (url: string): Promise<string> => readFileSync(fileURLToPath(await s.protocols['obsidian-art']!({ url })), 'utf8')

  it("copies a banner and a logo too, and goes back to the store's", async () => {
    s.store = { hero: 'https://x/hero.jpg', logo: 'https://x/logo.png' }
    await boot()
    const game = async () => (await state()).games.find((g) => g.id === 'a')!
    const art = await pick(image('art.png'))
    await call('patchGame', 'a', { hero: art, logo: art })
    expect(copies()).toHaveLength(2) // One each, so that dropping one leaves the other.
    const { hero, logo, custom } = await game()
    expect(custom).toEqual(['hero', 'logo'])
    expect(hero).toMatch(/^obsidian-art:/)
    expect(await Promise.all([served(hero!), served(logo!)])).toEqual(['art.png', 'art.png'])
    await call('patchGame', 'a', { hero: '' })
    expect(copies()).toHaveLength(1)
    expect(existsSync(art)).toBe(true)
    expect(await game()).toMatchObject({ hero: 'https://x/hero.jpg', custom: ['logo'] })
    for (const kind of ['hero', 'logo']) await expect(call('patchGame', 'a', { [kind]: image('other.png') })).rejects.toThrow(/button next to it/)
  })

  it('keeps the old art when one of several copies fails', async () => {
    await boot()
    await call('patchGame', 'a', { cover: await pick(image('old.png')) })
    const before = [saved().meta.a.cover, copies()]
    const good = await pick(image('good.png'))
    const gone = await pick(join(s.home, 'gone.png'))
    await expect(call('patchGame', 'a', { cover: good, logo: gone, title: 'New' })).rejects.toThrow(/couldn't copy/)
    expect([saved().meta.a.cover, copies()]).toEqual(before)
    expect(saved().meta.a.title).toBeUndefined()
  })

  it('resets the cover a game was added with, and deletes every image with the game', async () => {
    await boot()
    const exe = await pick('C:\\x.exe', 'exe')
    const id = await call('addManual', { title: 'X', exe, args: '', cover: await pick(image('first.png')) })
    const game = async () => (await state()).games.find((g) => g.id === id)!
    expect((await game()).custom).toEqual(['cover'])
    await call('patchGame', id, { cover: await pick(image('second.png')) })
    await call('patchGame', id, { cover: '' })
    expect(await game()).toMatchObject({ cover: undefined, custom: [] })
    expect(copies()).toEqual([])
    const art = await pick(image('third.png'))
    await call('patchGame', id, { cover: art, hero: art, logo: art })
    expect(copies()).toHaveLength(3)
    await call('removeManual', id)
    expect(copies()).toEqual([])
  })

  it("never deletes the user's own image", async () => {
    const image = join(s.dir, 'old.png')
    writeFileSync(image, 'x')
    writeFileSync(file(), JSON.stringify({ meta: { a: { cover: image } } }))
    await boot()
    await call('patchGame', 'a', { cover: '' })
    expect(saved().meta.a.cover).toBe('')
    expect(existsSync(image)).toBe(true)
  })

  it('asks before adding a program whose path was typed', async () => {
    await boot()
    const game = { title: 'X', exe: 'C:\\x.exe', args: '' }
    s.answer = 1
    await expect(call('addManual', game)).rejects.toThrow(/wasn't added/)
    s.picks = [game.exe]
    await call('pick', 'exe')
    expect(await call('addManual', game)).toMatch(/^manual:/)
    expect(s.asked).toBe(1)
  })

  it('opens folders, never a file', async () => {
    s.folder = file()
    await boot()
    await expect(call('openFolder', 'a')).rejects.toThrow(/can't find the folder/)
    expect(s.opened).toEqual([])
  })

  it('refuses calls about a tool it does not know', async () => {
    await boot()
    for (const channel of ['beginLogin', 'finishLogin', 'logout', 'openHelperDownload', 'installHelper']) {
      await expect(call(channel, '..\\x', 'code')).rejects.toThrow(/doesn't know that tool/)
    }
  })
})

describe('games and jobs', () => {
  it('holds a job back while its game is open or being tidied up after', async () => {
    await boot()
    let finish = (): void => {}
    let tidy = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await call('enqueue', 'b', 'update')
    await until(() => s.prepares === 1)
    await call('launch', 'b')
    await soon()
    finish()
    await soon()
    expect(s.prepares).toBe(1)
    s.after = () => new Promise<void>((r) => { tidy = r })
    s.sessions.end('b', 0, 60_000)
    await soon()
    expect(s.prepares).toBe(1)
    tidy()
    await until(() => s.prepares === 2)
    finish()
  })

  it('still tidies up after a game when saving fails', async () => {
    await boot()
    await until(async () => !(await state()).scanning)
    let tidied = false
    s.after = async () => { tidied = true }
    await call('launch', 'a')
    rmSync(file())
    mkdirSync(join(file(), 'x'), { recursive: true })
    s.sessions.end('a', 0, 600_000)
    expect(tidied).toBe(true)
    rmSync(file(), { recursive: true })
    await until(() => saved().meta.a.playtimeMin === 10)
  })

  it('leaves a window alone that is hidden in the tray', async () => {
    await boot()
    s.windows[0].visible = false
    await call('launch', 'a')
    expect(s.windows[0].minimized).toBe(0)
    s.windows[0].visible = true
    await call('launch', 'b')
    expect(s.windows[0].minimized).toBe(1)
  })

  it('asks the stores after a sign-in, even when a scan without them was waiting first', async () => {
    let answer = (): void => {}
    let asked = 0
    Object.assign(s, { account: 'me', sync: () => { asked++; return new Promise<void>((r) => { answer = r }) } })
    await boot()
    await until(() => asked === 1)
    const waiting = [call('logout', 'legendary'), call('finishLogin', 'legendary', 'code')]
    await soon()
    answer()
    await until(() => asked === 2)
    answer()
    await Promise.all(waiting)
  })

  it('stays in the background when a game was never seen running', async () => {
    await boot()
    const before = s.windows[0].shown
    s.sessions.events.onLost('a')
    expect(s.sent).toContainEqual(['notice', 'never seen'])
    expect(s.windows[0].shown).toBe(before)
  })
})

describe('the place of the window', () => {
  it('is kept outside the settings, and not while the window is minimised or fills the screen', async () => {
    await boot()
    const win = s.windows[0]
    const place = { x: 40, y: 50, width: 1000, height: 700 }
    win.bounds = place
    win.isMinimized = () => true
    win.emit('close', { preventDefault: () => {} })
    win.isMinimized = () => false
    win.fullScreen = true
    win.emit('close', { preventDefault: () => {} })
    expect(saved().window).toBeUndefined()
    win.fullScreen = false
    win.emit('resize')
    win.emit('move')
    await until(() => saved().window)
    expect(saved().window).toEqual({ ...place, maximized: false })
    expect(JSON.stringify(await state())).not.toContain('"maximized"')
  })

  it('comes back at the next start, and a maximised one waits until it is shown', async () => {
    const window = { x: 40, y: 50, width: 1000, height: 700, maximized: true }
    writeFileSync(file(), JSON.stringify({ window }))
    await boot()
    const win = s.windows[0]
    expect(win.bounds).toEqual({ x: 40, y: 50, width: 1000, height: 700 })
    expect(win.maximized).toBe(false)
    close()
    expect(saved().window).toEqual(window) // Closed while it was still in the tray.
    win.emit('show')
    expect(win.maximized).toBe(true)
  })
})

describe('closing', () => {
  it('asks before cutting off work that cannot be stopped', async () => {
    await boot()
    let finish = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    expect(close()).toBe(true)
    s.picks = ['D:\\']
    await call('pick', 'folder')
    await call('enqueue', 'a', 'move', 'D:\\')
    await until(async () => s.prepares === 1 && (await job())?.status === 'running')
    await soon()
    expect(close()).toBe(false)
    await soon()
    expect([s.asked, s.quits]).toEqual([1, 0])
    s.answer = 1
    expect(quit()).toBe(false)
    await until(() => s.quits === 1)
    expect(close()).toBe(true)
    quit()
    // Opened again while the last job gets its ten seconds: come back once this copy has gone.
    s.app.emit('second-instance')
    finish()
    await until(() => s.quits === 2)
    expect(s.relaunches).toHaveLength(1)
    expect(quit()).toBe(true)
  })

  it('keeps the playtime of a game that is still open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await boot()
    await call('launch', 'a')
    s.sessions.seconds.a = 185
    expect((await state()).played).toEqual({ a: 185 })
    quit()
    await until(() => s.quits === 1)
    expect(saved().meta.a).toMatchObject({ playtimeMin: 3, playtimeSec: 185 })
    s.sessions.end('a', 0, 185_000) // Already counted.
    expect(saved().meta.a.playtimeSec).toBe(185)
  })

  const playing = (): string => join(s.dir, 'playing.json')

  it('counts to the second, and adds seconds to minutes from before it did', async () => {
    writeFileSync(file(), JSON.stringify({ meta: { a: { playtimeMin: 2 } } }))
    await boot()
    await call('launch', 'a')
    s.sessions.end('a', 1_000_000, 1_061_400)
    expect(saved().meta.a).toMatchObject({ playtimeMin: 3, playtimeSec: 181, lastPlayed: 1_061_400 })
    await call('launch', 'a')
    s.sessions.end('a', 0, 59_000)
    expect(saved().meta.a).toMatchObject({ playtimeMin: 4, playtimeSec: 240 })
    expect((await state()).games.find((g) => g.id === 'a')).toMatchObject({ playtimeMin: 4, playtimeSec: 240 })
  })

  it('writes down every so often how long open games have run, and no longer once they close', async () => {
    await boot()
    await call('launch', 'a')
    s.sessions.seconds.a = 29
    for (let i = 0; i < 29; i++) s.sessions.events.onTick()
    expect(existsSync(playing())).toBe(false)
    s.sessions.events.onTick()
    expect(JSON.parse(readFileSync(playing(), 'utf8'))).toEqual({
      version: 1, games: [{ gameId: 'a', start: expect.any(Number), at: expect.any(Number), seconds: 29 }]
    })
    s.sessions.end('a', 0, 40_000)
    expect(existsSync(playing())).toBe(false)
    expect(saved().meta.a.playtimeSec).toBe(40)
  })

  it('takes the keys of the overlay only while there is one, and never those of something else', async () => {
    await boot()
    await call('updateSettings', { globalShortcut: 'Ctrl+F9', overlayShortcut: 'Ctrl+Alt+F10' })
    expect(Object.keys(s.keys)).toEqual(['Ctrl+F9'])
    await call('updateSettings', { overlay: true })
    expect(Object.keys(s.keys)).toEqual(['Ctrl+F9', 'Ctrl+Alt+F10'])
    await expect(call('updateSettings', { globalShortcut: 'Ctrl+Alt+F10' })).rejects.toThrow(/already uses/)
    s.keysTaken = ['Alt+F9']
    await expect(call('updateSettings', { overlayShortcut: 'Alt+F9' })).rejects.toThrow(/already uses Alt\+F9/)
    expect(Object.keys(s.keys)).toEqual(['Ctrl+F9', 'Ctrl+Alt+F10'])
    await call('updateSettings', { overlay: false })
    expect(Object.keys(s.keys)).toEqual(['Ctrl+F9'])
    // Obsidian itself is in front here, so there is no overlay, and nothing is measured for a page that doesn't ask.
    await call('launch', 'a')
    expect(s.windows).toHaveLength(1)
    expect(await state()).toMatchObject({ opened: { a: expect.any(Number) }, measuring: { frames: 'missing', blocked: false } })
  })

  it('tells the page each second how long open games have run, unless nobody can see it', async () => {
    await boot()
    await call('launch', 'a')
    s.sessions.seconds.a = 7
    const sent = (): unknown[] => s.sent.filter(([channel]) => channel === 'played')
    s.sessions.events.onTick()
    expect(sent()).toEqual([['played', { a: 7 }]])
    s.windows[0].visible = false
    s.sessions.events.onTick()
    expect(sent()).toHaveLength(1)
  })

  it('counts at the next start what a crash left uncounted, once', async () => {
    const at = Date.now() - 60_000
    writeFileSync(file(), JSON.stringify({ meta: { a: { playtimeMin: 1, playtimeSec: 100 } } }))
    writeFileSync(playing(), JSON.stringify({ version: 1, games: [
      { gameId: 'a', start: at - 500_000, at, seconds: 400 }, { gameId: 'b', start: at, at: at + 5_000, seconds: 900 }, { gameId: '__proto__', start: at - 9_000, at, seconds: 5 }, 'x'
    ] }))
    await boot()
    expect(saved().meta).toMatchObject({ a: { playtimeMin: 8, playtimeSec: 500, lastPlayed: at }, b: { playtimeSec: 5 } })
    expect(existsSync(playing())).toBe(false)
    expect((await call('getHistory')).sessions).toMatchObject([
      { gameId: 'a', start: at - 500_000, end: at, minutes: 7, seconds: 400 }, { gameId: 'b', minutes: 1, seconds: 5 }
    ])
  })
})

describe('save backups', () => {
  let live: string
  let backups: string
  const slot = (): string => join(live, 'a.sav')
  const choose = async (path: string): Promise<void> => {
    s.picks = [path]
    await call('pick', 'folder')
  }
  /** Boots with a save folder and a backup folder chosen for game a. */
  const ready = async (): Promise<void> => {
    await boot()
    await choose(live)
    await call('patchGame', 'a', { savePath: live })
    await choose(backups)
    await call('updateSettings', { saveBackupDir: backups })
  }
  const list = (): Promise<SaveBackup[]> => call('listSaveBackups', 'a')
  beforeEach(() => {
    live = join(s.home, 'Saves of A')
    backups = join(s.home, 'Backups')
    for (const dir of [live, backups]) mkdirSync(dir)
    writeFileSync(slot(), 'one')
  })

  it('keeps the choice to back up by itself', async () => {
    await boot()
    await call('patchGame', 'a', { options: { autoBackupSaves: true, nonsense: 1 } })
    expect(saved().meta.a.options).toEqual({ autoBackupSaves: true })
  })

  it('takes a folder the user picked or Obsidian found, and forgets it when asked', async () => {
    const found = join(s.home, 'appData', 'A')
    mkdirSync(found, { recursive: true })
    await boot()
    expect(await call('saveFolderInfo', 'a')).toEqual({ path: null, detected: found, missing: false, bytes: 0, files: 0, tooBig: false })
    await call('patchGame', 'a', { savePath: found })
    expect((await call('saveFolderInfo', 'a')).path).toBe(found)
    rmSync(found, { recursive: true })
    expect(await call('saveFolderInfo', 'a')).toMatchObject({ path: found, missing: true })
    expect(saved().meta.a.savePath).toBe(found)
    await choose(live)
    expect(await call('saveFolderInfo', 'a', live)).toMatchObject({ path: live, files: 1, bytes: 3 })
    await call('patchGame', 'a', { savePath: live })
    await call('patchGame', 'a', { savePath: '' })
    expect(saved().meta.a.savePath).toBe('')
    await choose(s.home)
    await expect(call('patchGame', 'a', { savePath: s.home })).rejects.toThrow(/more than one game's saves/)
  })

  it('distinguishes a lost save folder from a file occupying its path', async () => {
    await boot()
    await choose(live)
    expect(await call('saveFolderInfo', 'a', live)).toMatchObject({ path: live, files: 1, missing: false })
    // All files in this test belong to the mock profile.
    rmSync(live, { recursive: true })
    expect(await call('saveFolderInfo', 'a', live)).toMatchObject({ path: live, missing: true })
    writeFileSync(live, 'not a save folder')
    await expect(call('saveFolderInfo', 'a', live)).rejects.toThrow(/not a folder/)
    expect(readFileSync(live, 'utf8')).toBe('not a save folder')
  })

  it('refuses a backup folder inside a save folder, or around one', async () => {
    await ready()
    mkdirSync(join(live, 'in'))
    for (const bad of [live, join(live, 'in'), s.home]) {
      await choose(bad)
      await expect(call('updateSettings', { saveBackupDir: bad }), bad).rejects.toThrow(/can't be inside a game's save folder/)
    }
    expect(saved().settings.saveBackupDir).toBe(backups)
  })

  it('says what is still to be chosen', async () => {
    await boot()
    await expect(call('backupSaves', 'a')).rejects.toThrow(/backup folder in Settings/)
    await choose(backups)
    await call('updateSettings', { saveBackupDir: backups })
    await expect(call('backupSaves', 'a')).rejects.toThrow(/keeps its saves/)
    expect(await list()).toEqual([])
  })

  it('backs up, and restores only what is on the list', async () => {
    await ready()
    expect(await call('backupSaves', 'a')).toBe('made')
    expect(await call('backupSaves', 'a')).toBe('unchanged')
    writeFileSync(slot(), 'newer')
    const [backup] = await list()
    for (const bad of ['..', join(backups, 'x'), '2020-01-01T00-00-00-000Z', undefined, { id: backup!.id }]) {
      await expect(call('restoreSaves', 'a', bad)).rejects.toThrow(/no longer there/)
    }
    await call('restoreSaves', 'a', backup!.id)
    expect(readFileSync(slot(), 'utf8')).toBe('one')
    expect((await list()).map((b) => b.beforeRestore)).toEqual([true, false])
    rmSync(slot())
    await expect(call('backupSaves', 'a')).rejects.toThrow(/nothing was backed up/)
  })

  it('follow a game to its new id, also when their drive was away just then', async () => {
    await ready()
    await call('backupSaves', 'a')
    const away = `${backups} away`
    renameSync(backups, away)
    s.moves = [['a', 'between'], ['between', 'b']]
    await call('refresh')
    await soon()
    expect(await call('listSaveBackups', 'b')).toEqual([])
    expect(saved().backupMoves).toEqual([{ dir: backups, from: 'between', to: 'b' }, { dir: backups, from: 'a', to: 'b' }])
    renameSync(away, backups)
    expect(await call('listSaveBackups', 'b')).toHaveLength(1)
    expect(await list()).toEqual([])
    expect(saved().backupMoves).toBeUndefined()
  })

  it('leaves the saves alone while the game is open or being worked on, and the game while they are', async () => {
    await ready()
    await call('backupSaves', 'a')
    const [backup] = await list()
    await call('launch', 'a')
    await expect(call('restoreSaves', 'a', backup!.id)).rejects.toThrow(/Close A first/)
    await expect(call('backupSaves', 'a')).rejects.toThrow(/Close A first/)
    let tidy = (): void => {}
    s.after = () => new Promise<void>((r) => { tidy = r })
    s.sessions.end('a', 0, 60_000)
    expect((await state()).tidying).toEqual(['a'])
    await expect(call('restoreSaves', 'a', backup!.id)).rejects.toThrow(/still working on A/)
    tidy()
    await until(async () => !(await state()).tidying.length)
    let finish = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    await expect(call('restoreSaves', 'a', backup!.id)).rejects.toThrow(/still working on A/)
    finish()
    await until(async () => (await job())?.status === 'done')
    const restoring = call('restoreSaves', 'a', backup!.id)
    await expect(call('launch', 'a')).rejects.toThrow(/still busy with A/)
    await restoring
  })
})

describe('a game added by hand', () => {
  const program = (name: string): string => join(s.home, name)
  const add = async (exe: string): Promise<string> => {
    s.picks = [exe]
    await call('pick', 'exe')
    return call('addManual', { title: 'Mine', exe, args: '-w' })
  }
  const mine = async () => (await state()).games.find((g) => g.store === 'manual')!

  it('takes another program and keeps everything else', async () => {
    await boot()
    writeFileSync(program('one.exe'), '')
    writeFileSync(program('two.exe'), '')
    const id = await add(program('one.exe'))
    await call('patchGame', id, { collections: ['x'], options: { env: 'A=1' } })
    await call('launch', id)
    s.sessions.end(id, 0, 600_000)
    for (const [bad, why] of [[program('two.exe'), /button next to it/], ['two.exe', /\.exe file/], [program('two.txt'), /\.exe file/], [5, /\.exe file/]] as const) {
      await expect(call('setManualExe', id, bad)).rejects.toThrow(why)
    }
    s.picks = [program('two.exe')]
    await call('pick', 'exe')
    await expect(call('setManualExe', 'a', program('two.exe'))).rejects.toThrow(/added yourself/)
    await call('launch', id)
    await expect(call('setManualExe', id, program('two.exe'))).rejects.toThrow(/Close Mine first/)
    s.sessions.cancel(id)
    await call('setManualExe', id, program('two.exe'))
    expect(await mine()).toMatchObject({ exe: program('two.exe'), playtimeMin: 10, collections: ['x'], options: { env: 'A=1' }, args: '-w' })
    expect(saved().manual[0].exe).toBe(program('two.exe'))
  })

  it('says when its program is gone, until it is back or another is chosen', async () => {
    await boot()
    await until(async () => !(await state()).scanning)
    writeFileSync(program('one.exe'), '')
    const id = await add(program('one.exe'))
    await call('refresh')
    expect((await mine()).missing).toBeUndefined()
    rmSync(program('one.exe'))
    await call('refresh')
    expect(await mine()).toMatchObject({ missing: true, installed: true })
    let played = 0
    s.play = async () => { played++ }
    await expect(call('launch', id)).rejects.toThrow(`Obsidian can't find ${program('one.exe')}. Connect the drive`)
    expect([played, s.sessions.state()]).toEqual([0, {}])
    writeFileSync(program('one.exe'), '')
    await call('refresh')
    expect((await mine()).missing).toBeUndefined()
    // Back after the last scan: starting it looks again.
    rmSync(program('one.exe'))
    await call('refresh')
    writeFileSync(program('one.exe'), '')
    await call('launch', id)
    expect(played).toBe(1)
    expect((await mine()).missing).toBeUndefined()
    s.sessions.cancel(id)
    rmSync(program('one.exe'))
    await call('refresh')
    writeFileSync(program('two.exe'), '')
    s.picks = [program('two.exe')]
    await call('pick', 'exe')
    await call('setManualExe', id, program('two.exe'))
    expect((await mine()).missing).toBeUndefined()
  })
})

describe('collections and changes to many games', () => {
  const of = (id: string): unknown => saved().meta[id].collections
  const pushes = (): number => s.sent.filter(([c]) => c === 'state').length
  const ready = async (): Promise<void> => {
    writeFileSync(file(), JSON.stringify({ meta: { a: { collections: ['One', 'x: y', 'Two'] }, b: { collections: ['Two'] } } }))
    await boot()
    await until(async () => !(await state()).scanning)
    s.sent.length = 0
  }

  it('renames a collection, and joins two when the name is taken', async () => {
    await ready()
    await call('renameCollection', 'x: y', '  X: Y ')
    expect(of('a')).toEqual(['One', 'X: Y', 'Two'])
    expect(pushes()).toBe(1)
    await call('renameCollection', 'Two', 'One')
    expect([of('a'), of('b')]).toEqual([['One', 'X: Y'], ['One']])
    await call('renameCollection', 'One', 'oNE')
    expect([of('a'), of('b')]).toEqual([['oNE', 'X: Y'], ['oNE']])
    for (const bad of ['', '  ', 'x'.repeat(41), 5, undefined]) await expect(call('renameCollection', 'oNE', bad)).rejects.toThrow(/1 to 40 characters/)
    for (const bad of ['nope', 5, undefined]) await expect(call('renameCollection', bad, 'New')).rejects.toThrow(/no longer there/)
    expect(of('b')).toEqual(['oNE'])
  })

  it('still renames and removes a name that is too long to be given now', async () => {
    const long = 'x'.repeat(60)
    writeFileSync(file(), JSON.stringify({ meta: { a: { collections: [long, 'Two'] }, b: { collections: [long] } } }))
    await boot()
    await call('patchGames', ['b'], { removeCollection: long })
    expect(of('b')).toEqual([])
    await call('renameCollection', long, 'Short')
    expect(of('a')).toEqual(['Short', 'Two'])
  })

  it('deletes a collection and leaves its games', async () => {
    await ready()
    await call('deleteCollection', 'Two')
    expect([of('a'), of('b')]).toEqual([['One', 'x: y'], []])
    expect(pushes()).toBe(1)
    expect((await state()).games).toHaveLength(2)
    await expect(call('deleteCollection', 'Two')).rejects.toThrow(/no longer there/)
  })

  it('renames and deletes a collection in the shelves made from it too', async () => {
    await ready()
    await call('updateSettings', { savedFilters: [shelf(1, { collection: 'Two', installed: 'yes' }), shelf(2, { collection: 'One' }), shelf(3)] })
    await call('renameCollection', 'Two', 'Three')
    expect(saved().settings.savedFilters.map((f: SavedFilter) => f.collection)).toEqual(['Three', 'One', ''])
    await call('deleteCollection', 'Three')
    expect(saved().settings.savedFilters).toEqual([shelf(2, { collection: 'One' }), shelf(3)])
    expect((await state()).settings.savedFilters).toHaveLength(2)
  })

  it('changes many games at once, or none', async () => {
    await ready()
    const before = saved()
    for (const [ids, patch, why] of [
      [['a', 'nope'], { favorite: true }, /no longer in your library/], [[], { favorite: true }, /between 1/], ['a', { favorite: true }, /between 1/],
      [Array(10_001).fill('a'), { favorite: true }, /between 1/], [['a', 5], { favorite: true }, /no longer in/],
      [['a'], { favorite: 1 }, /aren't valid/], [['a'], { title: 'x' }, /aren't valid/], [['a'], { status: 'x' }, /aren't valid/], [['a'], {}, /aren't valid/],
      [['a'], null, /aren't valid/], [['a'], { favorite: true, addCollection: ' ' }, /1 to 40/], [['a'], { removeCollection: 5 }, /aren't valid/]
    ] as [unknown, unknown, RegExp][]) await expect(call('patchGames', ids, patch)).rejects.toThrow(why)
    expect([saved(), pushes()]).toEqual([before, 0])
    await call('patchGames', ['a', 'b', 'a'], { favorite: true, status: 'finished', addCollection: ' New ', removeCollection: 'Two' })
    expect(pushes()).toBe(1)
    expect(saved().meta).toMatchObject({
      a: { favorite: true, status: 'finished', collections: ['One', 'x: y', 'New'] }, b: { favorite: true, status: 'finished', collections: ['New'] }
    })
    await call('patchGames', ['b'], { status: '', addCollection: 'New' })
    expect(saved().meta.b).toEqual({ favorite: true, collections: ['New'] })
  })

  it('takes the last change to many games back once, in one go', async () => {
    await ready()
    const before = saved().meta
    expect(await call('patchGames', ['a', 'b'], { hidden: false })).toEqual({ changed: 0, undo: null })
    const first = await call('patchGames', ['a', 'b'], { addCollection: 'New' }) as BulkResult
    expect(first.changed).toBe(2)
    const second = await call('patchGames', ['a', 'b'], { removeCollection: 'One' }) as BulkResult
    expect(second).toEqual({ changed: 1, undo: first.undo! + 1 })
    for (const bad of [first.undo, null, undefined, 'x', { undo: second.undo }]) await expect(call('undoGames', bad)).rejects.toThrow(/can't be taken back/)
    s.sent.length = 0
    expect(await call('undoGames', second.undo)).toBe(1)
    expect(pushes()).toBe(1)
    expect([of('a'), of('b')]).toEqual([['One', 'x: y', 'Two', 'New'], ['Two', 'New']])
    await expect(call('undoGames', second.undo)).rejects.toThrow(/can't be taken back/)
    await call('patchGames', ['a', 'b'], { removeCollection: 'New' })
    const last = await call('patchGames', ['a', 'b'], { hidden: true }) as BulkResult
    await call('patchGame', 'a', { hidden: false })
    expect(await call('undoGames', last.undo)).toBe(1)
    expect(saved().meta.b).toEqual({ ...before.b, favorite: undefined, hidden: false })
  })
})

it('marks what is already in the library when a folder is scanned', async () => {
  s.folder = join(s.home, 'Games', 'Store Game')
  const make = (...path: string[]): string => {
    const file = join(s.home, 'Games', ...path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '')
    return file
  }
  make('Store Game', 'store.exe')
  make('One', 'one.exe')
  const alternative = make('Two', 'other.exe')
  make('Two', 'two.exe')
  await boot()
  const root = join(s.home, 'Games')
  s.picks = [root]
  await call('pick', 'folder')
  const scan = async (): Promise<Record<string, string | undefined>> =>
    Object.fromEntries((await call('scanFolder', root) as ScanCandidate[]).map((c) => [c.title, c.alreadyIn]))
  expect(await scan()).toEqual({ One: undefined, Two: undefined, 'Store Game': 'folder' })
  const found = await call('scanFolder', root.toUpperCase().replaceAll('\\', '/')).catch((e: Error) => e.message)
  expect(found).toMatch(/button next to it/) // Only the folder as it was picked.
  await call('importGames', [{ title: 'Two', exe: alternative.toUpperCase().replaceAll('\\', '/') }])
  expect(await scan()).toEqual({ One: undefined, Two: 'exe', 'Store Game': 'folder' })
  const all = (await call('scanFolder', root) as ScanCandidate[]).map(({ title, exe }) => ({ title, exe }))
  await call('importGames', all)
  expect(Object.values(await scan())).toEqual(['exe', 'exe', 'exe'])
})

it('imports only programs inside a folder the user picked, and all of them or none', async () => {
  await boot()
  s.picks = ['C:\\Picked']
  await call('pick', 'folder')
  const good = { title: 'Good', exe: 'c:\\picked\\sub\\good.exe' }
  await expect(call('importGames', [good, null])).rejects.toThrow(/needs a name/)
  await expect(call('importGames', [good, { ...good, title: 'x'.repeat(32_768) }])).rejects.toThrow(/aren't valid/)
  for (const exe of ['C:\\Other\\bad.exe', 'C:\\Picked\\..\\Other\\bad.exe', 'C:\\Picked 2\\bad.exe', 'bad.exe', 5]) {
    await expect(call('importGames', [good, { title: 'Bad', exe }])).rejects.toThrow(/button next to it|needs an \.exe/)
  }
  expect(saved().manual).toEqual([])
  // The same program twice, however it is written.
  expect(await call('importGames', [good, { title: 'Again', exe: 'C:/PICKED/x/../sub/GOOD.exe' }])).toHaveLength(1)
  expect(saved().manual).toMatchObject([{ title: 'Good', exe: good.exe }])
  expect(await call('importGames', [good])).toEqual([])
  // The games may be right on a drive.
  s.picks = ['D:\\']
  await call('pick', 'folder')
  expect(await call('importGames', [{ title: 'Good', exe: 'D:\\Game\\good.exe' }])).toHaveLength(1)
})

describe('the data copies', () => {
  const day = 'obsidian-2020-01-01.json'
  beforeEach(() => {
    // This exercises manual restore from a previous snapshot, not missing-primary startup recovery.
    writeFileSync(file(), JSON.stringify({ settings: { theme: 'obsidian', welcomed: true } }))
    mkdirSync(join(s.dir, 'backups'))
    writeFileSync(join(s.dir, 'backups', day), JSON.stringify({ settings: { theme: 'frost' }, meta: { a: { title: 'Then' } } }))
  })

  it('go back into place and Obsidian starts again', async () => {
    await boot()
    await until(async () => !(await state()).scanning)
    expect((await call('listDataCopies')).map((c: { id: string }) => c.id)).toContain(day)
    for (const bad of ['..\\obsidian.json', 'nope', undefined]) await expect(call('restoreDataCopy', bad)).rejects.toThrow(/no longer there/)
    await call('restoreDataCopy', day)
    expect(s.quits).toBe(1)
    quit()
    await until(() => s.quits === 2)
    expect(s.relaunches).toHaveLength(1)
    expect(saved()).toMatchObject({ settings: { theme: 'frost' }, meta: { a: { title: 'Then' } } })
  })

  it('ask nothing about a job that began meanwhile, as nothing would be saved after a no', async () => {
    await boot()
    await until(async () => !(await state()).scanning)
    await call('restoreDataCopy', day)
    s.job = async () => async () => new Promise<void>(() => {})
    await call('enqueue', 'a', 'move')
    await until(async () => (await job())?.status === 'running')
    quit()
    expect(s.asked).toBe(0)
  })

  it('stay where they are while a job runs or a game is open', async () => {
    await boot()
    let finish = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    await expect(call('restoreDataCopy', day)).rejects.toThrow(/current job/)
    finish()
    await until(async () => (await job())?.status === 'done')
    await call('launch', 'a')
    await expect(call('restoreDataCopy', day)).rejects.toThrow(/Close your game/)
    expect(s.quits).toBe(0)
  })
})

describe('a library file', () => {
  const library = (): string => join(s.home, 'library.json')
  const choice = { mode: 'replace', programs: [], args: false }
  const ready = async (): Promise<void> => {
    await boot()
    await until(async () => !(await state()).scanning)
  }
  const read = (): Promise<any> => {
    s.picks = [library()]
    return call('readLibraryFile')
  }

  it('is saved where the user says, read back, and used after a restart', async () => {
    await ready()
    expect(await call('exportLibrary')).toBeNull()
    s.saveTo = file()
    await expect(call('exportLibrary')).rejects.toThrow(/outside Obsidian's own data folder/)
    s.saveTo = library()
    await call('patchGame', 'a', { title: 'Saved' })
    expect(await call('exportLibrary')).toEqual({ skippedImages: 0 })
    await call('patchGame', 'a', { title: 'Later' })
    expect(await read()).toMatchObject({ games: 1, programs: [], dropped: 0 })
    expect(saved().meta.a.title).toBe('Later')
    await call('applyLibraryFile', choice)
    expect(saved().meta.a.title).toBe('Saved')
    expect(s.quits).toBe(1)
    quit()
    await until(() => s.quits === 2)
    expect(s.relaunches).toHaveLength(1)
    expect(saved().meta.a.title).toBe('Saved')
  })

  it('is not used before one was read, or while a job runs or a game is open', async () => {
    writeFileSync(library(), JSON.stringify({ format: 'obsidian-library', version: 1, meta: { a: { title: 'Theirs' } } }))
    await ready()
    await expect(call('applyLibraryFile', choice)).rejects.toThrow(/Choose the file to import first/)
    s.picks = []
    expect(await call('readLibraryFile')).toBeNull()
    await read()
    let finish = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    await expect(call('applyLibraryFile', choice)).rejects.toThrow(/current job/)
    finish()
    await until(async () => (await job())?.status === 'done')
    await call('launch', 'a')
    await expect(call('applyLibraryFile', choice)).rejects.toThrow(/Close your game/)
    expect(s.quits).toBe(0)
    expect(saved().meta.a.title).toBeUndefined()
  })
})

describe('the console', () => {
  it('is told what Obsidian does, a few lines at a time and without names, while there is a window', async () => {
    Object.assign(s, { account: 'SomePlayer', sync: async () => { throw new Error('SomePlayer (some.player@example.com) has no licence') } })
    await boot()
    await until(async () => !(await state()).scanning)
    await call('launch', 'a')
    s.sessions.end('a', 0, 605_000)
    await call('enqueue', 'b', 'update')
    await until(async () => (await job())?.status === 'done')
    const kept: { id: number; time: number; level: string; text: string }[] = await call('getLog')
    const lines = kept.map((e) => `${e.level} ${e.text}`)
    expect(lines[0]).toMatch(/^info Obsidian 1 started on Windows /)
    expect(lines).toContain('info Looking for games on this PC and asking the stores that are signed in.')
    expect(lines.filter((l) => /^info The library scan took \d+ s\. Games: Epic 2\. Installed: 2 of 2\.$/.test(l)).length).toBeGreaterThan(0)
    expect(lines).toContain('error Epic could not be read: [account] ([e-mail]) has no licence')
    const order = ['info A is starting.', 'info A is running.', 'info A closed after 10 min 5 s.', 'info The update job for B started.', 'info The update job for B finished.']
    expect(lines.filter((l) => order.includes(l))).toEqual(order)
    expect(JSON.stringify(kept)).not.toMatch(/some.?player/i)
    expect(kept.map((e) => e.id)).toEqual(kept.map((_e, i) => i + 1))
    // The window gets the same lines, none of them twice, and not one message for each.
    // Earlier starts of index.ts are still around and send to the same list, so go by the lines that are this one's.
    const batches = async (from = 0): Promise<(typeof kept)[]> => {
      const own: typeof kept = await call('getLog')
      return s.sent.slice(from).filter(([channel]) => channel === 'log')
        .map(([, batch]) => (batch as typeof kept).filter((e) => own.includes(e))).filter((batch) => batch.length > 0)
    }
    await until(async () => (await batches()).flat().some((e) => e.text === 'The update job for B finished.'))
    const sent = (await batches()).flat()
    expect(new Set(sent.map((e) => e.id)).size).toBe(sent.length)
    expect(sent.map((e) => e.id)).toEqual(sent.map((e) => e.id).sort((a, b) => a - b))
    expect((await batches()).length).toBeLessThan(sent.length)
    // Only Obsidian's own page may ask.
    expect(() => s.handlers['getLog']!({ sender: {} })).toThrow(/Unknown caller/)
    // Without a window there is nobody to send to.
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    await wait(300) // What was still on its way has arrived.
    const before = s.sent.length
    s.windows[0].emit('closed')
    await call('refresh')
    await wait(400)
    expect((await call('getLog')).length).toBeGreaterThan(kept.length)
    expect(await batches(before)).toEqual([])
  })
})

describe('when things go wrong', () => {
  it('gives out diagnostics without saying who anyone is', async () => {
    Object.assign(s, { account: 'SomePlayer', sync: async () => { throw new Error('SomePlayer (some.player@example.com) has no licence') } })
    await boot()
    await until(async () => !(await state()).scanning)
    await call('copyDiagnostics')
    expect(s.copied).toMatch(/^Obsidian 1, Windows [\d.]+/)
    expect(s.copied).toContain('Games: Epic 2')
    expect(s.copied).toContain('Tools set up: legendary')
    expect(s.copied).toMatch(/Epic: \[account\] \(\[e-mail\]\) has no licence/)
    expect(s.copied).toMatch(/ERROR Epic could not be read/) // From the log.
    expect(s.copied).not.toMatch(/some.?player/i)
    await call('openLogs')
    await call('openDataFolder')
    expect(s.opened).toEqual([join(s.dir, 'logs'), s.dir])
  })

  it('saves a problem report where the user says, and tells no names in it', async () => {
    Object.assign(s, { account: 'SomePlayer', sync: async () => { throw new Error('SomePlayer has no licence') } })
    await boot()
    await until(async () => !(await state()).scanning)
    expect(await call('saveProblemReport')).toBe(false) // The user closed the dialog.
    s.saveTo = join(s.dir, 'obsidian.json')
    await expect(call('saveProblemReport')).rejects.toThrow(/outside Obsidian's own data folder/)
    s.saveTo = join(s.home, 'report.txt')
    expect(await call('saveProblemReport')).toBe(true)
    const text = readFileSync(s.saveTo, 'utf8')
    expect(text).toMatch(/Obsidian 1, Windows [\d.]+/)
    expect(text).toContain('[problem] scan: scanFailed\n    Epic: [account] has no licence')
    expect(text).toMatch(/ERROR Epic could not be read/)
    expect(text).toMatch(/\] gameMode: /)
    expect(text).not.toMatch(/SomePlayer/)
    expect(s.links).toEqual([])
  })

  it('loads a crashed page again, but asks when it keeps crashing', async () => {
    await boot()
    const crash = (reason = 'crashed'): void => s.windows[0].webContents.emit('render-process-gone', {}, { reason, exitCode: 1 })
    const shown = s.windows[0].shown
    expect(s.loads).toBe(1)
    crash('clean-exit')
    expect(s.loads).toBe(1)
    for (let i = 0; i < 3; i++) crash()
    expect([s.loads, s.asked]).toEqual([4, 0])
    expect(s.windows[0].shown).toBe(shown)
    crash()
    crash()
    expect([s.loads, s.asked]).toEqual([4, 1])
    expect(s.boxes[0]).toMatchObject({ message: expect.stringMatching(/keeps failing/), buttons: ['Try again', 'Quit Obsidian'] })
    await until(() => s.loads === 5) // The answer was to try again.
    crash()
    expect([s.loads, s.asked]).toEqual([6, 1])
    quit()
    crash()
    expect(s.loads).toBe(6)
  })

  it('counts only the crashes of the last five minutes', async () => {
    const { allowReload } = await import('../src/main/reload')
    const now = 10 * 60_000
    expect(allowReload([], now)).toBe(true)
    expect(allowReload([now - 3, now - 2], now)).toBe(true)
    expect(allowReload([now - 3, now - 2, now], now)).toBe(false)
    expect(allowReload([now - 6 * 60_000, now - 2, now], now)).toBe(true)
  })

  it('gives the hosts of covers no certificate from this PC', async () => {
    await boot()
    let stopped = false
    const given: unknown[][] = []
    s.windows[0].webContents.emit('select-client-certificate', { preventDefault: () => { stopped = true } }, 'https://covers.example', [{}], (...args: unknown[]) => given.push(args))
    expect([stopped, given]).toEqual([true, [[]]])
  })

  it('lets the page load itself again and go nowhere else', async () => {
    await boot()
    const go = (url: string): boolean => {
      let stopped = false
      s.windows[0].webContents.emit('will-navigate', { url, preventDefault: () => { stopped = true } })
      return !stopped
    }
    expect(go('obsidian-app://ui/index.html')).toBe(true)
    expect(go('https://example.com/')).toBe(false)
    expect(go('obsidian-app://ui/other.html')).toBe(false)
  })

  it('asks in the chosen language, at once after a change', async () => {
    await boot()
    await call('updateSettings', { language: 'de' })
    s.answer = 1
    await expect(call('addManual', { title: 'X', exe: 'C:\\x.exe', args: '' })).rejects.toThrow(/wasn't added/)
    expect(s.boxes[0]).toMatchObject({ message: 'Dieses Programm zu deiner Bibliothek hinzufügen?', buttons: ['Hinzufügen', 'Abbrechen'] })
  })
})

describe('closing a game', () => {
  it('only takes an open game and a clear answer', async () => {
    await boot()
    const asked: unknown[] = []
    s.stop = async (...args) => { asked.push(args); return false }
    for (const id of ['a', 'nope', 5, undefined, 'constructor']) await expect(call('stopGame', id, false)).rejects.toThrow(/no longer open/)
    await call('launch', 'a')
    for (const force of [undefined, 'yes', 1]) await expect(call('stopGame', 'a', force)).rejects.toThrow(/how to stop/)
    expect(asked).toEqual([])
    expect(await call('stopGame', 'a', false)).toBe(false)
    await expect(call('stopGame', 'a', true)).rejects.toThrow(/couldn't end A/)
    expect(asked).toEqual([['a', false], ['a', true]])
  })

  it('calls off one that is still being got ready, without an error', async () => {
    await boot()
    let ready = (): void => {}
    s.play = () => new Promise<void>((_, reject) => { ready = () => reject(new Error('called off')) })
    const launching = call('launch', 'a')
    await until(() => s.sessions.open.a)
    s.stop = async (id) => { s.sessions.cancel(id); return true }
    expect(await call('stopGame', 'a', false)).toBe(true)
    await expect(call('launch', 'a')).rejects.toThrow(/still busy/)
    ready()
    await launching
    expect(s.sessions.open).toEqual({})
    s.play = async () => {}
    await call('launch', 'a')
    expect(s.sessions.open).toEqual({ a: 'running' })
  })
})

describe('Discord', () => {
  const APP = '123456789012345678'
  const told = (): any => s.presence.at(-1)
  const on = { ...settings, discordPresence: true, discordAppId: APP }
  // Longer names than the usual ones, which Discord would want filled up.
  beforeEach(() => { s.store = { a: { title: 'Alpha' }, b: { title: 'Beta' } } })

  it('is told nothing unless that is switched on and there is an application', async () => {
    await boot()
    await call('launch', 'a')
    expect(s.presence.length).toBeGreaterThan(0)
    expect(s.presence.every(([appId, activity]) => appId === '' && activity === null)).toBe(true)
    await call('updateSettings', { discordPresence: true })
    expect(told()).toEqual(['', null])
    await expect(call('updateSettings', { discordAppId: 'obsidian' })).rejects.toThrow(/setting/)
    await call('updateSettings', { discordAppId: APP })
    expect(told()).toEqual([APP, expect.objectContaining({ details: 'Alpha' })])
    expect(saved().settings).toMatchObject({ discordPresence: true, discordAppId: APP, discordShowPlaytime: false })
    await call('updateSettings', { discordPresence: false })
    expect(told()).toEqual(['', null])
  })

  it('hears of the game that was started last, once it runs, and never of a hidden one', async () => {
    writeFileSync(file(), JSON.stringify({ settings: on }))
    await boot()
    expect(told()).toEqual([APP, null])
    let go = (): void => {}
    s.play = () => new Promise<void>((done) => { go = done })
    const launching = call('launch', 'a')
    await until(() => s.sessions.open.a === 'starting')
    expect(told()).toEqual([APP, null])
    const before = Date.now()
    go()
    await launching
    expect(told()).toEqual([APP, {
      type: 0, details: 'Alpha', state: 'on Epic', timestamps: { start: expect.any(Number) },
      assets: { large_image: 'obsidian', large_text: 'Alpha' }, instance: false
    }])
    const { start } = told()[1].timestamps
    expect(start).toBeGreaterThanOrEqual(before)
    expect(start).toBeLessThanOrEqual(Date.now())
    s.play = async () => {}
    await call('launch', 'b')
    expect(told()[1].details).toBe('Beta')
    // The tracker says when each opened. The one that did so last is shown with its own clock, wherever it is in the list.
    const began = { ...s.sessions.since }
    expect(began.a).toBe(start)
    Object.assign(s.sessions.since, { a: 2_000_000, b: 1_000_000 })
    await call('patchGame', 'b', { favorite: true })
    expect(told()[1]).toMatchObject({ details: 'Alpha', timestamps: { start: 2_000_000 } })
    Object.assign(s.sessions.since, began)
    await call('patchGame', 'b', { favorite: false })
    expect(told()[1]).toMatchObject({ details: 'Beta', timestamps: { start: began.b } })
    await call('patchGame', 'b', { hidden: true })
    expect(told()[1]).toMatchObject({ details: 'Alpha', timestamps: { start } }) // The clock doesn't start again.
    await call('patchGame', 'a', { hidden: true })
    expect(told()).toEqual([APP, null])
    await call('patchGame', 'b', { hidden: false })
    expect(told()[1].details).toBe('Beta')
    s.sessions.end('b', 1, 2)
    expect(told()).toEqual([APP, null])
    s.sessions.end('a', 1, 2)
    expect(told()).toEqual([APP, null])
    expect(JSON.stringify(s.presence)).not.toContain('hidden')
  })

  it('gets a cover only as an address on the internet, and the playtime only when asked for', async () => {
    writeFileSync(file(), JSON.stringify({ settings: on, meta: { a: { playtimeMin: 750 }, b: { playtimeMin: 90 } } }))
    s.store = { a: { title: 'Alpha', cover: 'https://example.com/a.jpg' }, b: { title: 'Beta', cover: 'C:\\art\\b.png' } }
    await boot()
    await call('launch', 'a')
    expect(told()[1]).toMatchObject({ state: 'on Epic', assets: { large_image: 'https://example.com/a.jpg', small_image: 'obsidian' } })
    await call('updateSettings', { discordShowPlaytime: true })
    expect(told()[1].state).toBe('on Epic · 12.5 h played')
    // The time it has been open counts too, but Discord only hears of it when there is something else to say.
    s.sessions.seconds.a = 1_800
    const before = s.presence.length
    s.sessions.events.onTick()
    expect(s.presence).toHaveLength(before)
    await call('patchGame', 'a', { favorite: true })
    expect(told()[1].state).toBe('on Epic · 13.0 h played')
    await call('launch', 'b')
    expect(told()[1]).toMatchObject({ details: 'Beta', state: 'on Epic · 1.5 h played', assets: { large_image: 'obsidian', large_text: 'Beta' } })
    expect((await state()).games.find((g) => g.id === 'b')?.cover).toMatch(/^obsidian-art:/)
    expect(JSON.stringify(s.presence)).not.toMatch(/obsidian-art|png|C:/)
  })

  it('is let go of when Obsidian closes, and hears nothing after that', async () => {
    writeFileSync(file(), JSON.stringify({ settings: on }))
    await boot()
    await call('launch', 'a')
    expect(quit()).toBe(false)
    await until(() => s.quits > 0)
    expect(s.presence.filter((told) => told === 'closed')).toHaveLength(1)
    expect(s.presence.indexOf('closed')).toBeGreaterThan(0)
  })
})

describe('the check-up', () => {
  it('counts problems for the badge, and lets one be put aside', async () => {
    s.job = async () => async () => { throw new Error('The drive is full.') }
    await boot()
    await until(async () => !(await state()).scanning)
    const before = (await state()).checkupProblems ?? 0
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'failed')
    await until(async () => (await state()).checkupProblems === before + 1)
    const found = ((await call('getCheckup', 'obsidian')) as CheckResult[]).find((c) => c.id === 'jobs')!
    expect(found).toMatchObject({ state: 'problem', items: ['A: The drive is full.'], dismissed: false })
    await call('dismissCheck', found.key, true)
    expect((await state()).checkupProblems).toBe(before)
    await call('dismissCheck', found.key, false)
    await call('dismissTask', (await job())!.id)
    await until(async () => (await state()).checkupProblems === before)
  })

  it('opens the pages of Windows it knows, and nothing else', async () => {
    await boot()
    await call('openWindowsPage', 'power')
    expect(s.links).toEqual(['ms-settings:powersleep'])
    for (const bad of ['ms-settings:about', 'toString', '', 5, undefined]) await expect(call('openWindowsPage', bad)).rejects.toThrow(/doesn't know/)
    await expect(call('getCheckup', 'registry')).rejects.toThrow(/what to check/)
    await expect(call('dismissCheck', 'made.up', true)).rejects.toThrow(/changed since/)
    expect(s.links).toHaveLength(1)
  })
})

describe('the trophies', () => {
  it('come from the lists kept on this PC, without those of hidden games', async () => {
    const { AchievementCache } = await import('../src/main/achievements/cache')
    const cache = new AchievementCache(s.dir)
    for (const gameId of ['a', 'b', 'gone']) {
      cache.write({ gameId, total: 1, unlocked: 1, achievements: [{ id: 'x', name: 'X', unlocked: true, unlockedAt: 5 }] })
    }
    await boot()
    await call('patchGame', 'b', { hidden: true })
    const { games, recent } = (await call('getTrophies')) as TrophyOverview
    expect(games.map((g) => g.gameId).sort()).toEqual(['a', 'gone'])
    expect(recent).toHaveLength(2)
  })
})

describe('the play history', () => {
  it('has a finished game and one still open on closing once each', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await boot()
    await call('launch', 'a')
    s.sessions.end('a', 60_000, 660_000)
    await call('launch', 'b')
    // Open for three minutes, as the tracker has it.
    const opened = Date.now() - 180_000
    Object.assign(s.sessions, { seconds: { b: 180 }, since: { b: opened } })
    quit()
    await until(() => s.quits === 1)
    s.sessions.end('b', 0, 180_000)
    const { sessions, days } = JSON.parse(readFileSync(join(s.dir, 'history.json'), 'utf8'))
    // The first was in 1970, so only its minutes are kept.
    expect(days).toEqual([{ gameId: 'a', day: expect.any(String), minutes: 10 }])
    expect(sessions).toEqual([{ gameId: 'b', start: opened, end: expect.any(Number), minutes: 3, seconds: 180 }])
    // It ends when Obsidian closed, which was a moment after the test worked out the start.
    expect(sessions[0].end - opened).toBeGreaterThanOrEqual(180_000)
    expect(sessions[0].end - opened).toBeLessThan(240_000)
  })

  it('goes with a removed game, and clearing it keeps the playtime', async () => {
    await boot()
    s.picks = ['C:\\x.exe']
    await call('pick', 'exe')
    const id = await call('addManual', { title: 'X', exe: 'C:\\x.exe', args: '' })
    const now = Date.now()
    for (const game of [id, 'a']) s.sessions.end(game, now - 600_000, now)
    expect((await call('getHistory')).sessions).toHaveLength(2)
    expect((await call('getHistory', 'a')).sessions).toHaveLength(1)
    await expect(call('getHistory', 5)).rejects.toThrow(/Choose a game/)
    await call('removeManual', id)
    expect((await call('getHistory')).sessions).toMatchObject([{ gameId: 'a', minutes: 10 }])
    await call('clearHistory')
    expect((await call('getHistory')).sessions).toEqual([])
    expect(saved().meta.a.playtimeMin).toBe(10)
  })
})

describe('a game asked for from outside', () => {
  const again = (...args: string[]): void => s.app.emit('second-instance', {}, ['Obsidian.exe', ...args])

  it('starts once, without the window coming forward', async () => {
    await boot()
    await state()
    let plays = 0
    s.play = async () => { plays++ }
    const { shown } = s.windows[0]
    again('--play=a')
    again('--play=a')
    await until(() => s.sessions.open.a === 'running')
    await soon()
    again('--play=a')
    await soon()
    expect([plays, s.windows[0].shown]).toEqual([1, shown])
    again()
    expect(s.windows[0].shown).toBe(shown + 1)
  })

  it('shows the window and says why when it cannot', async () => {
    s.store = { b: { setupPending: true } }
    await boot()
    await state()
    const { shown } = s.windows[0]
    again('--play=nope')
    await until(() => s.sent.some(([c, p]) => c === 'notice' && /no longer in your library/.test(p)))
    expect(s.windows[0].shown).toBe(shown + 1)
    expect(s.sent.filter(([c]) => c === 'open-game')).toEqual([])
    again('--play=b')
    await until(() => s.sent.some(([c, p]) => c === 'open-game' && p === 'b'))
    expect(s.sent.some(([c, p]) => c === 'notice' && /hasn't been set up/.test(p))).toBe(true)
  })

  it('waits for the first scan when it is how Obsidian was started', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['Obsidian.exe', '--play=a'])
    await boot()
    await until(() => s.sessions.open.a === 'running')
    s.windows[0].visible = false
    const { shown, minimized } = s.windows[0]
    s.windows[0].emit('ready-to-show')
    expect([s.windows[0].shown, s.windows[0].minimized]).toEqual([shown, minimized + 1])
  })

  it('keeps a window that was maximised or starts in full screen in the taskbar until it is opened', async () => {
    writeFileSync(file(), JSON.stringify({ settings: { startFullScreen: true }, window: { x: 40, y: 50, width: 1000, height: 700, maximized: true } }))
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['Obsidian.exe', '--play=a'])
    await boot()
    await until(() => s.sessions.open.a === 'running')
    const win = s.windows[0]
    win.visible = false
    win.emit('ready-to-show')
    win.isMinimized = () => true
    win.emit('show') // Windows counts a minimised window as shown.
    expect([win.maximized, win.fullScreen]).toEqual([false, false])
    win.isMinimized = () => false
    win.emit('restore')
    await until(() => win.fullScreen)
    expect(win.maximized).toBe(true)
  })

  // Each case has its own app, listeners, data folder and shutdown callbacks. Rebooting the
  // fake Electron app mid-test would let work from its first lifetime race the second.
  it.each([
    { label: 'does not replay the command that started the old instance', incoming: [] as string[], expected: ['--other'] },
    { label: 'forwards a fresh game request received while the old instance is closing', incoming: ['--play=b'], expected: ['--other', '--play=b'] }
  ])('$label', async ({ incoming, expected }) => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['Obsidian.exe', '--play=a', '--other'])
    await boot()
    quit()
    again(...incoming)
    await until(() => s.quits === 1)
    expect(s.relaunches).toEqual([{ args: expected }])
  })
})

describe('the queue and open games', () => {
  /** Jobs that run until they are stopped. */
  const endless = (): void => {
    s.job = async () => (job: { signal: AbortSignal }) =>
      new Promise<void>((_, reject) => job.signal.addEventListener('abort', () => reject(new Error('stopped'))))
  }

  it('moves jobs only to places there are', async () => {
    await boot()
    endless()
    await call('enqueue', 'a', 'update')
    const { id } = (await job())!
    for (const to of ['last', undefined, 0, 'constructor']) await expect(call('moveTask', id, to)).rejects.toThrow(/Choose where/)
    await call('moveTask', id, 'up')
    await until(async () => (await job())?.status === 'running')
    await call('pauseAllTasks')
    expect((await job())?.status).toBe('paused')
  })

  it('stops downloads while a game is open, when that is wanted', async () => {
    await boot()
    endless()
    const status = async () => (await job())?.status
    await call('enqueue', 'a', 'update')
    await until(async () => (await status()) === 'running')
    await call('launch', 'b')
    await soon()
    expect(await status()).toBe('running')
    await call('updateSettings', { pauseWhilePlaying: true })
    expect(await job()).toMatchObject({ status: 'queued', waitingFor: 'game' })
    await call('updateSettings', { pauseWhilePlaying: false })
    await until(async () => (await status()) === 'running')
    await call('updateSettings', { pauseWhilePlaying: true })
    await soon()
    expect(await status()).toBe('queued')
    s.sessions.end('b', 0, 60_000)
    await until(async () => (await status()) === 'running')
    await call('pauseAllTasks')
  })

  it('waits for a held-back download to be gone before saves sync, and holds it until they have after', async () => {
    await boot()
    let stopped = (): void => {}
    s.job = async () => (control: any) => new Promise<void>((_, reject) => { control.signal.addEventListener('abort', () => { stopped = () => reject(new Error('stopped')) }) })
    await call('updateSettings', { pauseWhilePlaying: true })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    let played = 0
    s.play = async () => { played++ }
    const starting = call('launch', 'b')
    await soon()
    expect(played).toBe(0)
    stopped()
    await starting
    expect(played).toBe(1)
    let synced = (): void => {}
    s.after = () => new Promise<void>((r) => { synced = r })
    s.sessions.end('b', 0, 60_000)
    await soon()
    expect(await job()).toMatchObject({ status: 'queued', waitingFor: 'game' })
    synced()
    await until(async () => (await job())?.status === 'running')
    await call('pauseAllTasks')
    stopped()
  })

  it('starts a job that waited for a start that was called off', async () => {
    await boot()
    const { whileBusy } = await import('../src/main/play')
    let ready = (): void => {}
    s.play = () => whileBusy('a', () => new Promise<void>((r) => { ready = r }))
    const starting = call('launch', 'a')
    await soon()
    s.stop = async (id) => { s.sessions.cancel(id); return true }
    await call('stopGame', 'a', false)
    await call('enqueue', 'a', 'update')
    await soon()
    expect((await job())?.status).toBe('queued')
    ready()
    await starting
    await until(async () => (await job())?.status === 'done')
  })
})

describe('updates of games', () => {
  const HALF_HOUR = 30 * 60_000
  const both = { helper: 'legendary', updateAvailable: true }
  const list = async (): Promise<[string, string][]> => ((await call('getTasks')) as Task[]).map((t) => [t.gameId, t.status])
  const ready = async (): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await boot()
    await until(async () => !(await state()).scanning)
    await soon()
  }

  it('queues what fits and names the rest', async () => {
    s.store = both
    await ready()
    await call('launch', 'a')
    s.refuses = ['b']
    expect(await call('updateAll')).toEqual({ queued: 0, skipped: ['A', 'B'] })
    s.refuses = []
    expect(await call('updateAll')).toEqual({ queued: 1, skipped: ['A'] })
    await until(async () => String(await list()) === 'b,done')
    s.store = { ...both, helper: undefined }
    await call('refresh')
    expect(await call('updateAll')).toEqual({ queued: 0, skipped: [] })
  })

  it('does nothing by itself unless asked, and does not try a failed one again', async () => {
    s.store = both
    await ready()
    expect(await list()).toEqual([])
    await call('launch', 'a')
    await call('updateSettings', { autoUpdate: true })
    await call('refresh')
    await soon()
    expect(await list()).toEqual([]) // A game is open.
    s.sessions.cancel('a')
    s.job = async () => { throw new Error('no space') }
    await call('refresh')
    await until(async () => String(await list()) === 'a,failed,b,failed')
    s.job = async () => async () => {}
    await until(async () => !(await state()).scanning)
    await call('refresh')
    await soon()
    expect(await list()).toEqual([['a', 'failed'], ['b', 'failed']])
    expect(await call('updateAll')).toEqual({ queued: 2, skipped: [] }) // Asked for, so it is tried again.
    await until(async () => String(await list()) === 'a,done,b,done')
  })

  it('waits until it is known which games are open, and goes on with updates that closing cut off', async () => {
    s.store = both
    s.listed = false
    const job = (gameId: string, status: string) => ({ id: gameId, gameId, title: gameId, kind: 'update', status })
    writeFileSync(join(s.dir, 'queue.json'), JSON.stringify([job('a', 'queued'), job('b', 'paused')]))
    writeFileSync(file(), JSON.stringify({ settings: { autoUpdate: true } }))
    await ready()
    await call('refresh')
    await soon()
    expect(await list()).toEqual([['a', 'paused'], ['b', 'paused']])
    s.listed = true
    vi.advanceTimersByTime(30_000)
    await until(async () => String(await list()) === 'a,done,b,paused') // The user paused b.
  })

  it('looks every six hours, but not during a game or a job', async () => {
    await ready()
    let finish = (): void => {}
    let before = s.scans
    const after = async (halfHours: number): Promise<number> => {
      vi.advanceTimersByTime(halfHours * HALF_HOUR)
      await until(async () => !(await state()).scanning)
      const more = s.scans - before
      before = s.scans
      return more
    }
    expect(await after(11)).toBe(0)
    expect(await after(1)).toBe(1)
    await call('launch', 'a')
    expect(await after(12)).toBe(0)
    s.sessions.cancel('a')
    expect(await after(1)).toBe(1)
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    expect(await after(12)).toBe(0)
    finish()
  })

  it('tells once about each game that has a new update', async () => {
    s.focused = false
    s.store = { a: { updateAvailable: true } }
    await ready()
    expect(s.notes).toEqual([]) // Known from the start.
    s.store = both
    for (let i = 0; i < 2; i++) await call('refresh')
    expect(s.notes).toEqual([{ title: '1 game has an update', body: 'B' }])
    s.store = {}
    await call('refresh')
    s.store = both
    await call('updateSettings', { notifications: false })
    await call('refresh')
    expect(s.notes).toHaveLength(1)
    s.store = {}
    await call('refresh')
    s.store = both
    await call('updateSettings', { notifications: true })
    await call('refresh')
    expect(s.notes.at(-1)).toEqual({ title: '2 games have an update', body: 'A, B' })
  })
})

describe('mods', () => {
  let folder: string
  let archive: string
  const inGame = (path: string): string | null => (existsSync(join(folder, path)) ? readFileSync(join(folder, path), 'utf8') : null)
  /** Boots with game a in a folder of its own, and a mod's file picked for it. */
  const ready = async (): Promise<ModPreview> => {
    s.store = { a: { installPath: folder }, b: { installed: false, installPath: undefined } }
    await boot()
    s.picks = [archive]
    return call('pickMod', 'a')
  }
  const choice = { name: 'Cool', folder: '', strip: '' }
  beforeEach(() => {
    folder = join(s.home, 'Games', 'A')
    mkdirSync(join(folder, 'Data'), { recursive: true })
    writeFileSync(join(folder, 'Data', 'textures.pak'), 'original')
    archive = join(s.home, 'Cool Mod.zip')
    writeFileSync(archive, makeZip([{ name: 'Data/textures.pak', data: 'better' }, { name: 'Data/cool.dll', data: 'code' }]))
  })

  it('installs a mod from a file the user picked, turns it off and on, and removes it', async () => {
    const preview = await ready()
    expect(preview).toMatchObject({ file: archive, name: 'Cool Mod', files: 2 })
    expect(preview.targets[0]).toMatchObject({ folder: '', why: 'layout', replaces: 1 })
    expect(await call('installMod', 'a', archive, choice)).toEqual({ backedUp: 1, changed: [], kept: null })
    expect(inGame('Data/textures.pak')).toBe('better')
    const { mods } = (await call('listMods', 'a')) as ModList
    expect(mods).toMatchObject([{ name: 'Cool', enabled: true, files: 2 }])
    expect(readdirSync(join(s.dir, 'mods'))).toHaveLength(1) // Kept in Obsidian's own folder, not in the game's.
    await call('enableMod', 'a', mods[0]!.id, false)
    expect(inGame('Data/textures.pak')).toBe('original')
    expect(inGame('Data/cool.dll')).toBeNull()
    await call('enableMod', 'a', mods[0]!.id, true)
    expect(inGame('Data/cool.dll')).toBe('code')
    await call('removeMod', 'a', mods[0]!.id)
    expect(readdirSync(join(folder, 'Data'))).toEqual(['textures.pak'])
    expect(inGame('Data/textures.pak')).toBe('original')
    expect(((await call('listMods', 'a')) as ModList).mods).toEqual([])
  })

  it('lists the mods of every game, and takes a file before it knows the game', async () => {
    s.store = { a: { installPath: folder }, b: { installed: false, installPath: undefined } }
    await boot()
    expect(await call('allMods')).toEqual([])
    await expect(call('previewMod', 'a', archive)).rejects.toThrow(/Add mod from file/) // The page can't name one itself.
    for (const bad of ['', 'Cool Mod.zip', join(s.home, 'nothing.zip'), s.home, 5]) await expect(call('dropModFile', bad)).rejects.toThrow(/Drop a \.zip/)
    const text = join(s.home, 'notes.txt')
    writeFileSync(text, 'x')
    await expect(call('dropModFile', text)).rejects.toThrow(/\.zip files/)
    expect(await call('dropModFile', archive)).toBe(archive)
    expect(await call('previewMod', 'a', archive)).toMatchObject({ file: archive, name: 'Cool Mod' })
    await expect(call('previewMod', 'b', archive)).rejects.toThrow(/isn't installed/)
    await call('installMod', 'a', archive, choice)
    expect(await call('allMods')).toMatchObject([{ gameId: 'a', mods: [{ name: 'Cool', enabled: true }] }])
    s.picks = []
    expect(await call('pickModFile')).toBeNull()
    s.picks = [archive]
    expect(await call('pickModFile')).toBe(archive)
    // A list that can't be read is said so, and doesn't hide the other games.
    const [kept] = readdirSync(join(s.dir, 'mods'))
    writeFileSync(join(s.dir, 'mods', kept!, 'mods.json'), 'damaged')
    expect(await call('allMods')).toMatchObject([{ gameId: 'a', mods: [], problem: expect.stringMatching(/can't read/) }])
  })

  it('only takes a file the user picked, and details that make sense', async () => {
    await ready()
    const other = join(s.home, 'other.zip')
    writeFileSync(other, readFileSync(archive))
    await expect(call('installMod', 'a', other, choice)).rejects.toThrow(/Add mod from file/)
    await expect(call('installMod', 'a', archive, { ...choice, folder: '..' })).rejects.toThrow(/folder inside the game/)
    await expect(call('installMod', 'a', archive, { ...choice, folder: 'C:\\Windows' })).rejects.toThrow(/folder inside the game/)
    await expect(call('installMod', 'a', archive, { ...choice, strip: '../x' })).rejects.toThrow(/folder inside the game/)
    await expect(call('installMod', 'a', archive, { ...choice, name: 5 })).rejects.toThrow(/aren't valid/)
    await expect(call('installMod', 'a', archive, null)).rejects.toThrow(/aren't valid/)
    await expect(call('enableMod', 'a', 'nothing', true)).rejects.toThrow(/no longer in the list/)
    await expect(call('enableMod', 'a', 'nothing', 'yes')).rejects.toThrow(/on or off/)
    await expect(call('installMod', 'nothing', archive, choice)).rejects.toThrow()
    expect(inGame('Data/textures.pak')).toBe('original')
    s.picks = [join(s.home, 'mod.7z')]
    await expect(call('pickMod', 'a')).rejects.toThrow(/\.zip files/)
    s.picks = []
    expect(await call('pickMod', 'a')).toBeNull()
  })

  it('takes another folder only when the user picked it and it is inside the game', async () => {
    await ready()
    const inside = join(folder, 'Plugins', 'Mine')
    mkdirSync(inside, { recursive: true })
    await expect(call('modTarget', 'a', archive, inside)).rejects.toThrow(/button next to it/)
    s.picks = [inside]
    await call('pick', 'folder')
    expect(await call('modTarget', 'a', archive, inside)).toMatchObject({ folder: 'Plugins/Mine', why: 'chosen', sample: 'Plugins/Mine/Data/textures.pak' })
    s.picks = [folder]
    await call('pick', 'folder')
    expect(await call('modTarget', 'a', archive, folder)).toMatchObject({ folder: '', replaces: 1 })
    s.picks = [s.home]
    await call('pick', 'folder')
    await expect(call('modTarget', 'a', archive, s.home)).rejects.toThrow(/Choose a folder inside/)
  })

  it('has nothing for a game that is not installed, or whose folder holds more than the game', async () => {
    await ready()
    await expect(call('listMods', 'b')).rejects.toThrow(/isn't installed/)
    await expect(call('pickMod', 'b')).rejects.toThrow(/isn't installed/)
    for (const shared of [s.home, join(s.home, 'Games'), s.dir]) {
      s.store = { a: { installPath: shared } }
      await call('refresh')
      await expect(call('listMods', 'a'), shared).rejects.toThrow(/holds more than this game/)
      await expect(call('installMod', 'a', archive, choice), shared).rejects.toThrow(/holds more than this game/)
    }
    expect(readdirSync(s.home).sort()).toEqual(['Cool Mod.zip', 'Games'])
  })

  it('leaves the files of a game alone while it is open or being worked on, and the game while they change', async () => {
    await ready()
    await call('installMod', 'a', archive, choice)
    const id = ((await call('listMods', 'a')) as ModList).mods[0]!.id
    await call('launch', 'a')
    await expect(call('installMod', 'a', archive, choice)).rejects.toThrow(/Close A first/)
    await expect(call('enableMod', 'a', id, false)).rejects.toThrow(/Close A first/)
    await expect(call('removeMod', 'a', id)).rejects.toThrow(/Close A first/)
    let tidy = (): void => {}
    s.after = () => new Promise<void>((r) => { tidy = r })
    s.sessions.end('a', 0, 60_000)
    expect((await state()).tidying).toEqual(['a'])
    await expect(call('enableMod', 'a', id, false)).rejects.toThrow(/still working on A/)
    tidy()
    await until(async () => !(await state()).tidying.length)
    let finish = (): void => {}
    s.job = async () => () => new Promise<void>((r) => { finish = r })
    await call('enqueue', 'a', 'update')
    await until(async () => (await job())?.status === 'running')
    await expect(call('removeMod', 'a', id)).rejects.toThrow(/still working on A/)
    expect(inGame('Data/textures.pak')).toBe('better')
    finish()
    await until(async () => (await job())?.status === 'done')
    const turningOff = call('enableMod', 'a', id, false)
    await expect(call('launch', 'a')).rejects.toThrow(/still busy with A/)
    await turningOff
    expect(inGame('Data/textures.pak')).toBe('original')
    await call('launch', 'a') // And free again afterwards.
  })
})

describe('mods from Thunderstore', () => {
  const LIST = 'https://thunderstore.io/c/lethal-company/api/v1/package/'
  let folder: string
  let web: FakeWeb
  const inGame = (path: string): string | null => (existsSync(join(folder, path)) ? readFileSync(join(folder, path), 'utf8') : null)
  /** A package as Thunderstore lists it, and the file it sends for it. */
  const offer = (owner: string, name: string, number: string, needs: string[], files: Record<string, string>, said = name): object => {
    const zip = makeZip([
      { name: 'manifest.json', data: JSON.stringify({ name: said, version_number: number, dependencies: needs }) }, { name: 'icon.png', data: 'png' },
      ...Object.entries(files).map(([path, data]) => ({ name: path, data }))
    ])
    const entry = version(owner, name, number, needs, { file_size: zip.length }) as { download_url: string }
    web.pages.set(entry.download_url, redirect(`https://gcdn.thunderstore.io/live/repository/packages/${owner}-${name}-${number}.zip`))
    web.pages.set(`https://gcdn.thunderstore.io/live/repository/packages/${owner}-${name}-${number}.zip`, { body: zip })
    return listed(owner, name, [entry])
  }
  const offers = (...packages: object[]): void => void web.pages.set(LIST, json(packages))
  const downloads = (): number => web.asked.filter((a) => a.url.includes('/package/download/')).length
  const mods = async (): Promise<ModList['mods']> => ((await call('listMods', 'a')) as ModList).mods
  const ready = async (): Promise<void> => {
    s.store = { a: { store: 'steam', appId: '1966720', title: 'Lethal Company', installPath: folder } }
    await boot()
  }
  let pack: object
  let lib: object
  beforeEach(() => {
    folder = join(s.home, 'Games', 'Lethal Company')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'Lethal Company.exe'), 'the game')
    web = fakeWeb({ [SCHEMA_URL]: json(schema) })
    pack = offer('BepInEx', 'BepInExPack', '5.4.2100', [], { 'BepInExPack/winhttp.dll': 'loader', 'BepInExPack/BepInEx/core/BepInEx.dll': 'core' })
    lib = offer('Evaisa', 'Lib', '1.1.0', ['BepInEx-BepInExPack-5.4.2100'], { 'Lib.dll': 'lib' })
    offers(pack, lib, offer('Owner', 'Cool_Mod', '2.0.0', ['BepInEx-BepInExPack-5.4.2100', 'Evaisa-Lib-1.0.0'], { 'plugins/Cool.dll': 'cool 2.0', 'config/cool.cfg': 'a=1' }))
    vi.stubGlobal('fetch', web.fetch)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('finds the community of a game, and installs a package with its mod loader and what else it needs', async () => {
    await ready()
    expect(await call('thunderstoreGame', 'a')).toEqual({ community: 'lethal-company', name: 'Lethal Company' })
    expect(await call('thunderstoreGame', 'b')).toBeNull()
    const page = (await call('thunderstoreSearch', 'a', '', 0)) as ModPage
    expect(page.packages.map((p) => [p.id, p.name, p.version, p.installed])).toEqual([['Evaisa-Lib', 'Lib', '1.1.0', undefined], ['Owner-Cool_Mod', 'Cool Mod', '2.0.0', undefined]])
    expect(((await call('thunderstorePlan', 'a', 'Owner-Cool_Mod')) as ModPlan).steps.map((p) => [p.name, p.version, p.action])).toEqual([
      ['BepInExPack', '5.4.2100', 'install'], ['Lib', '1.1.0', 'install'], ['Cool Mod', '2.0.0', 'install']
    ])
    expect(readdirSync(folder)).toEqual(['Lethal Company.exe']) // Looking changes nothing.
    expect(await call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')).toEqual({ backedUp: 0, changed: [], kept: null, installed: ['BepInExPack', 'Lib', 'Cool Mod'] })
    expect(inGame('winhttp.dll')).toBe('loader')
    expect(inGame('BepInEx/core/BepInEx.dll')).toBe('core')
    expect(inGame('BepInEx/plugins/Evaisa-Lib/Lib.dll')).toBe('lib')
    expect(inGame('BepInEx/plugins/Owner-Cool_Mod/Cool.dll')).toBe('cool 2.0')
    expect(inGame('BepInEx/config/cool.cfg')).toBe('a=1')
    expect(inGame('manifest.json')).toBeNull()
    expect((await mods()).map((m) => [m.name, m.version, m.source, m.ref])).toEqual([
      ['BepInExPack', '5.4.2100', 'thunderstore', 'BepInEx-BepInExPack'], ['Lib', '1.1.0', 'thunderstore', 'Evaisa-Lib'], ['Cool Mod', '2.0.0', 'thunderstore', 'Owner-Cool_Mod']
    ])
    expect(readdirSync(join(s.dir, 'mods', 'thunderstore', 'downloads'))).toEqual([]) // Obsidian's own copies are with the game's mods.
    expect(((await call('thunderstoreSearch', 'a', 'cool', 0)) as ModPage).packages[0]).toMatchObject({ installed: '2.0.0' })
    // Each one is a mod like any other.
    for (const mod of (await mods()).reverse()) await call('removeMod', 'a', mod.id)
    expect(readdirSync(folder)).toEqual(['Lethal Company.exe'])
  })

  it('says which installed games have mods, and keeps a mod that is off turned off when it is updated', async () => {
    await ready()
    expect(await call('moddableGames')).toEqual([{ gameId: 'a', site: 'thunderstore' }])
    await call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')
    await call('enableMod', 'a', (await mods())[2]!.id, false)
    offers(pack, lib, offer('Owner', 'Cool_Mod', '2.1.0', ['Evaisa-Lib-1.1.0'], { 'plugins/Cool.dll': 'cool 2.1' }))
    await call('thunderstoreSearch', 'a', '', 0, true)
    await call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')
    expect((await mods()).map((m) => [m.name, m.version, m.enabled])).toEqual([['BepInExPack', '5.4.2100', true], ['Lib', '1.1.0', true], ['Cool Mod', '2.1.0', false]])
    expect(inGame('BepInEx/plugins/Owner-Cool_Mod/Cool.dll')).toBeNull()
    rmSync(join(folder, 'Lethal Company.exe'))
    expect(await call('moddableGames')).toEqual([{ gameId: 'a', site: 'thunderstore', unsupported: 'folder' }])
  })

  it('updates a package, and leaves what it needs as it is', async () => {
    await ready()
    await call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')
    expect(await call('thunderstoreUpdates', 'a')).toEqual({})
    writeFileSync(join(folder, 'BepInEx', 'config', 'cool.cfg'), 'a=2 (mine)')
    offers(pack, offer('Evaisa', 'Lib', '1.2.0', [], { 'Lib.dll': 'lib 1.2' }),
      offer('Owner', 'Cool_Mod', '2.1.0', ['Evaisa-Lib-1.1.0'], { 'plugins/Cool.dll': 'cool 2.1', 'config/cool.cfg': 'a=1' }))
    await call('thunderstoreSearch', 'a', '', 0, true)
    const [, libMod, coolMod] = await mods()
    expect(await call('thunderstoreUpdates', 'a')).toEqual({ [libMod!.id]: '1.2.0', [coolMod!.id]: '2.1.0' })
    expect(((await call('thunderstorePlan', 'a', 'Owner-Cool_Mod')) as ModPlan).steps.map((p) => [p.name, p.action])).toEqual([['Lib', 'keep'], ['Cool Mod', 'update']])
    const before = downloads()
    const result = (await call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')) as ModBatch
    expect(result.installed).toEqual(['Cool Mod'])
    expect(downloads() - before).toBe(1)
    expect(inGame('BepInEx/plugins/Owner-Cool_Mod/Cool.dll')).toBe('cool 2.1')
    expect(inGame('BepInEx/plugins/Evaisa-Lib/Lib.dll')).toBe('lib')
    // Settings the user changed stay as they are, which is nothing to report.
    expect(inGame('BepInEx/config/cool.cfg')).toBe('a=2 (mine)')
    expect(result).toMatchObject({ changed: [], kept: null })
    expect((await mods()).map((m) => [m.name, m.version])).toEqual([['BepInExPack', '5.4.2100'], ['Lib', '1.1.0'], ['Cool Mod', '2.1.0']])
    expect(await call('thunderstoreUpdates', 'a')).toEqual({ [libMod!.id]: '1.2.0' })
  })

  it('installs nothing when a file is not the package it was asked for, or a needed package is missing', async () => {
    await ready()
    offers(pack, lib, offer('Owner', 'Cool_Mod', '2.0.0', ['BepInEx-BepInExPack-5.4.2100'], { 'plugins/Cool.dll': 'x' }, 'Other_Mod'))
    await call('thunderstoreSearch', 'a', '', 0, true)
    await expect(call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')).rejects.toThrow(/isn't Owner-Cool_Mod 2\.0\.0/)
    offers(lib)
    await call('thunderstoreSearch', 'a', '', 0, true)
    await expect(call('thunderstoreInstall', 'a', 'Evaisa-Lib')).rejects.toThrow(/Evaisa-Lib needs BepInEx-BepInExPack/)
    await expect(call('thunderstoreInstall', 'a', '../../x')).rejects.toThrow(/no longer has that package/)
    expect(readdirSync(folder)).toEqual(['Lethal Company.exe'])
    expect(await mods()).toEqual([])
    expect(readdirSync(join(s.dir, 'mods', 'thunderstore', 'downloads'))).toEqual([])
  })

  it('says which packages went in when a later one fails', async () => {
    await ready()
    const bad = makeZip([{ name: 'manifest.json', data: JSON.stringify({ name: 'Cool_Mod', version_number: '2.0.0' }) }, { name: 'plugins/Cool.dll', data: 'x', crc: 1 }])
    web.pages.set('https://gcdn.thunderstore.io/live/repository/packages/Owner-Cool_Mod-2.0.0.zip', { body: bad })
    offers(pack, lib, listed('Owner', 'Cool_Mod', [version('Owner', 'Cool_Mod', '2.0.0', ['Evaisa-Lib-1.1.0'], { file_size: bad.length })]))
    await call('thunderstoreSearch', 'a', '', 0, true)
    await expect(call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')).rejects.toThrow(/BepInExPack, Lib was installed, but Cool Mod wasn't: .*Cool\.dll is damaged/)
    expect((await mods()).map((m) => m.name)).toEqual(['BepInExPack', 'Lib'])
    expect(inGame('BepInEx/plugins/Owner-Cool_Mod/Cool.dll')).toBeNull()
  })

  it('leaves alone a game that is open, one without its program, and one whose loader it cannot set up', async () => {
    await ready()
    await call('launch', 'a')
    await expect(call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')).rejects.toThrow(/Close Lethal Company first/)
    expect(downloads()).toBe(0)
    s.sessions.end('a', 0, 60_000)
    await until(async () => !(await state()).tidying.length)
    rmSync(join(folder, 'Lethal Company.exe'))
    expect(await call('thunderstoreGame', 'a')).toMatchObject({ unsupported: 'folder' })
    await expect(call('thunderstoreInstall', 'a', 'Owner-Cool_Mod')).rejects.toThrow(/can't install Thunderstore mods/)
    s.store = { a: { store: 'steam', appId: '1237970', title: 'Titanfall 2', installPath: folder } }
    await call('refresh')
    expect(await call('thunderstoreGame', 'a')).toEqual({ community: 'northstar', name: 'Titanfall 2', unsupported: 'loader' })
    await expect(call('thunderstoreSearch', 'a', '', 0)).rejects.toThrow(/can't install Thunderstore mods/)
    expect(await call('thunderstoreUpdates', 'a')).toEqual({})
    expect(readdirSync(folder)).toEqual([])
  })

  it('recommends mod managers, and opens only the page of one that is recommended for the game', async () => {
    await ready()
    const names = async (...args: unknown[]): Promise<string[]> => ((await call('modManagers', ...args)) as ModManagers).managers.map((m) => m.id)
    expect(await names('a', false)).toEqual(['r2modman', 'gale'])
    expect(await names('b', false)).toEqual([])
    expect(await names('b', true)).toEqual(['r2modman'])
    expect(JSON.stringify(await call('modManagers', 'a', false))).not.toContain('http') // The page has no need of addresses.
    await call('openModManager', 'a', 'gale')
    expect(s.links).toEqual(['https://github.com/Kesomannen/gale'])
    for (const id of ['vortex', 'https://example.com', 'constructor', '', undefined, { id: 'gale' }]) {
      await expect(call('openModManager', 'a', id)).rejects.toThrow(/doesn't know that mod manager/)
    }
    await expect(call('openModManager', 'nobody', 'gale')).rejects.toThrow()
    expect(s.links).toHaveLength(1)
    expect(web.asked).toEqual([])
  })

  it('has nothing to offer without a connection, and asks for no list when no package is installed', async () => {
    vi.stubGlobal('fetch', fakeWeb().fetch)
    await ready()
    await expect(call('thunderstoreGame', 'a')).rejects.toThrow(/couldn't reach Thunderstore/)
    vi.stubGlobal('fetch', web.fetch)
    expect(await call('thunderstoreUpdates', 'a')).toEqual({})
    expect(web.asked).toEqual([])
  })
})

describe('mods for Minecraft from Modrinth', () => {
  let minecraft: string
  let folder: string
  let web: FakeWeb
  const jars = (): string[] => readdirSync(folder).sort()
  const mods = async (): Promise<ModList['mods']> => ((await call('listMods', 'a')) as ModList).mods
  const ready = async (setUp = true): Promise<void> => {
    s.store = { a: { title: 'Minecraft Launcher', installPath: join(s.home, 'Games', 'Minecraft Launcher') } }
    await boot()
    if (setUp) await call('setMinecraft', 'a', { folder, loader: 'fabric', gameVersion: '1.20.1' })
  }
  beforeEach(() => {
    minecraft = join(`${s.home}\\appData`, '.minecraft')
    folder = join(minecraft, 'mods')
    mkdirSync(join(minecraft, 'versions', 'fabric-loader-0.15.7-1.20.1'), { recursive: true })
    mkdirSync(join(s.home, 'Games', 'Minecraft Launcher'), { recursive: true })
    web = fakeWeb()
    offerModrinth(web, [
      { id: 'Cool', title: 'Cool Mod', versions: [{ id: 'coolV1', number: '1.0.0', needs: [{ project_id: 'Lib' }] }] },
      { id: 'Lib', title: 'Fabric Lib', versions: [{ id: 'libV1', number: '0.9.0' }] }
    ])
    vi.stubGlobal('fetch', web.fetch)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('asks where the mods go and what they have to fit, and only for Minecraft', async () => {
    await ready(false)
    expect(await call('minecraftSetup', 'b')).toBeNull()
    expect(await call('minecraftSetup', 'a')).toEqual({ folder: null, usualFolder: folder, loader: null, gameVersion: null, detected: { loader: 'fabric', gameVersion: '1.20.1' } })
    await expect(call('listMods', 'a')).rejects.toThrow(/Choose Minecraft's mods folder/)
    await expect(call('modrinthSearch', 'a', '', 0)).rejects.toThrow(/Choose Minecraft's mods folder/)
    const other = join(s.home, 'Games', 'Prism', 'instance', 'mods')
    mkdirSync(other, { recursive: true })
    const choice = { folder: other, loader: 'fabric', gameVersion: '1.20.1' }
    await expect(call('setMinecraft', 'a', choice)).rejects.toThrow(/button next to it/)
    await expect(call('setMinecraft', 'a', { ...choice, folder, loader: 'rift' })).rejects.toThrow(/mod loader/)
    await expect(call('setMinecraft', 'a', { ...choice, folder, gameVersion: 'latest' })).rejects.toThrow(/such as 1\.20\.1/)
    await expect(call('setMinecraft', 'b', { ...choice, folder })).rejects.toThrow(/isn't Minecraft/)
    s.picks = [s.home]
    await call('pick', 'folder')
    await expect(call('setMinecraft', 'a', { ...choice, folder: s.home })).rejects.toThrow(/holds more than this game/)
    s.picks = [other]
    await call('pick', 'folder')
    expect(await call('setMinecraft', 'a', choice)).toMatchObject({ folder: other, loader: 'fabric', gameVersion: '1.20.1' })
    expect(existsSync(folder)).toBe(false)
    expect(await call('setMinecraft', 'a', { folder, loader: 'quilt', gameVersion: '1.21' })).toMatchObject({ folder, loader: 'quilt', gameVersion: '1.21' })
    expect(existsSync(folder)).toBe(true) // Made, as the launcher only does that once a loader has run.
    expect(await mods()).toEqual([])
    await expect(call('pickMod', 'a')).rejects.toThrow(/Get them from Modrinth/)
  })

  it('installs a mod with what it needs into the mods folder, and treats each as a mod like any other', async () => {
    await ready()
    writeFileSync(join(folder, 'my-own.jar'), 'put here by hand')
    const facets = new URLSearchParams({ facets: '[["project_type:mod"],["categories:fabric"],["versions:1.20.1"]]' }).toString()
    web.pages.set(`${MODRINTH_API}/search?query=&${facets}&index=downloads&limit=30&offset=0`, json({ hits: [hit('Cool', 'Cool Mod'), hit('Lib', 'Fabric Lib')], total_hits: 2 }))
    expect(((await call('modrinthSearch', 'a', '', 0)) as ModPage).packages.map((p) => [p.id, p.name, p.installed])).toEqual([['Cool', 'Cool Mod', undefined], ['Lib', 'Fabric Lib', undefined]])
    expect(((await call('modrinthPlan', 'a', 'Cool')) as ModPlan).steps).toEqual([
      { id: 'Lib', name: 'Fabric Lib', version: '0.9.0', bytes: 9, action: 'install' }, { id: 'Cool', name: 'Cool Mod', version: '1.0.0', bytes: 11, action: 'install' }
    ])
    expect(await call('modrinthInstall', 'a', 'Cool')).toEqual({ backedUp: 0, changed: [], kept: null, installed: ['Fabric Lib', 'Cool Mod'] })
    expect(jars()).toEqual(['Cool-coolV1.jar', 'Lib-libV1.jar', 'my-own.jar'])
    expect(readFileSync(join(folder, 'Cool-coolV1.jar'), 'utf8')).toBe('Cool coolV1')
    expect((await mods()).map((m) => [m.name, m.version, m.source, m.ref, m.files])).toEqual([['Fabric Lib', '0.9.0', 'modrinth', 'Lib', 1], ['Cool Mod', '1.0.0', 'modrinth', 'Cool', 1]])
    expect(((await call('modrinthSearch', 'a', '', 0)) as ModPage).packages[0]).toMatchObject({ installed: '1.0.0' })
    const [lib, cool] = await mods()
    await call('enableMod', 'a', cool!.id, false)
    expect(jars()).toEqual(['Lib-libV1.jar', 'my-own.jar'])
    await call('enableMod', 'a', cool!.id, true)
    await call('removeMod', 'a', lib!.id)
    await call('removeMod', 'a', cool!.id)
    expect(jars()).toEqual(['my-own.jar'])
    expect(readdirSync(join(s.dir, 'mods', 'modrinth', 'downloads'))).toEqual([])
  })

  it('offers a newer version once there is one, and puts it in the place of the old', async () => {
    await ready()
    await call('modrinthInstall', 'a', 'Cool')
    expect(await call('modrinthUpdates', 'a')).toEqual({})
    offerModrinth(web, [{ id: 'Cool', title: 'Cool Mod', versions: [{ id: 'coolV2', number: '1.1.0', day: 9, needs: [{ project_id: 'Lib' }] }, { id: 'coolV1', number: '1.0.0', day: 1 }] }])
    const real = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => real + 11 * 60_000) // What Modrinth said is remembered for ten minutes.
    const cool = (await mods())[1]!
    expect(await call('modrinthUpdates', 'a')).toEqual({ [cool.id]: '1.1.0' })
    expect(((await call('modrinthPlan', 'a', 'Cool')) as ModPlan).steps.map((p) => [p.name, p.action])).toEqual([['Fabric Lib', 'keep'], ['Cool Mod', 'update']])
    expect(((await call('modrinthInstall', 'a', 'Cool')) as ModBatch).installed).toEqual(['Cool Mod'])
    expect(jars()).toEqual(['Cool-coolV2.jar', 'Lib-libV1.jar'])
    expect((await mods()).map((m) => [m.name, m.version])).toEqual([['Fabric Lib', '0.9.0'], ['Cool Mod', '1.1.0']])
    expect(await call('modrinthUpdates', 'a')).toEqual({})
  })

  it('installs nothing when a file is not the one Modrinth described, or Minecraft is open', async () => {
    await ready()
    web.pages.set('https://cdn.modrinth.com/data/Cool/versions/coolV1/Cool-coolV1.jar', { body: 'Cool coolVX' })
    await expect(call('modrinthInstall', 'a', 'Cool')).rejects.toThrow(/didn't match what Modrinth said/)
    expect(jars()).toEqual([])
    expect(await mods()).toEqual([])
    expect(readdirSync(join(s.dir, 'mods', 'modrinth', 'downloads'))).toEqual([])
    const before = web.asked.length
    await call('launch', 'a')
    await expect(call('modrinthInstall', 'a', 'Lib')).rejects.toThrow(/Close Minecraft Launcher first/)
    expect(web.asked.length).toBe(before)
  })
})
