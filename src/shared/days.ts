/** Play sessions cut into the PC's own calendar days. The page and the main process share this. */
import type { PlaySession } from './types'

/** The longest a session, or a day's playtime for one game, may be. Anything over it is a mistake. */
export const MINUTES_MAX = 100_000

/** A local day such as 2026-01-31, which also sorts as text. */
export function dayKey(time: number): string {
  const d = new Date(time)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear()).padStart(4, '0')}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/**
 * The minutes that fall on each day. They add up to the session's own, which can be fewer than there
 * are between its start and end, as time asleep doesn't count.
 */
export function splitByDay({ start, end, minutes }: Pick<PlaySession, 'start' | 'end' | 'minutes'>): { day: string; minutes: number }[] {
  if (end <= start) return [{ day: dayKey(start), minutes }]
  const parts: { day: string; minutes: number }[] = []
  let given = 0
  for (let from = start; from < end;) {
    const d = new Date(from)
    // By the calendar and not by adding 24 hours, as days on which the clocks change are longer or shorter.
    const to = Math.min(end, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime())
    const soFar = Math.round((minutes * (to - start)) / (end - start))
    if (soFar > given) parts.push({ day: dayKey(from), minutes: soFar - given })
    given = soFar
    from = to
  }
  return parts
}
