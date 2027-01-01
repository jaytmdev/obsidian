/** One look at the achievements of every game, for the Trophies page. */
import type { GameAchievements, TrophyOverview } from '../../shared/types'

/** More than the page shows at first, and little enough to send at once. */
export const RECENT_MAX = 60

/** `hidden` are the games the user keeps out of sight, and nothing is said about those. */
export function trophyOverview(lists: GameAchievements[], hidden: ReadonlySet<string> = new Set()): TrophyOverview {
  const shown = lists.filter((list) => list.total > 0 && !hidden.has(list.gameId))
  const recent = shown
    .flatMap(({ gameId, achievements }) => achievements.flatMap((achievement) => (achievement.unlocked && achievement.unlockedAt ? [{ gameId, achievement }] : [])))
    .sort((a, b) => b.achievement.unlockedAt! - a.achievement.unlockedAt!)
  const last = new Map<string, number>()
  for (const { gameId, achievement } of recent) if (!last.has(gameId)) last.set(gameId, achievement.unlockedAt!)
  return {
    games: shown.map(({ gameId, unlocked, total }) => ({ gameId, unlocked, total, ...(last.has(gameId) && { lastAt: last.get(gameId)! }) })),
    recent: recent.slice(0, RECENT_MAX)
  }
}
