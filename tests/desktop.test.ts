import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task, UpdateStatus } from '../src/shared/types'

/** Stands in for the parts of Electron these files use. */
const fake = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  class Emitter {
    listeners: Record<string, Listener[]> = {}
    on(event: string, fn: Listener): this {
      ;(this.listeners[event] ??= []).push(fn)
      return this
    }
    emit(event: string, ...args: unknown[]): void {
      for (const fn of this.listeners[event] ?? []) fn(...args)
    }
  }
  const state = {
    trays: [] as Tray[], notes: [] as Notification[], iconMissing: false,
    app: { isPackaged: true, openAtLogin: false, written: [] as unknown[] }
  }
  class Tray extends Emitter {
    balloons = 0
    destroyed = false
    constructor() { super(); state.trays.push(this) }
    setToolTip(): void {}
    popUpContextMenu(): void {}
    displayBalloon(): void { this.balloons++ }
    destroy(): void { this.destroyed = true }
  }
  class Notification extends Emitter {
    static isSupported = (): boolean => true
    constructor(readonly options: { title: string; body: string }) { super() }
    show(): void { state.notes.push(this) }
  }
  const image = {
    isEmpty: () => state.iconMissing, resize: () => image, toPNG: () => new Uint8Array(), addRepresentation: () => {}
  }
  return {
    state, Emitter,
    electron: {
      Tray, Notification,
      Menu: { buildFromTemplate: (t: unknown) => t },
      nativeImage: { createFromPath: () => image, createEmpty: () => image },
    nativeTheme: { on: () => {}, shouldUseDarkColorsForSystemIntegratedUI: true },
      app: {
        get isPackaged() { return state.app.isPackaged },
        getLoginItemSettings: () => ({ openAtLogin: state.app.openAtLogin }),
        setLoginItemSettings: (s: unknown) => void state.app.written.push(s)
      }
    }
  }
})
vi.mock('electron', () => fake.electron)

import { createNotifier, messageFor } from '../src/main/notify'
import {
  HIDDEN_ARG, loginItem, recentGames, setStartWithWindows, startsHidden, TrayControl, trayMenu
} from '../src/main/tray'
import { canUpdate, updateError, Updater, type AutoUpdater } from '../src/main/updater'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-desktop-'))
  Object.assign(fake.state, { trays: [], notes: [], iconMissing: false })
  fake.state.app = { isPackaged: true, openAtLogin: false, written: [] }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('tray', () => {
  const calls: string[] = []
  const options = {
    onOpen: () => void calls.push('open'),
    onLaunch: (id: string) => void calls.push(id),
    onQuit: () => void calls.push('quit'),
    recent: () => [{ id: 'steam:1', title: 'Rock & Roll' }]
  }
  const control = (): TrayControl => new TrayControl({ ...options, icon: { onDark: 'white.png', onLight: 'black.png' }, hintFile: join(dir, 'hint') })
  const fakeWindow = () => Object.assign(new fake.Emitter(), { hidden: 0, hide() { this.hidden++ } })
  const close = (window: ReturnType<typeof fakeWindow>): boolean => {
    let prevented = false
    window.emit('close', { preventDefault: () => { prevented = true } })
    return prevented
  }
  type Attachable = Parameters<TrayControl['attach']>[0]

  it('offers the last five games played that can be started', () => {
    const game = (n: number, over = {}) =>
      ({ id: `g${n}`, title: `G${n}`, installed: true, hidden: false, lastPlayed: n, ...over })
    const games = [
      game(1), game(2), game(0), game(9, { installed: false }), game(8, { hidden: true }), game(3), game(4), game(5), game(6)
    ]
    expect(recentGames(games).map((g) => g.id)).toEqual(['g6', 'g5', 'g4', 'g3', 'g2'])
  })

  it('builds a menu that starts games, opens Obsidian and quits', () => {
    calls.length = 0
    const menu = trayMenu(options)
    expect(menu.map((i) => i.label ?? i.type)).toEqual(['Open Obsidian', 'separator', 'Rock && Roll', 'separator', 'Quit'])
    for (const item of menu) (item.click as (() => void) | undefined)?.()
    expect(calls).toEqual(['open', 'steam:1', 'quit'])
    expect(trayMenu({ ...options, recent: () => [] })).toHaveLength(3)
  })

  it('hides the window on close only while the setting is on, and says where it went once', () => {
    const tray = control()
    const window = fakeWindow()
    tray.attach(window as unknown as Attachable)
    expect(close(window)).toBe(false)
    tray.apply(true)
    tray.apply(true)
    expect(fake.state.trays).toHaveLength(1)
    expect([close(window), close(window)]).toEqual([true, true])
    expect(window.hidden).toBe(2)
    expect(fake.state.trays[0]!.balloons).toBe(1)
    tray.apply(false)
    expect(fake.state.trays[0]!.destroyed).toBe(true)
    expect(close(window)).toBe(false)

    const later = control()
    later.apply(true)
    const second = fakeWindow()
    later.attach(second as unknown as Attachable)
    close(second)
    expect(fake.state.trays[1]!.balloons).toBe(0)
  })

  it('lets the window close when quitting', () => {
    const tray = control()
    const window = fakeWindow()
    tray.attach(window as unknown as Attachable)
    tray.apply(true)
    tray.quit()
    expect(close(window)).toBe(false)
  })

  it('never hides the window when the icon could not be made', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.state.iconMissing = true
    const tray = control()
    const window = fakeWindow()
    tray.attach(window as unknown as Attachable)
    tray.apply(true)
    expect(close(window)).toBe(false)
    expect(startsHidden(['obsidian.exe', HIDDEN_ARG], tray)).toBe(false)
  })
})

describe('starting with Windows', () => {
  it('registers the installed program, or the portable file rather than its temporary copy', () => {
    expect(loginItem({ packaged: true, execPath: 'C:\\V\\Obsidian.exe' })).toEqual({ path: 'C:\\V\\Obsidian.exe', args: [HIDDEN_ARG] })
    expect(loginItem({ packaged: true, execPath: 'C:\\Temp\\Obsidian.exe', portableFile: 'E:\\Obsidian.exe' })?.path).toBe('E:\\Obsidian.exe')
    expect(loginItem({ packaged: false, execPath: 'C:\\electron.exe' })).toBeNull()
  })

  it('writes only when something has to change, and never in development', () => {
    setStartWithWindows(false)
    fake.state.app.openAtLogin = true
    setStartWithWindows(true)
    expect(fake.state.app.written).toEqual([])
    setStartWithWindows(false)
    expect(fake.state.app.written).toMatchObject([{ openAtLogin: false, args: [HIDDEN_ARG] }])
    fake.state.app.isPackaged = false
    setStartWithWindows(false)
    expect(fake.state.app.written).toHaveLength(1)
  })

  it('starts hidden only when Windows started it and there is a tray icon', () => {
    expect(startsHidden(['obsidian.exe', HIDDEN_ARG], { active: true })).toBe(true)
    expect(startsHidden(['obsidian.exe', HIDDEN_ARG], { active: false })).toBe(false)
    expect(startsHidden(['obsidian.exe'], { active: true })).toBe(false)
  })
})

describe('notifications', () => {
  const task = (over: Partial<Task> = {}): Task =>
    ({ id: '1', gameId: 'a', title: 'Hades', kind: 'install', status: 'done', ...over })

  it('describes finished and failed jobs, and ignores the rest', () => {
    expect(messageFor(task())?.title).toBe('Hades is installed')
    expect(messageFor(task({ kind: 'move', status: 'failed', error: 'Disk full' }))).toEqual({
      title: "Hades didn't move", body: 'Disk full'
    })
    expect(messageFor(task({ status: 'paused' }))).toBeNull()
    expect(messageFor(task({ kind: 'sync' }))).toBeNull()
  })

  it('shows one only when it is wanted and Obsidian is in the background', () => {
    let enabled = true
    let focused = false
    let opened = 0
    const notify = createNotifier({ enabled: () => enabled, focused: () => focused, onOpen: () => void opened++ })
    notify(task())
    focused = true
    notify(task())
    focused = false
    enabled = false
    notify(task())
    expect(fake.state.notes).toHaveLength(1)
    fake.state.notes[0]!.emit('click')
    expect(opened).toBe(1)
  })
})

describe('updates', () => {
  const feed = 'provider: github\nowner: someone\nrepo: obsidian\n'

  /** An installed copy of Obsidian, as far as its files go. */
  const build = (config: string | null, installed = true) => {
    const resourcesPath = join(dir, 'resources')
    mkdirSync(resourcesPath, { recursive: true })
    if (config !== null) writeFileSync(join(resourcesPath, 'app-update.yml'), config)
    if (installed) writeFileSync(join(dir, 'Uninstall Obsidian.exe'), '')
    return { packaged: true, resourcesPath, execPath: join(dir, 'Obsidian.exe') }
  }

  const setup = (over: Partial<AutoUpdater> = {}, canInstall = (): boolean => true) => {
    const installs: unknown[][] = []
    const events: Record<string, (value: never) => void> = {}
    const auto: AutoUpdater = {
      autoDownload: true, autoInstallOnAppQuit: true, disableWebInstaller: false, logger: console, requestHeaders: null,
      on: (event: string, fn: (value: never) => void) => { events[event] = fn },
      checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } }),
      downloadUpdate: async () => { events['download-progress']!({ percent: 41.7 } as never) },
      quitAndInstall: (...args) => void installs.push(args),
      ...over
    }
    const seen: UpdateStatus[] = []
    const updater = new Updater({ available: true, canInstall, onChange: (s) => void seen.push(s), load: async () => auto })
    return { updater, auto, seen, installs, events }
  }

  it('is unavailable without an address, with the placeholder, or when not installed', () => {
    expect(canUpdate(build(null))).toBe(false)
    expect(canUpdate(build('updaterCacheDirName: obsidian\n'))).toBe(false)
    expect(canUpdate(build(feed.replace('someone', 'YOUR-GITHUB-NAME')))).toBe(false)
    expect(canUpdate(build(feed))).toBe(true)
    expect(canUpdate({ ...build(feed), packaged: false })).toBe(false)
  })

  it('is unavailable for an unpacked copy', () => {
    expect(canUpdate(build(feed, false))).toBe(false)
  })

  it('does nothing at all when unavailable', async () => {
    const load = vi.fn()
    const updater = new Updater({ available: false, canInstall: () => true, onChange: load, load })
    await updater.check()
    expect(updater.status).toEqual({ state: 'unavailable' })
    expect(load).not.toHaveBeenCalled()
  })

  it('downloads what it finds but leaves installing to the user', async () => {
    const { updater, auto, seen, installs } = setup()
    await updater.check()
    expect(seen).toEqual([
      { state: 'checking' },
      { state: 'downloading', version: '2.0.0', percent: 0 },
      { state: 'downloading', version: '2.0.0', percent: 41 },
      { state: 'ready', version: '2.0.0' }
    ])
    expect(auto).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false })
    expect(installs).toEqual([])
    await updater.install()
    expect(installs).toEqual([[true, true]])
  })

  it('refuses to install during a job or game, or with nothing downloaded', async () => {
    let free = false
    const { updater, installs } = setup({}, () => free)
    await expect(updater.install()).rejects.toThrow(/no update ready/)
    await updater.check()
    await expect(updater.install()).rejects.toThrow(/Close your game/)
    expect(installs).toEqual([])
    free = true
    await updater.install()
    expect(installs).toHaveLength(1)
  })

  it('says when Obsidian is current', async () => {
    const { updater } = setup({ checkForUpdates: async () => ({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } }) })
    await updater.check()
    expect(updater.status).toEqual({ state: 'current' })
  })

  it('reports a failure once in plain words, then can try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let offline = true
    const { updater, seen, events } = setup({
      checkForUpdates: async () => {
        if (!offline) return { isUpdateAvailable: false, updateInfo: { version: '1.0.0' } }
        const error = new Error('net::ERR_INTERNET_DISCONNECTED')
        events['error']!(error as never)
        throw error
      }
    })
    await updater.check()
    expect(seen.filter((s) => s.state === 'failed')).toHaveLength(1)
    expect(updater.status).toMatchObject({ error: expect.stringMatching(/internet connection/) })
    offline = false
    await updater.check()
    expect(updater.status).toEqual({ state: 'current' })
  })

  it('explains the failures electron-updater names', () => {
    expect(updateError(Object.assign(new Error('x'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' }))).toMatch(/no published version/)
    expect(updateError(new Error('sha512 checksum mismatch, expected a, got b'))).toMatch(/didn't match/)
    expect(updateError('odd')).toMatch(/Try again later/)
  })
})
