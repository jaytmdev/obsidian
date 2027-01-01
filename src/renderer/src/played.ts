/**
 * How long each open game has been running, which changes every second. Kept apart from the rest of the state,
 * so that only what shows a running time is drawn again, and not the whole library.
 */
import { useSyncExternalStore } from 'react'

let played: Record<string, number> = {}
const listeners = new Set<() => void>()

export function setPlayed(next: Record<string, number>): void {
  const ids = Object.keys(next)
  if (ids.length === Object.keys(played).length && ids.every((id) => played[id] === next[id])) return
  played = next
  for (const tell of [...listeners]) tell()
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell)
  return () => listeners.delete(tell)
}

/** Seconds this game has been open for, or undefined when it isn't. */
export function useSessionSeconds(gameId: string): number | undefined {
  const seconds = (): number | undefined => played[gameId]
  return useSyncExternalStore(subscribe, seconds, seconds)
}

/** The same for someone who isn't drawing. */
export const sessionSeconds = (gameId: string): number | undefined => played[gameId]
