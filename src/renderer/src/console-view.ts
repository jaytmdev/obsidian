/** What the console shows of the log, and when it follows new lines. Kept apart from the page so it can be tested without one. */
import type { LogEntry, LogLevel } from '../../shared/types'

/** As many lines as the main process keeps. */
export const KEPT = 2000
/** Lines drawn at first, and added by each press of "Show older lines". Every line drawn costs the page a little. */
export const DRAWN_STEP = 500

export const LEVEL_CHOICES = ['all', 'warn', 'error'] as const
export type LevelChoice = (typeof LEVEL_CHOICES)[number]

export interface ConsoleFilter {
  level: LevelChoice
  text: string
}

export interface ConsoleLog {
  /** The lines on show, before any filter, oldest first. */
  shown: LogEntry[]
  /** Lines that came while paused. */
  held: LogEntry[]
  paused: boolean
  /** The highest id that has come by. Ids only go up, so a line at or below it is one the console has had, or cleared. */
  lastId: number
}

export const EMPTY_LOG: ConsoleLog = { shown: [], held: [], paused: false, lastId: 0 }

/** Takes in lines from the main process, leaving out any that came before. The oldest go once there are more than `max`. */
export function receive(log: ConsoleLog, entries: LogEntry[], max = KEPT): ConsoleLog {
  const fresh = entries.filter((e) => e.id > log.lastId)
  if (!fresh.length) return log
  const lastId = fresh.at(-1)!.id
  if (log.paused) return { ...log, held: [...log.held, ...fresh].slice(-max), lastId }
  return { ...log, shown: [...log.shown, ...fresh].slice(-max), lastId }
}

/** Resuming shows what was held back. */
export function setPaused(log: ConsoleLog, paused: boolean, max = KEPT): ConsoleLog {
  if (paused === log.paused) return log
  return paused ? { ...log, paused } : { ...log, paused, held: [], shown: [...log.shown, ...log.held].slice(-max) }
}

/** Empties the view. The log file and what the main process keeps stay as they are. */
export const clear = (log: ConsoleLog): ConsoleLog => ({ ...log, shown: [], held: [] })

/** Lines of the chosen kind that have every word of the text in them, in any order and in either case. */
export function filterEntries(entries: LogEntry[], { level, text }: ConsoleFilter): LogEntry[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (level === 'all' && !words.length) return entries
  return entries.filter((e) => {
    if (level !== 'all' && e.level !== level) return false
    const line = e.text.toLowerCase()
    return words.every((word) => line.includes(word))
  })
}

/** The newest `count` lines, and how many older ones were left out. */
export function newest(entries: LogEntry[], count: number): { drawn: LogEntry[]; older: number } {
  const older = Math.max(0, entries.length - count)
  return { drawn: older ? entries.slice(older) : entries, older }
}

/**
 * Whether a scrolled area is at its end, so that new lines should keep it there. A little short of the
 * end counts too, as a zoomed page scrolls by fractions of a pixel.
 */
export const atEnd = (
  { scrollTop, clientHeight, scrollHeight }: Pick<Element, 'scrollTop' | 'clientHeight' | 'scrollHeight'>, slack = 24
): boolean => scrollHeight - clientHeight - scrollTop <= slack

/** The words the log file uses. They are the same in every language, as the file is. */
export const LEVEL_WORDS: Record<LogLevel, string> = { info: 'INFO', warn: 'WARN', error: 'ERROR' }

/** The time of day on this PC's clock, always as wide: 09:05:07. */
export function clock(time: number): string {
  const at = new Date(time)
  return [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

/** Lines written the way the log file writes them, so that a copy reads like the file. */
export const copyText = (entries: LogEntry[]): string =>
  entries.map((e) => `${new Date(e.time).toISOString()} ${LEVEL_WORDS[e.level]} ${e.text.replace(/\r?\n/g, '\n  ')}`).join('\n')
