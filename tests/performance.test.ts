/** Measuring an open game and showing it over the game, with Windows, PresentMon and Electron replaced by stand-ins. */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const s = { windows: [] as any[], helpers: [] as any[], sample: '', display: { x: 0, y: 0, width: 1920, height: 1080 } }
  class Win {
    on: Record<string, (...args: any[]) => void> = {}
    bounds: unknown
    shown = false
    destroyed = false
    calls: unknown[] = []
    pictures: any[] = []
    url = ''
    webContents = {
      setWindowOpenHandler: () => {}, setZoomFactor: () => {}, on: (event: string, fn: () => void) => { this.on[event] = fn },
      send: (channel: string, picture: unknown) => { expect_(channel === 'overlay'); this.pictures.push(picture) }
    }
    constructor(readonly options: any) { s.windows.push(this); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height } }
    setIgnoreMouseEvents(on: boolean): void { this.calls.push(['through', on]) }
    setAlwaysOnTop(on: boolean, level: string): void { this.calls.push(['top', on, level]) }
    setBounds(bounds: unknown): void { this.bounds = bounds }
    loadURL = async (url: string): Promise<void> => { this.url = url }
    isVisible = (): boolean => this.shown
    isDestroyed = (): boolean => this.destroyed
    showInactive(): void { this.shown = true }
    show(): void { throw new Error('This would take the focus from the game.') }
    hide(): void { this.shown = false }
    destroy(): void { this.destroyed = true; this.shown = false }
  }
  const expect_ = (fine: boolean): void => { if (!fine) throw new Error('unexpected') }
  return { s, Win }
})
const s = fake.s
vi.mock('electron', () => ({
  BrowserWindow: fake.Win, app: { isPackaged: true }, protocol: {}, session: {},
  screen: { screenToDipRect: (_win: null, rect: unknown) => rect, getDisplayMatching: (r: { x: number }) => ({ bounds: r.x >= 1920 ? { x: 1920, y: 0, width: 2560, height: 1440 } : s.display }), getPrimaryDisplay: () => ({ bounds: s.display }) }
}))
vi.mock('../src/main/performance/counters', async (original) => {
  const real = await original<typeof import('../src/main/performance/counters')>()
  return { ...real, WindowsCounters: class {
    asked: number[][] = []
    stopped = 0
    constructor() { s.helpers.push(this) }
    pid = (): number => 900
    read = async (pids: number[]) => { this.asked.push(pids); return real.parseCounters(s.sample) }
    stop(): void { this.stopped++ }
  } }
})

import { checkSettings, isSetting } from '../src/main/data'
import { PlayHistory } from '../src/main/history'
import { Performance } from '../src/main/performance'
import { COUNTERS, mainProcess, parseCounters, readCounters, type CounterSample } from '../src/main/performance/counters'
import { frameArgs, FrameCount, frameFailure, FrameMeter, FrameParser, FrameSource, percentile, SESSION_NAME, STOP_ARGS, type Frame } from '../src/main/performance/frames'
import { NvidiaThermometer, parseTemperature } from '../src/main/performance/nvidia'
import { placeOverlay } from '../src/main/performance/overlay-window'
import { Sampler, type SamplerOptions } from '../src/main/performance/sampler'
import { setLanguage } from '../src/renderer/src/i18n'
import { openGames, PlayingStatus, SessionFacts } from '../src/renderer/src/PlayingStatus'
import { frameGraph, readingPart, readingValue, sessionFacts, UNKNOWN } from '../src/renderer/src/readings-view'
import { READINGS, type Readings } from '../src/shared/performance'
import type { AppState, Game, Settings } from '../src/shared/types'

const GB = 1024 ** 3
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-performance-'))
  Object.assign(s, { windows: [], helpers: [], sample: '' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setLanguage('en', 'en-US')
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const A = '0x00000000_0x0000C5B4'
const B = '0x00000000_0x00011111'
const answer = (over: { idle?: number; all?: number; time?: number; engines?: string[] } = {}): string => [
  `system\t${over.idle ?? 1000}\t${over.all ?? 2000}`, `memory\t${32 * GB}`,
  `process\t100\t${over.time ?? 50}\t${5 * GB}`, `process\t101\t0\t${GB}`, 'process\t900\t10\t1000', 'window\t10\t20\t1920\t1080',
  ...(over.engines ?? [
    `engine\tpid_100_luid_${A}_phys_0_eng_0_engtype_3D\t80.50`, `engine\tpid_7_luid_${A}_phys_0_eng_0_engtype_3D\t10.00`,
    `engine\tpid_100_luid_${A}_phys_0_eng_3_engtype_Copy\t5.00`, `engine\tpid_8_luid_${B}_phys_0_eng_0_engtype_3D\t99.00`
  ]),
  `dedicated\tluid_${A}_phys_0\t${6 * GB}.00`, `dedicated\tluid_${B}_phys_0\t1000.00`,
  `adapter\t${A}\t${16 * GB}\tNVIDIA GeForce RTX 5070 Ti`, `adapter\t${B}\t0\tAMD Radeon(TM) Graphics`, ''
].join('\r\n')

describe('the counters', () => {
  it('reads an answer, and leaves out lines that make no sense', () => {
    const sample = parseCounters(answer() + 'engine\tpid_x\t5\nprocess\tx\t1\t2\nsystem\t-1\t0\nwindow\t1\t2\t0\t0\nnonsense\n')
    expect(sample.system).toEqual({ idle: 1000, all: 2000 })
    expect([...sample.processes.keys()]).toEqual([100, 101, 900])
    expect(sample.engines).toHaveLength(4)
    expect(sample.window).toEqual({ x: 10, y: 20, width: 1920, height: 1080 })
    expect(sample.adapters.map((a) => a.name)).toEqual(['NVIDIA GeForce RTX 5070 Ti', 'AMD Radeon(TM) Graphics'])
    expect(parseCounters('')).toEqual({ processes: new Map(), engines: [], dedicated: new Map(), adapters: [] })
  })

  it('works out what two answers come to, for the card the game draws with', () => {
    const now = parseCounters(answer({ idle: 1600, all: 3000, time: 250 }))
    const measured = readCounters(parseCounters(answer()), now, [100, 101, 102])
    expect(measured).toMatchObject({ vramUsed: 6 * GB, vramTotal: 16 * GB, ram: 6 * GB, ramTotal: 32 * GB, cardName: 'NVIDIA GeForce RTX 5070 Ti' })
    expect(measured.cpu).toBeCloseTo(40)
    expect(measured.gameCpu).toBeCloseTo(20)
    expect(measured.gpu).toBeCloseTo(90.5) // Everybody's share of its busiest part, and not the sum of the parts.
  })

  it('says nothing about what it does not know', () => {
    const first = readCounters(null, parseCounters(answer()), [100])
    expect(first).not.toHaveProperty('cpu')
    expect(first).not.toHaveProperty('gameCpu')
    // Two cards, and the game uses neither: there is no telling which one is meant, unless it was seen before.
    const idle = parseCounters(answer({ engines: [] }))
    expect(readCounters(null, idle, [100])).not.toHaveProperty('vramUsed')
    expect(readCounters(null, idle, [100], A.toLowerCase())).toMatchObject({ vramUsed: 6 * GB })
    expect(readCounters(null, idle, [100], A.toLowerCase())).not.toHaveProperty('gpu')
    expect(readCounters(null, parseCounters('system\t1\t2'), [100])).toEqual({})
  })

  it('takes the process that draws for the game, and the largest when none does', () => {
    expect(mainProcess(parseCounters(answer()), [101, 100])).toBe(100)
    expect(mainProcess(parseCounters(answer({ engines: [`engine\tpid_101_luid_${A}_phys_0_eng_0_engtype_3D\t40`] })), [100, 101])).toBe(101)
    expect(mainProcess(parseCounters(answer({ engines: [] })), [101, 100])).toBe(100)
    expect(mainProcess(parseCounters(''), [100])).toBeUndefined()
  })

  it('never opens a process, and fits inside the quotes of PowerShell', () => {
    expect(COUNTERS).not.toContain("'")
    expect(COUNTERS).not.toMatch(/OpenProcess|ReadProcessMemory|WriteProcessMemory|SetWindowsHook|CreateRemoteThread|RunAs/)
    // The C# of Windows' own PowerShell knows none of these.
    expect(COUNTERS).not.toMatch(/\$"|\?\.|out var| => /)
    expect(COUNTERS).toContain('"\\\\GPU Engine(*)\\\\Utilization Percentage"')
  })
})

describe('the temperature', () => {
  it('reads what the driver says, and nothing else', () => {
    expect(parseTemperature('NVIDIA GeForce RTX 5070 Ti, 64')).toEqual({ name: 'NVIDIA GeForce RTX 5070 Ti', degrees: 64 })
    for (const line of ['', 'x', 'x, [N/A]', 'x, ', ', 5', 'x, 900']) expect(parseTemperature(line), line).toBeNull()
  })

  it('belongs to the card of the game, is fresh, and is not a guess between two of the same', () => {
    const meter = new NvidiaThermometer(join(dir, 'missing.exe'))
    meter.start()
    expect(meter.pid()).toBeUndefined()
    meter.take('Card, 64', 1000)
    expect([meter.read('Card', 2000), meter.read('Other', 2000), meter.read(undefined, 2000), meter.read('Card', 9000)]).toEqual([64, undefined, undefined, undefined])
    meter.take('Card, 50', 1010)
    expect(meter.read('Card', 2000)).toBeUndefined()
  })
})

const HEADER = 'Application,ProcessID,SwapChainAddress,PresentRuntime,SyncInterval,PresentFlags,TimeInSeconds,MsBetweenSimulationStart,MsBetweenPresents,MsInPresentAPI,MsRenderPresentLatency'
const row = (ms: number | string, pid = 100, chain = '0x1', name = 'game.exe'): string => `${name},${pid},${chain},DXGI,0,0,1.5,NA,${ms},0.1,0.2`

describe('frames', () => {
  it('finds the columns by name, whatever way the text is cut up', () => {
    const text = `${HEADER}\r\n${row('16.67')}\r\n${row('8.3', 100, '0x2', 'Me, myself.exe')}\r\n${row(0)}\r\n${row('NA')}\r\nbroken\r\n`
    const want: Frame[] = [{ pid: 100, chain: '0x1', ms: 16.67 }, { pid: 100, chain: '0x2', ms: 8.3 }]
    expect(new FrameParser().push(text)).toEqual(want)
    const parser = new FrameParser()
    expect([...text].flatMap((c) => parser.push(c))).toEqual(want)
    expect(new FrameParser().push('ProcessID,msBetweenPresents,SwapChainAddress\n5,10,0xA\n')).toEqual([{ pid: 5, chain: '0xA', ms: 10 }])
    expect(new FrameParser().push('warning: something\n1,2,3\n')).toEqual([])
  })

  it('takes the nearest value that is really there', () => {
    expect(percentile([], 0.99)).toBeUndefined()
    expect(percentile([7], 0.99)).toBe(7)
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1)
    expect([percentile(hundred, 0.99), percentile(hundred, 0.5), percentile(hundred, 0), percentile(hundred, 1)]).toEqual([99, 50, 1, 100])
  })

  const frames = (ms: number, count: number, chain = 'a'): Frame[] => Array.from({ length: count }, () => ({ pid: 1, chain, ms }))

  it('says a frame rate only for frames it saw, and the 1% low only from enough of them', () => {
    const meter = new FrameMeter()
    expect(meter.take()).toBeNull()
    meter.add([...frames(10, 50), ...frames(500, 2, 'launcher')])
    expect(meter.take()!.figures).toMatchObject({ fps: 100, frameMs: 10 })
    meter.add(frames(10, 47))
    expect(meter.take()!.figures).not.toHaveProperty('low')
    meter.add([...frames(10, 1), ...frames(50, 2)])
    expect(meter.take()!.figures.low).toBeCloseTo(20)
    expect(meter.take()).toBeNull()
  })

  it('keeps the slowest frame of each tenth of a second, and not all of them', () => {
    const meter = new FrameMeter()
    meter.add([...frames(10, 4), ...frames(60, 1), ...frames(10, 10)])
    expect(meter.take()!.figures.graph).toEqual([60, 10])
    for (let i = 0; i < 200; i++) meter.add(frames(100, 1))
    expect(meter.take()!.figures.graph).toHaveLength(120)
  })

  it('sums up a session, but not a minute of a menu', () => {
    const count = new FrameCount()
    count.add(Array.from({ length: 5000 }, () => 10))
    expect(count.summary()).toBeNull()
    count.add([...Array.from({ length: 4900 }, () => 10), ...Array.from({ length: 100 }, () => 40)])
    const { fps, low } = count.summary()!
    expect(fps).toBeCloseTo(1e7 / 103_000)
    expect(low).toBeCloseTo(100, 0) // Exactly 99 of 100 were quick.
    count.add([40, 5000])
    expect(count.summary()!.low).toBeCloseTo(25, 0)
  })

  it('tells a refusal from a mishap', () => {
    expect(frameFailure(6, 'error: failed to start trace session: access denied.\n')).toBe('refused')
    expect(frameFailure(6, 'error: failed to start trace session: error code 5000.')).toBe('failed')
    expect(frameFailure(null, '')).toBe('failed')
    expect(frameFailure(0, 'warning: PresentMon requires elevated privilege in order to query processes')).toBeNull()
  })

  it('asks for one process only, under a name of its own, and never for more rights', () => {
    expect(frameArgs(42).slice(0, 2)).toEqual(['--process_id', '42'])
    expect(frameArgs(42)).toContain('--terminate_on_proc_exit')
    expect(frameArgs(42)).not.toContain('--restart_as_admin')
    expect(STOP_ARGS).toEqual(['--terminate_existing_session', '--session_name', SESSION_NAME])
  })
})

describe('running PresentMon', () => {
  class Tool extends EventEmitter {
    stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} })
    stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} })
    pid = 55
    killed = 0
    constructor(readonly spawnfile: string, readonly args: string[]) { super() }
    kill(): void { this.killed++ }
  }
  const setUp = (content = 'tool') => {
    const file = join(dir, 'PresentMon.exe')
    writeFileSync(file, content)
    const tools: Tool[] = []
    const ends: string[][] = []
    const states: string[] = []
    const mark = join(dir, 'mark')
    const source = new FrameSource({
      tool: () => (existsSync(file) ? file : null), sha256: createHash('sha256').update('tool').digest('hex'), mark, onState: (state) => states.push(state),
      spawn: ((name: string, args: string[]) => { const tool = new Tool(name, args); tools.push(tool); return tool }) as never,
      once: async (_file, args) => { ends.push(args); tools.at(-1)?.emit('close', 0) }
    })
    return { file, tools, ends, states, mark, source }
  }
  const started = (tools: unknown[], count: number): Promise<void> => vi.waitFor(() => expect(tools).toHaveLength(count))

  it('follows one process, hands on its frames, and ends the trace by its name', async () => {
    const { tools, ends, states, mark, source } = setUp()
    source.follow(100)
    source.follow(100)
    await started(tools, 1)
    expect(existsSync(mark)).toBe(true)
    tools[0]!.stdout.emit('data', `${HEADER}\n${row(10)}\n${row(20, 999)}\n`)
    expect(states).toEqual(['measuring'])
    expect(source.meter.take()!.frames).toEqual([10])
    source.follow(101) // The game goes on in another process.
    await started(tools, 2)
    expect(ends).toEqual([STOP_ARGS])
    expect(tools[1]!.args).toContain('101')
    await source.stop()
    expect(ends).toHaveLength(2)
    expect(tools.map((t) => t.killed)).toEqual([0, 0])
    expect(existsSync(mark)).toBe(false)
  })

  it('does not ask again once Windows has refused, until the next game', async () => {
    const { tools, states, source } = setUp()
    source.follow(100)
    await started(tools, 1)
    tools[0]!.stderr.emit('data', 'error: failed to start trace session: access denied.\n')
    tools[0]!.emit('close', 6)
    expect(states).toEqual(['refused'])
    source.follow(101)
    await new Promise((done) => setTimeout(done, 30))
    expect(tools).toHaveLength(1)
    await source.stop()
    source.follow(100)
    await started(tools, 2)
    await source.stop()
  })

  it('never runs a file that is not the one it should be', async () => {
    const { tools, states, source } = setUp('something else')
    source.follow(100)
    await vi.waitFor(() => expect(states).toEqual(['failed']))
    expect(tools).toHaveLength(0)
  })

  it('does not start what was called off meanwhile, and does nothing without the tool', async () => {
    const { file, tools, source } = setUp()
    source.follow(100)
    await source.stop()
    await new Promise((done) => setTimeout(done, 30))
    rmSync(file)
    source.follow(100)
    await new Promise((done) => setTimeout(done, 30))
    expect(tools).toHaveLength(0)
  })

  it('ends a trace that a crash left behind', async () => {
    const { ends, mark, source } = setUp()
    await source.clearLeftover()
    expect(ends).toEqual([])
    writeFileSync(mark, '')
    await source.clearLeftover()
    expect(ends).toEqual([STOP_ARGS])
    expect(existsSync(mark)).toBe(false)
  })
})

describe('the sampler', () => {
  const setUp = (read?: (n: number) => Promise<CounterSample>) => {
    vi.useFakeTimers()
    const log = { asked: [] as number[][], stopped: 0, followed: [] as (number | undefined)[], framesStopped: 0, warm: 0, cold: 0, readings: [] as [string, Readings][], blocked: [] as boolean[], cost: [] as number[] }
    const meter = new FrameMeter()
    let n = 0
    const options: SamplerOptions = {
      counters: {
        read: async (pids) => {
          log.asked.push(pids)
          n++
          return read ? read(n) : parseCounters(answer({ idle: 1000 + n * 500, all: 2000 + n * 1000, time: n * 100 }))
        },
        pid: () => 900, stop: () => void log.stopped++
      },
      frames: { follow: (pid) => void log.followed.push(pid), stop: async () => void log.framesStopped++, meter, pid: () => undefined },
      thermometer: { start: () => void log.warm++, stop: () => void log.cold++, read: (card) => (card ? 64 : undefined), pid: () => undefined },
      pids: () => [100, 101],
      onReadings: (id, readings) => void log.readings.push([id, readings]),
      onBlocked: (blocked) => void log.blocked.push(blocked),
      onCost: (percent) => void log.cost.push(percent)
    }
    return { sampler: new Sampler(options), log, meter }
  }

  it('asks nothing until there is a game, then about once a second, and stops everything at the end', async () => {
    const { sampler, log } = setUp()
    await vi.advanceTimersByTimeAsync(5000)
    expect(log.asked).toEqual([])
    sampler.measure('a')
    await vi.advanceTimersByTimeAsync(10_050)
    expect(log.asked).toHaveLength(11)
    expect(log.asked[0]).toEqual([100, 101, 900])
    sampler.measure('a') // Nothing new.
    expect(log.readings.at(-1)).toMatchObject(['a', { cpu: 50, gameCpu: 10, gpuTemp: 64, ram: 6 * GB }])
    expect(log.readings.at(-1)![1]).not.toHaveProperty('fps')
    sampler.measure(null)
    await vi.advanceTimersByTimeAsync(5000)
    expect(log.asked).toHaveLength(11)
    expect([log.stopped, log.framesStopped, log.warm, log.cold]).toEqual([1, 1, 1, 1])
    expect(log.cost).toEqual([0]) // The stand-in helper used no processor time.
  })

  it('never asks a second time before the first is answered', async () => {
    let free = (): void => {}
    const { sampler, log } = setUp(() => new Promise((done) => { free = () => done(parseCounters(answer())) }))
    sampler.measure('a')
    await vi.advanceTimersByTimeAsync(7000)
    expect(log.asked).toHaveLength(1)
    sampler.measure(null)
    free()
    await vi.advanceTimersByTimeAsync(3000)
    expect(log.readings).toEqual([]) // Too late to be wanted.
    expect(log.asked).toHaveLength(1)
  })

  it('gives up after three failures, says so, and goes on with the frames', async () => {
    const { sampler, log, meter } = setUp(() => Promise.reject(new Error('no')))
    sampler.measure('a')
    await vi.advanceTimersByTimeAsync(4000)
    expect(log.asked).toHaveLength(3)
    expect(log.blocked).toEqual([true])
    meter.add([{ pid: 100, chain: 'x', ms: 10 }])
    await vi.advanceTimersByTimeAsync(1000)
    expect(log.readings.at(-1)![1]).toMatchObject({ fps: 100 })
  })

  it('holds a frame rate over a short gap, and then no longer', async () => {
    const { sampler, log, meter } = setUp()
    sampler.measure('a')
    meter.add([{ pid: 100, chain: 'x', ms: 10 }])
    await vi.advanceTimersByTimeAsync(3050)
    expect(log.readings.slice(0, 4).map(([, r]) => r.fps)).toEqual([100, 100, 100, undefined])
  })

  it('follows another process only once that one has drawn for a while', async () => {
    const engines = (pid: number): string[] => [`engine\tpid_${pid}_luid_${A}_phys_0_eng_0_engtype_3D\t50`]
    const { sampler, log } = setUp(async (n) => parseCounters(answer({ engines: engines(n === 2 || n > 3 ? 101 : 100) })))
    sampler.measure('a')
    await vi.advanceTimersByTimeAsync(4050)
    expect(new Set(log.followed)).toEqual(new Set([100]))
    await vi.advanceTimersByTimeAsync(2000)
    expect(log.followed.at(-1)).toBe(101)
  })

  it('sums up a session once, and not one that was hardly measured', async () => {
    const { sampler, meter } = setUp()
    sampler.measure('a')
    await vi.advanceTimersByTimeAsync(5000)
    expect(sampler.finish('a')).toBeUndefined()
    for (let i = 0; i < 70; i++) {
      meter.add(Array.from({ length: 100 }, () => ({ pid: 100, chain: 'x', ms: 10 })))
      await vi.advanceTimersByTimeAsync(1000)
    }
    const summary = sampler.finish('a')!
    expect(summary).toMatchObject({ fps: 100, low: 100, memory: 6 * GB })
    expect(summary.seconds).toBeGreaterThan(60)
    expect(sampler.finish('a')).toBeUndefined()
  })
})

describe('the overlay', () => {
  it.each([
    ['top-left', 12, 12], ['top-right', 1920 - 316 - 12, 12], ['bottom-left', 12, 1080 - 520 - 12], ['bottom-right', 1920 - 316 - 12, 1080 - 520 - 12]
  ] as const)('goes to the %s', (corner, x, y) => {
    expect(placeOverlay(s.display, 'card', corner)).toEqual({ x, y, width: 316, height: 520 })
  })

  it('stays on a small display, and grows with the text', () => {
    expect(placeOverlay({ x: 100, y: 0, width: 640, height: 480 }, 'card', 'bottom-right', 1.5)).toEqual({ x: 254, y: 12, width: 474, height: 456 })
  })

  const setUp = (over: Partial<Settings> = {}) => {
    const now = { game: { id: 'a', title: 'Red Harbor' } as { id: string; title: string } | null, visible: false, focused: false, sent: [] as unknown[] }
    const settings = { theme: 'obsidian', uiScale: 1, language: 'en', overlay: true, ...over } as Settings
    s.sample = answer()
    const it_ = new Performance({
      dir, settings, systemLanguage: () => 'en', game: () => now.game, pids: () => [100], played: () => 90, tool: () => null, toolHash: '',
      window: () => now, send: (id, readings) => now.sent.push([id, readings]), onChange: () => {}, note: () => {}
    })
    return { performance: it_, now, settings }
  }
  const win = () => s.windows.at(-1)

  it('takes no clicks, no focus and no place in the taskbar, and only shows once it has loaded', async () => {
    const { performance } = setUp()
    performance.update()
    expect(win().options).toMatchObject({
      show: false, transparent: true, frame: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, type: 'toolbar',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    expect(win().calls).toEqual(expect.arrayContaining([['through', true], ['top', true, 'screen-saver']]))
    expect(win().url).toBe('obsidian-app://overlay/overlay.html')
    expect(win().shown).toBe(false)
    win().on['did-finish-load']()
    expect(win().shown).toBe(true)
    await vi.waitFor(() => expect(win().pictures.at(-1).values.ram).toBe(5 * GB))
    expect(win().pictures.at(-1)).toMatchObject({ title: 'Red Harbor', played: 90, corner: 'top-left', size: 'card', readings: READINGS })
    await performance.stop()
    expect(win().destroyed).toBe(true)
  })

  it('is not there, and nothing is measured, when it is off or no game is open', () => {
    const { performance, now, settings } = setUp({ overlay: false })
    performance.update()
    now.game = null
    settings.overlay = true
    performance.update()
    expect(s.windows).toHaveLength(0)
    expect(s.helpers[0].asked).toEqual([])
  })

  it('goes with the game, and out of sight while Obsidian has the focus', () => {
    const { performance, now } = setUp()
    performance.update()
    win().on['did-finish-load']()
    now.focused = true
    performance.update()
    expect([win().shown, win().destroyed]).toEqual([false, false])
    now.focused = false
    performance.update()
    expect(win().shown).toBe(true)
    now.game = null
    performance.update()
    expect(win().destroyed).toBe(true)
    expect(s.helpers[0].stopped).toBeGreaterThan(0)
  })

  it('is sent away and brought back by its keys, and is back for the next game', () => {
    const { performance, now } = setUp()
    performance.update()
    performance.toggle()
    expect(win().destroyed).toBe(true)
    expect(s.helpers[0].stopped).toBe(1)
    performance.toggle()
    expect(s.windows).toHaveLength(2)
    performance.toggle()
    now.game = null
    performance.update()
    performance.toggle() // Nothing is open, so this means nothing.
    now.game = { id: 'b', title: 'B' }
    performance.update()
    expect(win().destroyed).toBe(false)
    void performance.stop()
  })

  it('follows the game to another display', async () => {
    const { performance } = setUp()
    s.sample = answer().replace('window\t10\t20', 'window\t2000\t20')
    performance.update()
    win().on['did-finish-load']()
    await vi.waitFor(() => expect(win().bounds).toMatchObject({ x: 1932, y: 12 }))
    void performance.stop()
  })

  it('does not come back again and again after it broke', () => {
    const { performance } = setUp()
    performance.update()
    win().on['render-process-gone']({}, { reason: 'crashed' })
    performance.update()
    expect(s.windows).toHaveLength(1)
    void performance.stop()
  })

  it('measures for the page only while the page shows it and can be seen', async () => {
    const { performance, now } = setUp({ overlay: false })
    performance.watch(true)
    expect(s.helpers[0].asked).toHaveLength(0) // Minimised.
    now.visible = true
    performance.update()
    await vi.waitFor(() => expect(now.sent).toHaveLength(1))
    now.visible = false
    performance.update()
    expect(s.helpers[0].stopped).toBe(1)
    now.visible = true
    performance.update()
    performance.watch(false)
    expect(s.helpers[0].stopped).toBe(2)
  })

  it('has the same strict rules for its page as the main one', () => {
    const policy = (name: string): string | undefined => /content="(default-src[^"]+)"/.exec(readFileSync(join(import.meta.dirname, '../src/renderer', name), 'utf8'))?.[1]
    expect(policy('overlay.html')).toBe(policy('index.html'))
    expect(policy('overlay.html')).toBeTruthy()
  })
})

it('takes only settings that make sense', () => {
  const good = { overlay: true, overlayCorner: 'bottom-left', overlaySize: 'line', overlayOpacity: 0.7, overlayReadings: ['fps', 'gpu'], overlayShortcut: 'Ctrl+Alt+F10', liveReadings: false }
  expect(checkSettings(good)).toEqual(good)
  for (const [key, value] of [['overlay', 1], ['overlayCorner', 'middle'], ['overlaySize', 'huge'], ['overlayOpacity', 0], ['overlayReadings', ['fps', 'fps']], ['overlayReadings', ['x']], ['overlayReadings', 'fps'], ['overlayShortcut', 'A'], ['liveReadings', 'no']] as const) {
    expect(isSetting(key, value), key).toBe(false)
  }
  expect(isSetting('overlayReadings', [])).toBe(true)
})

it('keeps what was measured with the session, and drops what no PC can have', async () => {
  const now = Date.UTC(2026, 5, 15)
  const history = await PlayHistory.open(dir, () => {}, now)
  const performance = { seconds: 3000, fps: 117.2, low: 81, memory: 6 * GB }
  history.add('a', now - 3_600_000, now, 3600, now, performance)
  history.add('b', now - 3_600_000, now, 3600, now)
  const again = (await PlayHistory.open(dir, () => {}, now)).read()
  expect(again.sessions.map((x) => x.performance)).toEqual([performance, undefined])
  const file = join(dir, 'history.json')
  const write = (bad: unknown): void => writeFileSync(file, JSON.stringify({ version: 1, since: 5, days: [], sessions: [{ ...again.sessions[0], performance: bad }] }))
  for (const [bad, kept] of [
    [{ ...performance, fps: -1, low: 'x' }, { seconds: 3000, memory: 6 * GB }], [{ ...performance, seconds: 0 }, undefined], [{ seconds: 5 }, undefined], [7, undefined],
    [{ ...performance, fps: null, extra: '<b>' }, { seconds: 3000, low: 81, memory: 6 * GB }]
  ]) {
    write(bad)
    expect((await PlayHistory.open(dir, () => {}, now)).read().sessions[0]!.performance).toEqual(kept)
  }
})

describe('how it is written', () => {
  it('has a dash for everything that is not known, and no bar', () => {
    for (const id of READINGS) {
      expect(readingValue(id, {}), id).toBe(UNKNOWN)
      expect(readingPart(id, {}), id).toBeUndefined()
    }
    expect(readingValue('gpu', { gpu: 0 })).toBe('0%')
    expect(readingValue('vram', { vramUsed: 6 * GB })).toBe('6.0 GB')
    expect(readingValue('vram', { vramUsed: 6 * GB, vramTotal: 16 * GB })).toBe('6.0 GB of 16.0 GB')
    expect(readingPart('vram', { vramUsed: 4 * GB, vramTotal: 16 * GB })).toBe(25)
  })

  it('draws frame times from the right, within the picture', () => {
    expect(frameGraph([], 100, 50, 10).path).toBe('')
    const { path, guide } = frameGraph([10, 20, 5000], 100, 50, 11)
    expect(path).toBe('M80 48.5L90 48L100 1')
    expect(guide.ms).toBeCloseTo(33.3, 1)
    expect(frameGraph([8], 100, 50, 11).guide.ms).toBeCloseTo(16.7, 1)
  })

  it('sums a session up, and says so when only a part was measured', () => {
    expect(sessionFacts({ seconds: 3600, fps: 117.2, low: 81.4, memory: 6 * GB }, 3600)).toEqual(['117 FPS on average', '1% low 81 FPS', 'up to 6.0 GB of memory'])
    expect(sessionFacts({ seconds: 600, memory: 6 * GB }, 3600)).toEqual(['up to 6.0 GB of memory', 'measured for 10 minutes'])
    expect(renderToStaticMarkup(createElement(SessionFacts, { session: { gameId: 'a', start: 0, end: 1, minutes: 60 } }))).toBe('')
  })

  const game = { id: 'a', title: 'Red <Harbor>', playtimeSec: 60, playtimeMin: 1 } as Game
  const other = { id: 'b', title: 'Other', playtimeSec: 0, playtimeMin: 0 } as Game
  const state = (running: AppState['running']): AppState =>
    ({ games: [game, other], running, opened: { a: new Date(2027, 0, 1, 11, 38).getTime(), b: 5 }, settings: {}, measuring: { frames: 'missing', blocked: false } }) as unknown as AppState
  const draw = (variant: 'banner' | 'page' | 'sidebar', running: 'starting' | 'running'): string =>
    renderToStaticMarkup(createElement(PlayingStatus, { game, state: state({ a: running }), variant }))

  it.each(['banner', 'page', 'sidebar'] as const)('says that a game is being played, and can stop it, on the %s', (variant) => {
    const html = draw(variant, 'running')
    expect(html).toContain('role="group"')
    expect(html).toContain('Playing')
    expect(html).toContain('Stop')
    expect(html).not.toContain('<Harbor>')
    if (variant !== 'sidebar') expect(html).toMatch(/since 11:38/)
    expect(draw(variant, 'starting')).not.toContain('since')
  })

  it('puts the game that was opened last first', () => {
    expect(openGames(state({ a: 'running', b: 'running' })).map((g) => g.id)).toEqual(['a', 'b'])
    expect(openGames(state({ a: 'starting' }))).toEqual([])
  })
})
