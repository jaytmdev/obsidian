import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { Game, SavedFilter } from '../src/shared/types'
import { hasRelativeDate } from '../src/renderer/src/library-search'
import { filterGames, type Filter } from '../src/renderer/src/view'

const game = (id: string, extra: Partial<Game> = {}): Game => ({
  id, appId: id, title: id, store: 'steam', installed: true, favorite: false, hidden: false, collections: [],
  args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})
const base: Filter = { ...DEFAULT_VIEW, query: '', sort: 'title' }
const shown = (games: Game[], query: string): string[] => filterGames(games, { ...base, query }).map(g => g.id)
const time = (month: number, day: number, hour = 0): number => new Date(2026, month - 1, day, hour).getTime()

describe('relative-date smart shelves through the library filter', () => {
  afterEach(() => vi.useRealTimers())
  it('compares first-seen and last-played separately, with missing, future and hidden records excluded', () => {
    vi.useFakeTimers().setSystemTime(time(5, 12, 15))
    const games = [
      game('Added', { firstSeen: time(4, 13), lastPlayed: time(2, 1) }),
      game('Played', { firstSeen: time(4, 12, 23), lastPlayed: time(5, 6) }),
      game('Older', { lastPlayed: time(5, 5, 23) }), game('Missing'),
      game('Future', { firstSeen: time(5, 13), lastPlayed: time(5, 12, 17) }),
      game('Hidden', { firstSeen: time(5, 11), lastPlayed: time(5, 12), hidden: true })
    ]
    expect(shown(games, 'played:7d')).toEqual(['Played'])
    expect(shown(games, 'ADDED:30D')).toEqual(['Added'])
    expect(shown(games, 'added:30d -played:7d')).toEqual(['Added'])
    expect(shown(games, '')).toHaveLength(5)
  })

  it('distinguishes an old known play date from unknown or never played', () => {
    vi.useFakeTimers().setSystemTime(time(5, 12, 15))
    const daysAgo = (age: number, hour: number): number => time(5, 12 - age, hour)
    const games = [game('Ago 91', { lastPlayed: daysAgo(91, 23) }),
      game('Ago 90', { lastPlayed: daysAgo(90, 0) }), game('No date', { playtimeMin: 10 }), game('Never')]
    expect(shown(games, 'is:installed played:>90d')).toEqual(['Ago 91'])
    expect(shown(games, 'is:unplayed')).toEqual(['Never'])
    expect(shown(games, '-played:90d')).toEqual(['Ago 90', 'Ago 91', 'Never', 'No date'])
  })

  it.each([[3, 9], [11, 2]])('uses local dates across clock changes in month %d', (month, day) => {
    vi.useFakeTimers().setSystemTime(time(month, day, 1))
    const games = [game('Midnight', { lastPlayed: time(month, day - 1) }),
      game('Too early', { lastPlayed: time(month, day - 2, 23) })]
    expect(shown(games, 'played:2d')).toEqual(['Midnight'])
  })

  it('re-evaluates a persisted query without changing the saved shelf, and further narrows in the search bar', () => {
    vi.useFakeTimers().setSystemTime(time(5, 12, 23))
    const shelf: SavedFilter = { id: 'new', name: 'New this week', query: 'added:7d', collection: '',
      favorites: false, store: 'all', installed: 'yes', genre: '', status: '', duplicates: false }
    const games = [game('New RPG', { firstSeen: time(5, 12), genres: ['RPG'] }),
      game('Older RPG', { firstSeen: time(5, 6), genres: ['RPG'] }), game('New action', { firstSeen: time(5, 12) })]
    const onShelf = (): string[] => filterGames(games, { ...base, shelf: 's:new', query: 'genre:RPG' }, shelf).map(g => g.id)
    expect(onShelf()).toEqual(['New RPG', 'Older RPG'])
    vi.setSystemTime(time(5, 13))
    expect(onShelf()).toEqual(['New RPG'])
    expect(shelf.query).toBe('added:7d')
  })

  it('only schedules valid date rules; unknown operators and quoted text stay literal', () => {
    for (const query of ['-PLAYED:7d', 'rpg added:30d', 'played:>90d']) expect(hasRelativeDate(query)).toBe(true)
    for (const query of ['rpg', 'dev:"added:30d"', 'played:0d', 'played:99999d', 'played:later']) {
      expect(hasRelativeDate(query)).toBe(false)
    }
    expect(shown([game('played:later')], 'played:later')).toEqual(['played:later'])
  })
})
