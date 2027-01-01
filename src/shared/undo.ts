/** Taking a change back: what it did to a few fields, and which of them may be put back as they were. */

/** Only the fields that really changed, with what they held before and after. A field that wasn't there is undefined. */
export interface Change<T> {
  was: Partial<T>
  now: Partial<T>
}

const copy = <V>(value: V): V => (value === undefined ? value : structuredClone(value))
/** Nothing said about a game is the same as false, as no collections and as no status. */
const plain = (value: unknown): unknown => (value === undefined || value === false || value === '' || (Array.isArray(value) && !value.length) ? null : value)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(plain(a)) === JSON.stringify(plain(b))

/** What a change did, or null when all of these fields hold what they held before. */
export function compare<T extends object>(before: T, after: T, fields: readonly (keyof T)[]): Change<T> | null {
  const changed = fields.filter((field) => !same(before[field], after[field]))
  if (!changed.length) return null
  const pick = (from: T): Partial<T> => Object.fromEntries(changed.map((field) => [field, copy(from[field])])) as Partial<T>
  return { was: pick(before), now: pick(after) }
}

/** What to put back: the fields that still hold what the change gave them. Whatever was changed since then stays. */
export function revert<T extends object>(current: T, { was, now }: Change<T>): Partial<T> {
  const held = (Object.keys(now) as (keyof T)[]).filter((field) => same(current[field], now[field]))
  return Object.fromEntries(held.map((field) => [field, copy(was[field])])) as Partial<T>
}
