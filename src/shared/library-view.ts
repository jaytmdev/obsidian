import type { LibraryView } from './types'

/** How the library looks until the user changes it. */
export const DEFAULT_VIEW: LibraryView = {
  sort: 'recent', reversed: false, view: 'grid', shelf: 'all', store: 'all', installed: 'any', genre: '', status: '', duplicates: false
}

/** The most characters of a shelf, a genre or a search that is kept. */
export const FILTER_TEXT_MAX = 200
export const SAVED_FILTERS_MAX = 50
