/** Takes back a change to many games at once. Works on what is known about the games alone, without the library or the file. */
import type { GameMeta } from '../shared/types'
import { compare, revert, type Change } from '../shared/undo'

/** Everything a change to many games can touch. */
const FIELDS = ['favorite', 'hidden', 'status', 'collections'] as const
type Fields = Pick<GameMeta, (typeof FIELDS)[number]>
type Metas = Record<string, GameMeta>

/** What a change did, game by game. Games it left as they were aren't in it. */
export type BulkChange = Map<string, Change<Fields>>

/** Runs a change, and says what it did to these games. */
export function recordChange(metas: Metas, ids: Iterable<string>, change: () => void): BulkChange {
  const before = new Map([...new Set(ids)].map((id) => [id, { ...known(metas, id) }]))
  change()
  const out: BulkChange = new Map()
  for (const [id, was] of before) {
    const did = compare<Fields>(was, known(metas, id) ?? {}, FIELDS)
    if (did) out.set(id, did)
  }
  return out
}

/**
 * Puts back what the change gave to each game, where the game still holds that. Returns how many games got something
 * back. A game that has been removed since is left alone, rather than brought back with only these fields.
 */
export function takeBack(metas: Metas, change: BulkChange): number {
  let restored = 0
  for (const [id, did] of change) {
    const meta = known(metas, id)
    if (!meta) continue
    const fields = Object.entries(revert<Fields>(meta, did)) as [keyof Fields, unknown][]
    for (const [field, value] of fields) {
      if (value === undefined) delete meta[field] // So that the file says as little about the game as before.
      else Object.assign(meta, { [field]: value })
    }
    if (fields.length) restored++
  }
  return restored
}

const known = (metas: Metas, id: string): GameMeta | undefined => (Object.hasOwn(metas, id) ? metas[id] : undefined)
