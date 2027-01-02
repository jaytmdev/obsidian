import type { Game, History, StoreId } from '../../shared/types'
import { matches } from './view'

export interface SessionScope {
  store?: StoreId
  from?: number
  before?: number
}

/** Named store filters are limited to the visible library games represented in the journal. */
export function sessionStores(history: History, games: ReadonlyMap<string, Game>): StoreId[] {
  const stores = new Set<StoreId>()
  for (const { gameId } of history.sessions) {
    const game = games.get(gameId)
    if (game && !game.hidden) stores.add(game.store)
  }
  return [...stores]
}

export function sessionList(
  history: History, games: ReadonlyMap<string, Game>, query: string, longest: boolean, scope: SessionScope = {}
) {
  const text = query.trim()
  const allowed = new Map<string, boolean>()
  const list = history.sessions.filter(({ gameId, start }) => {
    if ((scope.from !== undefined && start < scope.from) || (scope.before !== undefined && start >= scope.before)) return false
    if (!allowed.has(gameId)) {
      const game = games.get(gameId)
      allowed.set(gameId, !game?.hidden && (!scope.store || game?.store === scope.store) && (!text || (!!game && matches(game.title, text))))
    }
    return allowed.get(gameId)
  }).reverse()
  if (longest) list.sort((a, b) => b.minutes - a.minutes)
  return { list, minutes: list.reduce((total, s) => total + s.minutes, 0) }
}
