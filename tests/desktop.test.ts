import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Game, Task, UpdateStatus } from '../src/shared/types'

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
    app: { isPackaged: true, openAtLogin: false, written: [] as unknown[] },
    blockers: new Set<number>(), blocked: 0, desktop: '', links: {} as Record<string, { target: string; args: string }>,
    jumps: [] as any[], removed: [] as { args: string }[], jumpResult: 'ok',
    keys: new Map<string, () => void>(), taken: [] as string[]
  }
  class Tray extends Emitter {
    balloons = 0
    destroyed = false
    constructor() { super(); state.trays.push(this) }
    tip = ''
    setToolTip(text: string): void { this.tip = text }
    popUpContextMenu(): void {}
    said = ''
    displayBalloon(balloon: { title: string; content: string }): void { this.balloons++; this.said = `${balloon.title}: ${balloon.content}` }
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
      globalShortcut: {
        register: (keys: string, fn: () => void) => {
          if (keys === 'bad') throw new TypeError('conversion failure')
          return !state.taken.includes(keys) && !!state.keys.set(keys, fn)
        },
        unregister: (keys: string) => void state.keys.delete(keys)
      },
      Menu: { buildFromTemplate: (t: unknown) => t },
      nativeImage: { createFromPath: () => image, createEmpty: () => image },
    nativeTheme: { on: () => {}, shouldUseDarkColorsForSystemIntegratedUI: true },
      powerSaveBlocker: {
        start: () => { state.blockers.add(++state.blocked); return state.blocked },
        stop: (id: number) => { if (!state.blockers.delete(id)) throw new Error('not started') }
      },
      shell: {
        readShortcutLink: (path: string) => { if (!state.links[path]) throw new Error('no link'); return state.links[path] },
        writeShortcutLink: (path: string, _how: string, link: { target: string; args: string }) => { state.links[path] = link; writeFileSync(path, ''); return true }
      },
      app: {
        getPath: () => state.desktop,
        getJumpListSettings: () => ({ removedItems: state.removed }),
        setJumpList: (list: unknown) => { state.jumps.push(list); return state.jumpResult },
        get isPackaged() { return state.app.isPackaged },
        getLoginItemSettings: () => ({ openAtLogin: state.app.openAtLogin }),
        setLoginItemSettings: (s: unknown) => void state.app.written.push(s)
      }
    }
  }
})
vi.mock('electron', () => fake.electron)

import { Activity, activityOf } from '../src/main/activity'
import { checkSettings } from '../src/main/data'
import { Hotkey } from '../src/main/hotkey'
import { JumpList, jumpItems } from '../src/main/jump-list'
import { playArg, readPlay } from '../src/main/launch-args'
import { createNotifier, messageFor, updatesMessage } from '../src/main/notify'
import { createShortcut, safeName } from '../src/main/shortcut'
import { setLanguage } from '../src/shared/i18n'
import {
  HIDDEN_ARG, loginItem, recentGames, setStartWithWindows, startsHidden, TrayControl, trayMenu
} from '../src/main/tray'
import { canUpdate, CHECK_EVERY_MS, CHECK_TRY_MS, updateError, Updater, type AutoUpdater } from '../src/main/updater'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-desktop-'))
  Object.assign(fake.state, { trays: [], notes: [], iconMissing: false, blocked: 0, desktop: dir, links: {}, jumps: [], removed: [], jumpResult: 'ok' })
  fake.state.blockers.clear()
  vi.stubEnv('OBSIDIAN_DATA_DIR', '')
  fake.state.app = { isPackaged: true, openAtLogin: false, written: [] }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setLanguage('en', 'en')
})

describe('the system-wide shortcut', () => {
  const { keys, taken } = fake.state
  let presses = 0
  let playing = false
  const make = (): Hotkey => new Hotkey({ onPress: () => void presses++, playing: () => playing })
  beforeEach(() => {
    keys.clear()
    taken.length = presses = 0
    playing = false
  })

  it('is registered, swapped and cleared', () => {
    const hotkey = make()
    expect(hotkey.set('')).toBe(true)
    expect(keys.size).toBe(0)
    expect(hotkey.set('Ctrl+K')).toBe(true)
    expect(hotkey.set('Ctrl+K')).toBe(true)
    keys.get('Ctrl+K')!()
    expect(presses).toBe(1)
    expect(hotkey.set('Alt+Space')).toBe(true)
    expect([...keys.keys()]).toEqual(['Alt+Space'])
    expect(hotkey.set('')).toBe(true)
    expect(keys.size).toBe(0)
  })

  it('keeps the old keys when the new ones are taken', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const hotkey = make()
    hotkey.set('Ctrl+K')
    taken.push('Ctrl+L')
    expect([hotkey.set('Ctrl+L'), hotkey.set('bad')]).toEqual([false, false])
    expect([...keys.keys()]).toEqual(['Ctrl+K'])
    taken.length = 0
    expect(hotkey.set('Ctrl+L')).toBe(true)
  })

  it('does nothing while a game runs, and stops with Obsidian', () => {
    const hotkey = make()
    hotkey.set('Ctrl+K')
    playing = true
    keys.get('Ctrl+K')!()
    expect(presses).toBe(0)
    hotkey.stop()
    expect(keys.size).toBe(0)
  })

  it('has to be keys that no one types by accident', () => {
    for (const good of ['', 'Ctrl+K', 'Alt+Space', 'Ctrl+Alt+Shift+F24', 'Ctrl+Shift+9', 'Alt+F1']) {
      expect(checkSettings({ globalShortcut: good })).toEqual({ globalShortcut: good })
    }
    for (const bad of ['K', 'F5', 'Shift+K', 'Shift+F5', 'Ctrl', 'Ctrl+', 'Ctrl+k', 'Ctrl+F25', 'Ctrl+F0', 'Alt+Ctrl+K', 'Ctrl+Ctrl+K', 'Super+K', 'Ctrl+Enter', 'Ctrl+K ', 'Ctrl+K\n', 5, null]) {
      expect(() => checkSettings({ globalShortcut: bad }), String(bad)).toThrow(/setting/)
    }
  })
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

  it('follows a change of language the next time the menu opens', () => {
    const tray = control()
    const window = fakeWindow()
    tray.attach(window as unknown as Attachable)
    tray.apply(true)
    setLanguage('de', 'en')
    expect(trayMenu({ ...options, recent: () => [] }).map((i) => i.label)).toEqual(['Obsidian öffnen', undefined, 'Beenden'])
    close(window)
    expect(fake.state.trays[0]!.said).toMatch(/^Obsidian läuft weiter: .*„Beenden“\.$/)
    setLanguage('system', 'ja') // A language Obsidian doesn't have.
    expect(trayMenu(options)[0]!.label).toBe('Open Obsidian')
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

  it('says it in the chosen language, as whole sentences', () => {
    expect(messageFor(task({ kind: 'import' }))).toEqual({ title: 'Hades is in your library', body: 'Open Obsidian to play.' })
    setLanguage('de', 'en')
    expect(messageFor(task())).toEqual({ title: 'Hades ist installiert', body: 'Öffne Obsidian, um zu spielen.' })
    expect(messageFor(task({ kind: 'update', status: 'failed' }))).toEqual({
      title: 'Hades wurde nicht aktualisiert', body: 'Öffne Obsidian, um zu sehen, was schiefgelaufen ist.'
    })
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

  it('passes on what the release says about itself, as text and never as HTML', async () => {
    const found = (releaseNotes: unknown) => async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0', releaseNotes } })
    const html = setup({ checkForUpdates: found('<h2>New</h2>\n<ul>\n<li>Faster <b>scans</b></li>\n</ul><script>alert(1)</script><img src=x onerror=alert(2)>') })
    await html.updater.check()
    expect(html.seen.at(-1)).toEqual({ state: 'ready', version: '2.0.0', notes: '## New\n\n- Faster **scans**' })
    expect(html.seen.find((s) => s.state === 'downloading')).toMatchObject({ notes: '## New\n\n- Faster **scans**' })
    for (const nothing of ['', '  ', null, 7, {}, [], '<script>alert(1)</script>']) {
      const { updater } = setup({ checkForUpdates: found(nothing) })
      await updater.check()
      expect(updater.status).toEqual({ state: 'ready', version: '2.0.0' })
    }
  })

  describe('a copy that stays open', () => {
    /** Counts the looks, each of which finds nothing new unless told otherwise. */
    const watched = (canInstall = (): boolean => true, available = true) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      const looks = { count: 0, fail: false }
      const updater = new Updater({
        available, canInstall, onChange: () => {},
        load: async () => ({
          ...setup().auto,
          checkForUpdates: async () => {
            looks.count++
            if (looks.fail) throw new Error('net::ERR_INTERNET_DISCONNECTED')
            return { isUpdateAvailable: false, updateInfo: { version: '1.0.0' } }
          }
        })
      })
      updater.watch()
      /** How many looks that many half hours bring. */
      const after = async (halfHours: number): Promise<number> => {
        const before = looks.count
        for (let i = 0; i < halfHours; i++) {
          vi.advanceTimersByTime(CHECK_TRY_MS)
          await vi.waitFor(() => expect(['checking', 'downloading']).not.toContain(updater.status.state))
        }
        return looks.count - before
      }
      return { updater, looks, after }
    }
    const EVERY = CHECK_EVERY_MS / CHECK_TRY_MS
    afterEach(() => void vi.useRealTimers())

    it('looks again every few hours, but not during a game or a job', async () => {
      let free = true
      const { after } = watched(() => free)
      expect(EVERY).toBeGreaterThan(1)
      expect(await after(EVERY - 1)).toBe(0)
      expect(await after(1)).toBe(1)
      expect(await after(EVERY)).toBe(1)
      free = false
      expect(await after(EVERY + 3)).toBe(0)
      free = true
      expect(await after(1)).toBe(1) // As soon as the game has closed, not hours later.
      expect(await after(EVERY - 1)).toBe(0)
    })

    it('tries a failed look again at the next half hour, but only once', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { updater, looks, after } = watched()
      looks.fail = true
      await updater.check()
      expect(updater.status.state).toBe('failed')
      expect(await after(1)).toBe(1)
      expect(await after(EVERY - 1)).toBe(0) // It failed again, so now it waits like any other look.
      expect(await after(1)).toBe(1)
      looks.fail = false
      expect(await after(EVERY)).toBe(1)
      expect(updater.status).toEqual({ state: 'current' })
      looks.fail = true
      expect(await after(EVERY)).toBe(1)
      expect(await after(1)).toBe(1) // A new failure gets its own second try.
    })

    it('waits with the second try while a game is open', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      let free = true
      const { updater, looks, after } = watched(() => free)
      looks.fail = true
      await updater.check()
      free = false
      expect(await after(3)).toBe(0)
      free = true
      expect(await after(1)).toBe(1)
    })

    it('leaves a downloaded update alone', async () => {
      const { updater, auto } = setup()
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      const checks = vi.spyOn(auto, 'checkForUpdates')
      await updater.check()
      updater.watch()
      vi.advanceTimersByTime(CHECK_EVERY_MS * 3)
      expect(checks).toHaveBeenCalledTimes(1)
      expect(updater.status).toEqual({ state: 'ready', version: '2.0.0' })
    })

    it('never looks where updating is unavailable', async () => {
      const { looks, after } = watched(() => true, false)
      expect(vi.getTimerCount()).toBe(0)
      expect(await after(EVERY * 2)).toBe(0)
      expect(looks.count).toBe(0)
    })
  })
})

describe('a game named on the command line', () => {
  it('reads back what a shortcut says', () => {
    for (const id of ['steam:570', 'epic:Some Name', 'manual:a-b', "x'%&\"ü", 'x'.repeat(500)]) expect(readPlay(['Obsidian.exe', '--hidden', playArg(id)])).toBe(id)
    expect(playArg('epic:A B')).toBe('--play=epic%3AA%20B')
  })

  it('takes nothing that is not clear', () => {
    for (const argv of [[], ['steam:570'], ['--play=a', '--play=a'], ['--play=%E0%A4%A'], ['--play='], [playArg('x'.repeat(501))], ['--play'], ['obsidian://play/a']]) {
      expect(readPlay(argv), String(argv)).toBeNull()
    }
  })
})

describe('desktop shortcuts', () => {
  const game = { id: 'epic:A B', title: 'Rock: "Roll"?', store: 'epic', exe: undefined } as const
  it('makes a name Windows allows', () => {
    expect(['A: B/C', 'Dots...', '???', 'CON', 'com1.txt', 'Console', ' \u0007x\u0000 ', '', '..', 'Ü™ 7'].map(safeName))
      .toEqual(['A B C', 'Dots', 'Game', 'Game', 'Game', 'Console', 'x', 'Game', 'Game', 'Ü™ 7'])
    expect([...safeName('🎮'.repeat(150))]).toHaveLength(100)
    expect(safeName(`${'x'.repeat(99)}. y`)).toBe('x'.repeat(99))
  })

  it('uses one that is there already, and never writes over another', async () => {
    const names = (): string[] => Object.keys(fake.state.links).map((path) => path.slice(dir.length + 1))
    writeFileSync(join(dir, 'Rock Roll.lnk'), 'something else')
    await createShortcut(game)
    await createShortcut(game)
    expect(names()).toEqual(['Rock Roll (2).lnk'])
    expect(Object.values(fake.state.links)).toMatchObject([{ target: process.execPath, args: '--play=epic%3AA%20B', icon: process.execPath }])
    await createShortcut({ ...game, id: 'epic:other' })
    expect(names()).toEqual(['Rock Roll (2).lnk', 'Rock Roll (3).lnk'])
  })

  it('starts the portable file, and shows the icon of the game', async () => {
    vi.stubEnv('PORTABLE_EXECUTABLE_FILE', 'E:\\Obsidian.exe')
    const exe = join(dir, 'game.exe')
    writeFileSync(exe, '')
    await createShortcut({ ...game, exe })
    await createShortcut({ ...game, id: 'steam:1', title: 'Steam one', store: 'steam', exe })
    expect(Object.values(fake.state.links)).toMatchObject([{ target: 'E:\\Obsidian.exe', icon: exe }, { icon: 'E:\\Obsidian.exe' }])
  })

  it('refuses in a development copy, and in one with its data elsewhere', async () => {
    fake.state.app.isPackaged = false
    await expect(createShortcut(game)).rejects.toThrow(/can't make shortcuts/)
    fake.state.app.isPackaged = true
    vi.stubEnv('OBSIDIAN_DATA_DIR', dir)
    await expect(createShortcut(game)).rejects.toThrow(/can't make shortcuts/)
    expect(fake.state.links).toEqual({})
  })
})

describe('the taskbar menu', () => {
  const games = [
    { id: 'a:1', title: 'A', lastPlayed: 3 }, { id: 'b', title: 'B', lastPlayed: 2 }, { id: 'c', title: 'C', lastPlayed: 1, hidden: true }
  ].map((g) => ({ store: 'epic', installed: true, hidden: false, ...g })) as Game[]

  it('lists recent games without hidden ones and ones taken off it', async () => {
    expect(await jumpItems(games, [])).toMatchObject([{ title: 'A', args: '--play=a%3A1', description: 'Play A' }, { title: 'B' }])
    expect((await jumpItems(games, [{ args: playArg('a:1') }])).map((i) => i.title)).toEqual(['B'])
  })

  it('asks Windows only when the list or the language has changed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const list = new JumpList()
    await list.update(games)
    await list.update(games.map((g) => ({ ...g, playtimeMin: 5 })))
    expect(fake.state.jumps).toHaveLength(1)
    setLanguage('de', 'en')
    fake.state.jumpResult = 'error'
    await list.update(games)
    expect(fake.state.jumps[1]).toMatchObject([{ type: 'custom', name: 'Zuletzt gespielt', items: [{}, {}] }])
    expect(errors).toHaveBeenCalledTimes(1)
    await list.update([])
    expect(fake.state.jumps[2]).toBeNull()
    vi.stubEnv('OBSIDIAN_DATA_DIR', dir)
    await list.update(games)
    expect(fake.state.jumps).toHaveLength(3)
  })
})

describe('what Windows shows of the jobs', () => {
  const job = (over: Partial<Task> = {}): Task => ({ id: '1', gameId: 'a', title: 'Hades', kind: 'install', status: 'running', ...over })
  const setup = () => {
    const window = { bars: [] as [number, unknown][], focused: false, gone: false, isDestroyed: () => window.gone, isFocused: () => window.focused,
      setProgressBar: (value: number, options?: { mode: string }) => void window.bars.push([value, options?.mode]) }
    const said: string[] = []
    const settings = { awake: true }
    const activity = new Activity({ window: () => window as never, tray: { setStatus: (text) => void said.push(text) }, keepAwake: () => settings.awake })
    return { window, said, settings, activity, blockers: () => fake.state.blockers.size }
  }

  it('goes by the state of the queue', () => {
    const of = (...tasks: Partial<Task>[]) => activityOf(tasks.map(job))
    expect(of()).toEqual({ awake: false, mode: 'none', value: 0, title: '' })
    expect(of({ percent: 45.4 })).toEqual({ awake: true, mode: 'normal', value: 0.45, title: 'Hades' })
    expect(of({})).toMatchObject({ awake: true, mode: 'indeterminate' })
    expect(of({ status: 'failed' }, { percent: 5 })).toMatchObject({ awake: true, mode: 'normal' })
    expect(of({ status: 'failed' }, { status: 'queued' })).toMatchObject({ awake: false, mode: 'error' })
    expect(of({ status: 'paused', percent: 30 })).toMatchObject({ awake: false, mode: 'paused', value: 0.3, title: '' })
    expect(of({ status: 'queued', percent: 30, waitingFor: 'game' })).toMatchObject({ awake: false, mode: 'paused' })
    for (const status of ['queued', 'paused', 'done'] as const) expect(of({ status })).toMatchObject({ awake: false, mode: 'none' })
  })

  it('keeps the PC awake once, and always lets it go', () => {
    const { activity, blockers, settings } = setup()
    for (const end of [{ status: 'failed' }, { status: 'paused' }, { status: 'done' }, { status: 'queued', waitingFor: 'game' }] as Partial<Task>[]) {
      for (const percent of [1, 2, 3]) activity.update([job({ percent })])
      expect(blockers()).toBe(1)
      activity.update([job(end)])
      expect(blockers()).toBe(0)
    }
    expect(fake.state.blocked).toBe(4)
    activity.update([job()])
    settings.awake = false
    activity.update()
    expect(blockers()).toBe(0)
    settings.awake = true
    activity.update()
    expect(blockers()).toBe(1)
    activity.stop()
    activity.update([job()])
    expect(blockers()).toBe(0)
  })

  it('tells Windows only what is new, and shows a failure until it is seen', () => {
    const { activity, window, said } = setup()
    for (const percent of [45, 45.1, 45.2]) activity.update([job({ percent })])
    expect(window.bars).toEqual([[0.45, 'normal']])
    expect(said).toEqual(['Obsidian: Hades, 45%'])
    activity.shown()
    expect(window.bars).toHaveLength(2)
    activity.update([job({ status: 'failed' })])
    expect([window.bars.at(-1), said.at(-1)]).toEqual([[1, 'error'], ''])
    activity.focused()
    expect(window.bars.at(-1)).toEqual([-1, undefined])
    activity.update([job()])
    activity.update([job({ status: 'failed' })]) // Failed anew.
    expect(window.bars.at(-1)).toEqual([1, 'error'])
    window.gone = true
    expect(() => activity.update([job({ percent: 9 })])).not.toThrow()
    activity.stop()
  })

  it('gives a tray icon that comes later the present text, and never one too long', () => {
    const tray = new TrayControl({ onOpen() {}, onLaunch() {}, onQuit() {}, recent: () => [], icon: { onDark: '', onLight: '' }, hintFile: join(dir, 'hint') })
    tray.setStatus('x'.repeat(200))
    tray.apply(true)
    expect(fake.state.trays[0]!.tip).toBe('x'.repeat(120))
    tray.setStatus('')
    expect(fake.state.trays[0]!.tip).toBe('Obsidian')
  })

  it('names the games that have an update in one message', () => {
    expect(updatesMessage(['A'])).toEqual({ title: '1 game has an update', body: 'A' })
    expect(updatesMessage(['A', 'B'])).toEqual({ title: '2 games have an update', body: 'A, B' })
    expect(updatesMessage(Array(50).fill('Long name')).body).toHaveLength(150)
  })
})
