/** How what was measured is written, for the overlay and for Obsidian's own page. Pure functions only. */
import type { ReadingId, Readings, SessionPerformance } from '../../shared/performance'
import { formatNumber, formatPercent, t, type Key } from '../../shared/i18n'
import { formatSize } from './view'

/** In place of whatever isn't known. */
export const UNKNOWN = '–'

const NAMES = {
  fps: 'reading.fps', low: 'reading.low', frame: 'reading.frame', graph: 'reading.graph', gpu: 'reading.gpu', vram: 'reading.vram',
  temperature: 'reading.temperature', cpu: 'reading.cpu', gameCpu: 'reading.gameCpu', ram: 'reading.ram'
} as const satisfies Record<ReadingId, Key>

export const readingName = (id: ReadingId): string => t(NAMES[id])

/** Where there is little room: the two kinds of memory by their usual short names. */
export const shortName = (id: ReadingId): string => (id === 'vram' ? t('reading.vramShort') : id === 'ram' ? t('reading.ramShort') : readingName(id))

const fps = (n: number | undefined): string => (n === undefined ? UNKNOWN : formatNumber(n))
const percent = (n: number | undefined): string => (n === undefined ? UNKNOWN : formatPercent(n))
const ofAll = (used: number | undefined, all: number | undefined): number | undefined => (used === undefined || !all ? undefined : Math.min(100, (used / all) * 100))

export function readingValue(id: ReadingId, r: Readings): string {
  switch (id) {
    case 'fps': return fps(r.fps)
    case 'low': return fps(r.low)
    case 'frame': case 'graph': return r.frameMs === undefined ? UNKNOWN : t('reading.ms', { ms: formatNumber(r.frameMs, 1) })
    case 'gpu': return percent(r.gpu)
    case 'cpu': return percent(r.cpu)
    case 'gameCpu': return percent(r.gameCpu)
    case 'temperature': return r.gpuTemp === undefined ? UNKNOWN : t('reading.degrees', { degrees: r.gpuTemp })
    case 'ram': return r.ram === undefined ? UNKNOWN : formatSize(r.ram)
    case 'vram':
      if (r.vramUsed === undefined) return UNKNOWN
      return r.vramTotal ? t('reading.of', { used: formatSize(r.vramUsed), total: formatSize(r.vramTotal) }) : formatSize(r.vramUsed)
  }
}

/** The same without what it is a part of. */
export const shortValue = (id: ReadingId, r: Readings): string => readingValue(id, id === 'vram' ? { ...r, vramTotal: undefined } : r)

/** How full the bar beside it is, for those that are a part of something. */
export function readingPart(id: ReadingId, r: Readings): number | undefined {
  if (id === 'gpu' || id === 'cpu' || id === 'gameCpu') return r[id]
  if (id === 'vram') return ofAll(r.vramUsed, r.vramTotal)
  return id === 'ram' ? ofAll(r.ram, r.ramTotal) : undefined
}

const SCALES = [25, 50, 100, 250, 500, 1000]

export interface Graph {
  /** An SVG path. */
  path: string
  /** Where the line for 60 or for 30 frames a second is, and how long a frame then takes. */
  guide: { y: number; ms: number }
}

/** Frame times as a line: the longer a frame took, the higher. The newest is at the right, where the line begins. */
export function frameGraph(points: number[], width: number, height: number, most: number): Graph {
  const top = SCALES.find((scale) => scale >= Math.max(0, ...points)) ?? SCALES.at(-1)!
  const y = (ms: number): number => Math.round((height - 1 - (Math.min(ms, top) / top) * (height - 2)) * 10) / 10
  const shown = points.slice(-most)
  const x = (i: number): number => Math.round((width - ((shown.length - 1 - i) / (most - 1)) * width) * 10) / 10
  const ms = top > 50 ? 1000 / 30 : 1000 / 60
  return { path: shown.map((point, i) => `${i ? 'L' : 'M'}${x(i)} ${y(point)}`).join(''), guide: { y: y(ms), ms } }
}

/** What was measured in a session, in a few words. Says for how long when that was clearly less than all of it. */
export function sessionFacts({ seconds, fps: average, low, memory }: SessionPerformance, lasted: number): string[] {
  const facts = [
    average !== undefined && t('session.fps', { fps: formatNumber(average) }),
    low !== undefined && t('session.low', { fps: formatNumber(low) }),
    memory !== undefined && t('session.memory', { size: formatSize(memory) })
  ].filter((fact) => fact !== false)
  const minutes = Math.max(1, Math.round(seconds / 60))
  return facts.length && seconds < lasted * 0.8 ? [...facts, t('session.measured', { count: minutes })] : facts
}
