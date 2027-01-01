import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayHistory } from '../src/main/history'
import type { PlaySession } from '../src/shared/types'

const HOUR = 3_600_000
const NOW = new Date(2026, 5, 15, 12).getTime()
let dir: string
const file = (): string => join(dir, 'history.json')
const saved = (): any => JSON.parse(readFileSync(file(), 'utf8'))
const write = (value: unknown): void => writeFileSync(file(), JSON.stringify(value))
const open = (): Promise<PlayHistory> => PlayHistory.open(dir, () => {}, NOW, 50)
const session = (over: Partial<PlaySession> = {}): PlaySession => ({ gameId: 'a', start: NOW - HOUR, end: NOW, minutes: 60, ...over })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-history-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('remembers since when it is kept, and what is added', async () => {
  const history = await open()
  expect(saved()).toEqual({ version: 1, since: NOW, sessions: [], days: [] })
  history.add('a', NOW - HOUR, NOW, 3576.4, NOW)
  history.add('b', NOW - 20_000, NOW, 18, NOW) // Never less than a minute, though it says how many seconds.
  history.add('c', NOW, NOW - HOUR, 300, NOW) // The clock was put back meanwhile.
  const again = await PlayHistory.open(dir, () => {}, NOW + HOUR)
  expect(again.read()).toEqual({ since: NOW, days: [], sessions: [
    session({ gameId: 'a', seconds: 3576 }), session({ gameId: 'b', start: NOW - 20_000, minutes: 1, seconds: 18 }),
    session({ gameId: 'c', start: NOW, minutes: 5, seconds: 300 })
  ] })
  expect(again.read('b').sessions).toHaveLength(1)
})

it('drops entries that make no sense and keeps the rest', async () => {
  const good = session()
  write({
    version: 1, since: 5,
    sessions: [good, null, 'x', session({ end: NOW - 2 * HOUR }), session({ start: Number.NaN }), session({ minutes: 0 }), session({ minutes: 100_001 }),
      session({ start: 0 }), { ...good, gameId: '' }, { ...good, gameId: 7 }, { ...good, minutes: '5' },
      // Seconds that can't belong to the minutes are dropped, and the session stays.
      session({ start: NOW - HOUR + 1, seconds: 3601 }), session({ start: NOW - HOUR + 2, seconds: 5 }), { ...good, start: NOW - HOUR + 3, seconds: '3600' },
      session({ start: NOW - HOUR + 4, seconds: 3600.5 })],
    days: [{ gameId: 'a', day: '2020-02-01', minutes: 5 }, { gameId: 'a', day: '2020-13-01', minutes: 5 }, { gameId: 'a', day: 'x', minutes: 5 }, { gameId: 'a', day: '2020-02-01', minutes: -1 }, 5]
  })
  expect((await open()).read()).toEqual({
    since: 5, days: [{ gameId: 'a', day: '2020-02-01', minutes: 5 }],
    sessions: [good, session({ start: NOW - HOUR + 1, seconds: 3601 }), ...[2, 3, 4].map((ms) => session({ start: NOW - HOUR + ms }))]
  })
})

it.each([['half a file', '{"version":1,'], ['a list', '[]'], ['a later version', '{"version":2}']])('puts %s aside and starts again', async (_name, text) => {
  writeFileSync(file(), text)
  expect((await open()).read()).toEqual({ since: NOW, sessions: [], days: [] })
  const kept = readdirSync(dir).find((name) => name.startsWith('history.json.damaged-'))!
  expect(readFileSync(join(dir, kept), 'utf8')).toBe(text)
  expect(saved().since).toBe(NOW)
})

it('goes back to the copy from its last start when the file is damaged', async () => {
  write({ version: 1, since: 5, sessions: [session()], days: [] })
  await open()
  writeFileSync(file(), '{"version":1,"sess')
  expect((await open()).read()).toEqual({ since: 5, sessions: [session()], days: [] })
  expect(saved().sessions).toHaveLength(1)
})

it('leaves a file alone that cannot be read now', async () => {
  mkdirSync(file())
  const history = await open()
  history.add('a', NOW - HOUR, NOW, 3600, NOW)
  await history.settle()
  expect(readdirSync(dir)).toEqual(['history.json'])
})

it('keeps only the minutes of each day from sessions older than two years', async () => {
  const at = new Date(2024, 5, 14, 23).getTime() // An hour before midnight.
  write({ version: 1, since: 5, sessions: [session(), session({ start: at, end: at + 3 * HOUR, minutes: 180 })], days: [{ gameId: 'a', day: '2024-06-14', minutes: 10 }] })
  const { sessions, days } = (await open()).read()
  expect(sessions).toEqual([session()])
  expect(days).toEqual([{ gameId: 'a', day: '2024-06-14', minutes: 70 }, { gameId: 'a', day: '2024-06-15', minutes: 120 }])
  expect(saved().sessions).toHaveLength(1)
})

it('keeps at most 50,000 sessions, and the time of the others', async () => {
  const sessions = Array.from({ length: 50_002 }, (_, i) => session({ start: NOW - HOUR + i, end: NOW - HOUR + i + 60_000, minutes: 1 }))
  write({ version: 1, since: 5, sessions, days: [] })
  const history = await open()
  expect(history.read().sessions).toHaveLength(50_000)
  expect(history.read().sessions[0]!.start).toBe(NOW - HOUR + 2)
  expect(history.read().days).toEqual([{ gameId: 'a', day: '2026-06-15', minutes: 2 }])
})

it('follows a game to another id, and forgets one or all of them', async () => {
  const day = (gameId: string, minutes: number) => ({ gameId, day: '2024-01-01', minutes })
  write({ version: 1, since: 5, sessions: [session(), session({ gameId: 'b' })], days: [day('a', 5), day('b', 7), day('c', 1)] })
  const history = await open()
  history.move('a', 'b')
  expect(history.read().sessions.map((s) => s.gameId)).toEqual(['b', 'b'])
  expect(history.read().days).toEqual([day('b', 12), day('c', 1)])
  history.remove('b')
  expect(saved()).toMatchObject({ sessions: [], days: [day('c', 1)] })
  history.clear(NOW + 5)
  expect(saved()).toEqual({ version: 1, since: NOW + 5, sessions: [], days: [] })
  expect(existsSync(`${file()}.tmp`)).toBe(false)
})
