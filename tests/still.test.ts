import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { whenStill } from '../src/renderer/src/still'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('hands on only where a quick run of changes ends', () => {
  const sent: number[] = []
  const still = whenStill((n: number) => void sent.push(n))
  for (let n = 120; n <= 260; n += 4) {
    still.set(n)
    vi.advanceTimersByTime(30)
  }
  expect(sent).toEqual([])
  vi.advanceTimersByTime(200)
  expect(sent).toEqual([260])
})

it('hands on what is waiting when told to, and once only', () => {
  const sent: number[] = []
  const still = whenStill((n: number) => void sent.push(n))
  still.flush()
  still.set(5)
  still.flush()
  still.flush()
  vi.advanceTimersByTime(1000)
  expect(sent).toEqual([5])
})
