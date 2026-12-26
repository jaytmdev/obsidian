import { expect, it } from 'vitest'
import type { Game } from '../src/shared/types'
import { setLanguage } from '../src/renderer/src/i18n'
import {
  agoPhrase, checkSpace, filterGames, formatAgo, formatPlaytime, formatSize, genresOf, gridWindow, isFiltered, matches, NO_FILTERS,
  releasesOf, shopBounds, type Filter
} from '../src/renderer/src/view'

const game = (title: string, extra: Partial<Game> = {}): Game => ({
  id: title, store: 'steam', appId: title, title, installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, firstSeen: 0, lastPlayed: 0, playtimeMin: 0, ...extra
})
const all: Filter = { ...NO_FILTERS, sort: 'title', shelf: 'all' }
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

it('filters by release year or decade', () => {
  expect(releasesOf(dated)).toEqual({ decades: ['2010s', '1990s'], years: ['2019', '2010', '1998'] })
  expect(titles(dated, { released: '2010' })).toEqual(['Mid'])
  expect(titles(dated, { released: '2010s' })).toEqual(['Mid', 'New'])
})

it('combines filters, and clearing them keeps the shelf and sort order', () => {
  expect(titles(dated, { installed: 'no' })).toEqual(['Mid', 'New'])
  expect(titles(dated, { installed: 'yes' })).toEqual(['Old', 'Undated'])
  const narrow: Filter = { ...all, sort: 'size', shelf: 'favorites', installed: 'no', genre: 'RPG', released: '2010s', store: 'gog' }
  expect(titles(dated, { ...narrow, shelf: 'all' })).toEqual(['Mid'])
  expect(isFiltered(narrow)).toBe(true)
  const cleared = { ...narrow, ...NO_FILTERS }
  expect(isFiltered(cleared)).toBe(false)
  expect(cleared).toMatchObject({ sort: 'size', shelf: 'favorites' })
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

it('keeps the shop inside its area, in whole pixels', () => {
  expect(shopBounds({ left: 212.4, top: 100.2, right: 900.9, bottom: 700.5 })).toEqual({ x: 213, y: 101, width: 687, height: 599 })
  expect(shopBounds({ left: 0, top: 0, right: 0, bottom: 0 })).toBeNull()
})
