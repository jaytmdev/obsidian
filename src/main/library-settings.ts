/** Checks for what is kept about the library page: how it was left, and the shelves made from filters. */
import { COLLECTION_MAX } from '../shared/details'
import { FILTER_TEXT_MAX, SAVED_FILTERS_MAX } from '../shared/library-view'
import { PLAY_STATUSES, SORTS, STORE_NAMES, type LibraryView, type SavedFilter } from '../shared/types'

type Check = (value: unknown) => boolean

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isFlag: Check = (value) => typeof value === 'boolean'
const isShort: Check = (value) => typeof value === 'string' && value.length <= FILTER_TEXT_MAX
const oneOf = (...list: readonly unknown[]): Check => (value) => list.includes(value)

const FILTERS = {
  store: oneOf('all', ...Object.keys(STORE_NAMES)),
  installed: oneOf('any', 'yes', 'no'),
  genre: isShort,
  status: oneOf('', 'unplayed', ...PLAY_STATUSES),
  duplicates: isFlag
}

const VIEW: Record<keyof LibraryView, Check> = {
  ...FILTERS,
  sort: oneOf(...SORTS),
  reversed: isFlag,
  view: oneOf('grid', 'list'),
  shelf: (v) => isShort(v) && /^(all|favorites|hidden|[cs]:.+)$/s.test(v as string)
}

const SAVED: Record<keyof SavedFilter, Check> = {
  ...FILTERS,
  id: (v) => typeof v === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v),
  name: (v) => typeof v === 'string' && !!v.trim() && v.length <= COLLECTION_MAX,
  query: isShort,
  collection: (v) => typeof v === 'string' && v.length <= 32_767, // As long as a collection's own name may be.
  favorites: isFlag
}

/** Has every field of the table, each of the right kind, and nothing else. */
const fits = (value: unknown, table: Record<string, Check>): boolean =>
  isObject(value) && Object.keys(value).length === Object.keys(table).length &&
  Object.entries(table).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]))

export const isLibraryView = (value: unknown): boolean => fits(value, VIEW)

export const isSavedFilters = (value: unknown): boolean =>
  Array.isArray(value) && value.length <= SAVED_FILTERS_MAX && value.every((v) => fits(v, SAVED)) &&
  new Set(value.map((v: SavedFilter) => v.id)).size === value.length

/** From the data file: a field that makes no sense goes back to its default and the others stay. */
export function readLibraryView(loaded: unknown, defaults: LibraryView): LibraryView {
  const good = isObject(loaded) ? Object.entries(loaded).filter(([key, v]) => Object.hasOwn(VIEW, key) && VIEW[key as keyof LibraryView](v)) : []
  return { ...defaults, ...Object.fromEntries(good) }
}

/** From the data file: a shelf that makes no sense is left out. */
export function readSavedFilters(loaded: unknown): SavedFilter[] {
  const seen = new Set<string>()
  const good = (Array.isArray(loaded) ? loaded : []).filter((v): v is SavedFilter => {
    if (!fits(v, SAVED) || seen.has(v.id)) return false
    seen.add(v.id)
    return true
  })
  return good.slice(0, SAVED_FILTERS_MAX)
}
