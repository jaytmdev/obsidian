/** Remembers the newest of many things. The oldest is forgotten first, so it never grows past `max`. */
export interface Recent<T> {
  has(value: T): boolean
  /** Also makes a value that was already there the newest again. */
  add(value: T): void
}

export function recent<T>(max: number): Recent<T> {
  const kept = new Set<T>() // A set hands its values back in the order they came.
  return {
    has: (value) => kept.has(value),
    add(value) {
      kept.delete(value)
      kept.add(value)
      if (kept.size > max) kept.delete(kept.values().next().value as T)
    }
  }
}

/**
 * Pictures that have been on screen. A large library only draws the covers near the visible part of the page, and makes
 * them anew when they scroll back into reach. Those are simply there again; only a picture that is new comes in softly.
 */
export const seenArt = recent<string>(1000)

/** How a picture is drawn: waiting unseen for its file, coming in because it just arrived, or plainly there. */
export function artClass(src: string, arrived: string | null, seen: Pick<Recent<string>, 'has'> = seenArt): 'art-in' | 'art-wait' | '' {
  if (arrived === src) return 'art-in'
  return seen.has(src) ? '' : 'art-wait'
}
