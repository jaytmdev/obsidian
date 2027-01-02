/** What was played and when, as far as Obsidian saw it. Kept apart from the total playtime of each game. */
import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { MINUTES_MAX, splitByDay } from '../shared/days'
import type { SessionPerformance } from '../shared/performance'
import type { History, PlayDay, PlaySession } from '../shared/types'
import { isId as isSafe, isObject, isTime, listDatedCopies, LocalCopies, readWhenFree, SavedFile } from './data'

const SESSIONS_MAX = 50_000

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 500 && isSafe(v)
const isMinutes = (v: unknown): v is number => typeof v === 'number' && v >= 1 && v <= MINUTES_MAX

const within = (v: unknown, most: number): v is number => typeof v === 'number' && v > 0 && v <= most

/** What was measured during a session. Figures no PC can have are left out, and the rest stays. */
function readPerformance(value: unknown): SessionPerformance | undefined {
  if (!isObject(value)) return undefined
  const { seconds, fps, low, memory } = value
  if (!within(seconds, MINUTES_MAX * 60)) return undefined
  const fine = { ...(within(fps, 10_000) && { fps }), ...(within(low, 10_000) && { low }), ...(within(memory, 2 ** 46) && { memory }) }
  return Object.keys(fine).length ? { seconds, ...fine } : undefined
}

function readSession(value: unknown): PlaySession[] {
  if (!isObject(value)) return []
  const { gameId, start, end, minutes, seconds, performance } = value
  if (!isId(gameId) || !isTime(start) || !isTime(end) || !isMinutes(minutes)) return []
  // One of many years would be cut into thousands of days.
  if (end < start || end - start > MINUTES_MAX * 60_000) return []
  // Seconds that can't be right are left out, and the session is still good for its minutes.
  const exact = typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 1 && Math.abs(seconds / 60 - minutes) <= 1
  const measured = readPerformance(performance)
  return [{ gameId, start, end, minutes, ...(exact && { seconds }), ...(measured && { performance: measured }) }]
}

function readDay(value: unknown): PlayDay[] {
  if (!isObject(value)) return []
  const { gameId, day, minutes } = value
  if (!isId(gameId) || !isMinutes(minutes) || typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(Date.parse(day))) return []
  return [{ gameId, day, minutes }]
}

/** Two years back from a time. Sessions before that are only kept as minutes for each day. */
const keptFrom = (now: number): number => {
  const d = new Date(now)
  return d.setFullYear(d.getFullYear() - 2)
}

/** Reads what a file holds, and leaves out what makes no sense. */
export function readHistory(loaded: Record<string, unknown>, now: number): History {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  const sessions = list(loaded['sessions']).flatMap(readSession).sort((a, b) => a.start - b.start)
  const since = loaded['since']
  return { since: isTime(since) && since <= now ? since : (sessions[0]?.start ?? now), sessions, days: list(loaded['days']).flatMap(readDay) }
}

function addDays(days: PlayDay[], list: PlayDay[]): void {
  const known = new Map(days.map((d) => [`${d.day} ${d.gameId}`, d]))
  for (const entry of list) {
    const key = `${entry.day} ${entry.gameId}`
    const same = known.get(key)
    if (same) same.minutes = Math.min(MINUTES_MAX, same.minutes + entry.minutes)
    else {
      const added = { ...entry }
      known.set(key, added)
      days.push(added)
    }
  }
}

/** Keeps only the minutes for each day of sessions that are old, or too many. Says whether there were any. */
function fold(data: History, now: number): boolean {
  const { sessions } = data
  const limit = keptFrom(now)
  const old = sessions.filter((s) => s.end < limit)
  let kept = old.length ? sessions.filter((s) => s.end >= limit) : sessions
  const over = kept.length - SESSIONS_MAX
  if (over > 0) {
    old.push(...kept.slice(0, over)) // The oldest come first.
    kept = kept.slice(over)
  }
  if (!old.length) return false
  data.sessions = kept
  addDays(data.days, old.flatMap((s) => splitByDay(s).map((part) => ({ gameId: s.gameId, ...part }))))
  return true
}

/** Puts two histories together. What is in both counts once, so joining the same one again changes nothing. */
export function joinHistories(one: History, other: History, now: number): History {
  // Both cut down to the same date first, or an old session could be in one and its minutes in the other.
  const [a, b] = [one, other].map(({ since, sessions, days }) => {
    const copy: History = { since, sessions, days: [] }
    addDays(copy.days, days)
    fold(copy, now)
    return copy
  }) as [History, History]
  const sessions = new Map([...b.sessions, ...a.sessions].map((s) => [JSON.stringify([s.gameId, s.start, s.end, s.minutes]), s]))
  const days = new Map(a.days.map((d) => [`${d.day} ${d.gameId}`, d]))
  for (const d of b.days) {
    const key = `${d.day} ${d.gameId}`
    if ((days.get(key)?.minutes ?? 0) < d.minutes) days.set(key, d)
  }
  const joined = { since: Math.min(a.since, b.since), sessions: [...sessions.values()].sort((x, y) => x.start - y.start), days: [...days.values()] }
  fold(joined, now)
  return joined
}

function parseHistory(text: string | null): Record<string, unknown> | null {
  if (text === null) return null
  try {
    const data: unknown = JSON.parse(text)
    return isObject(data) && data['version'] === 1 && Array.isArray(data['sessions']) && Array.isArray(data['days']) ? data : null
  } catch {
    return null
  }
}

export class PlayHistory {
  private constructor(private readonly out: SavedFile, private data: History) {}

  static async open(dir: string, onProblem: (message: string) => void = () => {}, now = Date.now(), waitMs?: number): Promise<PlayHistory> {
    const file = join(dir, 'history.json')
    const copies = new LocalCopies(file, onProblem, { name: 'history', valid: (text) => !!parseHistory(text) })
    const out = new SavedFile(file, onProblem, copies)
    const fresh: History = { since: now, sessions: [], days: [] }
    let text: string | null
    try {
      text = await readWhenFree(file, waitMs)
    } catch (err) {
      // Not worth keeping Obsidian from starting, but what is in the file mustn't be written over either.
      console.error('The play history could not be read, so nothing is added to it this time:', err)
      onProblem("Obsidian couldn't read the play history. It won't change the file this time.")
      out.stop()
      return new PlayHistory(out, fresh)
    }
    const loaded = parseHistory(text)
    if (loaded) {
      copies.record(text!)
      const history = new PlayHistory(out, readHistory(loaded, now))
      if (fold(history.data, now)) history.save()
      return history
    }

    let backup: Record<string, unknown> | null = null
    try {
      backup = parseHistory(await readWhenFree(`${file}.bak`, waitMs))
    } catch (err) {
      console.error('Could not read the local play history backup:', err)
      // The inaccessible backup could hold more than a dated one. Don't write over it with an empty history.
      out.stop()
    }
    if (!backup) {
      try {
        for (const { id } of listDatedCopies(dir, 'history', true)) {
          backup = parseHistory(await readWhenFree(join(dir, 'backups', id), waitMs))
          if (backup) break
        }
      } catch (err) {
        console.error('A dated play history backup could not be read:', err)
        onProblem("Obsidian couldn't read a local play history backup. It won't replace it with an empty history.")
        out.stop()
      }
    }
    if (text !== null && !out.behind) {
      if (!backup) console.error('The play history was damaged, so Obsidian started a new one.')
      try {
        renameSync(file, `${file}.damaged-${now}`)
      } catch (err) {
        console.error('The damaged play history could not be put aside, so nothing is added to it this time:', err)
        out.stop()
      }
    }
    if (backup) onProblem('Obsidian recovered your play history from a local backup.')
    const restored = backup ? readHistory(backup, now) : fresh
    fold(restored, now)
    const history = new PlayHistory(out, restored)
    history.save() // Repairs the primary or records the date a new history began.
    return history
  }

  /** All of it, or only what is about one game. */
  read(gameId?: string): History {
    if (gameId === undefined) return this.data
    const { since, sessions, days } = this.data
    return { since, sessions: sessions.filter((s) => s.gameId === gameId), days: days.filter((d) => d.gameId === gameId) }
  }

  /** `seconds` is how long it ran, which is less than from start to end when the PC slept. */
  add(gameId: string, start: number, end: number, seconds: number, now = Date.now(), performance?: SessionPerformance): void {
    // Checked like a loaded one, as a clock that was changed can give any figures.
    const [session] = readSession({
      gameId, start, end: Math.max(start, end), minutes: Math.max(1, Math.round(seconds / 60)), seconds: Math.max(1, Math.round(seconds)), performance
    })
    if (!session) return
    this.data.sessions.push(session)
    fold(this.data, now)
    this.save()
  }

  /** The game goes on under another id. */
  move(from: string, to: string): void {
    const { sessions, days } = this.data
    if (from === to || !(sessions.some((s) => s.gameId === from) || days.some((d) => d.gameId === from))) return
    for (const s of sessions) if (s.gameId === from) s.gameId = to
    this.data.days = []
    addDays(this.data.days, days.map((d) => (d.gameId === from ? { ...d, gameId: to } : d)))
    this.save()
  }

  remove(gameId: string): void {
    const { sessions, days } = this.data
    this.data.sessions = sessions.filter((s) => s.gameId !== gameId)
    this.data.days = days.filter((d) => d.gameId !== gameId)
    this.save()
  }

  clear(now = Date.now()): void {
    this.data = { since: now, sessions: [], days: [] }
    this.save()
  }

  /** Takes other data in place of its own. Returns the way back, or throws when it can't be saved. */
  async replace(data: History): Promise<() => void> {
    const before = this.data
    const back = (): void => {
      this.data = before
      this.save()
    }
    this.data = data
    this.save()
    await this.out.settle()
    if (!this.out.behind) return back
    back()
    throw new Error("Obsidian couldn't save the play history, so nothing was changed. Check that the drive has free space, restart Obsidian and try again.")
  }

  settle(): Promise<void> {
    return this.out.settle()
  }

  private save(): void {
    this.out.save(JSON.stringify({ version: 1, ...this.data }))
  }
}
