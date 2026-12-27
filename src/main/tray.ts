import { app, Menu, nativeImage, nativeTheme, Tray, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import { t } from '../shared/i18n'
import type { Game } from '../shared/types'

/** Tells an Obsidian that Windows started from one the user opened. */
export const HIDDEN_ARG = '--hidden'

const RECENT_COUNT = 5
/** Windows cuts the text off at 127. */
const TOOLTIP_MAX = 120

type RecentGame = Pick<Game, 'id' | 'title'>

/** The games to offer in the tray menu: installed, not hidden, last played first. */
export function recentGames(games: Pick<Game, 'id' | 'title' | 'installed' | 'hidden' | 'lastPlayed'>[]): RecentGame[] {
  return games
    .filter((g) => g.installed && !g.hidden && g.lastPlayed > 0)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, RECENT_COUNT)
    .map(({ id, title }) => ({ id, title }))
}

export interface TrayOptions {
  /** Paths of PNGs, for a dark and for a light taskbar. */
  icon: { onDark: string; onLight: string }
  onOpen(): void
  onLaunch(gameId: string): void
  onQuit(): void
  /** Asked each time the menu opens, so it is never out of date. */
  recent(): RecentGame[]
}

export function trayMenu(opts: Omit<TrayOptions, 'icon'>): MenuItemConstructorOptions[] {
  const games = opts.recent().slice(0, RECENT_COUNT)
  return [
    { label: t('tray.open'), click: () => opts.onOpen() },
    { type: 'separator' },
    ...games.map((g): MenuItemConstructorOptions => ({
      // A single & marks a shortcut key in Windows menus.
      label: g.title.replaceAll('&', '&&'),
      click: () => opts.onLaunch(g.id)
    })),
    ...(games.length ? [{ type: 'separator' } as const] : []),
    { label: t('tray.quit'), click: () => opts.onQuit() }
  ]
}

/** The icon at the sizes Windows uses for its display scales, so it doesn't have to shrink it. */
function trayImage(path: string): Electron.NativeImage {
  const source = nativeImage.createFromPath(path)
  if (source.isEmpty()) throw new Error(`The tray icon is missing: ${path}`)
  const image = nativeImage.createEmpty()
  for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) {
    const size = 16 * scaleFactor
    const buffer = source.resize({ width: size, height: size, quality: 'best' }).toPNG()
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer })
  }
  return image
}

/** The taskbar has a light and dark setting of its own, apart from the one for apps. */
const iconNow = ({ icon }: TrayOptions): Electron.NativeImage =>
  trayImage(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? icon.onDark : icon.onLight)

export function createTray(opts: TrayOptions): Tray {
  const tray = new Tray(iconNow(opts))
  tray.setToolTip('Obsidian')
  tray.on('click', () => opts.onOpen())
  tray.on('balloon-click', () => opts.onOpen())
  tray.on('right-click', () => tray.popUpContextMenu(Menu.buildFromTemplate(trayMenu(opts))))
  return tray
}

/** Brings the window back from the tray, the taskbar or behind other windows. */
export function showWindow(window: BrowserWindow | null): void {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

export interface TrayControlOptions extends TrayOptions {
  /** A file that marks that the user has been told where the window went. */
  hintFile: string
}

/** Keeps the tray icon and what closing the window does in step with the closeToTray setting. */
export class TrayControl {
  private tray: Tray | null = null
  private quitting = false
  /** What the icon says when pointed at, while there is a job. */
  private status = ''

  constructor(private readonly opts: TrayControlOptions) {
    nativeTheme.on('updated', () => this.tray?.setImage(iconNow(this.opts)))
  }

  /** Whether there is an icon to get the window back with. */
  get active(): boolean {
    return this.tray !== null
  }

  /** Call at the start and whenever closeToTray changes. */
  apply(closeToTray: boolean): void {
    if (closeToTray === this.active || (closeToTray && this.quitting)) return
    if (closeToTray) {
      try {
        this.tray = createTray(this.opts)
        if (this.status) this.setStatus(this.status) // A job was running before there was an icon.
      } catch (err) {
        // Closing the window then quits as usual, which beats hiding it with no way back.
        console.error('Could not create the tray icon:', err)
      }
    } else {
      this.tray?.destroy()
      this.tray = null
    }
  }

  /** Says what Obsidian is doing. With '' the icon goes back to its name. */
  setStatus(text: string): void {
    this.status = text
    this.tray?.setToolTip([...(text || 'Obsidian')].slice(0, TOOLTIP_MAX).join(''))
  }

  /** Makes closing this window hide it for as long as there is a tray icon. */
  attach(window: BrowserWindow): void {
    window.on('close', (event) => {
      if (!this.tray) return
      event.preventDefault()
      window.hide()
      this.explainOnce(this.tray)
    })
  }

  /** Call from before-quit, so the window can really close. */
  quit(): void {
    this.quitting = true
    this.apply(false)
  }

  private explainOnce(tray: Tray): void {
    if (existsSync(this.opts.hintFile)) return
    tray.displayBalloon({
      title: t('tray.hintTitle'),
      content: t('tray.hintBody'),
      iconType: 'info'
    })
    try {
      writeFileSync(this.opts.hintFile, '')
    } catch {
      // Being told twice does no harm.
    }
  }
}

export interface LoginItem {
  path: string
  args: string[]
}

/** What Windows should run at sign-in, or null for a development copy, which mustn't register itself. */
export function loginItem(from: { packaged: boolean; execPath: string; portableFile?: string }): LoginItem | null {
  if (!from.packaged) return null
  // A single-file portable build runs from a temporary folder that is gone by the next sign-in.
  return { path: from.portableFile || from.execPath, args: [HIDDEN_ARG] }
}

/** Whether to start with only the tray icon. Without that icon the window has to show. */
export function startsHidden(argv: string[], tray: Pick<TrayControl, 'active'>): boolean {
  return argv.includes(HIDDEN_ARG) && tray.active
}

/**
 * Makes Windows start Obsidian at sign-in, or stops it. Call at the start, as a portable copy may have
 * moved, and when the setting changes. An entry that is already right is left alone, because writing
 * it again would undo the user turning it off in Task Manager.
 */
export function setStartWithWindows(on: boolean): void {
  const item = loginItem({
    packaged: app.isPackaged,
    execPath: process.execPath,
    portableFile: process.env['PORTABLE_EXECUTABLE_FILE']
  })
  if (!item || app.getLoginItemSettings(item).openAtLogin === on) return
  app.setLoginItemSettings({ ...item, openAtLogin: on })
}
