/** Where the window was, so that it opens there again. The page has no part in this. */
import type { BrowserWindow, Rectangle } from 'electron'

export interface WindowPlace extends Rectangle {
  maximized: boolean
}

/** The smallest window the page is drawn for, at the usual text size. */
export const MIN_WIDTH = 860
export const MIN_HEIGHT = 560
/** How much of the title area has to be within reach, to drag the window by. */
const GRIP_WIDTH = 100
const GRIP_HEIGHT = 40
const SAVE_AFTER = 500

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e6

/** What the data file says about the window, or undefined when it makes no sense. */
export function readPlace(loaded: unknown): WindowPlace | undefined {
  if (!loaded || typeof loaded !== 'object') return undefined
  const { x, y, width, height, maximized } = loaded as Record<string, unknown>
  if (![x, y, width, height].every(isNumber) || typeof maximized !== 'boolean') return undefined
  return { x, y, width, height, maximized } as WindowPlace
}

/** The place to open the window at, or null to leave that to Windows. `displays` are the parts without the taskbar. */
export function fitBounds(saved: unknown, displays: Rectangle[], least = { width: MIN_WIDTH, height: MIN_HEIGHT }): Rectangle | null {
  const place = readPlace(saved)
  if (!place || !displays.length || place.width < least.width || place.height < least.height) return null
  // A larger display scale leaves less room, so the window may be bigger than everything there is now.
  const span = (from: 'x' | 'y', size: 'width' | 'height'): number =>
    Math.max(...displays.map((d) => d[from] + d[size])) - Math.min(...displays.map((d) => d[from]))
  const width = Math.round(Math.max(least.width, Math.min(place.width, span('x', 'width'))))
  const height = Math.round(Math.max(least.height, Math.min(place.height, span('y', 'height'))))
  const x = Math.round(place.x)
  const y = Math.round(place.y)
  const reachable = displays.some((d) =>
    Math.min(x + width, d.x + d.width) - Math.max(x, d.x) >= GRIP_WIDTH &&
    Math.min(y + GRIP_HEIGHT, d.y + d.height) - Math.max(y, d.y) >= GRIP_HEIGHT)
  return reachable ? { x, y, width, height } : null
}

/** Runs once the user can see the window. While it is only in the taskbar, maximising or full screen would bring it up. */
export function onceVisible(win: BrowserWindow, run: () => void): void {
  let done = false
  const check = (): void => {
    if (done || win.isMinimized()) return
    done = true
    run()
  }
  win.on('show', check)
  win.on('restore', check) // A window that started minimised only says this.
}

/** Maximises the window when it was, and hands on each new place once the user has let go of it. */
export function keepPlace(win: BrowserWindow, saved: WindowPlace | undefined, save: (place: WindowPlace) => void): void {
  // Not before it shows, as maximising would bring a window up that has to stay in the tray.
  let toMaximize = saved?.maximized ?? false
  onceVisible(win, () => {
    if (toMaximize) win.maximize()
    toMaximize = false
  })
  let last = JSON.stringify(saved)
  const note = (): void => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    const { x, y, width, height } = win.getNormalBounds()
    const place = { x, y, width, height, maximized: toMaximize || win.isMaximized() }
    if (JSON.stringify(place) === last) return
    last = JSON.stringify(place)
    save(place)
  }
  let timer: NodeJS.Timeout | undefined
  const later = (): void => {
    clearTimeout(timer)
    timer = setTimeout(note, SAVE_AFTER)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', later)
  win.on('unmaximize', later)
  win.on('close', note)
  win.on('closed', () => clearTimeout(timer))
}
