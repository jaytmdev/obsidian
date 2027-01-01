/** How a game's achievements are listed. Pure functions only. */
import type { Achievement } from '../../shared/types'

/** Cards shown until "Show all" is chosen. Few games have more, and those can have thousands. */
export const FIRST_CARDS = 60

export type AchievementFilter = 'all' | 'unlocked' | 'locked'

/** The unlocked ones first, newest at the top and undated ones after them, then the locked ones as the store lists them. */
export function orderAchievements(list: Achievement[]): Achievement[] {
  const unlocked = list.filter((a) => a.unlocked).sort((a, b) => (b.unlockedAt ?? 0) - (a.unlockedAt ?? 0))
  return [...unlocked, ...list.filter((a) => !a.unlocked)]
}

export const filterAchievements = (list: Achievement[], filter: AchievementFilter): Achievement[] =>
  filter === 'all' ? list : list.filter((a) => a.unlocked === (filter === 'unlocked'))

/** A hidden achievement keeps its name, description and picture to itself until it is unlocked. */
export const isSecret = (a: Achievement): boolean => !!a.hidden && !a.unlocked

/** The picture for the state it is in, or the other one when the store gave only that. */
export function pictureOf(a: Achievement): string | undefined {
  if (isSecret(a)) return undefined
  return a.unlocked ? (a.icon ?? a.iconLocked) : (a.iconLocked ?? a.icon)
}

/** The cards to draw: all of them, or the first few. */
export const cardsToShow = (list: Achievement[], all: boolean): Achievement[] => (all ? list : list.slice(0, FIRST_CARDS))

/**
 * For the overview: the newest unlocks, and what is likely to come next, which is what most other players
 * have. Without such figures it is the store's own order, which often starts with the easy ones.
 */
export function highlights(list: Achievement[], count: number): { latest: Achievement[]; next: Achievement[] } {
  const next = list.filter((a) => !a.unlocked && !a.hidden)
  if (next.some((a) => a.rarity !== undefined)) next.sort((a, b) => (b.rarity ?? 0) - (a.rarity ?? 0))
  return { latest: orderAchievements(list).filter((a) => a.unlocked).slice(0, count), next: next.slice(0, count) }
}

/** Whole percents, where only all of them make 100 and only none make 0. */
export function share(unlocked: number, total: number): number {
  if (!total || !unlocked) return 0
  return unlocked >= total ? 100 : Math.min(99, Math.max(1, Math.round((unlocked / total) * 100)))
}
