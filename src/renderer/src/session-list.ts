import type { Game, History } from '../../shared/types'
import { matches } from './view'

export function sessionList(history: History, games: Map<string, Game>, query: string, longest: boolean) {
  const text = query.trim()
  const allowed = new Map<string, boolean>()
  const list = history.sessions.filter(({ gameId }) => {
    if (!allowed.has(gameId)) {
      const game = games.get(gameId)
      allowed.set(gameId, !game?.hidden && (!text || (!!game && matches(game.title, text))))
    }
    return allowed.get(gameId)
  }).reverse()
  if (longest) list.sort((a, b) => b.minutes - a.minutes)
  return { list, minutes: list.reduce((total, s) => total + s.minutes, 0) }
}
