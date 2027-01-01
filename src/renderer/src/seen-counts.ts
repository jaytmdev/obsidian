/** How many achievements the games looked at since Obsidian opened have. Nothing is ever asked for because of it. */
import type { GameAchievements } from '../../shared/types'

export type AchievementCounts = ReadonlyMap<string, { unlocked: number; total: number }>

const counts = new Map<string, { unlocked: number; total: number }>()
export const seenCounts: AchievementCounts = counts
export const keepCounts = ({ gameId, unlocked, total }: Pick<GameAchievements, 'gameId' | 'unlocked' | 'total'>): void =>
  void counts.set(gameId, { unlocked, total })
