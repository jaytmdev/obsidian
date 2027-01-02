import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { parse, resolve as resolvePath } from 'node:path'
import type { InstallOptions, Task, TaskKind } from '../shared/types'
import { run } from './exec'
import { lastErrorLine, parseProgress, type Progress } from './parse'
import { systemTool } from './windows'

export interface Command {
  file: string
  args: string[]
  env?: NodeJS.ProcessEnv
}

/** What a job Obsidian does itself is given. A job that reads `signal` can be paused, and must stop when it aborts. */
export interface JobControl {
  readonly signal: AbortSignal
  progress(figures: Progress): void
}

export type InProcessJob = (job: JobControl) => Promise<void>

/** A task that knows how much room its game will take up. */
export interface SizedTask extends Task {
  needsBytes?: number
  /** Paused by Obsidian closing, not by the user. */
  cutOff?: boolean
}

interface ActiveJob {
  task: SizedTask
  child?: ChildProcess
  /** Obsidian is doing the work itself, so there is no process to stop. */
  inProcess?: boolean
  /** The work is over and its result is being written down, which takes a moment. */
  recording?: boolean
  /** Set once the work has asked for its signal, which means it can be stopped. */
  abort?: AbortController
  /** Resolves when the tool's whole process tree has been stopped, if that was asked for. */
  killed?: Promise<unknown>
  /** Resolves when nothing of this job is running any more. */
  settled: Promise<void>
}

export interface TaskQueueOptions {
  /** Resolved when the job starts, so a moved helper or changed install is picked up. */
  command(task: Task): Promise<Command | InProcessJob>
  onChange(tasks: Task[]): void
  /**
   * Runs before the job is marked done, so its result is checked and recorded first.
   * Throwing marks the job as failed. `output` is the end of what the tool printed.
   */
  onFinished(task: Task, output: string): void | Promise<void>
  /** Called once each time a job ends as done or failed. Never for restored, paused or removed jobs. */
  onSettled?(task: Task): void
  /** Whether a job has to wait, as when its game is open. Call `wake` when that may have changed. */
  held?(task: Task): boolean
  /** Given copies of the unfinished jobs whenever that list changes, but not for progress. */
  save?(tasks: Task[]): void
}

const KINDS: readonly string[] = [
  'install', 'update', 'repair', 'uninstall', 'move', 'sync', 'setup', 'import'
] satisfies TaskKind[]
/** Stopping these halfway could leave things in a mess, even where the tool would allow it. */
const UNPAUSABLE: readonly TaskKind[] = ['setup', 'uninstall', 'import', 'sync']
/** These wait while the queue is suspended. */
const SUSPENDABLE: readonly TaskKind[] = ['install', 'update', 'repair']
const UNFINISHED: readonly unknown[] = ['queued', 'running', 'paused'] satisfies Task['status'][]
const PROGRESS_EVERY_MS = 250

/** Runs install jobs one at a time. Both helper tools resume a stopped download. */
export class TaskQueue {
  private tasks: SizedTask[] = []
  private active: ActiveJob | null = null
  private stopping = false
  private suspended = false
  /** Settles when the job that suspend stopped is really gone. */
  private stopped: Promise<void> = Promise.resolve()
  private saved = '[]'

  constructor(private readonly opts: TaskQueueOptions) {}

  list(): SizedTask[] {
    return this.tasks
  }

  /** Whether a job is under way, including one that is still being stopped. */
  get busy(): boolean {
    return this.active !== null
  }

  /** The job that closing Obsidian would cut off halfway, as there is no way to stop it cleanly. */
  get unstoppable(): Task | null {
    const active = this.active
    return active?.inProcess && !active.abort && !active.recording ? active.task : null
  }

  /** Whether a job is using this game's files. True until a paused one has really stopped. */
  isUsing(gameId: string): boolean {
    return this.active?.task.gameId === gameId
  }

  /** Starts a job that was held back, if it no longer has to wait. */
  wake(): void {
    void this.pump()
  }

  add(
    gameId: string, title: string, kind: TaskKind, target?: string, options?: InstallOptions, needsBytes?: number
  ): SizedTask {
    const existing = this.tasks.find((t) => t.gameId === gameId && t.status !== 'done' && t.status !== 'failed')
    if (existing) throw new Error(`${title} already has a job in the queue.`)
    // A new attempt replaces the finished record for the same game.
    this.tasks = this.tasks.filter((t) => t.gameId !== gameId)
    const task: SizedTask = { id: randomUUID(), gameId, title, kind, target, status: 'queued' }
    if (options) task.options = options
    if (needsBytes) task.needsBytes = needsBytes
    this.tasks.push(task)
    this.changed()
    void this.pump()
    return task
  }

  /** Brings back what `save` was given, all of it paused. Entries that don't make sense are left out. */
  restore(saved: unknown, reviewOnly = false): void {
    for (const entry of Array.isArray(saved) ? saved : []) {
      const task = readTask(entry)
      if (task && !this.tasks.some((t) => t.id === task.id || t.gameId === task.gameId)) {
        // A backup can be stale. Even automatic updates have to be explicitly resumed from it.
        if (reviewOnly) delete task.cutOff
        this.tasks.push(task)
      }
    }
    this.changed()
  }

  pause(id: string): void {
    const task = this.find(id)
    if (task.status !== 'queued' && task.status !== 'running') return
    if (task.status === 'running' && this.active?.inProcess && !this.active.abort) {
      throw new Error("This job can't be paused.")
    }
    task.status = 'paused'
    delete task.cutOff
    task.speedMiB = task.eta = undefined
    if (this.active?.task === task) this.stopActive()
    this.changed()
  }

  resume(id: string): void {
    const task = this.find(id)
    if (task.status !== 'paused' && task.status !== 'failed') return
    task.status = 'queued'
    task.error = undefined
    delete task.cutOff
    this.changed()
    void this.pump()
  }

  /** Moves a waiting job among the other waiting ones. Every other job keeps its place. */
  move(id: string, to: 'first' | 'up' | 'down'): void {
    const task = this.find(id)
    if (task.status !== 'queued') return // It has just started.
    const waiting = this.tasks.filter((t) => t.status === 'queued')
    const from = waiting.indexOf(task)
    waiting.splice(from, 1)
    waiting.splice(to === 'first' ? 0 : to === 'up' ? Math.max(0, from - 1) : from + 1, 0, task)
    this.tasks = this.tasks.map((t) => (t.status === 'queued' ? waiting.shift()! : t))
    this.changed()
  }

  /** Pauses the waiting jobs first, so that none of them starts in the place of the running one. */
  pauseAll(): void {
    for (const t of this.tasks) if (t.status === 'queued') t.status = 'paused'
    const active = this.active
    if (active?.task.status === 'running' && !UNPAUSABLE.includes(active.task.kind) && this.canStop(active)) this.pause(active.task.id)
    else this.changed()
  }

  /**
   * Holds back installs, updates and repairs. One that is running stops and goes back to waiting, where it
   * was. Resolves once nothing of that one is running any more.
   */
  async suspend(): Promise<void> {
    if (this.suspended) return this.stopped
    this.suspended = true
    const active = this.active
    if (active?.task.status === 'running' && SUSPENDABLE.includes(active.task.kind) && this.canStop(active)) {
      active.task.status = 'queued'
      active.task.speedMiB = active.task.eta = undefined
      this.stopActive()
      this.stopped = active.settled
    }
    this.changed()
    return this.stopped
  }

  /** Lets them go on. One that is still being stopped starts again once it has. */
  unsuspend(): void {
    if (!this.suspended) return
    this.suspended = false
    this.changed()
    void this.pump()
  }

  /** Removes a job that isn't running. Files already downloaded stay where they are. */
  dismiss(id: string): void {
    if (this.find(id).status === 'running') throw new Error('Pause the job before removing it.')
    this.tasks = this.tasks.filter((t) => t.id !== id)
    this.changed()
  }

  /**
   * Stops for good, before the app closes. Resolves once the tool and its workers are gone, or after
   * `timeoutMs`. Work that can't be interrupted is given that long to finish.
   */
  async stopAll(timeoutMs = 10_000): Promise<void> {
    this.stopping = true
    const active = this.active
    if (!active) return
    if (!active.inProcess || active.abort) {
      if (active.task.status === 'running') {
        active.task.status = 'paused'
        active.task.cutOff = true
      }
      this.stopActive()
      this.changed()
    }
    if (!active.child && !active.inProcess) return // Still being prepared, so nothing has started.
    let timer: NodeJS.Timeout | undefined
    await Promise.race([active.settled, new Promise<void>((r) => { timer = setTimeout(r, timeoutMs) })])
    clearTimeout(timer)
  }

  private find(id: string): SizedTask {
    const task = this.tasks.find((t) => t.id === id)
    if (!task) throw new Error('That job is no longer in the queue.')
    return task
  }

  private canStop(active: ActiveJob): boolean {
    return !active.inProcess || !!active.abort
  }

  private stopActive(): void {
    this.active?.abort?.abort()
    const child = this.active?.child
    if (!child?.pid) return
    // The tools use worker processes, so the whole tree has to go.
    this.active!.killed = run(systemTool('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'])
      .then(({ code }) => code === 0 || child.kill())
      .catch(() => child.kill())
  }

  private changed(): void {
    for (const t of this.tasks) {
      if (this.suspended && t.status === 'queued' && SUSPENDABLE.includes(t.kind)) t.waitingFor = 'game'
      else delete t.waitingFor
    }
    this.opts.onChange(this.tasks)
    if (!this.opts.save) return
    const unfinished = this.tasks
      .filter((t) => UNFINISHED.includes(t.status))
      .map(({ id, gameId, title, kind, status, target, options, needsBytes, percent, cutOff }) =>
        ({ id, gameId, title, kind, status, target, options, needsBytes, percent, cutOff }))
    // Progress alone isn't worth writing to disk several times a second.
    const key = JSON.stringify(unfinished.map((t) => ({ ...t, percent: undefined })))
    if (key === this.saved) return
    this.saved = key
    try {
      this.opts.save(unfinished)
    } catch (err) {
      console.error('Could not save the job queue:', err)
    }
  }

  private async pump(): Promise<void> {
    if (this.active || this.stopping) return
    const task = this.tasks.find((t) => t.status === 'queued' && !t.waitingFor && !this.opts.held?.(t))
    if (!task) return
    let settle = (): void => {}
    const active: ActiveJob = { task, settled: new Promise((r) => { settle = r }) }
    this.active = active
    task.status = 'running'
    this.changed()
    try {
      const command = await this.opts.command(task)
      // It may have been paused, and even resumed, while the command was being prepared.
      if (this.statusOf(task) === 'running') {
        const output =
          typeof command === 'function' ? await this.perform(active, command) : await this.execute(active, command)
        // Work that got to its end before a pause took hold is finished, so don't do it again.
        task.status = 'running'
        active.recording = true
        active.inProcess = true // Recording the result can't be interrupted.
        active.abort = undefined
        await this.opts.onFinished(task, output)
        task.status = 'done'
        task.percent = 100
      }
    } catch (err) {
      if (this.statusOf(task) === 'running') {
        task.status = 'failed'
        task.error = err instanceof Error ? err.message : String(err)
      }
    }
    // The tool's workers can outlast it, and must be gone before anything else uses the same files.
    if (active.killed) await active.killed
    task.speedMiB = task.eta = undefined
    this.active = null
    this.changed()
    settle()
    void this.pump()
    const ended = ['done', 'failed'].includes(this.statusOf(task))
    if (ended && this.tasks.includes(task)) this.opts.onSettled?.(task)
  }

  /** Reads the status without TypeScript assuming it can't change across an await. */
  private statusOf(task: Task): Task['status'] {
    return task.status
  }

  /** Shows new figures, at most a few times a second. */
  private reporter(task: Task): (figures: Progress) => void {
    let lastEmit = 0
    return (figures) => {
      if (task.status !== 'running') return
      Object.assign(task, figures)
      const now = Date.now()
      if (now - lastEmit <= PROGRESS_EVERY_MS) return
      lastEmit = now
      this.changed()
    }
  }

  private async perform(active: ActiveJob, job: InProcessJob): Promise<string> {
    const abort = new AbortController()
    active.inProcess = true
    await job({
      get signal() {
        active.abort = abort
        return abort.signal
      },
      progress: this.reporter(active.task)
    })
    return ''
  }

  private execute(active: ActiveJob, { file, args, env }: Command): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, { windowsHide: true, env: { ...process.env, ...env } })
      active.child = child
      const report = this.reporter(active.task)
      let tail = ''
      const read = (chunk: string): void => {
        tail = (tail + chunk).slice(-8000)
        report(parseProgress(chunk))
      }
      child.stdout.setEncoding('utf8').on('data', read)
      child.stderr.setEncoding('utf8').on('data', read)
      child.once('error', reject)
      child.once('close', (code) => {
        if (code === 0) resolve(tail)
        else reject(new Error(lastErrorLine(tail) ?? `The tool stopped with code ${code}.`))
      })
    })
  }
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max

/**
 * Checks install choices from the page or a saved file. They end up on a store tool's command
 * line, so nothing may look like a switch. Throws when they make no sense.
 */
export function readOptions(value: unknown): InstallOptions | undefined {
  if (value === undefined || value === null) return undefined
  const { language, dlcs } = value as Record<string, unknown>
  const isCode = (v: unknown): v is string => isText(v, 128) && /^[^\s"'-][^\0-\x1f"]*$/.test(v)
  if (typeof value !== 'object' || (language !== undefined && !isCode(language)) ||
    (dlcs !== undefined && !(Array.isArray(dlcs) && dlcs.length <= 1000 && dlcs.every(isCode)))) {
    throw new Error("Those install choices aren't valid. Open the install screen and choose again.")
  }
  const options: InstallOptions = {}
  if (language !== undefined) options.language = language
  if (dlcs !== undefined) options.dlcs = [...new Set(dlcs as string[])]
  return options
}

/** One saved job, paused, or null when it isn't one Obsidian could have written. */
/** A backup is replaced only by a list that can be restored in full (including a valid empty list). */
export function readSavedJobs(text: string | null): unknown[] | null {
  if (text === null) return null
  try {
    const value: unknown = JSON.parse(text)
    return Array.isArray(value) && value.every((entry) => readTask(entry) !== null) ? value : null
  } catch {
    return null
  }
}

function readTask(value: unknown): SizedTask | null {
  if (!value || typeof value !== 'object') return null
  const { id, gameId, title, kind, status, target, options, needsBytes, percent, cutOff } = value as Record<string, unknown>
  if (!isText(id, 100) || !isText(gameId, 500) || !isText(title, 500)) return null
  if (typeof kind !== 'string' || !KINDS.includes(kind) || !UNFINISHED.includes(status)) return null
  if (target !== undefined && !isText(target, 32_767)) return null
  const task: SizedTask = { id, gameId, title, kind: kind as TaskKind, status: 'paused', target }
  try {
    const choices = readOptions(options)
    if (choices) task.options = choices
  } catch {
    return null
  }
  if (typeof needsBytes === 'number' && needsBytes > 0 && Number.isFinite(needsBytes)) task.needsBytes = needsBytes
  if (typeof percent === 'number' && percent >= 0 && percent <= 100) task.percent = percent
  // One that was waiting or running then wasn't paused by the user.
  if (cutOff === true || status !== 'paused') task.cutOff = true
  return task
}

const driveOf = (folder: string): string => parse(resolvePath(folder)).root.toLowerCase()

/** Room that games already in the queue have still to take on the drive holding `folder`. */
export function queuedBytes(tasks: SizedTask[], folder: string): number {
  const drive = driveOf(folder)
  return tasks
    .filter((t) => UNFINISHED.includes(t.status) && t.needsBytes && t.target && driveOf(t.target) === drive)
    // What has been written already is missing from the drive's free space, so don't count it twice.
    .reduce((sum, t) => sum + t.needsBytes! * (1 - Math.min(t.percent ?? 0, 100) / 100), 0)
}
