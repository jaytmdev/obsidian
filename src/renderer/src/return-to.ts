import { useLayoutEffect, useRef } from 'react'
import type { Place } from './LibraryPage'

/** Goes back to where a page was when a game was opened from it, once the page has what it shows. */
export function useReturnTo(place: Place | null, ready = true): void {
  const wanted = useRef(place)
  useLayoutEffect(() => {
    const to = wanted.current
    const main = document.querySelector('main')
    if (!ready || !to || !main) return
    wanted.current = null
    main.scrollTop = to.scrollTop ?? 0
    const game = [...main.querySelectorAll<HTMLElement>('[data-game]')].find((el) => el.dataset['game'] === to.gameId)
    game?.focus({ preventScroll: true })
  }, [ready])
}
