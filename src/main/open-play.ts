/** Games that are open right now and how long for, kept on disk so that a crash or a power cut doesn't cost the time. */
import { readFileSync, rmSync } from 'node:fs'
import { MINUTES_MAX } from '../shared/days'
import { isId, isObject, isTime, replaceFile } from './data'

export interface OpenPlay {
  gameId: string
  /** When it was first seen running, by the clock. */
  start: number
  /** When this was written. */
  at: number
  /** Fewer than between start and at when the PC slept. */
  seconds: number
}

function readPlay(value: unknown): OpenPlay[] {
  if (!isObject(value)) return []
  const { gameId, start, at, seconds } = value
  if (typeof gameId !== 'string' || !gameId || gameId.length > 500 || !isId(gameId)) return []
  if (!isTime(start) || !isTime(at) || typeof seconds !== 'number' || !Number.isFinite(seconds)) return []
  // No longer than the clock allows, whatever the file says.
  const counted = Math.floor(Math.min(seconds, (at - start) / 1000, MINUTES_MAX * 60))
  return counted >= 1 ? [{ gameId, start, at, seconds: counted }] : []
}

export class OpenPlays {
  private empty = false

  constructor(private readonly file: string) {}

  /** What the last run of Obsidian left behind, which is nothing when it closed by itself. */
  read(): OpenPlay[] {
    try {
      const loaded: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      return isObject(loaded) && loaded['version'] === 1 && Array.isArray(loaded['games']) ? loaded['games'].flatMap(readPlay) : []
    } catch {
      return [] // None, or cut short by the very crash it is for.
    }
  }

  /** Never throws, as this is a precaution and no reason to get in the way of a game. */
  write(list: OpenPlay[]): void {
    const kept = list.filter((p) => p.seconds >= 1)
    if (!kept.length && this.empty) return
    try {
      if (kept.length) replaceFile(this.file, JSON.stringify({ version: 1, games: kept }))
      else rmSync(this.file, { force: true })
      this.empty = !kept.length
    } catch (err) {
      console.error('Could not keep the time of open games:', err)
    }
  }
}
