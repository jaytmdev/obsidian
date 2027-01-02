/**
 * The last list read for each game, one small file each in the data folder. It is what shows while a
 * store can't be reached, and what the next list is compared with to find what was unlocked.
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Achievement, GameAchievements } from '../../shared/types'
import { isObject, replaceFile } from '../data'
import { ACHIEVEMENTS_MAX, summarise, tidyAchievement } from './model'

const VERSION = 1
const MAX_BYTES = 8 * 1024 * 1024
const FIELDS = ['id', 'name', 'description', 'icon', 'iconLocked', 'hidden', 'unlocked', 'unlockedAt', 'rarity'] as const

/**
 * What a cache file holds, or null when it isn't one for this game. One damaged entry makes the whole
 * file count for nothing: a list with a hole in it would make an old achievement look new.
 */
export function readEntry(text: string, gameId: string): GameAchievements | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw) || raw['version'] !== VERSION || raw['gameId'] !== gameId) return null
  const list = raw['achievements']
  if (!Array.isArray(list) || list.length > ACHIEVEMENTS_MAX) return null
  const achievements: Achievement[] = []
  for (const entry of list) {
    const achievement = isObject(entry) ? tidyAchievement(entry) : null
    // Obsidian wrote it tidy, so one that tidying would change has been changed by something else.
    if (!achievement || !FIELDS.every((field) => achievement[field] === entry[field])) return null
    achievements.push(achievement)
  }
  if (new Set(achievements.map((a) => a.id)).size !== achievements.length) return null
  return summarise(gameId, achievements)
}

export class AchievementCache {
  private readonly dir: string
  /** What was read or written since Obsidian started, so a file is only read once. */
  private readonly known = new Map<string, GameAchievements | null>()

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'achievements')
  }

  /** Game ids have characters that file names can't, so the name is a readable start and a hash of all of it. */
  file(gameId: string): string {
    const hash = createHash('sha256').update(gameId).digest('hex').slice(0, 16)
    return join(this.dir, `${gameId.replace(/[^\w.-]/g, '_').slice(0, 60)}-${hash}.json`)
  }

  /** Null when nothing was ever read for the game, or when what was kept can't be used. */
  async read(gameId: string): Promise<GameAchievements | null> {
    const known = this.known.get(gameId)
    if (known !== undefined) return known
    const file = this.file(gameId)
    // The last committed local copy stands in for a file that is damaged or gone.
    const entry = (await this.load(file, gameId)) ?? (await this.load(`${file}.bak`, gameId))
    // A write may have got in while the file was being read, and is the newer of the two.
    if (!this.known.has(gameId)) this.known.set(gameId, entry)
    return this.known.get(gameId) ?? null
  }

  private async load(file: string, gameId: string): Promise<GameAchievements | null> {
    try {
      const info = await stat(file)
      return info.isFile() && info.size <= MAX_BYTES ? readEntry(await readFile(file, 'utf8'), gameId) : null
    } catch {
      return null // No file yet, or one that can't be read: either way the store is asked afresh.
    }
  }

  /** Every game's list, for a library file. */
  async all(): Promise<GameAchievements[]> {
    const names = await readdir(this.dir, { withFileTypes: true }).catch(() => [])
    const ids = new Set([...this.known.keys()])
    const read = new Set([...ids].map((id) => this.file(id)))
    for (const entry of names) {
      if (!entry.isFile() || !/\.json(?:\.bak)?$/.test(entry.name)) continue
      const file = join(this.dir, entry.name)
      const primary = file.replace(/\.bak$/, '')
      if (read.has(primary)) continue
      try {
        if ((await stat(file)).size > MAX_BYTES) continue
        const text = await readFile(file, 'utf8')
        const { gameId } = JSON.parse(text) as { gameId?: unknown }
        if (typeof gameId === 'string' && this.file(gameId) === primary && readEntry(text, gameId)) {
          ids.add(gameId)
          read.add(primary)
        }
      } catch {
        // The other local copy can still identify the game.
      }
    }
    const lists = await Promise.all([...ids].map((id) => this.read(id)))
    return lists.filter((entry): entry is GameAchievements => !!entry?.total)
  }

  /** Kept in memory even when the drive is full, so Obsidian goes on working until it closes. */
  write(entry: GameAchievements): void {
    const { gameId, achievements } = entry
    try {
      const text = JSON.stringify({ version: VERSION, gameId, savedAt: Date.now(), achievements })
      if (Buffer.byteLength(text, 'utf8') > MAX_BYTES || !readEntry(text, gameId)) throw new Error('The achievement list cannot be read back.')
      this.known.set(gameId, entry)
      mkdirSync(this.dir, { recursive: true })
      const file = this.file(gameId)
      replaceFile(file, text)
      // The primary is complete before touching a good mirror, even on the first write.
      replaceFile(`${file}.bak`, text)
    } catch (err) {
      console.error(`Could not save the achievements of ${gameId}:`, err)
    }
  }
}
