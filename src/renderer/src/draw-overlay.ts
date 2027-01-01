/**
 * Draws the overlay. Without React, as all it does is write a few figures once a second, and everything it takes is taken from
 * the game. All text goes in as text.
 */
import type { OverlayPicture, ReadingId } from '../../shared/performance'
import { formatNumber, t } from '../../shared/i18n'
import { frameGraph, readingName, readingPart, readingValue, shortName, shortValue, UNKNOWN } from './readings-view'
import { formatClock } from './view'

type Shown = Pick<OverlayPicture, 'size' | 'corner' | 'opacity' | 'readings' | 'title' | 'played' | 'values'>

function el(tag: string, className: string, ...children: (Node | string)[]): HTMLElement {
  const made = document.createElement(tag)
  if (className) made.className = className
  made.append(...children)
  return made
}

const GRAPH = { width: 268, height: 44, points: 120 }

function graph(picture: Shown): Element {
  const { path, guide } = frameGraph(picture.values.graph ?? [], GRAPH.width, GRAPH.height, GRAPH.points)
  const svg = (tag: string, attributes: Record<string, string | number>): SVGElement => {
    const made = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value))
    return made
  }
  const drawing = svg('svg', { class: 'ov-graph', viewBox: `0 0 ${GRAPH.width} ${GRAPH.height}`, 'aria-hidden': 'true' })
  drawing.append(
    svg('line', { class: 'ov-guide', x1: 0, x2: GRAPH.width, y1: guide.y, y2: guide.y }),
    svg('path', { class: 'ov-frames', d: path })
  )
  const box = el('div', 'ov-graph-box')
  box.append(el('small', '', t('reading.ms', { ms: formatNumber(guide.ms, 1) })), drawing)
  return box
}

const unknown = (value: string): string => (value === UNKNOWN ? ' ov-unknown' : '')

function card(picture: Shown): HTMLElement[] {
  const { values } = picture
  const has = (id: ReadingId): boolean => picture.readings.includes(id)
  const figure = (id: ReadingId): HTMLElement => {
    const value = readingValue(id, values)
    return el('div', `ov-figure${unknown(value)}`, el('small', '', readingName(id)), el('b', '', value))
  }
  const row = (id: ReadingId): HTMLElement => {
    const [value, part] = [readingValue(id, values), readingPart(id, values)]
    const bar = el('i', 'ov-bar')
    const fill = el('i', '')
    fill.style.width = `${part ?? 0}%`
    bar.append(fill)
    return el('div', `ov-row ov-${id}${unknown(value)}`, el('span', '', readingName(id)), ...(id === 'temperature' ? [] : [bar]), el('b', '', value))
  }
  const parts = [el('header', '', el('i', 'ov-gem'), el('span', 'ov-title', picture.title), el('span', 'ov-clock', formatClock(picture.played)))]
  const beside = (['low', 'frame'] as const).filter(has)
  if (has('fps')) {
    const value = readingValue('fps', values)
    parts.push(el('div', 'ov-main', el('div', `ov-fps${unknown(value)}`, el('b', '', value), el('small', '', readingName('fps'))), ...beside.map(figure)))
  } else if (beside.length) parts.push(el('div', 'ov-main', ...beside.map(figure)))
  if (has('graph')) parts.push(graph(picture) as HTMLElement)
  const rows = (['gpu', 'cpu', 'gameCpu', 'temperature', 'ram', 'vram'] as const).filter(has)
  if (rows.length) parts.push(el('div', 'ov-rows', ...rows.map(row)))
  return parts
}

const LINE: ReadingId[] = ['fps', 'low', 'frame', 'gpu', 'temperature', 'vram', 'cpu', 'gameCpu', 'ram']

function line(picture: Shown): HTMLElement[] {
  return LINE.filter((id) => picture.readings.includes(id)).map((id) => {
    const value = shortValue(id, picture.values)
    // Milliseconds and degrees say what they are by themselves, as long as they are there.
    const plain = (id === 'frame' || id === 'temperature') && value !== UNKNOWN
    return el('span', `ov-item${unknown(value)}`, ...(plain ? [] : [el('small', '', shortName(id))]), el('b', '', value))
  })
}

export function drawOverlay(root: HTMLElement, picture: Shown): void {
  const plate = el('div', `ov-plate ov-${picture.size}`, ...(picture.size === 'card' ? card(picture) : line(picture)))
  plate.style.setProperty('--ov-solid', `${Math.round(picture.opacity * 100)}%`)
  root.dataset['corner'] = picture.corner
  root.replaceChildren(plate)
}
