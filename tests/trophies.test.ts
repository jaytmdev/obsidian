import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AchievementCache } from '../src/main/achievements/cache'
import { AchievementFill } from '../src/main/achievements/fill'
import { summarise } from '../src/main/achievements/model'
import { RECENT_MAX, trophyOverview } from '../src/main/achievements/overview'
import { setLanguage } from '../src/renderer/src/i18n'
import { Trophies } from '../src/renderer/src/TrophiesPage'
import { closest, findRows, latest, rowsOf, showCounts, sortRows, trophyShare, trophyTotals, type TrophyRow } from '../src/renderer/src/trophies'
import type { Achievement, Game, TrophyGame } from '../src/shared/types'

const game = (id: string, extra: Partial<Game> = {}): Game =>
  ({ id, store: 'steam', appId: id, title: `Game ${id}`, installed: true, lastPlayed: 0, hidden: false, ...extra }) as Game
const ach = (id: string, unlockedAt?: number, unlocked = unlockedAt !== undefined): Achievement =>
  ({ id, name: `Name ${id}`, unlocked, ...(unlockedAt !== undefined && { unlockedAt }) })
const libraryOf = (...games: Game[]): Map<string, Game> => new Map(games.map((g) => [g.id, g]))
const row = (id: string, unlocked: number, total: number, lastAt?: number): TrophyRow =>
  ({ gameId: id, unlocked, total, ...(lastAt !== undefined && { lastAt }), game: game(id) })
const ids = (rows: { gameId: string }[]): string[] => rows.map((r) => r.gameId)

afterEach(() => void setLanguage('en', 'en-US'))

describe('the overview', () => {
  it('puts the newest of all games first, and gives each game its last one', () => {
    const { games, recent } = trophyOverview([
      summarise('a', [ach('1', 100), ach('2', 300), ach('3')]),
      summarise('b', [ach('1', 200)]),
      summarise('c', [ach('1', undefined, true)])
    ])
    expect(games).toEqual([
      { gameId: 'a', unlocked: 2, total: 3, lastAt: 300 }, { gameId: 'b', unlocked: 1, total: 1, lastAt: 200 }, { gameId: 'c', unlocked: 1, total: 1 }
    ])
    expect(recent.map((r) => r.gameId + r.achievement.id)).toEqual(['a2', 'b1', 'a1']) // Not the one without a date.
  })

  it('says nothing of hidden games or of those without achievements', () => {
    expect(trophyOverview([summarise('a', [ach('1', 1)]), summarise('b', [])], new Set(['a']))).toEqual({ games: [], recent: [] })
  })

  it('sends no more than the page can use', () => {
    const many = summarise('a', Array.from({ length: RECENT_MAX + 20 }, (_, i) => ach(String(i), i + 1)))
    const { recent, games } = trophyOverview([many])
    expect(recent).toHaveLength(RECENT_MAX)
    expect(recent[0]!.achievement.unlockedAt).toBe(RECENT_MAX + 20)
    expect(games[0]!.unlocked).toBe(RECENT_MAX + 20)
  })

  it('comes from the files that were kept, each read once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'obsidian-trophies-'))
    try {
      new AchievementCache(dir).write(summarise('steam:1', [ach('1', 5)]))
      const cache = new AchievementCache(dir)
      expect(ids(trophyOverview(await cache.all()).games)).toEqual(['steam:1'])
      writeFileSync(cache.file('steam:1'), 'damaged since') // What was read stays.
      cache.write(summarise('steam:2', [ach('1')]))
      expect(ids(await cache.all()).sort()).toEqual(['steam:1', 'steam:2'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the background fill', () => {
  const setup = (games: Game[], extra: { max?: number; fail?: string } = {}) => {
    const read: string[] = []
    const at = { busy: false, stopAfter: Infinity, under: 0, most: 0 }
    const fill = new AchievementFill({
      games: () => games,
      busy: () => at.busy,
      read: async (g) => {
        at.most = Math.max(at.most, ++at.under)
        await Promise.resolve()
        read.push(g.id)
        at.under--
        if (read.length >= at.stopAfter) at.busy = true
        if (g.id === extra.fail) throw new Error('no')
      },
      pauseMs: 0, max: extra.max
    })
    return { fill, read, at }
  }

  it('takes installed Steam games one at a time, the last played first, each once', async () => {
    const { fill, read, at } = setup([
      game('old', { lastPlayed: 1 }), game('new', { lastPlayed: 9 }), game('gog', { store: 'gog' }), game('away', { installed: false })
    ])
    await Promise.all([fill.go(), fill.go()])
    await fill.go()
    expect(read).toEqual(['new', 'old'])
    expect(at.most).toBe(1)
  })

  it('stops for a game that is opened, and goes on after it', async () => {
    const { fill, read, at } = setup([game('a', { lastPlayed: 3 }), game('b', { lastPlayed: 2 }), game('c', { lastPlayed: 1 })])
    at.stopAfter = 1
    await fill.go()
    expect(read).toEqual(['a'])
    await fill.go()
    expect(read).toEqual(['a'])
    at.busy = false
    at.stopAfter = Infinity
    await fill.go()
    expect(read).toEqual(['a', 'b', 'c'])
  })

  it('has an end, and a game that fails does not hold up the rest', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fill, read } = setup(['a', 'b', 'c'].map((id) => game(id)), { max: 2, fail: 'a' })
    await fill.go()
    await fill.go()
    expect(read).toEqual(['a', 'b'])
    vi.restoreAllMocks()
  })
})

describe('the lists', () => {
  const rows = [row('done', 10, 10, 50), row('near', 9, 10, 10), row('half', 50, 100, 90), row('none', 0, 20)]

  it('never rounds to all or to nothing', () => {
    expect([trophyShare({ unlocked: 999, total: 1000 }), trophyShare({ unlocked: 1, total: 1000 }), trophyShare({ unlocked: 0, total: 9 }), trophyShare({ unlocked: 9, total: 9 }), trophyShare({ unlocked: 0, total: 0 })])
      .toEqual([99, 1, 0, 100, 0])
  })

  it('adds up every game, also one that has left the library', () => {
    const gone: TrophyGame = { gameId: 'gone', unlocked: 5, total: 5 }
    const all = rowsOf([...rows, gone], libraryOf(...rows.map((r) => r.game!)))
    expect(trophyTotals(all)).toEqual({ unlocked: 74, total: 145, completed: 2, started: 4 })
    expect(ids(findRows(all, '', 'completed', 'title'))).toEqual(['done'])
  })

  it('offers started games with the least left, and no finished ones', () => {
    expect(ids(closest(rows))).toEqual(['near', 'half'])
    expect(ids(closest(rows, 1))).toEqual(['near'])
    // Of two with the same share, the one with fewer to go.
    expect(ids(closest([row('big', 50, 100), row('small', 1, 2)]))).toEqual(['small', 'big'])
  })

  it('sorts and searches', () => {
    expect(ids(sortRows(rows, 'closest'))).toEqual(['near', 'half', 'none', 'done'])
    expect(ids(sortRows(rows, 'recent'))).toEqual(['half', 'done', 'near', 'none'])
    expect(ids(sortRows(rows, 'unlocked'))).toEqual(['half', 'done', 'near', 'none'])
    expect(ids(sortRows(rows, 'title'))).toEqual(['done', 'half', 'near', 'none'])
    expect(ids(findRows(rows, 'NEÁR', 'all', 'title'))).toEqual(['near'])
    expect(ids(findRows(rows, '', 'untouched', 'title'))).toEqual(['none'])
    expect(showCounts(rows)).toEqual({ all: 4, started: 2, completed: 1, untouched: 1 })
  })

  it('can rank by fewest achievements left while keeping completed games last', () => {
    expect(ids(sortRows([row('done', 10, 10), row('one', 4, 5), row('two', 98, 100), row('new', 0, 10)], 'remaining')))
      .toEqual(['one', 'two', 'new', 'done'])
  })

  it('leaves out recent ones of games that cannot be opened or are hidden', () => {
    const recent = ['x', 'a', 'b', 'a'].map((gameId, i) => ({ gameId, achievement: ach(String(i), 9 - i) }))
    expect(latest(recent, libraryOf(game('a'), game('b')), 2).map((r) => r.game.id)).toEqual(['a', 'b'])
    expect(latest(recent, libraryOf(game('a', { hidden: true }), game('b')), 2).map((r) => r.game.id)).toEqual(['b'])
  })
})

describe('the page', () => {
  const draw = (found: Parameters<typeof Trophies>[0]['found'], games: Game[]): string =>
    renderToStaticMarkup(createElement(Trophies, { found, games, onOpen: () => {} }))

  it('shows totals, the newest, the closest and every game', () => {
    const html = draw(trophyOverview([
      summarise('a', [ach('<b>1</b>', 1000), ach('2', 2000), ach('3')]), summarise('b', [ach('1', 3000)])
    ]), [game('a'), game('b')])
    expect(html).toContain('<dd>3 of 4</dd>')
    expect(html).toContain('1 to go')
    expect(html.match(/data-game="/g)).toHaveLength(2)
    expect(html).toContain('Name &lt;b&gt;1&lt;/b&gt;') // Text from a store is never markup.
    expect(html).not.toContain('not in your library')
    for (const [img] of html.matchAll(/<img[^>]*>/g)) expect(img).toContain('alt=')
  })

  it('offers named store filters and the remaining-achievements sort', () => {
    const html = draw(trophyOverview([
      summarise('a', [ach('1', 1000)]), summarise('b', [ach('1', 2000)]), summarise('c', [ach('1', 3000)])
    ]), [game('a'), game('b', { store: 'gog' }), game('c', { store: 'epic', hidden: true })])
    expect(html).toContain('<option value="gog">GOG</option>')
    expect(html).toContain('<option value="steam">Steam</option>')
    expect(html).toContain('Fewest achievements left')
    expect(html).not.toContain('Game c')
    expect(html).not.toContain('<option value="epic">')
  })

  it('says so when there is nothing, and when some games have left', () => {
    expect(draw({ games: [], recent: [] }, [])).toContain('Nothing here yet')
    expect(draw({ games: [{ gameId: 'x', unlocked: 1, total: 2 }], recent: [] }, [])).toContain('not in your library')
  })
})
