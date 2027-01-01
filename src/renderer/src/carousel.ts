/** Which games stand at the top of the library, and why each of them does. Pure functions only. */
import type { AppState, Game } from '../../shared/types'
import type { AchievementCounts } from './seen-counts'

export type Reason = 'playing' | 'continue' | 'update' | 'back' | 'almost' | 'favorite' | 'unplayed' | 'added' | 'top'
export interface Slide { id: string; reason: Reason }

/** More than this nobody looks through. */
export const MAX_SLIDES = 7
/** With fewer than this, games without a banner of their own are taken too. */
const ENOUGH = 3
/** So that it isn't the same few games every day: one of so many that fit a reason best. */
const CHOICE = 12
const TOP = 6
const DAY = 86_400_000

export interface Facts {
  running: AppState['running']
  /** Games whose achievements happen to be known. */
  achievements: AchievementCounts
  now: number
  /** The same for as long as Obsidian is open, and another one the next day. */
  seed: string
}

/** A number from 0 to 1 that is always the same for the same words. */
export function chance(words: string): number {
  let hash = 2166136261
  for (const ch of words) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619)
  hash = Math.imul(hash ^ (hash >>> 15), 2246822519)
  return ((hash ^ (hash >>> 13)) >>> 0) / 2 ** 32
}

const allowed = (g: Game): boolean => !g.hidden && !g.missing
const ready = (g: Game): boolean => g.installed && !g.setupPending

/** The game everything begins with: the one that is open, or else the one played last. */
export function firstSlide(games: Game[], running: Facts['running']): Slide | null {
  const latest = (list: Game[]): Game | undefined => list.reduce<Game | undefined>((best, g) => (!best || g.lastPlayed > best.lastPlayed ? g : best), undefined)
  const open = latest(games.filter((g) => running[g.id] && !g.hidden))
  if (open) return { id: open.id, reason: 'playing' }
  const last = latest(games.filter((g) => allowed(g) && ready(g) && g.lastPlayed > 0))
  return last ? { id: last.id, reason: 'continue' } : null
}

/** For each reason whether it holds for a game, and how well: the higher, the better. Null when it doesn't. */
function judges(games: Game[], { achievements, now }: Facts): Record<Exclude<Reason, 'playing' | 'continue'>, (g: Game) => number | null> {
  const away = (g: Game): number => (now - g.lastPlayed) / DAY
  // On the first day every game is new. Later only those that came after the rest are.
  const since = Math.min(...games.map((g) => g.firstSeen).filter((at) => at > 0))
  const most = games.filter((g) => allowed(g) && g.playtimeMin >= 60).sort((a, b) => b.playtimeMin - a.playtimeMin)[TOP - 1]?.playtimeMin ?? 60
  return {
    update: (g) => (g.installed && g.updateAvailable ? g.lastPlayed : null),
    back: (g) => (ready(g) && g.playtimeMin >= 300 && g.lastPlayed > 0 && away(g) >= 21 ? g.playtimeMin : null),
    almost: (g) => {
      const found = achievements.get(g.id)
      const part = found ? found.unlocked / found.total : 0
      return part >= 0.75 && part < 1 ? part : null
    },
    favorite: (g) => (g.favorite && (!g.lastPlayed || away(g) >= 14) ? away(g) : null),
    unplayed: (g) => (!g.lastPlayed && g.playtimeMin < 1 ? (g.installed ? 1 : 0) : null),
    added: (g) => (g.firstSeen > since + DAY && now - g.firstSeen < 30 * DAY ? g.firstSeen : null),
    top: (g) => (g.playtimeMin >= 60 && g.playtimeMin >= most ? g.playtimeMin : null)
  }
}

const REASONS = ['back', 'unplayed', 'favorite', 'added', 'almost', 'top', 'update'] as const

/**
 * A mix of reasons, each game once. `before` is what was shown until now: a game stays as long as its reason
 * does, so that nothing changes under the user's eyes only because something else did.
 */
export function pickSlides(games: Game[], facts: Facts, before: Slide[] = []): Slide[] {
  const first = firstSlide(games, facts.running)
  const byId = new Map(games.filter(allowed).map((g) => [g.id, g]))
  const judge = judges(games, facts)
  const slides: Slide[] = first ? [first] : []
  const has = (id: string): boolean => slides.some((s) => s.id === id)
  for (const { id, reason } of before) {
    const g = byId.get(id)
    if (g && !has(id) && reason !== 'playing' && reason !== 'continue' && judge[reason](g) !== null) slides.push({ id, reason })
  }
  // Another order each day, so that with many games it isn't always the same reasons that find a place.
  const order = [...REASONS].sort((a, b) => chance(`${facts.seed} ${a}`) - chance(`${facts.seed} ${b}`))
  const fill = (fits: (g: Game) => boolean, upTo: number): void => {
    const pools = order.map((reason) => ({
      reason,
      list: [...byId.values()].filter((g) => fits(g) && judge[reason](g) !== null)
        .sort((a, b) => judge[reason](b)! - judge[reason](a)!).slice(0, CHOICE)
        .sort((a, b) => chance(facts.seed + a.id) - chance(facts.seed + b.id))
    }))
    // One for each reason, then one more for each. Those already shown for a reason count.
    for (let round = 1; round <= upTo; round++) {
      for (const { reason, list } of pools) {
        if (slides.length >= upTo) return
        if (slides.filter((s) => s.reason === reason).length >= round) continue
        const g = list.find((one) => !has(one.id))
        if (g) slides.push({ id: g.id, reason })
      }
    }
  }
  fill((g) => !!g.hero, MAX_SLIDES)
  if (slides.length < ENOUGH) fill((g) => !!g.cover, ENOUGH)
  return slides.slice(0, MAX_SLIDES)
}

/** The slide so many further on, where the last one leads back to the first. */
export const stepTo = (at: number, by: number, count: number): number => (count ? (((at + by) % count) + count) % count : 0)

/** Only the one that shows and those beside it have their pictures loaded. */
export const isNear = (i: number, at: number, count: number): boolean => i === at || i === stepTo(at, 1, count) || i === stepTo(at, -1, count)

/** What a drag asks for: 1 for the next one, -1 for the one before, 0 when it was too short or went up or down. */
export const swipe = (dx: number, dy: number): -1 | 0 | 1 => (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5 ? 0 : dx < 0 ? 1 : -1)
