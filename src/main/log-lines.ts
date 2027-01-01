/**
 * What Obsidian writes down about its own work, for the log file and the console. The lines name games,
 * stores and tools, and never the user: no account, no folder, and nothing a tool was given to work with.
 */
import { win32 } from 'node:path'
import { STORE_NAMES, type AppState, type Game, type HelperId, type Task, type UpdateStatus } from '../shared/types'
import { run, type RunResult } from './exec'
import { lastErrorLine } from './parse'

type Running = AppState['running']

/** How long something took, as a line says it: "42 s", "5 min" or "1 h 5 min". */
export function lengthText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** How long a game was open, to the second as its page has it: "42 s", "12 min 5 s" or "1 h 0 min 18 s". */
export function sessionText(ms: number): string {
  const whole = Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : 0
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
  if (h > 0) return `${h} h ${m} min ${s} s`
  return m > 0 ? `${m} min ${s} s` : `${s} s`
}

/** Games per store, in the order the stores turn up: "Steam 12, Epic 3". */
export function storeCounts(games: Pick<Game, 'store'>[]): string {
  const counts = new Map<string, number>()
  for (const { store } of games) counts.set(STORE_NAMES[store], (counts.get(STORE_NAMES[store]) ?? 0) + 1)
  return [...counts].map(([name, count]) => `${name} ${count}`).join(', ') || 'none'
}

export const scanStarted = (online: boolean): string =>
  online ? 'Looking for games on this PC and asking the stores that are signed in.' : 'Looking for games on this PC.'

export function scanFinished(games: Pick<Game, 'store' | 'installed'>[], ms: number): string {
  const installed = games.filter((g) => g.installed).length
  return `The library scan took ${lengthText(ms)}. Games: ${storeCounts(games)}. Installed: ${installed} of ${games.length}.`
}

/**
 * What is new between two looks at the open games. One that is no longer there says nothing here:
 * how it ended, and after how long, is only known where the session itself ends.
 */
export function sessionLines(before: Running, now: Running, title: (id: string) => string): string[] {
  return Object.entries(now)
    .filter(([id, status]) => before[id] !== status)
    .map(([id, status]) => (status === 'running' ? `${title(id)} is running.` : `${title(id)} is starting.`))
}

/** Jobs that began or were paused between two looks at the queue. Progress is no news. */
export function taskLines(before: ReadonlyMap<string, Task['status']>, tasks: Pick<Task, 'id' | 'kind' | 'title' | 'status'>[]): string[] {
  const lines: string[] = []
  for (const { id, kind, title, status } of tasks) {
    if (before.get(id) === status) continue
    if (status === 'running') lines.push(`The ${kind} job for ${title} started.`)
    // Jobs from the last time Obsidian was open come back paused, which nobody did just now.
    else if (status === 'paused' && before.has(id)) lines.push(`The ${kind} job for ${title} was paused.`)
  }
  return lines
}

/** What a step in looking for a new Obsidian is worth saying. A failure is written down where it happens. */
export function updateLine(before: UpdateStatus['state'], now: UpdateStatus): string | null {
  if (now.state === before) return null // Each percent of a download comes by here.
  if (now.state === 'checking') return 'Checking for a new version of Obsidian.'
  if (now.state === 'current') return 'Obsidian is up to date.'
  if (now.state === 'unavailable') return "This copy of Obsidian can't update itself."
  if (now.state === 'downloading') return `Downloading Obsidian ${now.version}.`
  if (now.state === 'ready') return `Obsidian ${now.version} is downloaded and ready to install.`
  return null
}

/**
 * A store tool and what it was asked to do, such as "legendary list". Only the first plain word of the
 * arguments is given, as the others can be a sign-in code, a folder or a game.
 */
export function toolCall(file: string, args: string[]): string {
  const tool = win32.basename(file).replace(/\.exe$/i, '')
  const command = args.find((arg) => /^[a-z]+(-[a-z]+)*$/.test(arg))
  return command ? `${tool} ${command}` : tool
}

/** What went wrong with a tool that has exited, or null when nothing did. */
export function toolProblem({ code, stopped, stderr }: RunResult): string | null {
  if (stopped) return 'took too long and was stopped.'
  if (code === 0) return null
  // Not what it printed as its answer, which is about the user's games and account.
  const said = lastErrorLine(stderr)
  return said ? `ended with code ${code}: ${said}` : `ended with code ${code}.`
}

/** Writes those lines, and remembers what the last look showed so that only changes are written. */
export class Journal {
  private running: Running = {}
  private jobs = new Map<string, Task['status']>()
  private update: UpdateStatus['state'] = 'idle'
  private toolVersions = ''
  /** The last thing said about each tool call. A store that is down fails the same way at every scan. */
  private toolProblems = new Map<string, string>()

  constructor(
    private readonly note: (line: string) => void,
    /** Read when it is needed, as the log takes the place of console.warn after this file is loaded. */
    private readonly warn: (line: string) => void = (line) => console.warn(line)
  ) {}

  scanStarted(online: boolean): void {
    this.note(scanStarted(online))
  }

  scanFinished(games: Pick<Game, 'store' | 'installed'>[], ms: number): void {
    this.note(scanFinished(games, ms))
  }

  sessions(now: Running, title: (id: string) => string): void {
    for (const line of sessionLines(this.running, now, title)) this.note(line)
    this.running = { ...now } // A copy, in case the tracker hands out the list it goes on changing.
  }

  /** `ms` is the time the PC was awake with the game open. */
  sessionEnded(title: string, ms: number): void {
    this.note(`${title} closed after ${sessionText(ms)}.`)
  }

  sessionLost(title: string): void {
    this.note(`${title} was started, but Obsidian never saw it running.`)
  }

  tasks(list: Task[]): void {
    for (const line of taskLines(this.jobs, list)) this.note(line)
    this.jobs = new Map(list.map((task) => [task.id, task.status]))
  }

  /** A job that failed is written down as an error, with what went wrong, by whoever owns the queue. */
  taskDone({ kind, title }: Pick<Task, 'kind' | 'title'>): void {
    this.note(`The ${kind} job for ${title} finished.`)
  }

  updateChanged(status: UpdateStatus): void {
    const line = updateLine(this.update, status)
    this.update = status.state
    if (line) this.note(line)
  }

  /** Store tools that have a newer version out. Said once for each answer that differs from the last. */
  toolUpdates(found: Partial<Record<HelperId, string>>): void {
    const versions = Object.entries(found).map(([id, version]) => `${id} ${version}`).join(', ')
    if (versions && versions !== this.toolVersions) this.note(`Newer store tools are out: ${versions}.`)
    this.toolVersions = versions
  }

  gameUpdates(titles: string[]): void {
    if (titles.length) this.note(`Updates are out for: ${titles.join(', ')}.`)
  }

  /** Runs store tools as `run` does, and warns when one fails. The same failure twice in a row is said once. */
  tools(runTool: typeof run = run): typeof run {
    return async (file, args, opts) => {
      const call = toolCall(file, args)
      const say = (problem: string | null): void => {
        if (problem && this.toolProblems.get(call) !== problem) this.warn(`${call} ${problem}`)
        if (problem) this.toolProblems.set(call, problem)
        else this.toolProblems.delete(call)
      }
      let result: RunResult
      try {
        result = await runTool(file, args, opts)
      } catch (err) {
        say(`could not be run: ${err instanceof Error ? err.message : String(err)}`)
        throw err
      }
      say(toolProblem(result))
      return result
    }
  }
}
