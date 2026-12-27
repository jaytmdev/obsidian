/** The size of what the window shows: the text size the user chose, larger still in full screen. */
import { screen, type BrowserWindow } from 'electron'
import { MIN_HEIGHT, MIN_WIDTH } from './window-place'

/** A big screen is mostly looked at from further away. */
const FULL_SCREEN_ZOOM = 1.25

/** Larger text needs a larger window, but never one the display has no room for. */
export function smallestSize(uiScale: number, room: { width: number; height: number }): { width: number; height: number } {
  return {
    width: Math.min(Math.round(MIN_WIDTH * uiScale), room.width),
    height: Math.min(Math.round(MIN_HEIGHT * uiScale), room.height)
  }
}

/** Call once the page has loaded, when the text size changes, and on entering or leaving full screen. */
export function applyView(win: BrowserWindow, uiScale: number): void {
  if (win.isDestroyed()) return
  const full = win.isFullScreen()
  win.webContents.setZoomFactor(uiScale * (full ? FULL_SCREEN_ZOOM : 1))
  if (full) return // Its size comes back when it leaves full screen, and this is called again then.
  const now = win.getBounds()
  const room = screen.getDisplayMatching(now).workArea
  const least = smallestSize(uiScale, room)
  win.setMinimumSize(least.width, least.height)
  // Windows only holds the window to that the next time it is resized.
  if (win.isMaximized() || win.isMinimized() || (now.width >= least.width && now.height >= least.height)) return
  const width = Math.max(now.width, least.width)
  const height = Math.max(now.height, least.height)
  const fit = (at: number, size: number, start: number, length: number): number =>
    Math.max(start, Math.min(at, start + length - size))
  win.setBounds({ x: fit(now.x, width, room.x, room.width), y: fit(now.y, height, room.y, room.height), width, height })
}
