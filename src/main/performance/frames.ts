/**
 * Frame rates and frame times, which only Windows' own event tracing knows from outside a game. Intel's
 * PresentMon reads those events (MIT licence, https://github.com/GameTechDev/PresentMon). It is a program of its own that
 * watches what Windows reports about one process, and never touches the game.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, rmSync, writeFileSync } from 'node:fs'
import type { FrameState } from '../../shared/performance'

/** Its own name, so that another program that uses PresentMon isn't disturbed. */
export const SESSION_NAME = 'ObsidianLauncherFrames'

/**
 * Only the time between two frames is asked for. What the graphics card or the display does with each of them would
 * cost more, and isn't shown. One left over from a crash is stopped first.
 */
export const frameArgs = (pid: number): string[] => [
  '--process_id', String(pid), '--output_stdout', '--session_name', SESSION_NAME, '--stop_existing_session', '--terminate_on_proc_exit',
  '--no_track_gpu', '--no_track_input', '--no_track_display'
]

/**
 * Ends the tracing by its name, and PresentMon then leaves by itself. Ending the program alone would leave
 * Windows tracing until the next restart.
 */
export const STOP_ARGS = ['--terminate_existing_session', '--session_name', SESSION_NAME]

export interface Frame {
  pid: number
  /** A game can have several pictures of its own, such as a launcher's and its own. */
  chain: string
  ms: number
}

/** Reads the lines of PresentMon's table by the names in its first line, as the columns differ between versions. */
export class FrameParser {
  private rest = ''
  private columns: { pid: number; chain: number; ms: number; count: number } | null = null

  push(chunk: string): Frame[] {
    const lines = (this.rest + chunk).split(/\r?\n/)
    this.rest = lines.pop()!
    if (this.rest.length > 10_000) this.rest = '' // No line of the table is that long.
    return lines.flatMap((line) => this.read(line))
  }

  private read(line: string): Frame[] {
    const cells = line.replace(/^\ufeff/, '').split(',')
    if (!this.columns) {
      const at = (name: string): number => cells.findIndex((cell) => cell.trim().toLowerCase() === name)
      const columns = { pid: at('processid'), chain: at('swapchainaddress'), ms: at('msbetweenpresents'), count: cells.length }
      if (Object.values(columns).every((i) => i >= 0)) this.columns = columns
      return []
    }
    // A program's name can have a comma in it. It comes first, so that moves the others along.
    const more = cells.length - this.columns.count
    const ms = Number(cells[this.columns.ms + more] || NaN)
    const pid = Number(cells[this.columns.pid + more])
    const chain = cells[this.columns.chain + more]
    // The first frame has none before it, and says 0.
    return Number.isInteger(pid) && pid > 0 && chain && Number.isFinite(ms) && ms > 0 ? [{ pid, chain, ms }] : []
  }
}

/** The value that this part of a sorted list doesn't go over, by the nearest one that is really in it. */
export function percentile(sorted: ArrayLike<number>, of: number): number | undefined {
  if (!sorted.length) return undefined
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil(of * sorted.length))) - 1]
}

/** Fewer than this, and the slowest of a hundred is only the slowest of them all. */
const ENOUGH = 100
const WINDOW_SECONDS = 30
const GRAPH_POINTS = 120
const GRAPH_STEP_MS = 100

export interface FrameFigures {
  fps: number
  frameMs: number
  low?: number
  graph: number[]
}

/** Turns the frames of each second into what is shown. */
export class FrameMeter {
  private fresh = new Map<string, number[]>()
  private seconds: number[][] = []
  private graph: number[] = []
  private step = { ms: 0, longest: 0 }

  add(frames: Frame[]): void {
    for (const { chain, ms } of frames) {
      const list = this.fresh.get(chain)
      if (list) list.push(ms)
      else this.fresh.set(chain, [ms])
    }
  }

  /** The frames since the last time. Null when there were none, as a game that is loading may draw nothing. */
  take(): { figures: FrameFigures; frames: number[] } | null {
    const frames = [...this.fresh.values()].reduce<number[]>((most, list) => (list.length > most.length ? list : most), [])
    this.fresh.clear()
    if (!frames.length) return null
    this.seconds.push(frames)
    if (this.seconds.length > WINDOW_SECONDS) this.seconds.shift()
    for (const ms of frames) this.draw(ms)
    const total = frames.reduce((sum, ms) => sum + ms, 0)
    const recent = Float64Array.from(this.seconds.flat()).sort()
    const slow = recent.length >= ENOUGH ? percentile(recent, 0.99) : undefined
    return {
      frames,
      figures: { fps: (frames.length / total) * 1000, frameMs: total / frames.length, graph: [...this.graph], ...(slow && { low: 1000 / slow }) }
    }
  }

  /** The longest frame of each tenth of a second, so that a single slow one is still seen. */
  private draw(ms: number): void {
    this.step.ms += ms
    this.step.longest = Math.max(this.step.longest, ms)
    if (this.step.ms < GRAPH_STEP_MS) return
    this.graph.push(Math.round(this.step.longest * 10) / 10)
    if (this.graph.length > GRAPH_POINTS) this.graph.shift()
    this.step = { ms: 0, longest: 0 }
  }
}

/** All frames of a session, counted by how long they took, as keeping each of millions would be too much. */
export class FrameCount {
  private static readonly STEP = 0.02
  private readonly bins = new Uint32Array(50_001)
  private count = 0
  private ms = 0

  add(frames: number[]): void {
    for (const ms of frames) {
      this.bins[Math.min(this.bins.length - 1, Math.round(ms / FrameCount.STEP))]!++
      this.count++
      this.ms += ms
    }
  }

  /** Nothing below a minute of frames, which is mostly the way through a menu. */
  summary(leastMs = 60_000): { fps: number; low?: number } | null {
    if (this.ms < leastMs) return null
    const fps = (this.count / this.ms) * 1000
    if (this.count < ENOUGH) return { fps }
    const wanted = Math.ceil(this.count * 0.99)
    let seen = 0
    const at = this.bins.findIndex((n) => (seen += n) >= wanted)
    return { fps, low: 1000 / (Math.max(1, at) * FrameCount.STEP) }
  }
}

/** What PresentMon's own words at its end come to. Without the rights it says "access denied". */
export const frameFailure = (code: number | null, said: string): FrameState | null =>
  /access denied/i.test(said) ? 'refused' : code === 0 ? null : 'failed'

async function matches(file: string, sha256: string): Promise<boolean> {
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
    return hash.digest('hex') === sha256
  } catch {
    return false
  }
}

export interface FrameSourceOptions {
  /** The installed tool, or null. */
  tool(): string | null
  /** What the tool has to be, checked each time before it is run for a game. */
  sha256: string
  /** Says in Obsidian's folder that Windows may be tracing, for the case that nobody gets to end it. */
  mark: string
  onState(state: FrameState): void
  spawn?: typeof spawn
  /** Runs the tool once, to end a trace. */
  once?(file: string, args: string[]): Promise<void>
}

const LEAVE_MS = 5_000

const runOnce = (file: string, args: string[]): Promise<void> =>
  new Promise((done) => execFile(file, args, { windowsHide: true, timeout: LEAVE_MS }, () => done()))

/** Runs PresentMon for one process at a time. */
export class FrameSource {
  private tool: ChildProcess | null = null
  private following: number | null = null
  /** Counts up with each change, so that whatever finishes late knows that it isn't wanted any more. */
  private round = 0
  /** Windows said no, or it broke. Asking each second wouldn't change that, so it has to wait for the next game. */
  private gaveUp = false
  private leaving: Promise<void> = Promise.resolve()
  meter = new FrameMeter()

  constructor(private readonly opts: FrameSourceOptions) {}

  pid(): number | undefined {
    return this.tool?.pid
  }

  follow(pid: number | undefined): void {
    if (pid === undefined || pid === this.following || this.gaveUp) return
    const file = this.opts.tool()
    if (!file) return
    this.end()
    this.following = pid
    const round = ++this.round
    void this.leaving.then(() => this.start(file, pid, round))
  }

  /** A trace from before a crash. Windows would go on with it until the PC restarts. */
  async clearLeftover(): Promise<void> {
    const file = this.opts.tool()
    if (!existsSync(this.opts.mark)) return
    if (file && (await matches(file, this.opts.sha256))) await (this.opts.once ?? runOnce)(file, STOP_ARGS)
    rmSync(this.opts.mark, { force: true })
  }

  /** Also resolves once the trace is over. */
  stop(): Promise<void> {
    this.gaveUp = false
    this.end()
    return this.leaving
  }

  private async start(file: string, pid: number, round: number): Promise<void> {
    if (round !== this.round) return
    const fine = await matches(file, this.opts.sha256)
    if (round !== this.round) return
    if (!fine) {
      console.error('The frame tool is not the file it should be, so Obsidian does not run it.')
      return this.giveUp('failed')
    }
    try {
      writeFileSync(this.opts.mark, '')
    } catch {
      // Only for the case of a crash.
    }
    const tool = (this.tool = (this.opts.spawn ?? spawn)(file, frameArgs(pid), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }))
    const parser = new FrameParser()
    const meter = (this.meter = new FrameMeter())
    let said = ''
    tool.stdout!.setEncoding('utf8')
    tool.stderr!.setEncoding('utf8')
    tool.stdout!.on('data', (chunk: string) => {
      const frames = parser.push(chunk).filter((f) => f.pid === pid)
      if (frames.length && this.tool === tool) this.opts.onState('measuring')
      meter.add(frames)
    })
    tool.stderr!.on('data', (chunk: string) => { said = (said + chunk).slice(-4000) })
    tool.once('error', () => { if (this.tool === tool) this.giveUp('failed') })
    tool.once('close', (code) => {
      if (this.tool !== tool) return // It was told to go.
      const failure = frameFailure(code, said)
      rmSync(this.opts.mark, { force: true }) // It closed its trace itself, or never had one.
      if (!failure) {
        // The process has gone. The game may go on in another one.
        this.tool = null
        return
      }
      console.error(`The frame tool stopped with code ${code}: ${said.trim().split(/\r?\n/).filter((l) => l.startsWith('error')).join(' ')}`)
      this.giveUp(failure)
    })
  }

  private giveUp(state: FrameState): void {
    this.tool = null
    this.following = null
    this.gaveUp = true
    this.opts.onState(state)
  }

  private end(): void {
    this.round++
    this.following = null
    const tool = this.tool
    this.tool = null
    this.meter = new FrameMeter()
    if (!tool) return
    const file = tool.spawnfile
    const gone = new Promise<void>((done) => tool.once('close', () => done()))
    this.leaving = (async () => {
      await (this.opts.once ?? runOnce)(file, STOP_ARGS)
      const timer = setTimeout(() => tool.kill(), LEAVE_MS)
      await gone
      clearTimeout(timer)
      rmSync(this.opts.mark, { force: true })
    })()
  }
}
