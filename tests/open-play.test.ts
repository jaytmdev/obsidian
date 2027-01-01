import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OpenPlays, type OpenPlay } from '../src/main/open-play'

let dir: string
const file = (): string => join(dir, 'playing.json')
const play = (over: Partial<OpenPlay> = {}): OpenPlay => ({ gameId: 'a', start: 1_000_000, at: 1_600_000, seconds: 500, ...over })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-open-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps what is open, and nothing once nothing is', () => {
  const plays = new OpenPlays(file())
  expect(plays.read()).toEqual([])
  plays.write([play(), play({ gameId: 'b', seconds: 0 })])
  expect(new OpenPlays(file()).read()).toEqual([play()])
  plays.write([])
  expect(existsSync(file())).toBe(false)
  plays.write([]) // Nothing to do, and nothing to complain about.
  expect(new OpenPlays(file()).read()).toEqual([])
})

it('believes a file only as far as the clock allows', () => {
  const write = (games: unknown): void => writeFileSync(file(), JSON.stringify({ version: 1, games }))
  const read = (): OpenPlay[] => new OpenPlays(file()).read()
  write([
    play({ seconds: 9_999 }), play({ gameId: 'b', seconds: 12.9 }), play({ gameId: '' }), play({ gameId: '__proto__' }), play({ gameId: 'x'.repeat(501) }),
    play({ at: 999_000 }), play({ start: Number.NaN }), play({ seconds: -5 }), play({ seconds: Number.POSITIVE_INFINITY, at: 1_000_500 }),
    { ...play(), seconds: '500' }, { ...play(), gameId: 7 }, null, 'x', 5
  ])
  expect(read()).toEqual([play({ seconds: 600 }), play({ gameId: 'b', seconds: 12 })])
  write('x')
  expect(read()).toEqual([])
  writeFileSync(file(), JSON.stringify({ version: 2, games: [play()] }))
  expect(read()).toEqual([])
  writeFileSync(file(), '{"version":1,"games":[{"gameId":"a","sta') // Cut short by a power cut.
  expect(read()).toEqual([])
})

it('never gets in the way when the file cannot be written', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mkdirSync(join(file(), 'x'), { recursive: true })
  const plays = new OpenPlays(file())
  expect(() => plays.write([play()])).not.toThrow()
  expect(console.error).toHaveBeenCalledTimes(1)
  rmSync(file(), { recursive: true })
  plays.write([play()])
  expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ version: 1, games: [play()] })
})
