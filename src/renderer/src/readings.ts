/** The newest figures about the open game. They are only asked for while something on the page shows them. */
import { useEffect, useState } from 'react'
import type { Readings } from '../../shared/performance'

let watching = 0

/** What was measured last, or null before the first figures and for a game that isn't measured. */
export function useReadings(gameId: string, on: boolean): Readings | null {
  const [readings, setReadings] = useState<Readings | null>(null)
  useEffect(() => {
    if (!on) return
    const stop = window.obsidian.onReadings((of) => { if (of.gameId === gameId) setReadings(of.readings) })
    if (++watching === 1) void window.obsidian.watchReadings(true).catch(() => {})
    return () => {
      stop()
      setReadings(null)
      if (--watching === 0) void window.obsidian.watchReadings(false).catch(() => {})
    }
  }, [gameId, on])
  return on ? readings : null
}
