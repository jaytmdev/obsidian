/** Decides when an open game is measured, and who is told: the overlay, Obsidian's own page, or nobody. */
import { join } from 'node:path'
import { overlayLook, type Measuring, type Readings, type SessionPerformance } from '../../shared/performance'
import type { Settings } from '../../shared/types'
import { WindowsCounters, type CounterSample } from './counters'
import { FrameSource } from './frames'
import { NvidiaThermometer } from './nvidia'
import { OverlayWindow } from './overlay-window'
import { Sampler } from './sampler'

export interface PerformanceOptions {
  dir: string
  settings: Settings
  systemLanguage(): string
  /** The running game that was opened last, if any. */
  game(): { id: string; title: string } | null
  pids(gameId: string): number[]
  played(gameId: string): number
  /** PresentMon, where it is installed. */
  tool(): string | null
  toolHash: string
  /** Whether Obsidian's own window can be seen, and whether it has the focus. */
  window(): { visible: boolean; focused: boolean }
  /** New figures for Obsidian's own page. */
  send(gameId: string, readings: Readings): void
  /** Measuring itself goes differently than before. */
  onChange(): void
  note(line: string): void
}

export class Performance {
  private state: Measuring = { frames: 'ready', blocked: false }
  /** The page shows figures now. */
  private watched = false
  /** The overlay was sent away with its keys. */
  private dismissed = false
  private last: { readings: Readings; sample: CounterSample | null } = { readings: {}, sample: null }
  private readonly overlay = new OverlayWindow()
  private readonly frames: FrameSource
  private readonly sampler: Sampler

  constructor(private readonly opts: PerformanceOptions) {
    this.frames = new FrameSource({
      tool: opts.tool,
      sha256: opts.toolHash,
      mark: join(opts.dir, 'measuring-frames'),
      onState: (frames) => this.set({ frames })
    })
    this.sampler = new Sampler({
      counters: new WindowsCounters(),
      frames: this.frames,
      thermometer: new NvidiaThermometer(),
      pids: opts.pids,
      onReadings: (id, readings, sample) => {
        this.last = { readings, sample }
        if (this.pageLooks()) opts.send(id, readings)
        this.draw()
      },
      onBlocked: (blocked) => this.set({ blocked }),
      onCost: (percent) => opts.note(`Measuring the open game took ${percent.toFixed(2)}% of the processor.`)
    })
  }

  /** How it is going, for the page. */
  measuring(): Measuring {
    return { ...this.state, ...(!this.opts.tool() && { frames: 'missing' }) }
  }

  /** Call at the start. */
  clearLeftover(): Promise<void> {
    return this.frames.clearLeftover()
  }

  /** The page says whether it shows figures. */
  watch(on: boolean): void {
    this.watched = on
    this.update()
  }

  /** Shows the overlay or sends it away. Only the keys do this, and only until the next game. */
  toggle(): void {
    if (!this.opts.game()) return
    this.dismissed = !this.dismissed
    this.update()
  }

  /** Call when a game opens or closes, a setting changes, or Obsidian's window comes or goes. */
  update(): void {
    const game = this.opts.game()
    if (!game) this.dismissed = false
    const overlay = !!game && !!this.opts.settings.overlay && !this.dismissed
    const wanted = game && (overlay || this.pageLooks()) ? game.id : null
    if (wanted !== this.sampler.running) {
      this.last = { readings: {}, sample: null }
      if (wanted && this.state.frames !== 'ready') this.set({ frames: 'ready' })
      this.sampler.measure(wanted)
    }
    if (overlay) this.draw()
    else this.overlay.close()
  }

  finish(gameId: string): SessionPerformance | undefined {
    return this.sampler.finish(gameId)
  }

  /** The tool is about to be replaced or taken away, which Windows refuses while it runs. */
  releaseTool(): Promise<void> {
    return this.frames.stop()
  }

  /** Obsidian closes. Waits for the trace to end, as Windows would otherwise go on with it. */
  async stop(): Promise<void> {
    this.watched = false
    this.sampler.measure(null)
    this.overlay.close()
    await this.frames.stop()
  }

  private pageLooks(): boolean {
    return this.watched && this.opts.settings.liveReadings !== false && this.opts.window().visible
  }

  private draw(): void {
    const { settings } = this.opts
    const game = this.opts.game()
    if (!game || !settings.overlay || this.dismissed) return
    if (this.opts.window().focused) return this.overlay.hide()
    const { theme, accent, customTheme } = settings
    this.overlay.show({
      ...overlayLook(settings),
      title: game.title,
      played: this.opts.played(game.id),
      values: this.last.readings,
      look: { theme, accent, customTheme },
      language: settings.language,
      systemLanguage: this.opts.systemLanguage()
    }, settings.uiScale, this.last.sample?.window)
  }

  private set(change: Partial<Measuring>): void {
    const next = { ...this.state, ...change }
    if (next.frames === this.state.frames && next.blocked === this.state.blocked) return
    this.state = next
    this.opts.onChange()
  }
}
