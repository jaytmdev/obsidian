/** Keeps a log on this PC, so there is something to go by when a problem is reported. Nothing is sent anywhere. */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'

const MAX_BYTES = 1024 * 1024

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

export interface Log {
  /** Where the files are. */
  dir: string
  /** Writes a line that isn't about a problem. */
  note(text: string): void
  /** The last lines, oldest first. */
  tail(lines: number): string[]
}

/**
 * From now on, what goes to console.error and console.warn is also written to a file, as is anything
 * that would end Obsidian. A log that can't be written is no reason to trouble anyone.
 */
export function startLog(dataDir: string, maxBytes = MAX_BYTES): Log {
  const dir = join(dataDir, 'logs')
  const file = join(dir, 'obsidian.log')
  const write = (kind: string, text: string): void => {
    try {
      mkdirSync(dir, { recursive: true })
      const line = `${new Date().toISOString()} ${kind} ${redact(text).replace(/\r?\n/g, '\n  ')}\n`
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
    }
  }
}
