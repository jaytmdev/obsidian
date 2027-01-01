/**
 * The overlay: a see-through window of Obsidian's own that lies over the game. It is no part of the game, and lets
 * every click and key through. Windows can't show it over a game in exclusive full screen.
 */
import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { Corner, OverlayPicture, OverlaySize } from '../../shared/performance'
import { OVERLAY_URL } from '../page'
import { refuseCertificates } from '../web-session'
import type { Box } from './counters'

/** Room for the most that can be shown. What is left over is see-through, so the page can keep to its corner. */
const SIZES: Record<OverlaySize, { width: number; height: number }> = { line: { width: 860, height: 72 }, card: { width: 316, height: 520 } }
const MARGIN = 12

/** Where it goes on a display. Over all of it, as a game covers the taskbar too. */
export function placeOverlay(display: Box, size: OverlaySize, corner: Corner, scale = 1): Box {
  const width = Math.min(Math.round(SIZES[size].width * scale), display.width - 2 * MARGIN)
  const height = Math.min(Math.round(SIZES[size].height * scale), display.height - 2 * MARGIN)
  return {
    x: corner.endsWith('left') ? display.x + MARGIN : display.x + display.width - width - MARGIN,
    y: corner.startsWith('top') ? display.y + MARGIN : display.y + display.height - height - MARGIN,
    width, height
  }
}

const same = (a: Box | null, b: Box): boolean => !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

export class OverlayWindow {
  private win: BrowserWindow | null = null
  private loaded = false
  private picture: OverlayPicture | null = null
  private at: Box | null = null
  /** The display the game was last seen on. */
  private display: Rectangle | null = null
  /** It broke. It isn't worth trying again and again while somebody plays. */
  private broken = false

  /** `gameWindow` is in real pixels, and only known while the game is in front. */
  show(picture: OverlayPicture, scale: number, gameWindow?: Box): void {
    if (this.broken) return
    this.picture = picture
    if (gameWindow) this.display = screen.getDisplayMatching(screen.screenToDipRect(null, gameWindow)).bounds
    const place = placeOverlay(this.display ?? screen.getPrimaryDisplay().bounds, picture.size, picture.corner, scale)
    this.win ??= this.create(place, scale)
    if (!same(this.at, place)) this.win.setBounds((this.at = place))
    if (!this.loaded) return // The page is sent this once it listens.
    this.win.webContents.setZoomFactor(scale)
    this.win.webContents.send('overlay', picture)
    if (!this.win.isVisible()) this.reveal(this.win)
  }

  /** Out of sight for now. */
  hide(): void {
    if (this.win?.isVisible()) this.win.hide()
    this.picture = null
  }

  /** Nothing is open any more, so the page goes too and takes no memory. */
  close(): void {
    const win = this.win
    this.win = null
    this.loaded = false
    this.picture = null
    this.at = null
    this.display = null
    this.broken = false
    if (win && !win.isDestroyed()) win.destroy()
  }

  private reveal(win: BrowserWindow): void {
    win.showInactive()
    win.setAlwaysOnTop(true, 'screen-saver') // Again, as a game that has just opened may have put itself above.
  }

  private create(place: Box, scale: number): BrowserWindow {
    this.at = place
    const win = new BrowserWindow({
      ...place,
      show: false,
      title: 'Obsidian overlay',
      type: 'toolbar', // Which also keeps it out of Alt+Tab.
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/overlay.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        zoomFactor: scale
      }
    })
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    refuseCertificates(win.webContents)
    win.webContents.on('did-finish-load', () => {
      if (this.win !== win) return
      this.loaded = true
      if (!this.picture) return
      win.webContents.send('overlay', this.picture)
      this.reveal(win)
    })
    win.webContents.on('render-process-gone', (_event, { reason }) => {
      if (this.win !== win) return
      console.error(`The overlay has gone: ${reason}.`)
      this.close()
      this.broken = true
    })
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    void win.loadURL(devUrl && !app.isPackaged ? `${devUrl}/overlay.html` : OVERLAY_URL)
    return win
  }
}
