import { dayKey, splitByDay } from '../../shared/days'
import type { Game, History } from '../../shared/types'
import { activity } from './activity'

export const ACTIVITY_RANGES = ['7d', '30d', '90d', '12m'] as const
export type ActivityRange = (typeof ACTIVITY_RANGES)[number]
const DAYS = { '7d': 7, '30d': 30, '90d': 90 } as const

export function localDay(time: number, offset = 0): number {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime()
}

/** For months the current (possibly partial) calendar month is the last one. */
export function activityStart(range: ActivityRange, now: number): number {
  if (range !== '12m') return localDay(now, 1 - DAYS[range])
  const date = new Date(now)
  return new Date(date.getFullYear(), date.getMonth() - 11, 1).getTime()
}

export function indexActivity(history: Pick<History, 'sessions' | 'days'>) {
  const perDay = new Map<string, number>()
  const gamesByDay = new Map<string, Map<string, number>>()
  const add = (day: string, gameId: string, minutes: number): void => {
    if (!(minutes > 0)) return
    perDay.set(day, (perDay.get(day) ?? 0) + minutes)
    let games = gamesByDay.get(day)
    if (!games) gamesByDay.set(day, games = new Map())
    games.set(gameId, (games.get(gameId) ?? 0) + minutes)
  }
  for (const day of history.days) add(day.day, day.gameId, day.minutes)
  for (const session of history.sessions) {
    for (const day of splitByDay(session)) add(day.day, session.gameId, day.minutes)
  }
  return { perDay, gamesByDay }
}

interface ActivityBar {
  /** First and last local midnight in this bin. */
  time: number
  through: number
  minutes: number
}

export function activityFor(
  { perDay, gamesByDay }: ReturnType<typeof indexActivity>,
  range: ActivityRange,
  now: number,
  since: number,
  games: ReadonlyMap<string, Game>
) {
  const from = activityStart(range, now)
  const end = localDay(now)
  const bars: ActivityBar[] = []
  const perGame = new Map<string, number>()
  let lastGroup = ''
  let days = 0
  for (let time = from; time <= end; time = localDay(time, 1), days++) {
    const day = dayKey(time)
    // Keep complete seven-day groups nearest today; the first 90-day bin has six days.
    const group = range === '12m' ? day.slice(0, 7) : range === '90d' ? String(Math.floor((days + 1) / 7)) : day
    const minutes = perDay.get(day) ?? 0
    if (group !== lastGroup) {
      bars.push({ time, through: time, minutes })
      lastGroup = group
    } else {
      const bar = bars.at(-1)!
      bar.through = time
      bar.minutes += minutes
    }
    for (const [gameId, played] of gamesByDay.get(day) ?? []) perGame.set(gameId, (perGame.get(gameId) ?? 0) + played)
  }
  const top = [...perGame].flatMap(([id, minutes]) => {
    const game = games.get(id)
    return game && !game.hidden ? [{ game, minutes }] : []
  }).sort((a, b) => b.minutes - a.minutes || a.game.title.localeCompare(b.game.title) || a.game.id.localeCompare(b.game.id)).slice(0, 5)
  const priorFrom = localDay(from, -days)
  // Absence before tracking started is unknown, not zero. Compare equally long calendar periods only.
  const previous = since <= priorFrom ? { days, minutes: activity(perDay, priorFrom, localDay(from, -1)).total } : null
  return { bars, summary: activity(perDay, from, end), games: perGame.size, top, previous }
}
