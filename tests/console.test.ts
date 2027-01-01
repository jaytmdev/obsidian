import { describe, expect, it } from 'vitest'
import {
  atEnd, clear, clock, copyText, DRAWN_STEP, EMPTY_LOG, filterEntries, KEPT, LEVEL_CHOICES, newest, receive, setPaused,
  type ConsoleLog
} from '../src/renderer/src/console-view'
import { MAX_ENTRIES } from '../src/main/log'
import type { LogEntry, LogLevel } from '../src/shared/types'

const entry = (id: number, text = `line ${id}`, level: LogLevel = 'info'): LogEntry => ({ id, time: id * 1000, level, text })
const range = (from: number, to: number): LogEntry[] => Array.from({ length: to - from + 1 }, (_, i) => entry(from + i))
const ids = (entries: LogEntry[]): number[] => entries.map((e) => e.id)

describe('the lines the console has', () => {
  it('takes in what is new, and nothing twice', () => {
    let log = receive(EMPTY_LOG, range(1, 3))
    expect(ids(log.shown)).toEqual([1, 2, 3])
    // What the main process keeps and what it sends overlap when the console has just opened.
    log = receive(log, range(2, 5))
    expect(ids(log.shown)).toEqual([1, 2, 3, 4, 5])
    expect(log.lastId).toBe(5)
    expect(receive(log, range(1, 5))).toBe(log) // Nothing new, so nothing to draw.
    expect(receive(log, [])).toBe(log)
  })

  it('keeps as many as the main process does, and drops the oldest', () => {
    expect(KEPT).toBe(MAX_ENTRIES)
    const log = receive(receive(EMPTY_LOG, range(1, 4), 5), range(5, 8), 5)
    expect(ids(log.shown)).toEqual([4, 5, 6, 7, 8])
    expect(receive(EMPTY_LOG, range(1, KEPT + 7)).shown).toHaveLength(KEPT)
  })

  it('holds lines back while paused, and shows them when it goes on', () => {
    let log = setPaused(receive(EMPTY_LOG, range(1, 2)), true)
    expect(setPaused(log, true)).toBe(log)
    log = receive(receive(log, range(3, 4)), range(4, 6))
    expect(ids(log.shown)).toEqual([1, 2])
    expect(ids(log.held)).toEqual([3, 4, 5, 6])
    log = setPaused(log, false)
    expect(log).toEqual({ shown: range(1, 6), held: [], paused: false, lastId: 6 })
    // Paused for a long time, only the newest are worth keeping.
    const long = setPaused(receive(setPaused(receive(EMPTY_LOG, range(1, 3), 4), true), range(4, 9), 4), false, 4)
    expect(ids(long.shown)).toEqual([6, 7, 8, 9])
  })

  it('clears the view without letting old lines back in', () => {
    const paused: ConsoleLog = receive(setPaused(receive(EMPTY_LOG, range(1, 3)), true), range(4, 5))
    const cleared = clear(paused)
    expect(cleared).toEqual({ shown: [], held: [], paused: true, lastId: 5 })
    expect(receive(cleared, range(1, 5))).toBe(cleared)
    expect(ids(receive(setPaused(cleared, false), range(4, 7)).shown)).toEqual([6, 7])
    expect(EMPTY_LOG).toEqual({ shown: [], held: [], paused: false, lastId: 0 }) // Never changed in place.
  })
})

describe('the filter', () => {
  const entries = [
    entry(1, 'Looking for games on this PC.'),
    entry(2, 'legendary list ended with code 1: offline', 'warn'),
    entry(3, 'The update job for Half-Life 2 failed: The drive is full.', 'error'),
    entry(4, 'Half-Life 2 is running.'),
    entry(5, 'Update failed: Error: net::ERR_FAILED\n    at check (updater.js:1:1)', 'error')
  ]

  it('shows every line when nothing is asked for', () => {
    expect(filterEntries(entries, { level: 'all', text: '' })).toBe(entries)
    expect(filterEntries(entries, { level: 'all', text: '  \t ' })).toBe(entries)
  })

  it('shows one kind of line for each choice', () => {
    expect(LEVEL_CHOICES).toEqual(['all', 'warn', 'error'])
    expect(ids(filterEntries(entries, { level: 'warn', text: '' }))).toEqual([2])
    expect(ids(filterEntries(entries, { level: 'error', text: '' }))).toEqual([3, 5])
  })

  it('wants every word, in any order and either case, anywhere in the line', () => {
    const find = (text: string, level: 'all' | 'warn' | 'error' = 'all'): number[] => ids(filterEntries(entries, { level, text }))
    expect(find('half-life')).toEqual([3, 4])
    expect(find('FAILED update')).toEqual([3, 5])
    expect(find('  failed   drive ')).toEqual([3])
    expect(find('updater.js')).toEqual([5]) // Past the first line too.
    expect(find('half-life', 'error')).toEqual([3])
    expect(find('nothing like it')).toEqual([])
    expect(find('.*')).toEqual([]) // Text, not a pattern.
  })
})

describe('what is drawn', () => {
  it('is the newest lines, with a count of the older ones', () => {
    const all = range(1, 12)
    expect(newest(all, 20)).toEqual({ drawn: all, older: 0 })
    expect(newest(all, 12).drawn).toBe(all)
    const { drawn, older } = newest(all, 5)
    expect(ids(drawn)).toEqual([8, 9, 10, 11, 12])
    expect(older).toBe(7)
    expect(newest([], DRAWN_STEP)).toEqual({ drawn: [], older: 0 })
    expect(DRAWN_STEP).toBeLessThan(KEPT)
  })

  it('follows the end only from the end', () => {
    const area = (scrollTop: number) => ({ scrollTop, clientHeight: 500, scrollHeight: 2000 })
    expect(atEnd(area(1500))).toBe(true)
    expect(atEnd(area(1499.4))).toBe(true) // A zoomed page.
    expect(atEnd(area(1476))).toBe(true)
    expect(atEnd(area(1475))).toBe(false)
    expect(atEnd(area(0))).toBe(false)
    expect(atEnd({ scrollTop: 0, clientHeight: 500, scrollHeight: 300 })).toBe(true) // Too short to scroll.
    expect(atEnd(area(1490), 0)).toBe(false)
  })

  it('writes the time of day as wide every time', () => {
    expect(clock(new Date(2026, 0, 31, 9, 5, 7).getTime())).toBe('09:05:07')
    expect(clock(new Date(2026, 11, 1, 23, 59, 0).getTime())).toBe('23:59:00')
  })

  it('copies lines the way the log file has them', () => {
    const at = Date.UTC(2026, 0, 31, 18, 4, 5, 123)
    expect(copyText([
      { id: 1, time: at, level: 'info', text: 'started' },
      { id: 2, time: at + 1000, level: 'warn', text: 'careful' },
      { id: 3, time: at + 2000, level: 'error', text: 'Error: no\r\n    at x\n    at y' }
    ])).toBe([
      '2026-01-31T18:04:05.123Z INFO started',
      '2026-01-31T18:04:06.123Z WARN careful',
      '2026-01-31T18:04:07.123Z ERROR Error: no',
      '      at x',
      '      at y'
    ].join('\n'))
    expect(copyText([])).toBe('')
  })
})
