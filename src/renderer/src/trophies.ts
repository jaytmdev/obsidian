/** What the Trophies page shows and in which order. Pure functions only. */
import type { Game, TrophyGame, TrophyOverview } from '../../shared/types'
import { matches } from './view'

export const TROPHY_SORTS = ['closest', 'remaining', 'recent', 'unlocked', 'title'] as const
export type TrophySort = (typeof TROPHY_SORTS)[number]
export type TrophyShow = 'all' | 'started' | 'completed' | 'untouched'

/** A game's figures with the game itself, or without one that is no longer in the library. */
export interface TrophyRow extends TrophyGame {
  game?: Game
}

export const isComplete = ({ unlocked, total }: Pick<TrophyGame, 'unlocked' | 'total'>): boolean => total > 0 && unlocked >= total

/** Whole percents, where only all of them make 100 and only none make 0. */
export function trophyShare({ unlocked, total }: Pick<TrophyGame, 'unlocked' | 'total'>): number {
  if (!total || !unlocked) return 0
  return unlocked >= total ? 100 : Math.min(99, Math.max(1, Math.round((unlocked / total) * 100)))
}

export const rowsOf = (games: TrophyGame[], library: ReadonlyMap<string, Game>): TrophyRow[] =>
  games.map((g) => ({ ...g, game: library.get(g.gameId) }))

export interface TrophyTotals {
  unlocked: number
  total: number
  completed: number
  /** Games with something unlocked. */
  started: number
}

/** What was earned in a game that has left the library still counts. */
export function trophyTotals(rows: TrophyGame[]): TrophyTotals {
  return {
    unlocked: rows.reduce((sum, r) => sum + r.unlocked, 0),
    total: rows.reduce((sum, r) => sum + r.total, 0),
    completed: rows.filter(isComplete).length,
    started: rows.filter((r) => r.unlocked > 0).length
  }
}

/** Started games with the least left to do, by share first. Ten more of a hundred is further than one more of five. */
export function closest(rows: TrophyRow[], count = 4): TrophyRow[] {
  return sortRows(rows.filter((r) => r.game && r.unlocked > 0 && !isComplete(r)), 'closest').slice(0, count)
}

const byTitle = (a: TrophyRow, b: TrophyRow): number => (a.game?.title ?? '').localeCompare(b.game?.title ?? '')
const ratio = (r: TrophyGame): number => (r.total ? r.unlocked / r.total : 0)

/** Equal ones are in order of their names. With 'closest' the finished games come last, as nothing is left in them. */
export function sortRows(rows: TrophyRow[], sort: TrophySort): TrophyRow[] {
  const by: Record<TrophySort, (a: TrophyRow, b: TrophyRow) => number> = {
    closest: (a, b) => Number(isComplete(a)) - Number(isComplete(b)) || ratio(b) - ratio(a) || (a.total - a.unlocked) - (b.total - b.unlocked),
    // Finished games aren't suggestions for what to do next, even though they have zero left.
    remaining: (a, b) => Number(isComplete(a)) - Number(isComplete(b)) || (a.total - a.unlocked) - (b.total - b.unlocked) || ratio(b) - ratio(a),
    recent: (a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0),
    unlocked: (a, b) => b.unlocked - a.unlocked,
    title: () => 0
  }
  return [...rows].sort((a, b) => by[sort](a, b) || byTitle(a, b))
}

const SHOWS: Record<TrophyShow, (row: TrophyRow) => boolean> = {
  all: () => true,
  started: (r) => r.unlocked > 0 && !isComplete(r),
  completed: isComplete,
  untouched: (r) => !r.unlocked
}

/** How many games each choice would show. */
export const showCounts = (rows: TrophyRow[]): Record<TrophyShow, number> => ({
  all: rows.length,
  started: rows.filter(SHOWS.started).length,
  completed: rows.filter(SHOWS.completed).length,
  untouched: rows.filter(SHOWS.untouched).length
})

/** The list of games. One that isn't in the library can't be opened or named, so it only counts in the totals. */
export const findRows = (rows: TrophyRow[], query: string, show: TrophyShow, sort: TrophySort): TrophyRow[] =>
  sortRows(rows.filter((r) => r.game && SHOWS[show](r) && matches(r.game.title, query)), sort)

/** The newest unlocks of games that can be opened. */
export function latest(recent: TrophyOverview['recent'], library: ReadonlyMap<string, Game>, count: number): (TrophyOverview['recent'][number] & { game: Game })[] {
  return recent.flatMap((r) => {
    const game = library.get(r.gameId)
    return game && !game.hidden ? [{ ...r, game }] : []
  }).slice(0, count)
}
