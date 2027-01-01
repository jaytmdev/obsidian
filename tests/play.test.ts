import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canSyncSaves, optionSupport, parseEnv } from '../src/shared/launch-support'
import type { Game } from '../src/shared/types'

const { openBattlenet, openExternal, startDetached, startTool, startElevated, startToolElevated } = vi.hoisted(() => ({
  openBattlenet: vi.fn(async (_exe: string) => {}),
  openExternal: vi.fn(async (_uri: string) => {}),
  startDetached: vi.fn(async (..._: unknown[]) => {}),
  startTool: vi.fn(async (..._: unknown[]) => {}),
  startElevated: vi.fn(async (..._: unknown[]) => {}),
  startToolElevated: vi.fn(async (..._: unknown[]) => {})
}))
/** Paths Windows was asked about in a way that holds everything up, and those on a PC that is switched off. */
const disk = vi.hoisted(() => ({ blocking: [] as string[], away: '' }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const realpathSync = Object.assign((path: string) => real.realpathSync(path), {
    native: (path: string) => { disk.blocking.push(path); return real.realpathSync.native(path) }
  })
  return { ...real, realpathSync, default: { ...real, realpathSync } }
})
vi.mock('../src/main/stores/local', async (original) => {
  const real = await original<typeof import('../src/main/stores/local')>()
  return { ...real, answers: async (path: string) => !(disk.away && path.startsWith(disk.away)) && real.answers(path) }
})
vi.mock('electron', () => ({ shell: { openExternal } }))
vi.mock('../src/main/stores/battlenet', () => ({ openBattlenet }))
vi.mock('../src/main/exec', async (original) => ({ ...(await original<object>()), startDetached, startTool }))
vi.mock('../src/main/elevate', async (original) => ({ ...(await original<object>()), startElevated, startToolElevated }))

import { installUri, launchGame, storePage, uninstallUri } from '../src/main/launch'
import { afterGame, checkStep, isBusy, lostGame, playGame, runStep, whileBusy, type PlayHooks } from '../src/main/play'
import { gameProcesses, parseProcesses, SessionTracker, WindowsProbe, type RunningProcess } from '../src/main/sessions'
import type { Helpers } from '../src/main/stores/helpers'

const { regQuery, run, startTool: realStartTool, ToolError, withEnv } = await vi.importActual<typeof import('../src/main/exec')>('../src/main/exec')

const game = (over: Partial<Game> = {}): Game => ({
  id: 'manual:1', store: 'manual', appId: '1', title: 'Foo', installed: true,
  exe: 'C:\\Games\\Foo\\foo.exe', installPath: 'C:\\Games\\Foo',
  favorite: false, hidden: false, collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0,
  ...over
})
const helpers = {
  locate: async (id: string) => `C:\\tools\\${id}.exe`,
  env: () => ({ LEGENDARY_CONFIG_PATH: 'C:\\obsidian' })
} as unknown as Helpers

let dir: string
beforeEach(() => {
  vi.clearAllMocks()
  startDetached.mockImplementation(async () => {})
  // Legal in a folder name, and all of it means something to cmd or PowerShell.
  dir = join(mkdtempSync(join(tmpdir(), 'obsidian-play-')), "a & b %PATH% ^ (it's) !x! [y] $z")
  mkdirSync(dir)
})
afterEach(() => {
  vi.useRealTimers()
  // A program left open on purpose holds its folder for a few seconds.
  rmSync(join(dir, '..'), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

describe('environment lines', () => {
  it('reads names and values, skipping blanks and comments', () => {
    expect(parseEnv('\r\n# note\r\nA=1\n  B = x=y z \nC=')).toEqual({ A: '1', B: 'x=y z', C: '' })
  })
  it.each([
    ['A=1\nnonsense', /line 2 \("nonsense"\)/],
    ['=x', /line 1/],
    ['A B=x', /line 1/],
    ['Path=a\n\npath=b', /line 3.*already set/],
    ['LEGENDARY_CONFIG_PATH=x', /Obsidian needs/]
  ])('refuses %j and names the line', (text, message) => expect(() => parseEnv(text)).toThrow(message))

  it('replaces a variable whatever its case', () => {
    const env = withEnv({ pAtH: 'only' })
    expect(Object.entries(env).filter(([k]) => k.toLowerCase() === 'path')).toEqual([['pAtH', 'only']])
  })
})

describe('starting', () => {
  it('knows which games options can reach', () => {
    const both = { env: true, runAsAdmin: true }
    const none = { env: false, runAsAdmin: false }
    expect(optionSupport(game())).toEqual(both)
    expect(optionSupport(game({ store: 'epic', helper: 'legendary', exe: undefined }))).toEqual(both)
    expect(optionSupport(game({ store: 'steam', exe: 'C:\\Steam\\steam.exe' }))).toEqual(none)
    expect(optionSupport(game({ store: 'ubisoft', launchUri: 'uplay://launch/1/0' }))).toEqual(none)
    expect([canSyncSaves(game({ helper: 'gogdl' })), canSyncSaves(game({ helper: 'nile' }))]).toEqual([true, false])
  })

  it('passes environment and arguments on, elevated when asked', async () => {
    await launchGame(game({ args: '-w "a b"', options: { env: 'A=1' } }), helpers)
    expect(startDetached).toHaveBeenCalledWith('C:\\Games\\Foo\\foo.exe', ['-w', 'a b'], { cwd: undefined, env: { A: '1' } })
    await launchGame(game({ options: { env: 'A=1', runAsAdmin: true } }), helpers)
    expect(startElevated).toHaveBeenCalledWith('C:\\Games\\Foo\\foo.exe', [], { cwd: undefined, env: { A: '1' } })
    expect(startDetached).toHaveBeenCalledTimes(1)
  })

  it('gives a store tool both its own sign-in and the game environment', async () => {
    const epic = game({ store: 'epic', helper: 'legendary', appId: 'Fir', options: { env: 'A=1' } })
    await launchGame(epic, helpers)
    const env = { A: '1', LEGENDARY_CONFIG_PATH: 'C:\\obsidian' }
    expect(startTool).toHaveBeenCalledWith('C:\\tools\\legendary.exe', ['launch', 'Fir'], { env, watchMs: 60_000 })
    await launchGame({ ...epic, options: { env: 'A=1', runAsAdmin: true } }, helpers)
    expect(startToolElevated).toHaveBeenCalledWith('C:\\tools\\legendary.exe', ['launch', 'Fir'], { env, watchMs: 60_000 })
  })

  it('keeps a store tool from taking the arguments meant for the game', async () => {
    const args = '-high -borderless --json --language=de'
    const own = ['--', '-high', '-borderless', '--json', '--language=de']
    await launchGame(game({ store: 'epic', helper: 'legendary', appId: 'Fir', args }), helpers)
    await launchGame(game({ store: 'amazon', helper: 'nile', appId: 'Oak', args, options: { runAsAdmin: true } }), helpers)
    expect(startTool.mock.calls[0]![1]).toEqual(['launch', 'Fir', ...own])
    expect(startToolElevated.mock.calls[0]![1]).toEqual(['launch', 'Oak', ...own])
  })

  it.each([
    "[cli] INFO: Logging in...\n[Core] ERROR: HTTP request for login failed: ConnectionError(MaxRetryError('x')), please try again later.\n[cli] ERROR: Login failed, cannot continue!",
    "[Core] ERROR: HTTP request for login failed: HTTPError('503 Server Error: Unavailable'), please try again later.\n[cli] ERROR: Login failed, cannot continue!",
    "Traceback (most recent call last):\nrequests.exceptions.ReadTimeout: timed out\n[PYI-12:ERROR] Failed to execute script 'cli' due to unhandled exception!"
  ])('starts an Epic game offline when Epic cannot be reached (%#)', async (said) => {
    startTool.mockRejectedValueOnce(new ToolError(said))
    await launchGame(game({ store: 'epic', helper: 'legendary', appId: 'Fir', args: '-w' }), helpers)
    expect(startTool.mock.calls.map((c) => c[1])).toEqual([['launch', 'Fir', '--', '-w'], ['launch', 'Fir', '--offline', '--', '-w']])
  })

  it.each([
    "[Core] WARNING: Checking for Legendary updates failed: ConnectionError('x')\n[cli] ERROR: Game is out of date, please update or launch with update check skipping!",
    '[Core] ERROR: Stored credentials are no longer valid! Please login again.\n[cli] ERROR: Login failed, cannot continue!'
  ])('does not hide other Epic failures by going offline (%#)', async (said) => {
    startTool.mockRejectedValueOnce(new ToolError(said))
    await expect(launchGame(game({ store: 'epic', helper: 'legendary' }), helpers)).rejects.toThrow(/out of date|Login failed/)
    expect(startTool).toHaveBeenCalledOnce()
  })

  it('asks Windows for approval when the program itself needs it', async () => {
    startDetached.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'EACCES' }))
    await launchGame(game(), helpers)
    expect(startElevated).toHaveBeenCalledOnce()
  })

  it('refuses options that would be ignored', async () => {
    const steam = game({ store: 'steam', exe: 'C:\\Steam\\steam.exe', options: { env: 'A=1', runAsAdmin: true } })
    await expect(launchGame(steam, helpers)).rejects.toThrow(/Steam starts Foo itself.*environment.*administrator/)
    await launchGame({ ...steam, options: { env: '# only a note' } }, helpers)
    expect(startDetached).toHaveBeenCalledOnce()
  })

  it('starts Xbox games through Explorer with one argument', async () => {
    const uri = 'shell:AppsFolder\\Studio.Game-1_8wekyb3d8bbwe!Game.Main'
    await launchGame(game({ store: 'xbox', exe: undefined, launchUri: uri }), helpers)
    expect(startDetached).toHaveBeenCalledWith(expect.stringMatching(/\\explorer\.exe$/i), [uri])
    expect(openExternal).not.toHaveBeenCalled()
  })

  it.each([
    'shell:AppsFolder\\..\\evil.exe',
    'shell:AppsFolder\\Studio.Game_8wekyb3d8bbwe!App /select,C:\\x',
    'shell:Startup',
    'file:///C:/Windows/System32/calc.exe',
    'https://example.com',
    'ms-msdt:/id',
    'C:\\x.exe',
    'steam://run/1" -x'
  ])('refuses to open %s', async (launchUri) => {
    await expect(launchGame(game({ store: 'xbox', launchUri }), helpers)).rejects.toThrow(/doesn't trust/)
    expect(openExternal).not.toHaveBeenCalled()
    expect(startDetached).not.toHaveBeenCalled()
    expect(installUri(game({ installUri: launchUri }))).toBeNull()
  })

  it.each([
    'com.epicgames.launcher://apps/a%3Ab?action=launch&silent=true', 'uplay://launch/1/0', 'battlenet://Pro',
    'origin2://game/launch?offerIds=OFB-EAST:1', 'ms-xbl-38616e6e:'
  ])('opens %s', async (launchUri) => {
    await launchGame(game({ store: 'epic', launchUri }), helpers)
    expect(openExternal).toHaveBeenCalledWith(launchUri)
    expect(installUri(game({ installUri: launchUri }))).toBe(launchUri)
  })

  it('has Battle.net open before asking it for a game, and offers it no options', async () => {
    const exe = 'C:\\Battle.net\\Battle.net.exe'
    const pro = game({ store: 'battlenet', exe, baseArgs: '"--exec=launch Pro"' })
    openBattlenet.mockImplementationOnce(async () => expect(startDetached).not.toHaveBeenCalled())
    await launchGame(pro, helpers)
    expect(openBattlenet).toHaveBeenCalledWith(exe)
    expect(startDetached).toHaveBeenCalledWith(exe, ['--exec=launch Pro'], expect.anything())
    expect(optionSupport(pro)).toEqual({ env: false, runAsAdmin: false })
  })

  it('has store and removal pages for EA, Battle.net and Xbox', () => {
    for (const store of ['ea', 'battlenet'] as const) {
      expect(storePage(game({ store }))).toMatch(/^https:\/\//)
      expect(uninstallUri(game({ store }))).toBe('ms-settings:appsfeatures')
    }
    expect(storePage(game({ store: 'xbox' }))).toMatch(/^https:\/\//)
    expect(uninstallUri(game({ store: 'xbox' }))).toBe('ms-windows-store://pdp/?PFN=1')
    expect(storePage(game({ store: 'xbox', title: 'A & B' }))).toContain('q=A%20%26%20B')
  })

  it('reports a store tool that gives up, and leaves one that keeps going', async () => {
    const node = process.execPath
    await expect(realStartTool(node, ['-e', 'console.error("ERROR: Game is out of date"); process.exit(1)'])).rejects.toThrow('Game is out of date')
    await expect(realStartTool(node, ['-e', 'console.error("[cli] ERROR: Not signed in")'])).rejects.toThrow('Not signed in')
    await realStartTool(node, ['-e', 'console.log("fine")'])
    await realStartTool(node, ['-e', 'setTimeout(() => {}, 1500)'], { watchMs: 200 })
  }, 20_000)
})

describe('reading the registry', () => {
  // Making a key would change the registry, so this uses one Windows has.
  it('gets every letter right, whatever code page the PC uses', async () => {
    const key = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
    const script = `[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
Get-ChildItem 'Registry::${key}' -Recurse | ForEach-Object { $_.GetValue('DisplayName') } | Where-Object { $_ -match '[^\\x00-\\x7f]' }; exit 0`
    const real = (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])).stdout
    const text = await regQuery(key)
    expect(text).toMatch(/^HKEY_LOCAL_MACHINE/m)
    // Nothing to compare on a PC where every name is plain.
    for (const name of real.split(/\r?\n/).filter(Boolean)) expect(text).toContain(name)
    expect(await regQuery('HKCU\\Software\\Obsidian no such key')).toBe('')
    expect(await regQuery('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', ['/v', 'CurrentBuild'])).toMatch(/REG_SZ\s+\d+/)
  }, 30_000)
})

describe('steps before and after', () => {
  const file = (name: string, text: string): string => {
    const path = join(dir, name)
    writeFileSync(path, text)
    return path
  }

  it('runs batch files and scripts from awkward folders and waits for them', async () => {
    await runStep(checkStep(file('one & two.bat', '@ping -n 2 127.0.0.1 >nul\r\n@echo ran> "%~dp0bat.txt"\r\n'), 'before'))
    expect(existsSync(join(dir, 'bat.txt'))).toBe(true)
    await runStep(checkStep(file("it's.ps1", 'Set-Content -LiteralPath "$PSScriptRoot\\ps.txt" ran'), 'before'))
    expect(readFileSync(join(dir, 'ps.txt'), 'utf8').trim()).toBe('ran')
  }, 30_000)

  it('does not run a command hidden in a file name', async () => {
    const path = file('x & echo hacked> hacked.txt & rem .cmd'.replace('>', ''), '@exit /b 0')
    await runStep(path)
    await runStep(file('%OBSIDIAN_STEP%&mkdir hacked.cmd', '@exit /b 0'))
    expect(existsSync(join(dir, 'hacked'))).toBe(false)
  }, 30_000)

  it('fails on an error code', async () => {
    await expect(runStep(file('bad.cmd', '@exit /b 3'))).rejects.toThrow(/error 3/)
    await expect(runStep(file('bad.ps1', 'throw "no"'))).rejects.toThrow(/error 1/)
  }, 30_000)

  it('stops a step that runs too long, and what it started', async () => {
    const path = file('slow.bat', '@cmd /d /c "ping -n 4 127.0.0.1 >nul & echo late> late.txt"\r\n')
    await expect(runStep(path, 500)).rejects.toThrow(/hadn't finished/)
    await new Promise((r) => setTimeout(r, 4_000))
    expect(existsSync(join(dir, 'late.txt'))).toBe(false)
  }, 30_000)

  it('is not held up by a program the step leaves open', async () => {
    const started = Date.now()
    await runStep(file('leaves.bat', '@start "" /b /d "%SystemRoot%" ping -n 7 127.0.0.1\r\n'))
    expect(Date.now() - started).toBeLessThan(4_000)
  }, 30_000)

  it('only takes full paths to programs and scripts that exist', () => {
    expect(() => checkStep('step.bat', 'before')).toThrow(/full path/)
    expect(() => checkStep('\\step.bat', 'before')).toThrow(/full path/)
    expect(() => checkStep('C:\\a.bat" & calc.exe', 'before')).toThrow(/full path/)
    expect(() => checkStep(file('a.vbs', ''), 'after')).toThrow(/must be/)
    expect(() => checkStep(join(dir, 'none.bat'), 'after')).toThrow(/missing/)
    const path = file('ok.bat', '')
    expect(checkStep(` "${path}" `, 'before')).toBe(path)
  })
})

describe('playing', () => {
  let log: string[]
  let hooks: PlayHooks
  beforeEach(() => {
    log = []
    startDetached.mockImplementation(async () => void log.push('start'))
    startTool.mockImplementation(async () => void log.push(`start${existsSync(join(dir, 'ran.txt')) ? ' after step' : ''}`))
    hooks = {
      syncSaves: async () => void log.push('sync'),
      backupSaves: async () => {},
      note: (_, message) => void log.push(`note: ${message}`),
      report: (_, message) => void log.push(message)
    }
  })
  const step = (text = '@echo x> "%~dp0ran.txt"'): string => {
    const path = join(dir, 'step.bat')
    writeFileSync(path, text)
    return path
  }
  const epic = (options: Game['options']): Game => game({ store: 'epic', helper: 'legendary', options })

  it('syncs, runs the step, then starts', async () => {
    await playGame(epic({ autoSync: true, before: step() }), helpers, hooks)
    expect(log).toEqual(['sync', 'start after step'])
  })

  it('backs saves up before the game and after it, and never puts any back', async () => {
    hooks.backupSaves = async () => void log.push('backup')
    await playGame(epic({ autoBackupSaves: true, autoSync: true }), helpers, hooks)
    expect(log).toEqual(['sync', 'backup', 'start'])
    await afterGame(epic({ autoBackupSaves: true }), hooks)
    expect(log.at(-1)).toBe('backup')
    expect(Object.keys(hooks)).not.toContain('restoreSaves')
  })

  it('starts the game all the same when its backup fails, and says so', async () => {
    hooks.backupSaves = async () => { throw new Error('The drive is full') }
    await playGame(epic({ autoBackupSaves: true }), helpers, hooks)
    expect(log).toEqual([expect.stringMatching(/^note: .*weren't backed up.*The drive is full\.$/), 'start'])
  })

  it('does not start a game while its saves are being worked on, and closing waits for that', async () => {
    let release = (): void => {}
    const work = whileBusy('manual:1', () => new Promise<void>((r) => { release = r }))
    expect(isBusy('manual:1')).toBe(true)
    await expect(playGame(epic({}), helpers, hooks)).rejects.toThrow(/still busy/)
    await expect(whileBusy('manual:1', async () => {})).rejects.toThrow(/still busy/)
    release()
    await work
    await expect(whileBusy('manual:1', async () => { throw new Error('no') })).rejects.toThrow('no')
    await playGame(epic({}), helpers, hooks)
    expect(log).toEqual(['start'])

    vi.resetModules() // Closing can't be undone, so use a copy of the module.
    const play = await import('../src/main/play')
    const last = play.whileBusy('a', () => new Promise<void>((r) => { release = r }))
    let closed = false
    const closing = play.finishPlaying().then(() => { closed = true })
    await new Promise((r) => setTimeout(r, 30))
    expect(closed).toBe(false)
    release()
    await Promise.all([last, closing])
    await expect(play.whileBusy('a', async () => {})).rejects.toThrow(/closing/)
  })

  it('does not start on saves that failed to sync', async () => {
    hooks.syncSaves = async () => { throw new Error('No connection') }
    await expect(playGame(epic({ autoSync: true, before: step() }), helpers, hooks)).rejects.toThrow(/No connection\. .*turn off/)
    expect(existsSync(join(dir, 'ran.txt'))).toBe(false)
    expect(log).toEqual([])
  })

  it('does not start when the step fails', async () => {
    await expect(playGame(epic({ before: step('@exit /b 2') }), helpers, hooks)).rejects.toThrow(/wasn't started.*error 2/)
    expect(log).toEqual([])
  })

  it('finds a bad option before doing anything', async () => {
    await expect(playGame(epic({ autoSync: true, before: step(), env: 'oops' }), helpers, hooks)).rejects.toThrow(/line 1/)
    await expect(playGame(epic({ autoSync: true, after: 'C:\\none.bat' }), helpers, hooks)).rejects.toThrow(/missing/)
    expect(log).toEqual([])
  })

  it('does not start a game the user has called off meanwhile', async () => {
    await expect(playGame(game(), helpers, { ...hooks, calledOff: () => true })).rejects.toThrow(/because you stopped it/)
    expect(startDetached).not.toHaveBeenCalled()
    expect(isBusy()).toBe(false)
  })

  it('refuses a second start while the first is under way, then allows it', async () => {
    let release = (): void => {}
    hooks.syncSaves = () => new Promise((r) => { release = r })
    const first = playGame(epic({ autoSync: true }), helpers, hooks)
    await expect(playGame(epic({}), helpers, hooks)).rejects.toThrow(/still busy/)
    release()
    await first
    await playGame(epic({}), helpers, hooks)
    expect(log).toEqual(['start', 'start'])
  })

  it('counts as busy until the closing sync is done, and lets Obsidian wait for it', async () => {
    vi.resetModules() // Closing can't be undone, so use a copy of the module.
    const play = await import('../src/main/play')
    let release = (): void => {}
    hooks.syncSaves = () => new Promise((r) => { release = r })
    const tidying = play.afterGame(epic({ autoSync: true }), hooks)
    expect([play.isBusy('manual:1'), play.isBusy('manual:2'), play.isBusy()]).toEqual([true, false, true])
    let closed = false
    const closingDown = play.finishPlaying().then(() => { closed = true })
    await new Promise((r) => setTimeout(r, 50))
    expect(closed).toBe(false)
    release()
    await Promise.all([tidying, closingDown])
    expect(play.isBusy()).toBe(false)
    await expect(play.playGame(epic({}), helpers, hooks)).rejects.toThrow(/closing/)
    expect(log).toEqual([])
    const stuck = play.afterGame(epic({ autoSync: true }), hooks)
    await play.finishPlaying(50)
    expect(play.isBusy()).toBe(true)
    release()
    await stuck
  })

  it('still syncs when the step after fails, and reports both failures without throwing', async () => {
    await afterGame(epic({ autoSync: true, after: step('@exit /b 4') }), hooks)
    expect(log).toEqual([expect.stringMatching(/step after Foo failed.*error 4/), 'sync'])
    hooks.syncSaves = async () => { throw new Error('offline') }
    await afterGame(epic({ autoSync: true }), hooks)
    expect(log.at(-1)).toMatch(/didn't sync: offline\./)
  })

  it('leaves saves alone when the option is off or the store syncs its own', async () => {
    await afterGame(epic({}), hooks)
    await afterGame(game({ options: { autoSync: true } }), hooks)
    lostGame(epic({}), hooks)
    expect(log).toEqual([])
    lostGame(epic({ autoSync: true }), hooks)
    expect(log).toHaveLength(1)
  })
})

describe('session tracking', () => {
  const proc = (path: string, pid = 100, parent = 1, family = ''): RunningProcess => ({ pid, parent, path: path.toLowerCase(), family })
  const store = (over: Partial<Game> = {}): Game => game({ id: 'epic:1', store: 'epic', installPath: 'C:\\Games\\Foo', ...over })
  let now: RunningProcess[] | null
  let steam: string | null
  let ended: [string, number][]
  let lost: string[]
  let stop: ReturnType<typeof vi.fn<() => void>>
  let roots: string[]
  let kills: string[]
  /** Lists to give out one after another, before `now` stays as it is. */
  let next: RunningProcess[][]
  /** What a kill does to the list of processes. */
  let onKill: (args: string) => void
  let denied: number[]
  let tracker: SessionTracker
  /** What was told, in order. */
  let told: string[]
  let ticks: number
  /** Processes that are gone, though no look has found out yet. Undefined for a PC that can't be asked. */
  let dead: Set<number> | undefined
  const pass = (seconds: number): Promise<unknown> => vi.advanceTimersByTimeAsync(seconds * 1000)
  /** Playtime in seconds, which polling can put out by a few. */
  const about = (seconds: number): unknown =>
    expect.toSatisfy((n: number) => Math.abs(n - seconds) < 12, `about ${seconds}`)

  beforeEach(() => {
    vi.useFakeTimers()
    now = []
    steam = null
    ended = []
    lost = []
    roots = []
    kills = []
    next = []
    onKill = () => {}
    denied = []
    told = []
    ticks = 0
    dead = undefined
    stop = vi.fn<() => void>()
    tracker = new SessionTracker(
      {
        onChange: () => void told.push('change'),
        onTick: () => void ticks++,
        onEnd: (id, from, to) => { told.push('end'); ended.push([id, (to - from) / 1000]) },
        onLost: (id) => lost.push(id),
        installPaths: () => roots
      },
      {
        processes: async () => {
          now = next.shift() ?? now
          if (!now) throw new Error('no list')
          return now
        },
        steamApp: async () => steam,
        stop,
        get alive() {
          return dead && ((pids: Iterable<number>) => [...pids].some((pid) => !dead!.has(pid)))
        }
      },
      {
        taskkill: async (args) => { kills.push(args.join(' ')); onKill(args.join(' ')) },
        allowed: (pid) => !denied.includes(pid)
      }
    )
  })

  it('times a game from when it appears to when it closes', async () => {
    tracker.begin(store())
    await pass(30)
    expect(tracker.state()).toEqual({ 'epic:1': 'starting' })
    now = [proc('C:\\Games\\Foo\\bin\\foo.exe')]
    await pass(600)
    expect(tracker.state()).toEqual({ 'epic:1': 'running' })
    now = []
    await pass(30)
    expect(ended).toEqual([['epic:1', about(600)]])
    expect(tracker.state()).toEqual({})
    expect(stop).toHaveBeenCalled()
  })

  it('waits when a launcher exits before the game appears', async () => {
    tracker.begin(store())
    now = [proc('C:\\Games\\Foo\\launcher.exe')]
    await pass(8)
    now = []
    await pass(30)
    expect(ended).toEqual([])
    now = [proc('C:\\Games\\Foo\\foo.exe', 200)]
    await pass(300)
    now = []
    await pass(30)
    expect(ended).toEqual([['epic:1', about(340)]])
  })

  it('stops showing a slow start after a while, but still notices the game', async () => {
    tracker.begin(store())
    await pass(200)
    expect(tracker.state()).toEqual({})
    now = [proc('C:\\Games\\Foo\\foo.exe')]
    await pass(10)
    expect(tracker.state()).toEqual({ 'epic:1': 'running' })
    tracker.begin(store({ id: 'epic:2', installPath: 'C:\\Games\\Bar' }))
    await pass(1_000)
    expect(lost).toEqual(['epic:2'])
  })

  it('knows to the second how long a game has been open, and when it closed', async () => {
    dead = new Set()
    now = [proc('C:\\Games\\Foo\\foo.exe', 7)]
    tracker.begin(store())
    expect(tracker.played()).toEqual({})
    await pass(1)
    const from = Date.now()
    expect(tracker.played()).toEqual({ 'epic:1': 0 })
    expect(tracker.opened()).toEqual({ 'epic:1': from })
    await pass(42)
    expect(tracker.played()).toEqual({ 'epic:1': 42 })
    expect(ticks).toBe(42)
    await pass(0.5) // Never ahead of the last time the game was found.
    expect(tracker.played()).toEqual({ 'epic:1': 42 })
    await pass(60.5)
    dead.add(7) // Gone, three seconds before the next look.
    now = []
    await pass(60)
    expect(ended).toEqual([['epic:1', 103]])
    expect(tracker.played()).toEqual({})
    // Whoever hears that it closed can already count its time.
    expect(told.slice(-2)).toEqual(['end', 'change'])
    const before = ticks
    await pass(10)
    expect(ticks).toBe(before)
  })

  it('counts on between looks for a game whose processes cannot be asked after', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe')]
    tracker.begin(store())
    await pass(1)
    await pass(23.5) // By now it looks every five seconds, and the last look was a while ago.
    expect(tracker.played()).toEqual({ 'epic:1': 23 })
    expect(ticks).toBe(23)
  })

  it('leaves out time asleep second by second too', async () => {
    dead = new Set()
    now = [proc('C:\\Games\\Foo\\foo.exe')]
    tracker.begin(store())
    await pass(301)
    vi.setSystemTime(Date.now() + 8 * 3600_000)
    await pass(1) // The first pulse after waking counts nothing, as only a look can tell what happened meanwhile.
    expect(tracker.played()['epic:1']).toBeLessThan(306)
    await pass(299)
    expect(tracker.played()).toEqual({ 'epic:1': about(600) })
    now = []
    dead.add(100)
    await pass(30)
    expect(ended).toEqual([['epic:1', about(600)]])
  })

  it('leaves out time asleep', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe')]
    tracker.begin(store())
    await pass(300)
    vi.setSystemTime(Date.now() + 8 * 3600_000)
    await pass(300)
    now = []
    await pass(30)
    expect(ended).toEqual([['epic:1', about(600)]])
  })

  it('does not end a game when a look fails', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe')]
    tracker.begin(store())
    await pass(100)
    now = null
    await pass(100)
    expect(tracker.state()).toEqual({ 'epic:1': 'running' })
  })

  it('follows several games at once, including two from Steam', async () => {
    const a = game({ id: 'steam:1', store: 'steam', appId: '1', exe: 'C:\\Steam\\steam.exe', installPath: 'C:\\Steam\\common\\A' })
    tracker.begin(a)
    tracker.begin({ ...a, id: 'steam:2', appId: '2', installPath: 'C:\\Steam\\common\\B' })
    steam = '2' // Steam only names the last one.
    now = [proc('C:\\Steam\\common\\A\\a.exe', 1), proc('C:\\Steam\\common\\B\\b.exe', 2)]
    await pass(120)
    expect(tracker.state()).toEqual({ 'steam:1': 'running', 'steam:2': 'running' })
    steam = null
    now = [now[0]!]
    await pass(30)
    expect(ended.map(([id]) => id)).toEqual(['steam:2'])
    expect(tracker.state()).toEqual({ 'steam:1': 'running' })
  })

  it('shows a game being prepared without watching for it, and can call it off', async () => {
    tracker.prepare(store())
    await pass(400)
    expect(tracker.state()).toEqual({ 'epic:1': 'starting' })
    tracker.cancel('epic:1')
    expect(tracker.state()).toEqual({})
    expect(lost).toEqual([])
  })

  it('does not take a game in an inner folder for the outer one', async () => {
    const inner = proc('C:\\Games\\Foo\\Bar\\bar.exe')
    expect(gameProcesses([inner], store()).size).toBe(1)
    expect(gameProcesses([inner], store(), new Set(), ['C:\\Games\\Foo\\Bar', 'C:\\Games\\Foo']).size).toBe(0)
    expect(gameProcesses([inner], store({ installPath: 'C:\\Games\\Foo\\Bar' }), new Set(), ['C:\\Games\\Foo']).size).toBe(1)
    roots = ['C:\\Games\\Foo\\Bar']
    now = [inner]
    tracker.begin(store())
    await pass(20)
    expect(tracker.state()).toEqual({ 'epic:1': 'starting' })
  })

  it('knows an Xbox game by its package when its folder is protected', () => {
    const xbox = store({ store: 'xbox', installPath: undefined, launchUri: 'shell:AppsFolder\\Studio.Game_8wekyb3d8bbwe!App' })
    expect(gameProcesses([proc('', 5, 1, 'studio.game_8wekyb3d8bbwe')], xbox)).toEqual(new Set([5]))
    expect(gameProcesses([proc('', 5, 1, 'other_8wekyb3d8bbwe'), proc('', 6)], xbox).size).toBe(0)
  })

  it('finds a game whose folder is reached through a link', async () => {
    vi.useRealTimers()
    const real = join(dir, 'real')
    mkdirSync(real)
    symlinkSync(real, join(dir, 'link'), 'junction')
    // The temp folder may itself be under a short name, so ask Windows for the real one.
    now = [proc(join(realpathSync.native(real), 'foo.exe'))]
    await tracker.detectRunning([store({ installPath: join(dir, 'link') })])
    expect(tracker.state()).toEqual({ 'epic:1': 'running' })
    tracker.cancel('epic:1')
  })

  it('never waits for a PC that is switched off with everything else at a standstill', async () => {
    vi.useRealTimers()
    Object.assign(disk, { away: '\\\\nas\\', blocking: [] })
    const there = store({ id: 'epic:2', installPath: 'C:\\Games\\Here' })
    now = [proc('C:\\Games\\Here\\here.exe', 1), proc('\\\\nas\\games\\A\\a.exe', 2)]
    roots = ['\\\\nas\\games\\B', 'C:\\Games\\Here']
    await tracker.detectRunning([game({ exe: '\\\\nas\\games\\A\\a.exe' }), store({ installPath: '\\\\nas\\games\\B' }), there])
    disk.away = ''
    expect(disk.blocking).toEqual([])
    // Without an answer, the path as it was given still finds a game.
    expect(tracker.state()).toEqual({ 'manual:1': 'running', 'epic:2': 'running' })
    for (const id of ['manual:1', 'epic:2']) tracker.cancel(id)
  })

  it('takes twice as long for twice the games, not four times', async () => {
    vi.useRealTimers()
    const steps = async (count: number): Promise<number> => {
      const list = Array.from({ length: count }, (_, i) => store({ id: `epic:${count}-${i}`, installPath: `C:\\None\\${count}\\${i}` }))
      roots = list.map((g) => g.installPath!)
      const spy = vi.spyOn(String.prototype, 'replaceAll')
      await tracker.detectRunning(list)
      const { length } = spy.mock.calls
      spy.mockRestore()
      return length
    }
    now = [proc('C:\\Other\\x.exe')]
    expect(await steps(200)).toBeLessThan(2.5 * (await steps(100)))
  })

  it('follows what a manually added launcher starts, but nothing unrelated', () => {
    const manual = game()
    const launcher = proc('C:\\Games\\Foo\\foo.exe', 10)
    const child = proc('C:\\Games\\Foo\\bin\\real.exe', 11, 10)
    const browser = proc('C:\\Browser\\web.exe', 12, 10)
    const other = proc('C:\\Games\\Foo\\editor.exe', 13)
    const first = gameProcesses([launcher, child, browser, other], manual)
    expect(first).toEqual(new Set([10, 11]))
    expect(gameProcesses([child, browser, other], manual, first)).toEqual(new Set([11]))
    // It started and the launcher left between two looks.
    expect(gameProcesses([child], manual, new Set([10]))).toEqual(new Set([11]))
    expect(gameProcesses([child, other], manual)).toEqual(new Set())
  })

  it('counts only the game where its launcher stays open, each time it is started from there', async () => {
    const split = game({ exe: 'C:\\Games\\Foo\\launcher.exe', options: { gameExe: 'C:\\Games\\Foo\\real.exe' } })
    const launcher = proc('C:\\Games\\Foo\\launcher.exe', 10)
    const real = proc('C:\\Games\\Foo\\real.exe', 11, 10)
    now = [launcher]
    await tracker.detectRunning([split])
    await pass(3600)
    expect(tracker.state()).toEqual({}) // An hour in the launcher is no time played.
    for (const seconds of [600, 300]) {
      now = [launcher, real]
      await pass(seconds)
      expect(tracker.state()).toEqual({ 'manual:1': 'running' })
      now = [launcher]
      await pass(60)
      expect(tracker.state()).toEqual({})
    }
    expect(ended).toEqual([['manual:1', about(600)], ['manual:1', about(300)]])
    now = []
    await pass(30)
    expect(lost).toEqual([])
    expect(stop).toHaveBeenCalled() // With the launcher gone, nothing is looked for any more.
  })

  it('stops counting a launcher as soon as the game itself is chosen', async () => {
    const before = game({ exe: 'C:\\Games\\Foo\\launcher.exe' })
    now = [proc('C:\\Games\\Foo\\launcher.exe', 10)]
    await tracker.detectRunning([before])
    await pass(60)
    expect(tracker.state()).toEqual({ 'manual:1': 'running' })
    tracker.retarget({ ...before, options: { gameExe: 'C:\\Games\\Foo\\real.exe' } })
    await pass(60)
    expect(tracker.state()).toEqual({})
    tracker.cancel('manual:1')
  })

  it('asks only the game itself to close, and lets the session end as usual', async () => {
    const foo = proc('C:\\Games\\Foo\\foo.exe', 10)
    const launcher = proc('C:\\Games\\Foo\\upc.exe', 11, 10)
    const others = [launcher, proc('C:\\Steam\\steam.exe', 12), proc('C:\\Games\\Foo\\Inner\\in.exe', 13), proc(process.execPath, 14)]
    roots = ['C:\\Games\\Foo\\Inner']
    now = [foo, ...others]
    tracker.begin(store())
    await pass(300)
    onKill = () => { now = others.filter((p) => p !== launcher) }
    const stopping = tracker.stop('epic:1', false)
    await pass(1)
    expect(await stopping).toBe(true)
    expect(kills).toEqual(['/PID 10'])
    expect(tracker.state()).toEqual({ 'epic:1': 'running' })
    await pass(6) // At the next look, without the time a launcher is given.
    expect(ended).toEqual([['epic:1', about(300)]])
    expect(tracker.state()).toEqual({})
  })

  it('ends a game that stays open only when asked to, and spares a program that got its number', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe', 10), proc('C:\\Games\\Foo\\bin\\old.exe', 11)]
    tracker.begin(store())
    await pass(100)
    const asking = tracker.stop('epic:1', false)
    await pass(12)
    expect(await asking).toBe(false)
    expect(kills).toEqual(['/PID 10', '/PID 11'])
    kills = []
    onKill = () => { now = [] }
    // Number 11 goes to a program in another place between the first look and the kill.
    next = [now, [now[0]!, proc('C:\\Games\\Foo\\new.exe', 11)]]
    const forcing = tracker.stop('epic:1', true)
    await pass(1)
    expect(await forcing).toBe(true)
    expect(kills).toEqual(['/PID 10 /F'])
  })

  it('also ends what the game starts while it is being ended', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe', 10)]
    tracker.begin(store())
    await pass(100)
    onKill = (args) => { now = args.includes('10') ? [proc('C:\\Games\\Foo\\crash.exe', 20, 10)] : [] }
    const forcing = tracker.stop('epic:1', true)
    await pass(3)
    expect(await forcing).toBe(true)
    expect(kills).toEqual(['/PID 10 /F', '/PID 20 /F'])
  })

  it('says when it could not look for open games', async () => {
    vi.useRealTimers()
    now = null as unknown as RunningProcess[]
    expect(await tracker.detectRunning([store()])).toBe(false)
    now = []
    expect(await tracker.detectRunning([store()])).toBe(true)
  })

  it('gives the real start of a game that was open while the PC slept', async () => {
    const start = Date.now()
    let opened = 0
    const events = (tracker as unknown as { events: { onEnd: (...args: unknown[]) => void } }).events
    events.onEnd = (...args) => { opened = args[3] as number; ended.push([args[0] as string, ((args[2] as number) - (args[1] as number)) / 1000]) }
    now = [proc('C:\\Games\\Foo\\foo.exe')]
    tracker.begin(store())
    await pass(600)
    vi.setSystemTime(Date.now() + 9 * 3_600_000)
    await pass(600)
    now = []
    await pass(60)
    expect(ended).toEqual([['epic:1', about(1200)]])
    expect(opened - start).toBeLessThan(5000)
  })

  it('never ends a browser or a store app that the game started', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe', 10), proc('C:\\Epic\\EpicGamesLauncher.exe', 11, 10), proc('C:\\Browser\\web.exe', 12, 10)]
    tracker.begin(store())
    await pass(100)
    onKill = () => { now = [] }
    const forcing = tracker.stop('epic:1', true)
    await pass(1)
    expect(await forcing).toBe(true)
    expect(kills).toEqual(['/PID 10 /F'])
  })

  it('calls off a start, but leaves a game only Steam knows of to Steam', async () => {
    tracker.begin(store())
    tracker.prepare(store({ id: 'epic:2', installPath: 'C:\\Games\\Bar' }))
    expect(await tracker.stop('epic:1', false)).toBe(true)
    expect(await tracker.stop('epic:2', false)).toBe(true)
    expect(tracker.state()).toEqual({})
    const steamGame = game({ id: 'steam:1', store: 'steam', appId: '1', installPath: 'C:\\Steam\\common\\A' })
    tracker.begin(steamGame)
    steam = '1'
    await pass(20)
    await expect(tracker.stop('steam:1', false)).rejects.toThrow('Close it from Steam.')
    expect([kills, lost, ended]).toEqual([[], [], []])
    expect(tracker.state()).toEqual({ 'steam:1': 'running' })
  })

  it('says so when a game runs as administrator, or Windows gives no list', async () => {
    now = [proc('C:\\Games\\Foo\\foo.exe', 10)]
    denied = [10]
    tracker.begin(store())
    await pass(100)
    await expect(tracker.stop('epic:1', true)).rejects.toThrow(/running as administrator/)
    expect(kills).toEqual([])
    now = null
    await expect(tracker.stop('epic:1', true)).rejects.toThrow(/Try again/)
  })

  it('gives a slow PC more than one chance to answer', async () => {
    const probe = new WindowsProbe()
    const list = [proc('C:\\Games\\Foo\\foo.exe')]
    const ask = vi.spyOn(probe as unknown as { ask(): Promise<RunningProcess[]> }, 'ask')
    ask.mockRejectedValueOnce(new Error('slow')).mockRejectedValueOnce(new Error('slow')).mockResolvedValue(list)
    await expect(probe.processes()).rejects.toThrow('slow')
    await expect(probe.processes()).rejects.toThrow('slow')
    expect(await probe.processes()).toEqual(list)
  })

  it('gives one answer to those who ask at the same time', async () => {
    const probe = new WindowsProbe()
    const ask = vi.spyOn(probe as unknown as { ask(): Promise<RunningProcess[]> }, 'ask').mockImplementation(async () => [proc('C:\\a.exe')])
    const [one, two] = await Promise.all([probe.processes(), probe.processes()])
    expect(two).toBe(one)
    expect(ask).toHaveBeenCalledTimes(1)
    await probe.processes()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('makes do with a simpler list when the full one never works', async () => {
    vi.useRealTimers()
    const probe = new WindowsProbe()
    const ask = vi.spyOn(probe as unknown as { ask(): Promise<RunningProcess[]> }, 'ask').mockRejectedValue(new Error('blocked'))
    await expect(probe.processes()).rejects.toThrow('blocked')
    await expect(probe.processes()).rejects.toThrow('blocked')
    expect((await probe.processes()).some((p) => p.pid === process.pid)).toBe(true)
    await probe.processes()
    expect(ask).toHaveBeenCalledTimes(3)
    probe.stop()
    await expect(probe.processes()).rejects.toThrow('blocked')
  }, 60_000)

  it('reads the real process list from Windows', async () => {
    vi.useRealTimers()
    const probe = new WindowsProbe()
    const list = await probe.processes()
    expect(list.find((p) => p.pid === process.pid)).toMatchObject({ path: process.execPath.toLowerCase(), parent: process.ppid })
    // Runs as the system, so this one can't be opened.
    expect(list.some((p) => p.path.endsWith('\\lsass.exe'))).toBe(true)
    expect((await probe.processes()).length).toBeGreaterThan(10)
    probe.stop()
    expect(parseProcesses('5\t4\tC:\\A.exe\tFam\nend\n')).toEqual([{ pid: 5, parent: 4, path: 'c:\\a.exe', family: 'fam' }])
  }, 60_000)
})
