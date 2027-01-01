import { dayKey } from '../../shared/days'

/** Both ends are inclusive. Step through calendar dates to handle daylight saving changes. */
export function activity(days: Map<string, number>, from: number, through: number) {
  const date = new Date(from)
  date.setHours(0, 0, 0, 0)
  let active = 0
  let total = 0
  let run = 0
  let longest = 0
  while (date.getTime() <= through) {
    const minutes = days.get(dayKey(date.getTime())) ?? 0
    if (minutes > 0) {
      total += minutes
      active++
      longest = Math.max(longest, ++run)
    } else run = 0
    date.setDate(date.getDate() + 1)
  }
  return { active, longest, total, average: active ? Math.round(total / active) : 0 }
}
