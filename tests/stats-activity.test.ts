import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Game, History, PlaySession } from '../src/shared/types'
import { dayKey } from '../src/shared/days'
import { PlayActivity, SessionJournal } from '../src/renderer/src/StatsPage'
import { activityFor, activityStart, indexActivity, localDay } from '../src/renderer/src/stats-activity'
import { sessionList, sessionStores } from '../src/renderer/src/session-list'

const at = (y: number, m: number, d: number, hour = 0) => new Date(y, m - 1, d, hour).getTime()
const game = (id: string, extra: Partial<Game> = {}): Game =>
  ({ id, title: id, store: 'steam', playtimeMin: 9000, ...extra } as Game)
const historyOf = (data: Partial<History> = {}): History => ({ since: at(2025, 1, 1), sessions: [], days: [], ...data })
const session = (gameId: string, start: number, minutes: number, end = start + minutes * 60_000): PlaySession =>
  ({ gameId, start, end, minutes })
const library = (games: Game[]) => new Map(games.map((g) => [g.id, g]))

describe('calendar activity', () => {
  it('uses local period boundaries and seven-day bins even across clock changes', () => {
    const now = at(2026, 3, 11, 14)
    expect(activityStart('7d', now)).toBe(at(2026, 3, 5))
    expect(activityStart('30d', now)).toBe(at(2026, 2, 10))
    expect(activityStart('90d', now)).toBe(at(2025, 12, 12))
    expect(activityStart('12m', now)).toBe(at(2025, 4, 1))
    const data = activityFor(indexActivity(historyOf()), '90d', now, at(2025, 1, 1), new Map())
    expect(data.bars).toHaveLength(13)
    expect(data.bars[0]).toEqual({ time: at(2025, 12, 12), through: at(2025, 12, 17), minutes: 0 })
    expect(data.bars.at(-1)).toEqual({ time: at(2026, 3, 5), through: at(2026, 3, 11), minutes: 0 })
    expect(data.previous).toEqual({ days: 90, minutes: 0 })
  })

  it('tracks real minutes by day, clips midnight crossings, and never uses store lifetime totals in the ranking', () => {
    const now = at(2026, 3, 11, 14)
    const history = historyOf({
      sessions: [
        session('Long ago', at(2026, 2, 1, 18), 240),
        session('Harbor', at(2026, 3, 4, 23), 60, at(2026, 3, 5, 1)), // Thirty minutes in each day, including sleep.
        session('Tundra', at(2026, 3, 8, 1), 45),
        session('Hidden', at(2026, 3, 8, 2), 90)
      ],
      days: [
        { gameId: 'Harbor', day: '2026-03-06', minutes: 20 },
        { gameId: 'Removed', day: '2026-03-07', minutes: 15 }
      ]
    })
    const data = activityFor(indexActivity(history), '7d', now, history.since, library([
      game('Harbor', { playtimeMin: 1 }), game('Tundra'), game('Long ago'), game('Hidden', { hidden: true })
    ]))
    expect(data.bars.map((b) => b.minutes)).toEqual([30, 20, 15, 135, 0, 0, 0])
    expect(data.summary).toEqual({ active: 4, longest: 4, total: 200, average: 50 })
    expect(data.games).toBe(4)
    expect(data.top.map((r) => [r.game.id, r.minutes])).toEqual([['Harbor', 50], ['Tundra', 45]])
    expect(data.previous).toEqual({ days: 7, minutes: 30 })
  })

  it('uses only complete recorded comparison periods, with equal local calendar-day counts', () => {
    const now = at(2026, 11, 3, 17)
    const newest = historyOf({ since: at(2026, 10, 21, 1), days: [{ gameId: 'a', day: '2026-11-02', minutes: 45 }] })
    const index = indexActivity(newest)
    expect(activityFor(index, '7d', now, newest.since, new Map()).previous).toBeNull()
    const older = indexActivity(historyOf({ days: [
      { gameId: 'a', day: '2026-10-20', minutes: 99 }, // Before the comparison
      { gameId: 'a', day: '2026-10-21', minutes: 15 },
      { gameId: 'a', day: '2026-10-27', minutes: 20 },
      { gameId: 'a', day: '2026-10-28', minutes: 25 },
      { gameId: 'a', day: '2026-11-04', minutes: 95 } // Future on the PC's calendar
    ] }))
    const data = activityFor(older, '7d', now, at(2026, 10, 21), new Map())
    expect(data.previous).toEqual({ days: 7, minutes: 35 })
    expect(data.summary.total).toBe(25)
    expect(data.bars.map((b) => dayKey(b.time))).toEqual([
      '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'
    ])
  })

  it('compacts monthly bars and excludes future days in the same month', () => {
    const now = at(2026, 2, 3)
    const history = historyOf({ days: [
      { gameId: 'a', day: '2025-02-28', minutes: 90 },
      { gameId: 'a', day: '2025-03-01', minutes: 30 },
      { gameId: 'a', day: '2026-02-03', minutes: 20 },
      { gameId: 'a', day: '2026-02-04', minutes: 120 }
    ] })
    const data = activityFor(indexActivity(history), '12m', now, history.since, new Map())
    expect(data.bars).toHaveLength(12)
    expect(data.bars[0]).toEqual({ time: at(2025, 3, 1), through: at(2025, 3, 31), minutes: 30 })
    expect(data.bars.at(-1)).toEqual({ time: at(2026, 2, 1), through: now, minutes: 20 })
    expect(data.summary.total).toBe(50)
  })

  it('keeps the activity controls available when the selected period is empty', () => {
    const html = renderToStaticMarkup(createElement(PlayActivity, {
      index: indexActivity(historyOf()), games: new Map(), today: at(2026, 3, 11), since: at(2026, 1, 1), range: '7d',
      gameLabel: (g) => g.title, onRange: () => {}
    }))
    expect(html).toContain('aria-label="Activity range"')
    expect(html).toContain('aria-pressed="true">Last 7 days')
    expect(html).toContain('Last 90 days')
    expect(html).toContain('No recorded playtime in this period.')
  })
})

describe('the session journal', () => {
  const games = library([
    game('Blue Harbor'), game('Tundra', { store: 'gog' }), game('Hidden', { store: 'epic', hidden: true })
  ])
  const now = at(2026, 3, 11)
  const history = historyOf({
    sessions: [
      session('Blue Harbor', at(2026, 3, 4, 23), 80),
      session('Blue Harbor', at(2026, 3, 5), 60),
      session('Tundra', at(2026, 3, 6), 10),
      session('Hidden', at(2026, 3, 9), 90),
      session('Removed', at(2026, 3, 10), 130),
      session('Blue Harbor', at(2026, 3, 11), 20),
      session('Blue Harbor', at(2026, 3, 12), 100)
    ]
  })
  const draw = (view: Parameters<typeof SessionJournal>[0]['view']) => renderToStaticMarkup(createElement(SessionJournal, {
    history, games, today: now, name: (g) => g?.title ?? 'Removed', onChange: () => {}, view
  }))

  it('combines start date, store, title and sort without disclosing hidden games or inventing removed stores', () => {
    const result = sessionList(history, games, 'bh', true, {
      store: 'steam', from: activityStart('7d', now), before: localDay(now, 1)
    })
    expect(result.minutes).toBe(80)
    expect(result.list.map((s) => s.start)).toEqual([at(2026, 3, 5), now])
    expect(sessionStores(history, games).sort()).toEqual(['gog', 'steam'])
    expect(sessionList(history, games, '', false, { store: 'gog' }).list.map((s) => s.gameId)).toEqual(['Tundra'])
    expect(sessionList(history, games, '', false, { store: 'epic' }).list).toEqual([])
    expect(sessionList(history, games, '', false).list.some((s) => s.gameId === 'Removed')).toBe(true)
  })

  it('draws accessible table headers, correct stats and a resettable no-results state', () => {
    const html = draw({ query: '', date: '7d', store: 'gog', longest: false, offset: 0 })
    expect(html).toContain('<th scope="col">Session started</th>')
    expect(html).toContain('Sessions: 1 · 10 min')
    expect(html).toContain('Tundra')
    expect(html).not.toContain('Blue Harbor')
    const empty = draw({ query: 'wrong title', date: '7d', store: 'gog', longest: false, offset: 0 })
    expect(empty).toContain('No sessions match these filters.')
    expect(empty).toContain('Clear filters')
    expect(empty).not.toContain('<table')
  })
})
