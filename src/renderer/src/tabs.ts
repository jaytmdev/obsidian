/** The parts of a game's page, and which of them a game has. */
import type { Game } from '../../shared/types'

export const GAME_TABS = ['overview', 'achievements', 'mods', 'saves', 'manage'] as const
export type GameTab = (typeof GAME_TABS)[number]

/** Only what there is something to see or do in. */
export function tabsFor(game: Pick<Game, 'installed' | 'installPath'>, achievements: number): GameTab[] {
  return GAME_TABS.filter((tab) =>
    tab === 'achievements' ? achievements > 0
    : tab === 'mods' ? game.installed && !!game.installPath
    : tab === 'saves' ? game.installed
    : true)
}

/** Where each game's page was left, for as long as Obsidian is open. */
const left = new Map<string, GameTab>()
export const lastTab = (gameId: string): GameTab => left.get(gameId) ?? 'overview'
export const keepTab = (gameId: string, tab: GameTab): void => void left.set(gameId, tab)
