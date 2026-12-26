/** Formatting, sorting and filtering for the interface. Pure functions only. */
import type { Game, StoreId, ViewBounds } from '../../shared/types'
import { formatNumber, perLanguage, t } from './i18n'

export const SORTS = ['recent', 'title', 'added', 'updated', 'playtime', 'size', 'released'] as const
export type SortId = (typeof SORTS)[number]

export interface Filter {
  query: string
  store: StoreId | 'all'
  installed: 'any' | 'yes' | 'no'
  /** A genre as listed by genresOf, or '' for any. */
  genre: string
  /** '' for any, a year such as '1998', or a decade such as '1990s'. */
  released: string
  sort: SortId
  /** 'all', 'favorites', 'hidden' or 'c:<collection>' */
  shelf: string
}

/** What "Clear filters" goes back to. The shelf and the sort order are not filters. */
export const NO_FILTERS = { query: '', store: 'all', installed: 'any', genre: '', released: '' } as const

export const isFiltered = (f: Filter): boolean =>
  !!f.query.trim() || f.store !== 'all' || f.installed !== 'any' || !!f.genre || !!f.released

// One shared collator: localeCompare with options is far slower over thousands of games.
const collator = perLanguage((tag) => new Intl.Collator(tag, { numeric: true, sensitivity: 'base' }))

const SORT_KEYS: Record<Exclude<SortId, 'title'>, (g: Game) => number> = {
  recent: (g) => g.lastPlayed,
  added: (g) => g.firstSeen,
  updated: (g) => g.updatedAt ?? 0,
  playtime: (g) => g.playtimeMin,
  size: (g) => g.sizeBytes ?? 0,
  released: (g) => g.releasedAt ?? -Infinity // Undated games go last, after anything from before 1970.
}

export function sortGames(games: Game[], sort: SortId): Game[] {
  const { compare } = collator()
  const byTitle = (a: Game, b: Game): number => compare(a.title, b.title)
  if (sort === 'title') return games.toSorted(byTitle)
  const key = SORT_KEYS[sort]
  return games.toSorted((a, b) => key(b) - key(a) || byTitle(a, b))
}

/** Marks and apostrophes go without leaving a gap, as people leave them out when typing. */
const fold = (s: string): string =>
  s.normalize('NFD').replace(/[\u0300-\u036f'’‘ʼ´`]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const releaseYear = (g: Game): number | undefined =>
  g.releasedAt === undefined ? undefined : new Date(g.releasedAt).getUTCFullYear()

/** Every genre in use. Stores differ in capitals and spacing, so the first spelling met stands for all. */
export function genresOf(games: Game[]): string[] {
  const found = new Map<string, string>()
  for (const g of games) {
    for (const genre of g.genres ?? []) {
      const key = fold(genre)
      if (key && !found.has(key)) found.set(key, genre.trim())
    }
  }
  return [...found.values()].sort(collator().compare)
}

/** Years and decades that have games, newest first. */
export function releasesOf(games: Game[]): { decades: string[]; years: string[] } {
  const years = [...new Set(games.map(releaseYear))].filter((y) => y !== undefined).sort((a, b) => b - a)
  const decades = [...new Set(years.map((y) => `${Math.floor(y / 10) * 10}s`))]
  return { decades, years: years.map(String) }
}

function inRelease(g: Game, wanted: string): boolean {
  const year = releaseYear(g)
  if (year === undefined) return false
  return wanted.endsWith('s') ? Math.floor(year / 10) * 10 === parseInt(wanted) : year === Number(wanted)
}

/** Matches on words or initials, so "rdr" finds "Red Dead Redemption". */
export function matches(title: string, query: string): boolean {
  const q = fold(query)
  if (!q) return true
  const t = fold(title)
  const words = t.split(' ')
  const initials = words.map((w) => w[0]).join('')
  // "spiderman" for "Spider-Man". Only from the start of a word, or short queries would match by chance.
  const runsOn = (w: string): boolean => words.some((_, i) => words.slice(i).join('').startsWith(w))
  return q.split(' ').every((w) => t.includes(w) || runsOn(w)) || initials.startsWith(q.replaceAll(' ', ''))
}

export function filterGames(games: Game[], f: Filter): Game[] {
  const genre = fold(f.genre)
  const kept = games.filter((g) => {
    if (g.hidden !== (f.shelf === 'hidden')) return false
    if (f.shelf === 'favorites' && !g.favorite) return false
    if (f.shelf.startsWith('c:') && !g.collections.includes(f.shelf.slice(2))) return false
    if (f.store !== 'all' && g.store !== f.store) return false
    if (f.installed !== 'any' && g.installed !== (f.installed === 'yes')) return false
    if (genre && !g.genres?.some((x) => fold(x) === genre)) return false
    if (f.released && !inRelease(g, f.released)) return false
    return matches(g.title, f.query)
  })
  return sortGames(kept, f.sort)
}

/** Whole pixels inside an area of the page, or null while it has no size. */
export function shopBounds(area: { left: number; top: number; right: number; bottom: number }): ViewBounds | null {
  const x = Math.ceil(area.left)
  const y = Math.ceil(area.top)
  const width = Math.floor(area.right) - x
  const height = Math.floor(area.bottom) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

const inUnit = (unit: string, decimals: number): (() => Intl.NumberFormat) =>
  perLanguage((tag) => new Intl.NumberFormat(tag, {
    style: 'unit', unit, unitDisplay: 'short', useGrouping: false, minimumFractionDigits: decimals, maximumFractionDigits: decimals
  }))
const megabytes = inUnit('megabyte', 0)
const gigabytes = inUnit('gigabyte', 0)
const fewGigabytes = inUnit('gigabyte', 1)
const terabytes = inUnit('terabyte', 2)

export function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return t('size.unknown')
  if (bytes <= 0) return megabytes().format(0)
  const gb = bytes / 1024 ** 3
  if (gb >= 1000) return terabytes().format(gb / 1024)
  if (gb >= 1) return (gb >= 100 ? gigabytes() : fewGigabytes()).format(gb)
  return megabytes().format(Math.max(1, bytes / 1024 ** 2))
}

export type SpaceCheck = 'unknown' | 'fits' | 'tight' | 'short'

/** Compares what an install needs with what is free. Tight means under 5% of the need, or 2 GB, is left over. */
export function checkSpace(needed: number | undefined, free: number | null | undefined): SpaceCheck {
  if (!needed || free === null || free === undefined) return 'unknown'
  if (free < needed) return 'short'
  return free - needed < Math.max(needed * 0.05, 2 * 1024 ** 3) ? 'tight' : 'fits'
}

export function formatPlaytime(minutes: number): string {
  if (minutes < 1) return t('playtime.none')
  if (minutes < 60) return t('playtime.minutes', { n: minutes })
  const hours = minutes / 60
  return t('playtime.hours', { n: formatNumber(hours, hours < 10 ? 1 : 0) })
}

const namedDay = perLanguage((tag) => new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }))
const elapsed = perLanguage((tag) => new Intl.RelativeTimeFormat(tag))

const midnight = (time: number): number => new Date(time).setHours(0, 0, 0, 0)

/** How long ago in calendar days, for use inside a sentence: "yesterday", "3 days ago". */
export function agoPhrase(time: number, now = Date.now()): string {
  // Rounded, as a day on which the clocks change is an hour longer or shorter.
  const days = Math.max(0, Math.round((midnight(now) - midnight(time)) / 86_400_000))
  if (days < 2) return namedDay().format(-days, 'day')
  if (days < 30) return elapsed().format(-days, 'day')
  if (days < 365) return elapsed().format(-Math.floor(days / 30), 'month')
  return elapsed().format(-Math.floor(days / 365), 'year')
}

/** The same standing alone, so with a capital. */
export function formatAgo(time: number, now = Date.now()): string {
  if (!time) return t('time.never')
  const phrase = agoPhrase(time, now)
  return phrase.charAt(0).toUpperCase() + phrase.slice(1)
}

/** Below this many games every cover is drawn. It is cheap, and it keeps the browser's own Tab order and search. */
export const WINDOW_FROM = 300
const SPARE_ROWS = 3

export interface GridMetrics {
  columns: number
  /** Height of one row plus the gap under it. */
  rowHeight: number
  /** How far the top of the grid is above the top of the visible area. Negative when it is below. */
  scrolled: number
  viewHeight: number
}

export interface GridWindow {
  first: number
  end: number
  /** Space to leave for the rows that aren't drawn. */
  before: number
  after: number
}

/** Which covers of a long grid to draw: the rows on screen and a few either side, always whole rows. */
export function gridWindow(count: number, m: GridMetrics | null): GridWindow {
  if (count < WINDOW_FROM) return { first: 0, end: count, before: 0, after: 0 }
  if (!m || m.rowHeight <= 0 || m.columns < 1) return { first: 0, end: 60, before: 0, after: 0 }
  const rows = Math.ceil(count / m.columns)
  const inside = (row: number): number => Math.min(Math.max(row, 0), rows)
  // The last screenful stays drawn when a shorter list leaves the page scrolled past its end.
  const top = Math.min(Math.floor(m.scrolled / m.rowHeight), rows - Math.ceil(m.viewHeight / m.rowHeight))
  const firstRow = inside(top - SPARE_ROWS)
  const endRow = inside(Math.ceil((Math.max(m.scrolled, 0) + m.viewHeight) / m.rowHeight) + SPARE_ROWS)
  return {
    first: firstRow * m.columns,
    end: Math.min(endRow * m.columns, count),
    before: firstRow * m.rowHeight,
    after: (rows - endRow) * m.rowHeight
  }
}