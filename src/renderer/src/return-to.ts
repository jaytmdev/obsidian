import { useLayoutEffect, useRef } from 'react'
import type { Place } from './LibraryPage'

function linksFor(main: HTMLElement, gameId: string): HTMLElement[] {
  // No selector interpolation: game ids may contain punctuation from a store.
  return [...main.querySelectorAll<HTMLElement>('[data-game]')].filter((el) => el.dataset['game'] === gameId)
}

/** A game can appear in both a ranking and a session row. Remember the actual link that opened it. */
export function captureReturnPlace(main: HTMLElement | null, gameId: string): Place {
  const focused = document.activeElement?.closest<HTMLElement>('[data-game]')
  const occurrence = main && focused && main.contains(focused) ? linksFor(main, gameId).indexOf(focused) : -1
  return { scrollTop: main?.scrollTop ?? 0, gameId, ...(occurrence >= 0 && { occurrence }) }
}

/** Goes back to where a page was when a game was opened from it, once the page has what it shows. */
export function useReturnTo(place: Place | null, ready = true): void {
  const wanted = useRef(place)
  useLayoutEffect(() => {
    const to = wanted.current
    const main = document.querySelector('main')
    if (!ready || !to || !main) return
    wanted.current = null
    main.scrollTop = to.scrollTop ?? 0
    if (!to.gameId) return
    const games = linksFor(main, to.gameId)
    const link = games[to.occurrence ?? 0] ?? games[0]
    link?.focus({ preventScroll: true })
  }, [ready])
}
