import { expect, it } from 'vitest'
import { chance, firstSlide, isNear, MAX_SLIDES, pickSlides, stepTo, swipe, type Facts } from '../src/renderer/src/carousel-picks'
import type { Game } from '../src/shared/types'

const DAY = 86_400_000
const now = Date.UTC(2027, 0, 1, 12)
const game = (id: string, extra: Partial<Game> = {}): Game => ({
  id, store: 'steam', appId: id, title: id, installed: true, favorite: false, hidden: false, collections: [], args: '', options: {}, custom: [],
  firstSeen: now - 400 * DAY, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, hero: `${id}-hero`, cover: `${id}-cover`, ...extra
})
const facts = (extra: Partial<Facts> = {}): Facts => ({ running: {}, achievements: new Map(), now, seed: 'Fri Jan 01 2027', ...extra })
const ago = (days: number): number => now - days * DAY

const library = [
  game('now', { lastPlayed: ago(0), playtimeMin: 100 }),
  game('old friend', { lastPlayed: ago(90), playtimeMin: 4000 }),
  game('untouched'),
  game('loved', { favorite: true, lastPlayed: ago(40), playtimeMin: 50 }),
  game('fresh', { firstSeen: ago(3), lastPlayed: ago(2), playtimeMin: 10 }),
  game('nearly', { lastPlayed: ago(5), playtimeMin: 40 }),
  game('newer version', { updateAvailable: true, lastPlayed: ago(4), playtimeMin: 30 }),
  game('most', { lastPlayed: ago(1), playtimeMin: 9000 })
]

it('begins with the game that was played last, and then has one of each reason', () => {
  const slides = pickSlides(library, facts({ achievements: new Map([['nearly', { unlocked: 9, total: 10 }]]) }))
  expect(slides[0]).toEqual({ id: 'now', reason: 'continue' })
  expect(slides).toHaveLength(MAX_SLIDES)
  expect(new Set(slides.map((s) => s.id)).size).toBe(slides.length)
  expect(new Set(slides.map((s) => s.reason)).size).toBe(slides.length)
})

it('gives each game a reason that is true', () => {
  const all = new Map(Array.from({ length: 12 }, (_, i) => pickSlides(library, facts({ seed: `day ${i}`, achievements: new Map([['nearly', { unlocked: 9, total: 10 }]]) }))).flat().map((s) => [`${s.id}: ${s.reason}`, s]))
  const may = [
    'now: continue', 'now: top', 'old friend: back', 'old friend: top', 'untouched: unplayed', 'loved: favorite', 'fresh: added', 'nearly: almost',
    'newer version: update', 'most: top'
  ]
  for (const said of all.keys()) expect(may).toContain(said)
  // Over some days every one of them has its turn.
  expect(all.size).toBeGreaterThan(7)
})

it('puts a game that is open first, whatever it is, and only then', () => {
  expect(firstSlide(library, { loved: 'running' })).toEqual({ id: 'loved', reason: 'playing' })
  const slides = pickSlides(library, facts({ running: { loved: 'running' } }), pickSlides(library, facts()))
  expect(slides[0]).toEqual({ id: 'loved', reason: 'playing' })
  expect(slides.filter((s) => s.id === 'loved')).toHaveLength(1)
  expect(pickSlides(library, facts(), slides)[0]).toEqual({ id: 'now', reason: 'continue' })
})

it('never shows a hidden game or one whose program is gone', () => {
  const games = library.map((g) => ({ ...g, ...(g.id === 'now' || g.id === 'most' ? { hidden: true } : g.id === 'untouched' ? { missing: true as const } : {}) }))
  for (let i = 0; i < 10; i++) {
    const ids = pickSlides(games, facts({ seed: String(i) })).map((s) => s.id)
    for (const id of ['now', 'most', 'untouched']) expect(ids).not.toContain(id)
  }
})

it('stays as it was for the day, and keeps what is shown when something else changes', () => {
  const many = Array.from({ length: 300 }, (_, i) => game(`g${i}`, { lastPlayed: i % 3 ? ago(i) : 0, playtimeMin: i % 3 ? 5000 - i : 0, favorite: i % 7 === 0 }))
  const first = pickSlides(many, facts())
  expect(pickSlides(many, facts())).toEqual(first)
  expect(pickSlides(many, facts({ seed: 'another day' }))).not.toEqual(first)
  const added = [...many, game('extra', { favorite: true })]
  expect(pickSlides(added, facts(), first)).toEqual(first)
  // One goes, and the others stay in their order.
  const gone = first[3]!.id
  const after = pickSlides(many.filter((g) => g.id !== gone), facts(), first)
  expect(after.map((s) => s.id).slice(0, 6)).toEqual(first.map((s) => s.id).filter((id) => id !== gone))
  expect(after).toHaveLength(MAX_SLIDES)
})

it('lets a reason go once it no longer holds', () => {
  const before = pickSlides(library, facts())
  expect(before.some((s) => s.id === 'untouched' && s.reason === 'unplayed')).toBe(true)
  const played = library.map((g) => (g.id === 'untouched' ? { ...g, lastPlayed: now + 1, playtimeMin: 5 } : g))
  const after = pickSlides(played, facts(), before)
  expect(after[0]).toEqual({ id: 'untouched', reason: 'continue' })
  expect(after.some((s) => s.reason === 'unplayed')).toBe(false)
})

it('takes games with a banner, and others only when there are too few', () => {
  const bare = game('bare', { hero: undefined })
  expect(pickSlides([...library, bare], facts()).map((s) => s.id)).not.toContain('bare')
  expect(pickSlides([bare], facts())).toEqual([{ id: 'bare', reason: 'unplayed' }])
  // Neither a banner nor a cover is nothing to show, except for the game that comes first.
  expect(pickSlides([game('x', { hero: undefined, cover: undefined })], facts())).toEqual([])
  expect(pickSlides([game('x', { hero: undefined, cover: undefined, lastPlayed: 5 })], facts())).toEqual([{ id: 'x', reason: 'continue' }])
  expect(pickSlides([], facts())).toEqual([])
})

it('calls no game recently added on the day all of them were', () => {
  const games = [1, 2, 3].map((i) => game(`n${i}`, { firstSeen: now - i * 1000, lastPlayed: ago(1), playtimeMin: 5 }))
  expect(pickSlides(games, facts()).some((s) => s.reason === 'added')).toBe(false)
})

it('goes round at both ends and only needs the pictures next to the one that shows', () => {
  expect([stepTo(6, 1, 7), stepTo(0, -1, 7), stepTo(2, 1, 7), stepTo(0, 1, 0)]).toEqual([0, 6, 3, 0])
  expect([0, 1, 2, 3, 4].map((i) => isNear(i, 0, 5))).toEqual([true, true, false, false, true])
})

it('takes only a clear drag to the side for one', () => {
  expect([swipe(-80, 5), swipe(80, 5), swipe(-30, 0), swipe(-80, 70)]).toEqual([1, -1, 0, 0])
  const all = Array.from({ length: 500 }, (_, i) => chance(`x${i}`))
  expect(Math.min(...all)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...all)).toBeLessThan(1)
})

it('does not rescore the whole library when every visible recommendation still qualifies', () => {
  let achievementReads = 0
  const achievements = new Map([['nearly', { unlocked: 9, total: 10 }]])
  const get = achievements.get.bind(achievements)
  achievements.get = (id) => { achievementReads++; return get(id) }
  const settings = facts({ achievements })
  const spaces = pickSlides(library, settings)
  expect(spaces).toHaveLength(MAX_SLIDES)
  const others = Array.from({ length: 20_000 }, (_, i) => game(`other ${i}`))
  achievementReads = 0
  expect(pickSlides([...library, ...others], settings, spaces)).toEqual(spaces)
  expect(achievementReads).toBe(1) // Only the existing "almost unlocked" recommendation.
})
