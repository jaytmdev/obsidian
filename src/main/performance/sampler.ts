/**
 * Measures the open game about once a second, for as long as somebody looks at the figures. One question is
 * answered before the next is asked, so a PC that is busy gets fewer of them and not a queue.
 */
import type { Readings, SessionPerformance } from '../../shared/performance'
import { mainProcess, readCounters, type CounterSample, type CounterSource } from './counters'
import { FrameCount, type FrameFigures, type FrameSource } from './frames'
import type { Thermometer } from './nvidia'

const EVERY_MS = 1_000
/** A PC that has just started can be too slow for the first answer, so one failure proves nothing. */
const MAX_TRIES = 3
/** PresentMon hands on its frames in bursts, so a second without any may only mean that they come with the next. */
const QUIET_LOOKS = 2
/** Looks in a row at which another of the game's processes has to be the one that draws, before its frames are followed. */
const SURE_LOOKS = 3
/** Less than this was measured, and it says nothing about the session. */
const LEAST_SECONDS = 30

export interface SamplerOptions {
  counters: CounterSource
  frames: Pick<FrameSource, 'follow' | 'stop' | 'meter' | 'pid'>
  thermometer: Thermometer
  /** The game's processes now. */
  pids(gameId: string): number[]
  onReadings(gameId: string, readings: Readings, sample: CounterSample): void
  /** Whether Windows gives any figures. */
  onBlocked(blocked: boolean): void
  /** What the helpers took of the processor themselves, from 0 to 100, for the log. */
  onCost?(percent: number): void
  now?(): number
}

interface Tally {
  seconds: number
  memory: number
  frames: FrameCount
}

export class Sampler {
  private gameId: string | null = null
  private timer: NodeJS.Timeout | undefined
  private round = 0
  private before: CounterSample | null = null
  private card: string | undefined
  private failures = 0
  private gaveUp = false
  private followed: number | undefined
  private other = { pid: 0, looks: 0 }
  private figures: FrameFigures | null = null
  private quiet = 0
  private lastLook = 0
  private tallies = new Map<string, Tally>()
  private cost = { helpers: 0, all: 0 }
  private readonly now: () => number

  constructor(private readonly opts: SamplerOptions) {
    this.now = opts.now ?? Date.now
  }

  get running(): string | null {
    return this.gameId
  }

  /** Measures this game and no other, or nothing for null. */
  measure(gameId: string | null): void {
    if (gameId === this.gameId) return
    clearTimeout(this.timer)
    this.round++
    this.forget()
    const before = this.gameId
    this.gameId = gameId
    if (gameId === null) {
      this.opts.counters.stop()
      this.opts.thermometer.stop()
      void this.opts.frames.stop()
      if (this.cost.all) this.opts.onCost?.((this.cost.helpers / this.cost.all) * 100)
      this.cost = { helpers: 0, all: 0 }
      this.failures = 0
      this.gaveUp = false // Whatever was wrong may have passed by the next time.
      return
    }
    if (before !== null) void this.opts.frames.stop()
    this.opts.thermometer.start()
    void this.look(this.round)
  }

  /** What a session came to, and nothing more of it is kept here. */
  finish(gameId: string): SessionPerformance | undefined {
    const tally = this.tallies.get(gameId)
    this.tallies.delete(gameId)
    if (!tally || tally.seconds < LEAST_SECONDS) return undefined
    const frames = tally.frames.summary()
    return {
      seconds: Math.round(tally.seconds),
      ...(frames && { fps: Math.round(frames.fps * 10) / 10, ...(frames.low && { low: Math.round(frames.low * 10) / 10 }) }),
      ...(tally.memory && { memory: tally.memory })
    }
  }

  private forget(): void {
    this.before = null
    this.card = undefined
    this.followed = undefined
    this.other = { pid: 0, looks: 0 }
    this.figures = null
    this.quiet = 0
    this.lastLook = 0
  }

  private async look(round: number): Promise<void> {
    const started = this.now()
    const gameId = this.gameId!
    const { counters, frames, thermometer } = this.opts
    const pids = this.opts.pids(gameId)
    const own = [counters.pid(), frames.pid(), thermometer.pid()].filter((pid) => pid !== undefined)
    let sample: CounterSample | null = null
    if (!this.gaveUp) {
      try {
        sample = await counters.read([...pids, ...own])
        if (!sample.system) throw new Error('Windows gave no figures.')
        this.failures = 0
        if (round === this.round) this.opts.onBlocked(false)
      } catch (err) {
        sample = null
        if (round === this.round && ++this.failures >= MAX_TRIES) {
          this.gaveUp = true
          console.error('Windows gives no figures about the open game:', err)
          counters.stop()
          this.opts.onBlocked(true)
        }
      }
    }
    if (round !== this.round) return // Somebody stopped it, or went on to another game.
    const readings: Readings = {}
    if (sample) {
      const { card, cardName, ...measured } = readCounters(this.before, sample, pids, this.card)
      this.card = card
      Object.assign(readings, measured)
      const degrees = thermometer.read(cardName)
      if (degrees !== undefined) readings.gpuTemp = degrees
      this.count(sample, own)
      this.before = sample
    }
    this.choose(sample ? mainProcess(sample, pids) : pids.length === 1 ? pids[0] : undefined)
    const taken = frames.meter.take()
    this.quiet = taken ? 0 : this.quiet + 1
    if (taken) this.figures = taken.figures
    else if (this.quiet > QUIET_LOOKS) this.figures = null
    if (this.figures) Object.assign(readings, this.figures)
    this.tally(gameId, started, readings, taken?.frames ?? [])
    this.opts.onReadings(gameId, readings, sample ?? { processes: new Map(), engines: [], dedicated: new Map(), adapters: [] })
    this.timer = setTimeout(() => void this.look(round), Math.max(100, EVERY_MS - (this.now() - started)))
  }

  /** Follows the process that draws. Another one has to draw for a few looks before it takes over. */
  private choose(pid: number | undefined): void {
    if (pid === undefined) return
    if (this.followed === undefined || pid === this.followed) {
      this.followed = pid
      this.other = { pid: 0, looks: 0 }
      return this.opts.frames.follow(pid)
    }
    this.other = { pid, looks: this.other.pid === pid ? this.other.looks + 1 : 1 }
    if (this.other.looks < SURE_LOOKS) return
    this.followed = pid
    this.other = { pid: 0, looks: 0 }
    this.opts.frames.follow(pid)
  }

  private tally(gameId: string, at: number, readings: Readings, frames: number[]): void {
    let tally = this.tallies.get(gameId)
    if (!tally) this.tallies.set(gameId, (tally = { seconds: 0, memory: 0, frames: new FrameCount() }))
    // Time asleep or hung isn't time that was measured.
    const passed = this.lastLook ? (at - this.lastLook) / 1000 : 0
    if (passed > 0 && passed < 10 && (readings.ram !== undefined || frames.length)) tally.seconds += passed
    this.lastLook = at
    tally.memory = Math.max(tally.memory, readings.ram ?? 0)
    tally.frames.add(frames)
  }

  private count(sample: CounterSample, own: number[]): void {
    if (!this.before?.system || !sample.system) return
    this.cost.all += Math.max(0, sample.system.all - this.before.system.all)
    for (const pid of own) {
      const [then, now] = [this.before.processes.get(pid), sample.processes.get(pid)]
      if (then && now) this.cost.helpers += Math.max(0, now.time - then.time)
    }
  }
}
