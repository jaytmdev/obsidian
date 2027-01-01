import type { ReactNode } from 'react'
import type { Game, PlaySession } from '../../shared/types'
import { useSessionSeconds } from './played'
import { formatClock, formatPlaytime, formatPlaytimeExact } from './view'

/**
 * A running clock for a game that is open, and nothing for one that isn't. Not read out, as a screen reader
 * would say it anew every second: whatever holds it says that the game is being played.
 */
export function PlayClock({ id, before = '' }: { id: string; before?: string }): ReactNode {
  const seconds = useSessionSeconds(id)
  if (seconds === undefined) return null
  return <span className="play-clock" aria-hidden="true">{before}{formatClock(seconds)}</span>
}

/** A game's whole playtime, which counts up while it is open. */
export function LivePlaytime({ game }: { game: Game }): ReactNode {
  const open = useSessionSeconds(game.id)
  // A store only says minutes, so seconds would be made up. Once the game is open, Obsidian's own are added.
  if (open === undefined && game.playtimeFromStore) return formatPlaytime(game.playtimeMin)
  return <span className="play-clock">{formatPlaytimeExact(game.playtimeSec + (open ?? 0))}</span>
}

/** How long a session was, to the second where that is known. */
export const formatSession = (s: Pick<PlaySession, 'minutes' | 'seconds'>): string =>
  s.seconds === undefined ? formatPlaytime(s.minutes) : formatPlaytimeExact(s.seconds)
