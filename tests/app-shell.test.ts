/** The main process put together, with Electron, the stores and the games replaced by stand-ins. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState, Settings, Task } from '../src/shared/types'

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
    sessions: null as any
  }
  class BrowserWindow extends Emitter {
    destroyed = false
    shown = 0
    webContents = Object.assign(new Emitter(), {
      setWindowOpenHandler: () => {}, send: (c: string, p: unknown) => void s.sent.push([c, p])
    })
    constructor() { super(); s.windows.push(this) }
    loadURL = async () => {}
    loadFile = async () => {}
    isDestroyed = () => this.destroyed
    isMinimized = () => false
    isFocused = () => true
    visible = true
    minimized = 0
    isVisible = () => this.visible
    show(): void { this.shown++ }
    focus(): void {}
    minimize(): void { this.minimized++ }
    restore(): void {}
  }
  const electron = {
    BrowserWindow,
    app: Object.assign(s.app, {
      isPackaged: false, setPath: () => {}, getPath: () => s.dir, setAppUserModelId: () => {},
      getLocale: () => 'en', getVersion: () => '1', requestSingleInstanceLock: () => true,
      whenReady: async () => {}, quit: () => void s.quits++, exit: () => void s.exits++,
      relaunch: (o: unknown) => void s.relaunches.push(o), userAgentFallback: ''
    }),
    dialog: {
      showErrorBox: (_t: string, m: string) => void s.errors.push(m),
      showMessageBox: async () => { s.asked++; return { response: s.answer } },
      showOpenDialog: async () => ({ canceled: false, filePaths: s.picks })
    },
    ipcMain: { handle: (c: string, fn: Listener) => { s.handlers[c] = fn } },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
    session: { defaultSession: Object.assign(new Emitter(), {
      setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, setDevicePermissionHandler: () => {},
      webRequest: { onHeadersReceived: () => {} }
    }) },
    net: {}, shell: { openPath: async (path: string) => { s.opened.push(path); return '' } }, Tray: class {}, Notification: class { static isSupported = () => false }, Menu: {}, nativeImage: {}, nativeTheme: { on: () => {} }
  }
  return { s, electron }
})
const s = fake.s

vi.mock('electron', () => fake.electron)
vi.mock('../src/main/helper-install', () => ({
  HelperInstaller: class { installedPath = () => null; newerVersion = async () => null }
}))
vi.mock('../src/main/stores/helpers', () => ({
  HELPER_DOWNLOADS: {}, HELPER_STORE: { legendary: 'epic', gogdl: 'gog', nile: 'amazon' }, checkJob: () => {},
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
vi.mock('../src/main/library', () => ({
  freeSpace: async () => 1,
  Library: class {
    drives = []
    errors = {}
    constructor(readonly store: { save(): void }) {}
    private found: any[] = []
    scan = async () => {
      s.scans++
      this.found = ['a', 'b'].map((id) => ({ id, title: id.toUpperCase(), store: 'epic', installed: true, installPath: s.folder, options: {} }))
      this.store.save()
    }
    games = () => this.found
    get = (id: string) => {
      const game = this.found.find((g) => g.id === id)
      if (!game) throw new Error('That game is no longer in your library.')
      return game
    }
    addManual = () => 'manual:1'
  }
}))
vi.mock('../src/main/play', async (original) => ({
  ...(await original<object>()), playGame: () => s.play(), afterGame: () => s.after(),
  lostGame: (g: unknown, hooks: { report: Fn }) => hooks.report(g, 'never seen')
}))
vi.mock('../src/main/sessions', () => ({
  SessionTracker: class {
    open: Record<string, string> = {}
    constructor(readonly events: any) { s.sessions = this }
    state = () => this.open
    prepare(g: { id: string }): void { this.open[g.id] = 'starting'; this.events.onChange() }
    begin(g: { id: string }): void { this.open[g.id] = 'running'; this.events.onChange() }
    cancel(id: string): void { delete this.open[id]; this.events.onChange() }
    end(id: string, from: number, to: number): void { this.cancel(id); this.events.onEnd(id, from, to) }
    async detectRunning(): Promise<void> {}
  }
}))

const until = (check: () => unknown): Promise<unknown> => vi.waitFor(async () => { if (!(await check())) throw new Error('not yet') }, 8000)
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

/** Starts index.ts afresh and waits for its first scan. */
const boot = async (ready: () => unknown = () => s.scans > 0): Promise<void> => {
  vi.resetModules()
  await import('../src/main/index')
  await until(ready)
}

beforeEach(() => {
  s.app.listeners = {}
  Object.assign(s, {
    dir: mkdtempSync(join(tmpdir(), 'obsidian-shell-')), handlers: {}, sent: [], windows: [], errors: [], quits: 0, exits: 0,
    relaunches: [], answer: 0, asked: 0, picks: [], opened: [], folder: '', account: null, sync: async () => {}, scans: 0, prepares: 0,
    job: async () => async () => {}, play: async () => {}, after: async () => {}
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
  rmSync(s.dir, { recursive: true, force: true, maxRetries: 5 })
})

const settings: Settings = {
  theme: 'obsidian', coverSize: 168, installDir: 'C:\\Games', minimizeOnLaunch: true, closeToTray: false,
  startWithWindows: false, notifications: true, language: 'system', helperPaths: {}, saveBackupDir: ''
}

describe('the data file', () => {
  const load = async () => (await import('../src/main/data')).DataStore
  const good = { settings: { theme: 'daylight' }, meta: { a: { favorite: true, playtimeMin: 900 } }, manual: [{ id: 'm', title: 'M', exe: 'C:\\m.exe', args: '' }] }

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

  it('refuses game details of the wrong kind', async () => {
    await boot()
    for (const bad of [{ title: 5 }, { collections: 'x' }, { collections: [1] }, { favorite: 'yes' }, null]) {
      await expect(call('patchGame', 'a', bad)).rejects.toThrow(/aren't valid/)
    }
    await call('patchGame', 'a', { title: 'New', collections: ['x'] })
    expect(saved().meta.a).toEqual({ title: 'New', collections: ['x'] })
    await expect(call('addManual', { title: 'x', exe: 'C:\\x.exe', args: 7 })).rejects.toThrow(/aren't valid/)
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
      ['updateSettings', { installDir: other }], ['patchGame', 'a', { cover: '\\\\host\\share\\x.png' }]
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

  it('asks before adding a program whose path was typed', async () => {
    await boot()
    const game = { title: 'X', exe: 'C:\\x.exe', args: '' }
    s.answer = 1
    await expect(call('addManual', game)).rejects.toThrow(/wasn't added/)
    s.picks = [game.exe]
    await call('pick', 'exe')
    expect(await call('addManual', game)).toBe('manual:1')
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
    vi.advanceTimersByTime(3 * 60_000)
    quit()
    await until(() => s.quits === 1)
    expect(saved().meta.a.playtimeMin).toBe(3)
    s.sessions.end('a', 0, 180_000) // Already counted.
    expect(saved().meta.a.playtimeMin).toBe(3)
  })
})
