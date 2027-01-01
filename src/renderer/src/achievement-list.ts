/** How a game's achievements are listed. Pure functions only. */
import type { Achievement } from '../../shared/types'

/** Rows shown until "Show all" is chosen. */
export const FIRST_ROWS = 6

/** The unlocked ones first, newest at the top and undated ones after them, then the locked ones as the store lists them. */
export function orderAchievements(list: Achievement[]): Achievement[] {
  const unlocked = list.filter((a) => a.unlocked).sort((a, b) => (b.unlockedAt ?? 0) - (a.unlockedAt ?? 0))
  return [...unlocked, ...list.filter((a) => !a.unlocked)]
}

/** A hidden achievement keeps its name, description and picture to itself until it is unlocked. */
export const isSecret = (a: Achievement): boolean => !!a.hidden && !a.unlocked

/** The picture for the state it is in, or the other one when the store gave only that. */
export function pictureOf(a: Achievement): string | undefined {
  if (isSecret(a)) return undefined
  return a.unlocked ? (a.icon ?? a.iconLocked) : (a.iconLocked ?? a.icon)
}

/** The rows to draw: all of them, or the first few. */
export const rowsToShow = (ordered: Achievement[], all: boolean): Achievement[] => (all ? ordered : ordered.slice(0, FIRST_ROWS))
