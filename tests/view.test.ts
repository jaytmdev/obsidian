import { sessionList } from '../src/renderer/src/session-list'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import { SORTS, type Game, type SavedFilter } from '../src/shared/types'
import { setLanguage } from '../src/renderer/src/i18n'
import {
  agoPhrase, checkSpace, copiesOf, filterGames, filterGamesInOrder, formatAgo, formatClock, formatPlaytime, formatPlaytimeExact, formatSize, formatSmallSize, genresOf, gridWindow, isFiltered, matches, NO_FILTERS,
  dayKey, lastDays, lastMonths, minutesPerDay, neverPlayed, playedIn, playtimeByGenre, playtimeByStore, splitByDay, startOf, topGames,
  canQuickLaunch, quickResults, oneOfEach, pickRandom, pruneSelection, seedFilter, selectRange, shopBounds, sortGames, viewToKeep, type Filter
} from '../src/renderer/src/view'

const game = (title: string, extra: Partial<Game> = {}): Game => ({
  id: title, store: 'steam', appId: title, title, installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})
const all: Filter = { ...DEFAULT_VIEW, query: '', sort: 'title' }
const titles = (games: Game[], f: Partial<Filter>): string[] => filterGames(games, { ...all, ...f }).map((g) => g.title)

it('matches words, initials and accents', () => {
  expect(matches('Red Harbor: Last Tide', 'rhl')).toBe(true)
  expect(matches('Pokétown', 'poke')).toBe(true)
  expect(matches('Red Harbor', 'blue')).toBe(false)
})

it('finds titles typed without their apostrophes and hyphens', () => {
  const found: [string, string][] = [
    ["Baldur's Gate 3", 'baldurs gate'], ['Baldur’s Gate 3', "baldur's"], ["Baldur's Gate 3", 'bg3'],
    ["Assassin's Creed II", 'assassins'], ["Don't Starve", 'dont starve'], ["Sid Meier's Civilization VI", 'sid meiers civ'],
    ["Marvel's Spider-Man 2", 'spiderman 2'], ["Marvel's Spider-Man 2", 'marvel spiderman'], ['Half-Life', 'halflife'], ['Half-Life', 'half-life']
  ]
  expect(found.filter(([title, query]) => !matches(title, query))).toEqual([])
  // Letters that only meet where two words do are no match.
  expect(matches('Lost Games Go', 'sg')).toBe(false)
  expect(matches('Half-Life', 'flife')).toBe(false)
})

it('keeps hidden games out of every shelf but Hidden', () => {
  const games = [game('A', { hidden: true, favorite: true }), game('B', { favorite: true })]
  expect(filterGames(games, { ...all, shelf: 'favorites' }).map((g) => g.title)).toEqual(['B'])
  expect(filterGames(games, { ...all, shelf: 'hidden' }).map((g) => g.title)).toEqual(['A'])
})

it('sorts numbers in names naturally and breaks ties by name', () => {
  const games = [game('Part 10'), game('Part 2'), game('Part 1', { playtimeMin: 0 })]
  expect(filterGames(games, { ...all, sort: 'playtime' }).map((g) => g.title)).toEqual(['Part 1', 'Part 2', 'Part 10'])
})

it('compares space needed with space free', () => {
  const gb = 1024 ** 3
  expect(checkSpace(100 * gb, 99 * gb)).toBe('short')
  expect(checkSpace(100 * gb, 104 * gb)).toBe('tight')
  expect(checkSpace(100 * gb, 106 * gb)).toBe('fits')
  expect(checkSpace(1 * gb, 2 * gb)).toBe('tight')
  expect(checkSpace(undefined, 2 * gb)).toBe('unknown')
  expect(checkSpace(1 * gb, null)).toBe('unknown')
})

it('formats values', () => {
  expect(formatSize(162821120033)).toBe('152 GB')
  expect(formatSize(undefined)).toBe('Unknown')
  expect([formatSmallSize(5), formatSmallSize(2048), formatSmallSize(3 * 1024 ** 2)]).toEqual(['1 kB', '2 kB', '3 MB'])
  expect(formatSize(0)).toBe('0 MB') // A full drive, not an unknown one.
  expect(formatPlaytime(90)).toBe('1.5 h')
  expect(formatAgo(0)).toBe('Never')
  expect(formatAgo(1, 45 * 86_400_000)).toBe('1 month ago')
})

// The smoke test looks for these on the page, so the wording has to stay as it is.
it('writes sizes and times in English as before', () => {
  const gb = 1024 ** 3
  expect([7.2 * gb, 12 * gb, 900_000 * gb, 5 * 1024 ** 2, 10].map(formatSize)).toEqual(['7.2 GB', '12.0 GB', '878.91 TB', '5 MB', '1 MB'])
  expect([0, 59, 60, 90_000].map(formatPlaytime)).toEqual(['Not played', '59 min', '1.0 h', '1,500 h'])
  expect([0, 0.9, 42, 60, 725, 3600, 4_334_418, Number.NaN, -5].map(formatPlaytimeExact)).toEqual([
    'Not played', 'Not played', '42 s', '1 min 0 s', '12 min 5 s', '1 h 0 min 0 s', '1,204 h 0 min 18 s', 'Not played', 'Not played'
  ])
  expect([0, 42.9, 725, 3858, 360_000, Number.NaN].map(formatClock)).toEqual(['00:00', '00:42', '12:05', '1:04:18', '100:00:00', '00:00'])
  const daysAgo = (n: number): string => formatAgo(1, 1 + n * 86_400_000)
  expect([-1, 0, 1, 2, 29, 59, 60, 364, 365, 800].map(daysAgo)).toEqual([
    'Today', 'Today', 'Yesterday', '2 days ago', '29 days ago', '1 month ago', '2 months ago', '12 months ago', '1 year ago', '2 years ago'
  ])
})

it('counts days by the calendar', () => {
  const morning = new Date(2026, 4, 20, 9).getTime()
  expect(agoPhrase(new Date(2026, 4, 20, 0, 5).getTime(), morning)).toBe('today')
  expect(agoPhrase(new Date(2026, 4, 19, 22).getTime(), morning)).toBe('yesterday')
  expect(agoPhrase(new Date(2026, 4, 18, 10).getTime(), morning)).toBe('2 days ago')
  // Across both changes of the clocks, wherever this runs.
  for (const month of [2, 3, 9, 10]) {
    for (let day = 1; day <= 31; day++) {
      expect(agoPhrase(new Date(2026, month, day, 23).getTime(), new Date(2026, month, day + 1, 1).getTime())).toBe('yesterday')
    }
  }
})

it('writes sizes and times in the chosen language', () => {
  setLanguage('de', 'en-US')
  try {
    expect(formatSize(1.5 * 1024 ** 3)).toMatch(/^1,5\sGB$/)
    // Inside a sentence the noun keeps its capital, which lowercasing the text would lose.
    expect(agoPhrase(1, 3 * 86_400_000 + 1)).toBe('vor 3 Tagen')
    expect(formatAgo(1, 3 * 86_400_000 + 1)).toBe('Vor 3 Tagen')
  } finally {
    setLanguage('en', 'en-US')
  }
})

const dated = [
  game('Old', { releasedAt: Date.UTC(1998, 10, 19), genres: ['Action'] }),
  game('Mid', { releasedAt: Date.UTC(2010, 0, 1), genres: ['RPG', 'action '], installed: false, store: 'gog' }),
  game('New', { releasedAt: Date.UTC(2019, 11, 31), genres: ['RPG'], installed: false }),
  game('Undated', { store: 'gog' })
]

it('filters by genre, however a store spells it', () => {
  expect(genresOf(dated)).toEqual(['Action', 'RPG'])
  expect(titles(dated, { genre: 'Action' })).toEqual(['Mid', 'Old'])
})

it('combines filters, and clearing them keeps the shelf and sort order', () => {
  expect(titles(dated, { installed: 'no' })).toEqual(['Mid', 'New'])
  expect(titles(dated, { installed: 'yes' })).toEqual(['Old', 'Undated'])
  const narrow: Filter = { ...all, sort: 'size', shelf: 'favorites', installed: 'no', genre: 'RPG', store: 'gog' }
  expect(titles(dated, { ...narrow, shelf: 'all' })).toEqual(['Mid'])
  expect(isFiltered(narrow)).toBe(true)
  const cleared = { ...narrow, ...NO_FILTERS }
  expect(isFiltered(cleared)).toBe(false)
  expect(cleared).toMatchObject({ sort: 'size', shelf: 'favorites' })
})

it('filters by play status, and by whether a game was ever played', () => {
  const games = [
    game('Backlog', { status: 'backlog' }), game('Playing', { status: 'playing', playtimeMin: 5 }), game('Finished', { status: 'finished', lastPlayed: 9 }),
    game('Dropped', { status: 'dropped', playtimeMin: 5, installed: false }), game('None')
  ]
  for (const status of ['backlog', 'playing', 'finished', 'dropped'] as const) expect(titles(games, { status })).toHaveLength(1)
  expect(titles(games, { status: 'dropped' })).toEqual(['Dropped'])
  expect(titles(games, { status: 'dropped', installed: 'yes' })).toEqual([])
  expect(titles(games, { status: 'unplayed' })).toEqual(['Backlog', 'None'])
  expect(titles(games, { status: 'unplayed', query: 'none' })).toEqual(['None'])
  expect(isFiltered({ ...all, status: 'unplayed' })).toBe(true)
  const chosen: Filter = { ...all, status: 'unplayed' }
  expect(isFiltered({ ...chosen, ...NO_FILTERS })).toBe(false)
})

it('sorts by rating, unrated last', () => {
  expect(titles([game('None'), game('Two', { rating: 2 }), game('Five', { rating: 5 }), game('Also two', { rating: 2 })], { sort: 'rating' }))
    .toEqual(['Five', 'Also two', 'Two', 'None'])
})

it('sorts by release date with undated games last', () => {
  const ancient = game('Ancient', { releasedAt: Date.UTC(1962, 0, 1) })
  expect(titles([game('A undated'), ancient, ...dated], { sort: 'released' })).toEqual(['New', 'Mid', 'Old', 'Ancient', 'A undated', 'Undated'])
})

it('draws only the part of a long grid that is near the screen', () => {
  const at = (scrolled: number, count = 5000) => gridWindow(count, { columns: 5, rowHeight: 300, scrolled, viewHeight: 900 })
  expect(gridWindow(299, null)).toEqual({ first: 0, end: 299, before: 0, after: 0 })
  expect(at(-400).first).toBe(0)
  for (const scrolled of [0, 450, 30_000, 299_100, 400_000]) {
    const w = at(scrolled)
    const drawn = Math.ceil((w.end - w.first) / 5)
    expect(w.first % 5).toBe(0)
    expect(drawn).toBeLessThanOrEqual(11)
    // The page must not change height as rows come and go, or it would jump.
    expect(w.before + drawn * 300 + w.after).toBe(300_000)
  }
  const mid = at(30_000)
  expect(mid.before).toBeLessThan(30_000)
  expect(mid.before + Math.ceil((mid.end - mid.first) / 5) * 300).toBeGreaterThan(30_900)
  expect(at(299_100).end).toBe(5000)
  // A partly filled last row, and a list that shrank while scrolled down.
  expect(at(400_000, 1002).end).toBe(1002)
  expect(at(400_000, 1002).first).toBeLessThan(990)
})

it('draws a long list by whole rows of one', () => {
  const w = gridWindow(1000, { columns: 1, rowHeight: 56, scrolled: 5600, viewHeight: 560 })
  expect(w).toEqual({ first: 97, end: 113, before: 97 * 56, after: (1000 - 113) * 56 })
  expect(gridWindow(1000, { columns: 1, rowHeight: 56, scrolled: 60_000, viewHeight: 560 }).end).toBe(1000)
})

it('turns every order round, with missing values last and ties by name either way', () => {
  const field = { recent: 'lastPlayed', added: 'firstSeen', updated: 'updatedAt', playtime: 'playtimeMin', size: 'sizeBytes', released: 'releasedAt', rating: 'rating' } as const
  for (const sort of SORTS) {
    if (sort === 'title') continue
    const set = (n: number): Partial<Game> => ({ [field[sort]]: n })
    const games = [game('No B'), game('Low', set(1)), game('Tie B', set(3)), game('No A', set(0)), game('Tie A', set(3)), game('High', set(5))]
    const order = (reversed?: boolean): string[] => sortGames(games, sort, reversed).map((g) => g.title)
    expect(order(), sort).toEqual(['High', 'Tie A', 'Tie B', 'Low', 'No A', 'No B'])
    expect(order(true), sort).toEqual(['Low', 'Tie A', 'Tie B', 'High', 'No A', 'No B'])
  }
  expect(titles([game('B'), game('A 10'), game('A 2')], { reversed: true })).toEqual(['B', 'A 10', 'A 2'])
  const first = game('First day', { releasedAt: 0, custom: ['releasedAt'] })
  expect(titles([game('Undated', { releasedAt: 0 }), first, game('Before', { releasedAt: -5 })], { sort: 'released', reversed: true })).toEqual(['Before', 'First day', 'Undated'])
})

const shelf = (extra: Partial<SavedFilter>): SavedFilter =>
  ({ id: 'x', name: 'X', query: '', store: 'all', installed: 'any', genre: '', status: '', collection: '', favorites: false, duplicates: false, ...extra })

it('opens the library as it was left, or on all games when that shelf is gone', () => {
  const left = { ...DEFAULT_VIEW, sort: 'size', reversed: true, view: 'list', genre: 'RPG' } as const
  const at = (name: string, collections: string[] | null = ['Mine']): string => seedFilter({ ...left, shelf: name }, collections, [shelf({ id: 'here' })]).shelf
  expect(['all', 'hidden', 'c:Mine', 's:here'].map((name) => at(name))).toEqual(['all', 'hidden', 'c:Mine', 's:here'])
  expect(['c:Gone', 's:gone'].map((name) => at(name))).toEqual(['all', 'all'])
  expect(at('c:Gone', null)).toBe('c:Gone') // Nobody knows yet.
  const filter = seedFilter({ ...left, shelf: 'favorites' }, [], [])
  expect(filter).toEqual({ ...left, shelf: 'favorites', query: '' })
  expect(viewToKeep({ ...filter, query: 'secret' })).toEqual({ ...left, shelf: 'favorites' })
  expect(viewToKeep({ ...filter, shelf: 'c:'.padEnd(201, 'x') }).shelf).toBe('all')
})

it('combines a saved shelf with the filters in the bar', () => {
  const games = [
    game('Red One', { favorite: true, store: 'gog', collections: ['C'] }), game('Red Two', { store: 'gog', collections: ['C'] }),
    game('Red Three', { store: 'gog', installed: false, collections: ['C'] }), game('Red Four', { collections: ['C'] }), game('Blue', { store: 'gog', collections: ['C'] }),
    game('Red Hidden', { store: 'gog', hidden: true, collections: ['C'] }), game('Red Other', { store: 'gog' })
  ]
  const show = (saved: Partial<SavedFilter>, bar: Partial<Filter> = {}): string[] =>
    filterGames(games, { ...all, shelf: 's:x', ...bar }, shelf(saved)).map((g) => g.title)
  expect(show({ query: 'red', store: 'gog', collection: 'C' })).toEqual(['Red One', 'Red Three', 'Red Two'])
  expect(show({ query: 'red', store: 'gog', collection: 'C' }, { installed: 'yes' })).toEqual(['Red One', 'Red Two'])
  expect(show({ query: 'red', store: 'gog', collection: 'C' }, { store: 'steam' })).toEqual([])
  expect(show({ query: 'red' }, { query: 'two' })).toEqual(['Red Two'])
  expect(show({ favorites: true })).toEqual(['Red One'])
  expect(show({ genre: 'Gone' })).toEqual([])
})

it('finds games owned on several stores by their title', () => {
  const made = (id: string, title: string, store: Game['store'], extra: Partial<Game> = {}): Game => game(title, { id, store, ...extra })
  const groups = (games: Game[]): Record<string, string[]> => Object.fromEntries([...copiesOf(games)].map(([id, list]) => [id, list.map((g) => g.id)]))
  expect(groups([made('1', 'Red Harbor™: Last Tide®', 'steam'), made('2', 'RED HARBOR - Last Tide', 'gog'), made('3', 'Red Harbor (TM) Last Tide', 'epic'), made('4', 'Red Harbor', 'epic')]))
    .toEqual({ 1: ['2', '3'], 2: ['1', '3'], 3: ['1', '2'] })
  expect(groups([made('1', 'A', 'steam'), made('2', 'A', 'steam')])).toEqual({})
  expect(groups([made('1', 'A', 'steam'), made('2', 'A', 'gog', { hidden: true })])).toEqual({})
  expect(groups([made('1', '™', 'steam'), made('2', '!!!', 'gog')])).toEqual({})
  const pair = [made('1', 'A', 'gog'), made('2', 'A', 'steam'), made('3', 'B', 'gog')]
  expect(filterGames(pair, { ...all, duplicates: true }).map((g) => g.id)).toEqual(['1', '2'])
  expect(isFiltered({ ...all, duplicates: true })).toBe(true)
})

it('shows one of several copies: installed, then last played, then by store', () => {
  const one = (...games: Game[]): string[] => oneOfEach(games, copiesOf(games)).map((g) => g.id)
  const copy = (id: string, store: Game['store'], extra: Partial<Game> = {}): Game => game('A', { id, store, installed: false, ...extra })
  expect(one(copy('s', 'steam', { lastPlayed: 9 }), copy('g', 'gog', { installed: true }), game('Alone'))).toEqual(['g', 'Alone'])
  expect(one(copy('s', 'steam', { lastPlayed: 1 }), copy('g', 'gog', { lastPlayed: 2 }))).toEqual(['g'])
  expect(one(copy('g', 'gog'), copy('e', 'epic'), copy('s', 'steam'))).toEqual(['s'])
  // Only out of the copies that the filters left.
  const games = [copy('s', 'steam'), copy('g', 'gog'), copy('e', 'epic')]
  expect(oneOfEach(games.slice(1), copiesOf(games)).map((g) => g.id)).toEqual(['e'])
})

it('groups a large library without comparing every pair', () => {
  let read = 0
  const games = Array.from({ length: 5000 }, (_, i) => {
    const g = game(`Game ${i % 2500}`, { id: String(i), store: i < 2500 ? 'steam' : 'gog' })
    const { title } = g
    return Object.defineProperty(g, 'title', { get: () => { read++; return title } })
  })
  expect(copiesOf(games).size).toBe(5000)
  expect(read).toBeLessThanOrEqual(10_000)
})

it('picks a random game, likelier one that was played little and long ago', () => {
  const now = Date.now()
  const fresh = game('Fresh')
  const worn = game('Worn', { playtimeMin: 60_000, lastPlayed: now })
  // Of a total weight of about 6, the first has 5.
  expect([0, 0.5, 0.8, 0.9, 0.9999].map((n) => pickRandom([fresh, worn], undefined, () => n)?.title)).toEqual(['Fresh', 'Fresh', 'Fresh', 'Worn', 'Worn'])
  for (const n of [0, 0.5, 0.9999]) expect(pickRandom([fresh, worn], 'Fresh', () => n)?.title).toBe('Worn')
  expect(pickRandom([fresh], 'Fresh', () => 0.5)).toBe(fresh)
  expect(pickRandom([])).toBeUndefined()
  const away = game('Away', { installed: false })
  const waiting = [game('Gone', { missing: true }), game('Set up', { setupPending: true }), game('Open'), away]
  expect(pickRandom([...waiting, fresh], undefined, () => 0, { Open: 'running' })).toBe(fresh)
  expect(pickRandom(waiting, undefined, () => 0, { Open: 'running' })).toBe(away)
  expect(pickRandom([away], undefined, () => 1)).toBe(away)
})

it('selects a range either way, and drops what is no longer shown', () => {
  const shown = ['a', 'b', 'c', 'd']
  expect(selectRange(shown, 'b', 'd')).toEqual(['b', 'c', 'd'])
  expect(selectRange(shown, 'c', 'a')).toEqual(['a', 'b', 'c'])
  expect(selectRange(shown, 'b', 'b')).toEqual(['b'])
  expect(selectRange(shown, 'gone', 'c')).toEqual(['c'])
  expect(selectRange(shown, 'a', 'gone')).toEqual([])
  const selected = new Set(['a', 'd'])
  expect(pruneSelection(selected, shown)).toBe(selected)
  expect([...pruneSelection(selected, ['b', 'd'])]).toEqual(['d'])
})

it('keeps the shop inside its area, in whole pixels', () => {
  expect(shopBounds({ left: 212.4, top: 100.2, right: 900.9, bottom: 700.5 })).toEqual({ x: 213, y: 101, width: 687, height: 599 })
  expect(shopBounds({ left: 0, top: 0, right: 0, bottom: 0 })).toBeNull()
})

describe('statistics', () => {
  const zone = process.env['TZ']
  afterEach(() => {
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })
  const HOUR = 3_600_000
  const at = (y: number, m: number, d: number, h = 0): number => new Date(y, m - 1, d, h).getTime()
  const played = (start: number, hours: number, gameId = 'a') => ({ gameId, start, end: start + hours * HOUR, minutes: hours * 60 })

  it('cuts a session at midnight, and gives time asleep to nobody', () => {
    expect(splitByDay(played(at(2026, 1, 31, 23), 26))).toEqual([
      { day: '2026-01-31', minutes: 60 }, { day: '2026-02-01', minutes: 1440 }, { day: '2026-02-02', minutes: 60 }
    ])
    expect(splitByDay({ ...played(at(2026, 1, 31, 23), 3), minutes: 10 }).map((p) => p.minutes)).toEqual([3, 7])
    expect(splitByDay({ start: at(2026, 1, 1), end: at(2026, 1, 1), minutes: 1 })).toEqual([{ day: '2026-01-01', minutes: 1 }])
  })

  it('knows that a day on which the clocks change is longer or shorter', () => {
    process.env['TZ'] = 'Europe/Berlin'
    expect((at(2026, 3, 30) - at(2026, 3, 29)) / HOUR).toBe(23) // Otherwise this tests nothing.
    expect(splitByDay({ start: at(2026, 3, 28, 23), end: at(2026, 3, 30, 1), minutes: 25 * 60 }).map((p) => p.minutes)).toEqual([60, 23 * 60, 60])
    expect(splitByDay({ start: at(2026, 10, 24, 23), end: at(2026, 10, 26, 1), minutes: 27 * 60 }).map((p) => p.minutes)).toEqual([60, 25 * 60, 60])
    const days = lastDays(new Map(), at(2026, 4, 2, 12), 7).map((b) => dayKey(b.time))
    expect(days).toEqual(['2026-03-27', '2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02'])
  })

  it('starts the week where the user does', () => {
    const wednesday = at(2026, 7, 1, 15)
    expect(startOf('week', wednesday, 1)).toBe(at(2026, 6, 29))
    expect(startOf('week', wednesday, 7)).toBe(at(2026, 6, 28))
    expect(startOf('week', at(2026, 6, 28, 1), 1)).toBe(at(2026, 6, 22))
    setLanguage('de', 'de-DE')
    expect(startOf('week', wednesday)).toBe(at(2026, 6, 29))
    setLanguage('en', 'en-US')
    expect(startOf('week', wednesday)).toBe(at(2026, 6, 28))
    expect([startOf('month', wednesday), startOf('year', wednesday)]).toEqual([at(2026, 7, 1), at(2026, 1, 1)])
  })

  it('adds up what was played', () => {
    const now = at(2026, 7, 1, 15)
    const perDay = minutesPerDay({
      sessions: [played(at(2026, 6, 30, 23), 2), played(at(2026, 6, 28, 10), 1, 'b')],
      days: [{ gameId: 'a', day: '2026-01-05', minutes: 5 }, { gameId: 'a', day: '2025-12-31', minutes: 7 }]
    })
    expect((['week', 'month', 'year'] as const).map((w) => playedIn(w, perDay, now, 1))).toEqual([120, 60, 185])
    expect(lastDays(perDay, now, 4).map((b) => b.minutes)).toEqual([60, 0, 60, 60])
    expect(lastMonths(perDay, now, 8).map((b) => b.minutes)).toEqual([7, 5, 0, 0, 0, 0, 120, 60])
  })

  it('copes with an empty history and library', () => {
    const none = minutesPerDay({ sessions: [], days: [] })
    expect(playedIn('year', none)).toBe(0)
    expect(lastDays(none)).toHaveLength(30)
    expect([topGames([]), playtimeByStore([]), playtimeByGenre([]), neverPlayed([])]).toEqual([[], [], [], { count: 0, total: 0 }])
  })

  it('ranks games, stores and genres by total playtime', () => {
    const games = [
      game('A', { playtimeMin: 5, genres: ['RPG', 'Indie'] }), game('B', { playtimeMin: 9, store: 'gog', genres: ['rpg', ' RPG '] }),
      game('C'), game('D', { playtimeMin: 20, hidden: true }), game('E', { lastPlayed: 5 })
    ]
    expect(topGames(games).map((g) => g.title)).toEqual(['B', 'A'])
    expect(playtimeByStore(games)).toEqual([{ name: 'steam', minutes: 25 }, { name: 'gog', minutes: 9 }])
    expect(playtimeByGenre(games)).toEqual([{ name: 'RPG', minutes: 14 }, { name: 'Indie', minutes: 5 }])
    expect(neverPlayed(games)).toEqual({ count: 1, total: 4 })
  })
})

describe('quick launch', () => {
  it('ranks exact and prefix matches without dropping lower-ranked matches', () => {
    const games = Array.from({ length: 10 }, (_, i) => game('Super Racer ' + i, { lastPlayed: i + 1 }))
    games.push(game('Racer II'), game('Rácer', { installed: false }), game('Racer', { hidden: true }))
    const results = quickResults(games, ' RACER ', {})
    expect(results).toHaveLength(12)
    expect(results.slice(0, 3).map(g => g.title)).toEqual(['Rácer', 'Racer II', 'Super Racer 9'])
  })

  it('prefers playable copies and routes other states to details', () => {
    const ready = game('Red Dead Redemption')
    const others = [{ missing: true as const }, { setupPending: true }, { installed: false }, {}, {}]
      .map((flags, i) => game(ready.title, { ...flags, id: String(i), lastPlayed: 10 }))
    const running = { '3': 'starting', '4': 'running' } as const
    expect(others.every(g => !canQuickLaunch(g, running))).toBe(true)
    expect(quickResults([...others, ready], 'rdr', running)[0]).toBe(ready)
  })
})

describe('library search rules', () => {
  const red = game('Red Harbor', {
    rating: 4, playtimeMin: 90, sizeBytes: 50 * 1024 ** 3, releasedAt: Date.UTC(2020, 0, 1),
    developer: 'Étoile Studio', notes: 'Try co-op', genres: ['Action RPG'], collections: ['Weekend games']
  })
  const blue = game('Blue Harbor', { favorite: true, setupPending: true, updateAvailable: true })
  const find = (query: string) => titles([red, blue], { query })

  it('combines initials, ranges and exclusions', () => {
    expect(find('rh rating:>=4 hours:<2 gb:50 year:>=2020 year:<2021 -is:favorite')).toEqual([red.title])
    expect(find('hours:1,5 rating:<=4')).toEqual([red.title])
    expect(find('hours:>1.5')).toEqual([])
    expect(find('year:<2020')).toEqual([])
    expect(find('gb:<50')).toEqual([])
    expect(find('rating:<4')).toEqual([])
  })

  it('matches phrases, accents and notes only when requested', () => {
    expect(find('DEV:"etoile studio" notes:"try co-op" collection:weekend genre:rpg')).toEqual([red.title])
    expect(find('etoile')).toEqual([])
    expect(find('is:notes -is:update')).toEqual([red.title])
    expect(find('is:setup is:update is:unplayed is:unrated')).toEqual([blue.title])
  })

  it('keeps ordinary title punctuation and unrecognized fields searchable', () => {
    expect(titles([game('Star: Legacy')], { query: 'Star:Legacy' })).toEqual(['Star: Legacy'])
    expect(titles([game('Is Prototype')], { query: 'is:prototype' })).toEqual(['Is Prototype'])
    expect(find('rating:abc')).toEqual([])
  })

  it('intersects saved rules with live filters and keeps hidden games private', () => {
    const list = [red, blue, game('Hidden Harbor', { hidden: true, rating: 5 })]
    expect(filterGames(list, { ...all, query: 'harbor -is:favorite' }, shelf({ query: 'rating:>=4' }))).toEqual([red])
    expect(filterGames(list, { ...all, query: 'is:favorite' }, shelf({ query: 'rating:>=4' }))).toEqual([])
  })
})

it('ranks filtered quick launch results and never exposes hidden games', () => {
  const games = [game('Racer II', { rating: 5, favorite: true }), game('Racer', { rating: 4, favorite: true }),
    game('Racer III', { rating: 5, favorite: true, hidden: true }), game('Racer IV', { rating: 5 })]
  expect(quickResults(games, 'racer is:favorite rating:>=4', {}).map(g => g.title)).toEqual(['Racer', 'Racer II'])
  expect(quickResults(games, '-is:favorite', {}).map(g => g.title)).toEqual(['Racer IV'])
})

it('searches every retained session and excludes hidden games from counts and minutes', () => {
  const visible = game('Réd Harbor')
  const hidden = game('Red Hills', { hidden: true })
  const games = new Map([visible, hidden].map(g => [g.id, g]))
  const sessions = Array.from({ length: 25 }, (_, i) => ({
    gameId: visible.id, start: i, end: i + 1, minutes: i === 0 ? 10 : 1
  }))
  sessions.push({ gameId: hidden.id, start: 25, end: 26, minutes: 40 }, { gameId: 'removed', start: 26, end: 27, minutes: 6 })
  const history = { sessions, since: 0, days: [] }
  const all = sessionList(history, games, '', false)
  expect(all.list).toHaveLength(26)
  expect(all.minutes).toBe(40)
  expect(all.list[0]?.gameId).toBe('removed')
  const filtered = sessionList(history, games, 'rh', true)
  expect(filtered.minutes).toBe(34)
  expect(filtered.list.map(s => s.start).slice(0, 3)).toEqual([0, 24, 23])
  expect(sessions[0]?.start).toBe(0)
  expect(sessionList(history, games, 'missing', false).list).toEqual([])
})

it('reuses a library order across changing filters, preserving ties, missing values and shelf rules', () => {
  const list = [
    game('Café Racer', { id: 'epic:racer', store: 'epic', collections: ['Racing'], playtimeMin: 12 }),
    game('Cafe Racer', { id: 'steam:racer', collections: ['Racing'], playtimeMin: 12, favorite: true }),
    game('Racing 10', { collections: ['Racing'], playtimeMin: 6 }),
    game('Racing 2', { hidden: true, collections: ['Racing'] }),
    game('Racing 3', { collections: ['Racing'] })
  ]
  const copies = copiesOf(list)
  for (const sort of SORTS) for (const reversed of [false, true]) {
    const ordered = sortGames(list, sort, reversed)
    for (const patch of [
      {}, { query: 'cafe race' }, { shelf: 'c:Racing', store: 'epic' }, { shelf: 'hidden' },
      { duplicates: true }, { shelf: 'favorites', query: 'is:installed' }
    ] satisfies Partial<Filter>[]) {
      const filter: Filter = { ...all, sort, reversed, ...patch }
      expect(filterGamesInOrder(ordered, filter, undefined, copies)).toEqual(filterGames(list, filter, undefined, copies))
    }
  }
  let titleReads = 0
  const large = Array.from({ length: 2_000 }, (_, i) => {
    const title = `Game ${i}`
    return Object.defineProperty(game(title), 'title', { get: () => { titleReads++; return title } })
  })
  const sorted = sortGames(large, 'title')
  titleReads = 0
  expect(filterGamesInOrder(sorted, { ...all, store: 'steam' })).toHaveLength(2_000)
  expect(titleReads).toBe(0) // Changing a facet does not read titles to sort the library again.
})
