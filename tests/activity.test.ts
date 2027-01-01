import { expect, it } from 'vitest'
import { dayKey } from '../src/shared/days'
import { activity } from '../src/renderer/src/activity'

const at = (day: number) => new Date(2024, 1, day, 14).getTime()
const days = new Map([27, 28, 29, 30, 32, 33].map(day => [dayKey(at(day)), day]))

it('limits streaks to visible days, including leap day across a month boundary', () => {
  expect(activity(days, at(28), at(32))).toEqual({ active: 4, longest: 3, total: 119, average: 30 })
})

it('includes both ends and handles periods with no activity', () => {
  expect(activity(days, at(29), at(29)).average).toBe(29)
  expect(activity(days, at(1), at(10))).toEqual({ active: 0, longest: 0, total: 0, average: 0 })
})

it('counts calendar days across a clock change and resets on zero minutes', () => {
  const dates = [8, 9, 10, 11, 12].map(d => new Date(2024, 2, d).getTime())
  const played = new Map(dates.map((time, i) => [dayKey(time), i === 1 ? 0 : 20]))
  expect(activity(played, dates[0]!, dates[4]!)).toEqual({ active: 4, longest: 3, total: 80, average: 20 })
})
