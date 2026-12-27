import { beforeEach, describe, expect, it } from 'vitest'
import { PadReader, type PadAction } from '../src/renderer/src/pad'

let reader: PadReader
beforeEach(() => { reader = new PadReader() })

/** Buttons that are down, and where the right stick is. */
const pad = (down: number[] = [], right = 0, left: [number, number] = [0, 0]) =>
  ({ axes: [...left, 0, right], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i) })) })
const read = (state: ReturnType<typeof pad> | null, now: number, covered = false): PadAction[] => reader.read(state, now, covered)
const names = (actions: PadAction[]): string[] => actions.map((a) => (a.do === 'move' ? a.dir : a.do))

describe('buttons', () => {
  it('each do one thing, once', () => {
    const all = { 0: 'select', 1: 'back', 2: 'play', 3: 'favorite', 4: 'previous', 5: 'next', 8: 'palette', 9: 'menu' }
    for (const [index, name] of Object.entries(all)) {
      expect(names(read(pad([Number(index)]), 0))).toEqual([name])
      expect(read(pad([Number(index)]), 5000)).toEqual([])
      expect(read(pad(), 5001)).toEqual([])
    }
  })

  it('move with the cross and the left stick, and repeat while held', () => {
    expect(names(read(pad([13]), 0))).toEqual(['down'])
    expect(read(pad([13]), 379)).toEqual([])
    expect(names(read(pad([13]), 380))).toEqual(['down'])
    expect(read(pad([13]), 480)).toEqual([])
    expect(names(read(pad([13]), 490))).toEqual(['down'])
    read(pad(), 500)
    expect(names(read(pad([], 0, [-0.9, 0]), 510))).toEqual(['left'])
    expect(read(pad([], 0, [0.5, 0.5]), 520)).toEqual([])
  })

  it('are let go when the gamepad is disconnected', () => {
    read(pad([13, 0]), 0)
    expect(read(null, 100)).toEqual([])
    expect(names(read(pad([13, 0]), 200))).toEqual(['down', 'select'])
  })

  it('held since before Obsidian came to the front do nothing until pressed again', () => {
    reader.ignoreHeld(pad([0, 13]), 0)
    expect(read(pad([0, 13]), 10)).toEqual([])
    expect(read(pad([0, 13]), 5000)).toEqual([])
    read(pad(), 5010)
    expect(names(read(pad([0]), 5020))).toEqual(['select'])
  })

  it('only move, choose, go back and scroll in a dialog or menu', () => {
    read(pad(), 0, true)
    expect(names(read(pad([0, 1, 2, 3, 4, 5, 8, 9, 12], 1), 10, true))).toEqual(['up', 'select', 'back', 'scroll'])
    // Closing the dialog doesn't make those still held do something after all.
    expect(names(read(pad([2, 3, 4, 5, 8, 9]), 20))).toEqual([])
  })
})

describe('the right stick', () => {
  const scrolled = (stick: number, from: number, to: number, every: number): number => {
    let sum = 0
    for (let now = from; now <= to; now += every) {
      for (const a of read(pad([], stick), now)) if (a.do === 'scroll') sum += a.by
    }
    return sum
  }

  it('has a dead zone', () => {
    expect(scrolled(0.2, 0, 1000, 10)).toBe(0)
    expect(scrolled(-0.19, 1000, 2000, 10)).toBe(0)
    expect(scrolled(0.25, 2000, 3000, 10)).toBeGreaterThan(0)
  })

  it('scrolls by time, whatever the display', () => {
    const slow = scrolled(1, 0, 1000, 20)
    reader = new PadReader()
    const fast = scrolled(1, 0, 1000, 5)
    expect(slow).toBeGreaterThan(1000)
    expect(Math.abs(slow - fast)).toBeLessThanOrEqual(1)
    reader = new PadReader()
    expect(Math.abs(scrolled(-1, 0, 1000, 5) + fast)).toBeLessThanOrEqual(1)
  })

  it('does not jump after a pause', () => {
    read(pad(), 0)
    const [first] = read(pad([], 1), 60_000)
    expect(first).toEqual({ do: 'scroll', by: 160 })
  })
})
