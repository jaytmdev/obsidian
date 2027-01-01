/** Keeps a log on this PC, so there is something to go by when a problem is reported. Nothing is sent anywhere. */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import type { LogEntry, LogLevel } from '../shared/types'

const MAX_BYTES = 1024 * 1024
/** How many lines the console can look back on. */
export const MAX_ENTRIES = 2000
/** New lines reach the page together, at most this often. */
export const BATCH_MS = 250
/** The file keeps a long line whole. The console only needs to show where it starts. */
const MAX_ENTRY_CHARS = 4000

/** The words the file uses, and how serious the console takes each to be. */
const LEVELS = { INFO: 'info', WARN: 'warn', ERROR: 'error', CRASH: 'error' } as const satisfies Record<string, LogLevel>
type Kind = keyof typeof LEVELS

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** One or more of either slash, as paths also turn up in JSON and addresses. */
const SLASH = '[\\\\/]+'

function account(): { home: string; user: string } {
  try {
    return { home: homedir(), user: userInfo().username }
  } catch {
    return { home: homedir(), user: '' } // Windows can't always say.
  }
}

/** Random text changes between letters and digits all the time. Words and dates don't. */
function looksRandom(word: string): boolean {
  const text = word.replace(/[-_+=]/g, '')
  let changes = 0
  for (let i = 1; i < text.length; i++) {
    if (/\d/.test(text[i]!) !== /\d/.test(text[i - 1]!)) changes++
  }
  return changes >= 5
}

const NAMED_SECRET =
  /\b((?:access|refresh|id|auth|session)[_-]?(?:token|id)|client[_-]?secret|authorization[_-]?code|password|passwd|secret|token|code)(["']?\s*[:=]\s*["']?)([^\s"',;&]+)/gi

/** Takes out what says who someone is or lets another person in: names in paths, addresses, codes and tokens. */
export function redact(text: string, { home, user } = account()): string {
  const homePath = home.split(/[\\/]+/).filter(Boolean).map((part) => `(?:${escape(part)}|${escape(encodeURIComponent(part))})`).join(SLASH)
  let out = text.replace(new RegExp(`${homePath}(?![\\w-])`, 'gi'), '%USERPROFILE%')
  // Other accounts on this PC, and the short names Windows makes, such as JANEDO~1.
  out = out.replace(/([a-z]:[\\/]+Users[\\/]+)(?!Public\b|Default\b)([^\\/:*?"<>|\r\n]+(?=[\\/])|[^\s\\/:*?"'<>|]+)/gi, '$1%USERNAME%')
  if (user) out = out.replace(new RegExp(`(?<=[\\\\/])${escape(user)}(?=[\\\\/"'\\s]|$)`, 'gim'), '%USERNAME%')
  return out
    .replace(/\b([a-z][a-z\d+.-]*:\/\/)[^\s/?#"'<>@]+@/gi, '$1')
    .replace(/\b([a-z][a-z\d+.-]*:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]+/gi, '$1?[removed]')
    .replace(/[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/gi, '[e-mail]')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [removed]')
    .replace(NAMED_SECRET, (all, name: string, between: string, value: string) =>
      // "code" is also what errors have, such as code: 'ENOENT' or code: 5.
      name.toLowerCase() === 'code' && (/^[A-Z][A-Z\d_]*$/.test(value) || !/\d/.test(value) || value.length < 6)
        ? all
        : `${name}${between}[removed]`)
    .replace(/\bS-1-5-21-[\d-]+/g, '[account id]')
    .replace(/\beyJ[\w-]+(?:\.[\w-]+)*/g, '[removed]')
    .replace(/[\w+=-]{24,}/g, (word) => (looksRandom(word) ? '[removed]' : word))
}

/** Takes out a name wherever it stands as a word of its own. */
export const withoutName = (text: string, name: string): string =>
  text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'giu'), '[account]')

/**
 * The last lines of the log, kept in memory for the console. It is only ever given text that has
 * been cleaned, so nothing it holds or hands on names anyone.
 */
export class LogBuffer {
  private list: LogEntry[] = []
  private lastId = 0
  private waiting: LogEntry[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private send: ((entries: LogEntry[]) => void) | null = null

  constructor(private readonly max = MAX_ENTRIES, private readonly everyMs = BATCH_MS) {}

  add(kind: Kind, clean: string, time = Date.now()): void {
    // Well formed, as the cut may fall in the middle of a character made of two.
    const text = clean.length > MAX_ENTRY_CHARS ? `${clean.slice(0, MAX_ENTRY_CHARS).toWellFormed()}…` : clean
    const entry: LogEntry = { id: ++this.lastId, time, level: LEVELS[kind], text }
    this.list.push(entry)
    if (this.list.length > this.max) this.list.splice(0, this.list.length - this.max)
    if (!this.send) return
    this.waiting.push(entry)
    // More than the console keeps would be dropped there anyway.
    if (this.waiting.length > this.max) this.waiting.shift()
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), this.everyMs)
    this.timer.unref?.() // Lines nobody has seen yet are no reason to keep Obsidian open.
  }

  /** Oldest first. */
  entries(): LogEntry[] {
    return [...this.list]
  }

  /**
   * Hands on new lines together, at most once every `everyMs`, until the function it returns is called.
   * Only the last to ask is told: there is one window.
   */
  follow(send: (entries: LogEntry[]) => void): () => void {
    this.send = send
    return () => {
      if (this.send !== send) return
      this.send = null
      this.waiting = []
      if (this.timer) clearTimeout(this.timer)
      this.timer = null
    }
  }

  private flush(): void {
    this.timer = null
    const batch = this.waiting
    this.waiting = []
    try {
      if (batch.length) this.send?.(batch)
    } catch {
      // The window may be on its way out. The lines stay in the list for the next one to ask.
    }
  }
}

export interface Log {
  /** Where the files are. */
  dir: string
  /** Writes a line that isn't about a problem. */
  note(text: string): void
  /** The last lines, oldest first. */
  tail(lines: number): string[]
  /** The last lines as the console shows them, oldest first. */
  entries(): LogEntry[]
  /** Hands on lines written from now on, a few at a time, until the function it returns is called. */
  follow(send: (entries: LogEntry[]) => void): () => void
  /** Names of the user's store accounts, asked for with every line and left out of it. */
  hide(names: () => string[]): void
}

/**
 * From now on, what goes to console.error and console.warn is also written to a file, as is anything
 * that would end Obsidian. A log that can't be written is no reason to trouble anyone.
 */
export function startLog(dataDir: string, maxBytes = MAX_BYTES, buffer = new LogBuffer()): Log {
  const dir = join(dataDir, 'logs')
  const file = join(dir, 'obsidian.log')
  let names = (): string[] => []
  const write = (kind: Kind, text: string): void => {
    try {
      let clean = redact(text)
      for (const name of names()) if (name) clean = withoutName(clean, name)
      const now = new Date()
      // First, as the console has to show a line even when the drive can't take it.
      buffer.add(kind, clean, now.getTime())
      mkdirSync(dir, { recursive: true })
      const line = `${now.toISOString()} ${kind} ${clean.replace(/\r?\n/g, '\n  ')}\n`
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) + Buffer.byteLength(line) > maxBytes) renameSync(file, `${file}.1`)
      appendFileSync(file, line)
    } catch {
      // The drive may be full or read-only. Saying so on the console would only end up here again.
    }
  }
  for (const [name, kind] of [['error', 'ERROR'], ['warn', 'WARN']] as const) {
    const show = console[name].bind(console)
    console[name] = (...args: unknown[]) => {
      write(kind, format(...args))
      show(...args)
    }
  }
  // The monitor only looks on: the error still does what it would have done.
  process.on('uncaughtExceptionMonitor', (err) => write('CRASH', format(err)))
  process.on('unhandledRejection', (err) => console.error('Nothing dealt with this error:', err))
  const read = (path: string): string[] => {
    try {
      return readFileSync(path, 'utf8').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }
  return {
    dir,
    note: (text) => write('INFO', text),
    tail: (lines) => {
      const now = read(file)
      return (now.length < lines ? [...read(`${file}.1`), ...now] : now).slice(-lines)
    },
    entries: () => buffer.entries(),
    follow: (send) => buffer.follow(send),
    hide: (from) => {
      names = from
    }
  }
}
