/** What every source of achievements shares: the shape of an answer, and how two answers compare. */
import type { LanguageCode } from '../../shared/languages'
import type { Achievement, Game, GameAchievements } from '../../shared/types'

/** One place achievements come from: a store's files on this PC, or the store itself. */
export interface AchievementSource {
  /** Whether a game is this source's to answer for. */
  covers(game: Game): boolean
  /**
   * Something cheap that changes whenever the answer may have, so files can be looked at often.
   * A source without one is the network, and is asked about once a minute.
   */
  stamp?(game: Game, language: LanguageCode): Promise<string>
  /**
   * The game's achievements: an empty list when the store has none for it, and null when that can't
   * be told now. Throws when asking went wrong, which leaves the last list in place.
   */
  read(game: Game, language: LanguageCode): Promise<Achievement[] | null>
}

/** More than any game has. A list this long is a mistake or an attack. */
export const ACHIEVEMENTS_MAX = 5000
const NAME_MAX = 300
const DESCRIPTION_MAX = 2000
const ADDRESS_MAX = 2000

/** The PC's clock and a store's can differ a little. */
const CLOCK_SLACK_MS = 2 * 60_000

/** An address the page may load a picture from, or undefined. */
export function httpsAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > ADDRESS_MAX || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
}

const shortText = (value: unknown, max: number): string | undefined => {
  const text = typeof value === 'string' ? value.trim() : ''
  return text ? text.slice(0, max) : undefined
}
const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15

/**
 * One achievement from whatever a store or a file says about it, or null when it has no id. Everything
 * else is optional, and anything of the wrong kind is left out.
 */
export function tidyAchievement(raw: { [K in keyof Achievement]?: unknown }): Achievement | null {
  const id = shortText(raw.id, NAME_MAX)
  if (!id) return null
  const rarity = typeof raw.rarity === 'number' && raw.rarity >= 0 && raw.rarity <= 100 ? raw.rarity : undefined
  const unlocked = raw.unlocked === true
  return {
    id,
    name: shortText(raw.name, NAME_MAX) ?? id,
    description: shortText(raw.description, DESCRIPTION_MAX),
    icon: httpsAddress(raw.icon),
    iconLocked: httpsAddress(raw.iconLocked),
    hidden: raw.hidden === true || undefined,
    unlocked,
    unlockedAt: unlocked && isTime(raw.unlockedAt) ? Math.round(raw.unlockedAt) : undefined,
    rarity
  }
}

/** A source's answer with whatever makes no sense left out. Of two with one id, the first stays. */
export function tidyList(raw: ({ [K in keyof Achievement]?: unknown } | null)[]): Achievement[] {
  const byId = new Map<string, Achievement>()
  for (const entry of raw.slice(0, ACHIEVEMENTS_MAX)) {
    const achievement = entry && tidyAchievement(entry)
    if (achievement && !byId.has(achievement.id)) byId.set(achievement.id, achievement)
  }
  return [...byId.values()]
}

export const summarise = (gameId: string, achievements: Achievement[]): GameAchievements => ({
  gameId,
  total: achievements.length,
  unlocked: achievements.filter((a) => a.unlocked).length,
  achievements
})

/**
 * The achievements unlocked since the last look, for a game that has been open since `since`.
 * The first look at a game finds nothing new, as everything in it happened before. Neither does one
 * the store dates before the game was opened: that was unlocked on another PC and has only arrived now.
 */
export function newUnlocks(before: Achievement[] | null, after: Achievement[], since: number): Achievement[] {
  if (!before) return []
  const had = new Set(before.filter((a) => a.unlocked).map((a) => a.id))
  return after.filter(
    (a) => a.unlocked && !had.has(a.id) && (a.unlockedAt === undefined || a.unlockedAt >= since - CLOCK_SLACK_MS)
  )
}

/**
 * Reads a store's date, such as 2019-02-17T12:12:35+0000 or 2024-05-01 12:34:56.789000+00:00.
 * One without a time zone is taken for UTC, which is what the stores mean by it.
 */
export function storeTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?\s*(?:Z|([+-])(\d\d):?(\d\d))?$/i.exec(value.trim())
  if (!m) return undefined
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  const ms = m[7] ? Math.round(Number(`0.${m[7]}`) * 1000) : 0
  const offset = m[8] ? (m[8] === '-' ? -1 : 1) * (Number(m[9]) * 60 + Number(m[10])) * 60_000 : 0
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offset
  return isTime(time) ? time : undefined
}

/**
 * A store's newest answer with nothing taken away that was unlocked before. A store can forget, such as after its
 * files were deleted or while another account is signed in, but what somebody earned stays earned.
 */
export function keepUnlocked(before: Achievement[] | null, now: Achievement[]): Achievement[] {
  const earned = new Map((before ?? []).filter((a) => a.unlocked).map((a) => [a.id, a]))
  const list = now.map((a) => {
    const had = earned.get(a.id)
    earned.delete(a.id)
    if (!had || (a.unlocked && a.unlockedAt !== undefined)) return a
    return { ...a, unlocked: true, unlockedAt: a.unlockedAt ?? had.unlockedAt }
  })
  return [...list, ...earned.values()].slice(0, Math.max(list.length, ACHIEVEMENTS_MAX))
}
