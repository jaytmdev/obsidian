/** Shows Windows that jobs are running: the PC stays awake, and the taskbar and tray icon show how far they are. */
import { powerSaveBlocker, type BrowserWindow } from 'electron'
import { formatPercent, t } from '../shared/i18n'
import type { Task } from '../shared/types'

export interface ActivityState {
  awake: boolean
  mode: 'none' | 'normal' | 'indeterminate' | 'paused' | 'error'
  /** 0 to 1. */
  value: number
  /** The game being worked on, or '' when none is. */
  title: string
}

export function activityOf(tasks: Pick<Task, 'status' | 'percent' | 'title'>[]): ActivityState {
  const share = (percent = 0): number => Math.round(Math.min(Math.max(percent, 0), 100)) / 100
  const running = tasks.find((task) => task.status === 'running')
  if (running) {
    const known = running.percent !== undefined
    return { awake: true, mode: known ? 'normal' : 'indeterminate', value: share(running.percent), title: running.title }
  }
  const idle = { awake: false, value: 0, title: '' }
  if (tasks.some((task) => task.status === 'failed')) return { ...idle, mode: 'error', value: 1 }
  // Stopped partway, by the user or while a game is open. One that hasn't begun has nothing to show.
  const halfway = tasks.find((task) => (task.status === 'paused' || task.status === 'queued') && !!task.percent)
  return halfway ? { ...idle, mode: 'paused', value: share(halfway.percent) } : { ...idle, mode: 'none' }
}

export interface ActivityOptions {
  window(): BrowserWindow | null
  tray: { setStatus(text: string): void }
  /** The setting to keep the PC awake. */
  keepAwake(): boolean
}

const TITLE_MAX = 80

export class Activity {
  private tasks: Task[] = []
  private blocker: number | null = null
  private bar = ''
  private status = ''
  /** Failed jobs the user has seen, as the window has had the focus since. */
  private seen = new Set<string>()
  private stopped = false

  constructor(private readonly opts: ActivityOptions) {}

  /** Call for every change to the queue. Windows only hears about it when there is something new to show. */
  update(tasks: Task[] = this.tasks): void {
    if (this.stopped) return
    this.tasks = tasks
    const window = this.openWindow()
    if (window?.isFocused()) this.seeFailures()
    for (const id of this.seen) if (!tasks.some((task) => task.id === id && task.status === 'failed')) this.seen.delete(id)
    const now = activityOf(tasks.filter((task) => !this.seen.has(task.id)))
    this.stayAwake(now.awake && this.opts.keepAwake())
    this.show(window, now)
    this.say(now)
  }

  /** The window has the focus, so a failure has been seen. */
  focused(): void {
    this.seeFailures()
    this.update()
  }

  /** The window has a new button on the taskbar, which knows nothing yet. */
  shown(): void {
    this.bar = ''
    this.update()
  }

  /** Lets go of everything, before Obsidian closes. */
  stop(): void {
    this.update([])
    this.stopped = true
  }

  private seeFailures(): void {
    for (const task of this.tasks) if (task.status === 'failed') this.seen.add(task.id)
  }

  private openWindow(): BrowserWindow | null {
    const window = this.opts.window()
    return window && !window.isDestroyed() ? window : null
  }

  private stayAwake(on: boolean): void {
    if (on === (this.blocker !== null)) return
    if (on) this.blocker = powerSaveBlocker.start('prevent-app-suspension')
    else {
      powerSaveBlocker.stop(this.blocker!)
      this.blocker = null
    }
  }

  private show(window: BrowserWindow | null, { mode, value }: ActivityState): void {
    const bar = `${mode} ${value}`
    if (!window || bar === this.bar) return
    this.bar = bar
    if (mode === 'none') window.setProgressBar(-1)
    else window.setProgressBar(mode === 'indeterminate' ? 2 : value, { mode })
  }

  private say({ title, mode, value }: ActivityState): void {
    const letters = [...title]
    const short = letters.length > TITLE_MAX ? `${letters.slice(0, TITLE_MAX - 1).join('')}…` : title
    const status =
      !title ? ''
      : mode === 'normal' ? t('tray.progress', { title: short, percent: formatPercent(value * 100) })
      : `Obsidian: ${short}`
    if (status === this.status) return
    this.status = status
    this.opts.tray.setStatus(status)
  }
}
