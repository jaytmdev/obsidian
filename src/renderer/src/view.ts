import { librarySearch } from './library-search'
/** Formatting, sorting and filtering for the interface. Pure functions only. */
import { dayKey, splitByDay } from '../../shared/days'
import { DEFAULT_VIEW, FILTER_TEXT_MAX } from '../../shared/library-view'
import {
  STORE_NAMES, type AppState, type Game, type History, type LibraryView, type SavedFilter, type SortId, type StoreId, type ViewBounds
} from '../../shared/types'
import { formatNumber, perLanguage, t } from './i18n'

export interface Filter extends LibraryView {
  query: string
}
/** The part that narrows a list down. The bar has one, and so does a shelf made from filters. */
type Criteria = Pick<Filter, 'query' | 'store' | 'installed' | 'genre' | 'status' | 'duplicates'>

/** What "Clear filters" goes back to. The shelf and the sort order are not filters. */
export const NO_FILTERS = { query: '', store: 'all', installed: 'any', genre: '', status: '', duplicates: false } as const

export const isFiltered = (f: Criteria): boolean =>
  !!f.query.trim() || f.store !== 'all' || f.installed !== 'any' || !!f.genre || !!f.status || f.duplicates

/** The shelf itself, or all games when it is no longer there. `collections` is null while the games aren't all known. */
export function knownShelf(shelf: string, collections: string[] | null, saved: SavedFilter[]): string {
  if (shelf.startsWith('c:')) return !collections || collections.includes(shelf.slice(2)) ? shelf : 'all'
  if (shelf.startsWith('s:')) return saved.some((s) => s.id === shelf.slice(2)) ? shelf : 'all'
  return shelf
}

/** The library as it was left. */
export const seedFilter = (view: LibraryView, collections: string[] | null, saved: SavedFilter[]): Filter =>
  ({ ...view, query: '', shelf: knownShelf(view.shelf, collections, saved) })

/** What to keep of it for the next start: not the search, nor a name too long to be kept. */
export function viewToKeep({ sort, reversed, view, shelf, store, installed, genre, status, duplicates }: Filter): LibraryView {
  const fits = (text: string, otherwise: string): string => (text.length <= FILTER_TEXT_MAX ? text : otherwise)
  return {
    sort, reversed, view, shelf: fits(shelf, DEFAULT_VIEW.shelf), store, installed, genre: fits(genre, DEFAULT_VIEW.genre), status, duplicates
  }
}

// One shared collator: localeCompare with options is far slower over thousands of games.
const collator = perLanguage((tag) => new Intl.Collator(tag, { numeric: true, sensitivity: 'base' }))

/** 0 and undefined both mean that there is no value. */
const SORT_KEYS: Record<Exclude<SortId, 'title'>, (g: Game) => number | undefined> = {
  recent: (g) => g.lastPlayed,
  added: (g) => g.firstSeen,
  updated: (g) => g.updatedAt,
  playtime: (g) => g.playtimeMin,
  size: (g) => g.sizeBytes,
  released: (g) => (g.releasedAt === 0 && g.custom.includes('releasedAt') ? 1 : g.releasedAt), // From the user, 0 is a day in 1970.
  rating: (g) => g.rating
}

/** Largest or latest first, unless reversed. Games without a value come last either way. */
export function sortGames(games: Game[], sort: SortId, reversed = false): Game[] {
  const { compare } = collator()
  const byTitle = (a: Game, b: Game): number => compare(a.title, b.title)
  if (sort === 'title') return games.toSorted(reversed ? (a, b) => byTitle(b, a) : byTitle)
  const key = SORT_KEYS[sort]
  const sign = reversed ? -1 : 1
  return games.toSorted((a, b) => {
    const x = key(a)
    const y = key(b)
    return Number(!x) - Number(!y) || (x && y ? (y - x) * sign : 0) || byTitle(a, b)
  })
}

/** Marks and apostrophes go without leaving a gap, as people leave them out when typing. */
export const fold = (s: string): string =>
  s.normalize('NFD').replace(/[\u0300-\u036f'’‘ʼ´`]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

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

/** Matches on words or initials, so "rdr" finds "Red Dead Redemption". */
export function matches(title: string, query: string): boolean {
  const q = fold(query)
  return !q || matchesFolded(fold(title), q)
}

/** "spiderman" for "Spider-Man". Only from the start of a word, or short queries would match by chance. */
export const runsOn = (words: string[], w: string): boolean => words.some((_, i) => words.slice(i).join('').startsWith(w))

function matchesFolded(t: string, q: string): boolean {
  if (!q) return true
  const words = t.split(' ')
  const initials = words.map((w) => w[0]).join('')
  return q.split(' ').every((w) => t.includes(w) || runsOn(words, w)) || initials.startsWith(q.replaceAll(' ', ''))
}

type Running = AppState['running']

export function canQuickLaunch(g: Game, running: Running): boolean {
  return g.installed && !running[g.id] && !g.missing && !g.setupPending
}

export function quickResults(games: Game[], query: string, running: Running): Game[] {
  const { title: q, accepts } = librarySearch(query, fold, matchesFolded)
  const ranks = new Map<Game, number>()
  for (const g of games) {
    if (g.hidden) continue
    const title = q && fold(g.title)
    if (!accepts(g, title)) continue
    // Keep exact titles ahead of sequels. Within each tier prefer a playable copy.
    const tier = title === q ? 0 : title.startsWith(q) ? 1 : 2
    ranks.set(g, tier * 3 + (canQuickLaunch(g, running) ? 0 : g.installed ? 1 : 2))
  }
  return sortGames([...ranks.keys()], 'recent')
    .sort((a, b) => ranks.get(a)! - ranks.get(b)!)
}

/** The other copies of each game that is owned on more than one store, by the game's id. */
export type Copies = Map<string, Game[]>

/** Goes by the title, as stores have no id in common. Hidden games don't count. */
export function copiesOf(games: Game[]): Copies {
  const groups = new Map<string, Game[]>()
  for (const g of games) {
    if (g.hidden) continue
    const key = fold(g.title.replace(/[™®©]|\((?:tm|r|c)\)/gi, ''))
    if (!key) continue
    const group = groups.get(key)
    if (group) group.push(g)
    else groups.set(key, [g])
  }
  const out: Copies = new Map()
  for (const group of groups.values()) {
    if (group.every((g) => g.store === group[0]!.store)) continue
    for (const g of group) out.set(g.id, group.filter((other) => other !== g))
  }
  return out
}

const STORE_ORDER = Object.keys(STORE_NAMES) as StoreId[]
/** Which of two copies to show: the installed one, then the one played last, then by store. */
const better = (a: Game, b: Game): number =>
  Number(b.installed) - Number(a.installed) || b.lastPlayed - a.lastPlayed ||
  STORE_ORDER.indexOf(a.store) - STORE_ORDER.indexOf(b.store) || (a.id < b.id ? -1 : 1)

/** Leaves one game of each group of copies, out of those that are in the list. */
export function oneOfEach(games: Game[], copies: Copies): Game[] {
  const here = new Set(games.map((g) => g.id))
  return games.filter((g) => !copies.get(g.id)?.some((other) => here.has(other.id) && better(other, g) < 0))
}

function meets(f: Criteria, copies: Copies): (g: Game) => boolean {
  const genre = fold(f.genre)
  const { accepts: search } = librarySearch(f.query, fold, matchesFolded)
  return (g) => {
    if (f.store !== 'all' && g.store !== f.store) return false
    if (f.installed !== 'any' && g.installed !== (f.installed === 'yes')) return false
    if (genre && !g.genres?.some((x) => fold(x) === genre)) return false
    if (f.status === 'unplayed' ? g.playtimeMin > 0 || g.lastPlayed > 0 : f.status && g.status !== f.status) return false
    if (f.duplicates && !copies.has(g.id)) return false
    return search(g)
  }
}

/** Narrows an already ordered library without sorting it again. A saved shelf adds its own criteria. */
export function filterGamesInOrder(games: Game[], f: Criteria & Pick<Filter, 'shelf'>, saved?: SavedFilter, copies?: Copies): Game[] {
  const groups = copies ?? (f.duplicates || saved?.duplicates ? copiesOf(games) : new Map<string, Game[]>())
  const inBar = meets(f, groups)
  const inShelf = saved && meets(saved, groups)
  const hidden = f.shelf === 'hidden'
  const favorites = f.shelf === 'favorites' || saved?.favorites
  const collection = f.shelf.startsWith('c:') ? f.shelf.slice(2) : undefined
  return games.filter((g) => {
    if (g.hidden !== hidden) return false
    if (favorites && !g.favorite) return false
    if (collection !== undefined && !g.collections.includes(collection)) return false
    if (saved?.collection && !g.collections.includes(saved.collection)) return false
    return inBar(g) && (!inShelf || inShelf(g))
  })
}

export function filterGames(games: Game[], f: Filter, saved?: SavedFilter, copies?: Copies): Game[] {
  return sortGames(filterGamesInOrder(games, f, saved, copies), f.sort, f.reversed)
}

/**
 * A game to play next. Those that can be played now come first, and of them the ones that were played
 * little or long ago are likelier. Never the last one again when there is another.
 */
export function pickRandom(
  games: Game[], last?: string, rng: () => number = Math.random, open: Partial<Record<string, unknown>> = {}
): Game | undefined {
  const ready = games.filter((g) => g.installed && !open[g.id] && !g.missing && !g.setupPending)
  const away = games.filter((g) => !g.installed)
  const pool = ready.length ? ready : away.length ? away : games
  const fresh = pool.filter((g) => g.id !== last)
  const from = fresh.length ? fresh : pool
  const weights = from.map((g) => {
    const years = g.lastPlayed ? Math.min(1, Math.max(0, Date.now() - g.lastPlayed) / (365 * 86_400_000)) : 1
    return 1 + 2 / (1 + g.playtimeMin / 60) + 2 * years
  })
  let left = rng() * weights.reduce((sum, w) => sum + w, 0)
  return from.find((_, i) => (left -= weights[i]!) < 0) ?? from.at(-1)
}

/** The ids from one game to another, both included, in the order they are shown. */
export function selectRange(shown: string[], from: string, to: string): string[] {
  const [a, b] = [shown.indexOf(from), shown.indexOf(to)]
  if (b < 0) return []
  return a < 0 ? [to] : shown.slice(Math.min(a, b), Math.max(a, b) + 1)
}

/** Drops games that are no longer shown. The same set comes back when there are none. */
export function pruneSelection(selected: Set<string>, shown: string[]): Set<string> {
  const here = new Set(shown)
  const kept = [...selected].filter((id) => here.has(id))
  return kept.length === selected.size ? selected : new Set(kept)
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
const kilobytes = inUnit('kilobyte', 0)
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

/** For saves, which are often tiny. */
export const formatSmallSize = (bytes: number): string =>
  bytes > 0 && bytes < 1024 ** 2 ? kilobytes().format(Math.max(1, bytes / 1024)) : formatSize(bytes)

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

/** The same to the second: "42 s", "12 min 5 s", "1,204 h 0 min 18 s". */
export function formatPlaytimeExact(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  if (whole < 1) return t('playtime.none')
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
  if (h > 0) return t('playtime.hoursMinutesSeconds', { h: formatNumber(h), m, s })
  return m > 0 ? t('playtime.minutesSeconds', { m, s }) : t('playtime.seconds', { s })
}

/** A running clock, which is the same in every language: "00:42", "12:05", "1:04:18". */
export function formatClock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const two = (n: number): string => String(n).padStart(2, '0')
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`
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

// Statistics. What was played on which day comes from Obsidian's history, and totals from the games themselves.
export { dayKey, splitByDay }

/** The first day of the week where the user is: 1 for Monday to 7 for Sunday. */
const firstWeekday = perLanguage((tag) => {
  const locale = new Intl.Locale(tag) as Intl.Locale & { getWeekInfo?(): { firstDay: number } }
  return locale.getWeekInfo?.().firstDay ?? 1
})

/** The local midnight a week, month or year began with. */
export function startOf(what: 'week' | 'month' | 'year', now = Date.now(), firstDay = firstWeekday()): number {
  const d = new Date(now)
  if (what === 'week') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() - firstDay + 7) % 7)).getTime()
  return new Date(d.getFullYear(), what === 'month' ? d.getMonth() : 0, 1).getTime()
}

/** Minutes played on each day that has any. */
export function minutesPerDay({ sessions, days }: Pick<History, 'sessions' | 'days'>): Map<string, number> {
  const out = new Map<string, number>()
  for (const { day, minutes } of [...days, ...sessions.flatMap(splitByDay)]) out.set(day, (out.get(day) ?? 0) + minutes)
  return out
}

/** Minutes played since the week, month or year began. */
export function playedIn(what: 'week' | 'month' | 'year', perDay: Map<string, number>, now = Date.now(), firstDay?: number): number {
  const from = dayKey(startOf(what, now, firstDay))
  const to = dayKey(now)
  let sum = 0
  for (const [day, minutes] of perDay) if (day >= from && day <= to) sum += minutes
  return sum
}

export interface PlayBar {
  /** Local midnight of the day, or of the first day of the month. */
  time: number
  minutes: number
}

export function lastDays(perDay: Map<string, number>, now = Date.now(), count = 30): PlayBar[] {
  const d = new Date(now)
  return Array.from({ length: count }, (_, i) => {
    const time = new Date(d.getFullYear(), d.getMonth(), d.getDate() - count + 1 + i).getTime()
    return { time, minutes: perDay.get(dayKey(time)) ?? 0 }
  })
}

export function lastMonths(perDay: Map<string, number>, now = Date.now(), count = 12): PlayBar[] {
  const months = new Map<string, number>()
  for (const [day, minutes] of perDay) months.set(day.slice(0, 7), (months.get(day.slice(0, 7)) ?? 0) + minutes)
  const d = new Date(now)
  return Array.from({ length: count }, (_, i) => {
    const time = new Date(d.getFullYear(), d.getMonth() - count + 1 + i, 1).getTime()
    return { time, minutes: months.get(dayKey(time).slice(0, 7)) ?? 0 }
  })
}

/** Hidden games are left out, as this names them. */
export const topGames = (games: Game[], count = 10): Game[] =>
  sortGames(games.filter((g) => g.playtimeMin > 0 && !g.hidden), 'playtime').slice(0, count)

const mostFirst = (sums: Map<string, number>): { name: string; minutes: number }[] =>
  [...sums].map(([name, minutes]) => ({ name, minutes })).sort((a, b) => b.minutes - a.minutes)

export function playtimeByStore(games: Game[]): { name: string; minutes: number }[] {
  const sums = new Map<StoreId, number>()
  for (const g of games) if (g.playtimeMin > 0) sums.set(g.store, (sums.get(g.store) ?? 0) + g.playtimeMin)
  return mostFirst(sums)
}

/** A game counts in full for each of its genres, so these add up to more than was played. */
export function playtimeByGenre(games: Game[], count = 8): { name: string; minutes: number }[] {
  const sums = new Map<string, number>()
  for (const g of games) {
    if (g.playtimeMin <= 0) continue
    for (const key of new Set(g.genres?.map(fold))) if (key) sums.set(key, (sums.get(key) ?? 0) + g.playtimeMin)
  }
  const names = new Map(genresOf(games).map((name) => [fold(name), name]))
  return mostFirst(sums).slice(0, count).map(({ name, minutes }) => ({ name: names.get(name) ?? name, minutes }))
}

/** How many games of the library were never played, by any account of it. */
export function neverPlayed(games: Game[]): { count: number; total: number } {
  const shown = games.filter((g) => !g.hidden)
  return { count: shown.filter((g) => g.playtimeMin <= 0 && !g.lastPlayed).length, total: shown.length }
}
