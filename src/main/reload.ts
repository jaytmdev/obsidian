const LIMIT = 3
const WINDOW_MS = 5 * 60_000

/**
 * Whether to load the page again by itself after it crashed. `times` is when that was done before.
 * A page that keeps crashing would otherwise flash for ever.
 */
export function allowReload(times: number[], now: number): boolean {
  // A time ahead of now means the clock was changed, so it says nothing.
  return times.filter((time) => time <= now && now - time < WINDOW_MS).length < LIMIT
}
