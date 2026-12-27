/**
 * Store shops shown inside the main window. The pages are ordinary websites, so they get a
 * session of their own, no preload and no permissions, and stay on the hosts in shop-policy.ts.
 */
import { type BrowserWindow, dialog, shell, type WebContents, WebContentsView } from 'electron'
import type { ShopId, ViewBounds } from '../shared/types'
import { cleanBounds, destination, GestureGate, isShop, SHOP_HOME } from './shop-policy'
import { lockSession, refuseCertificates, webPreferences } from './web-session'

const PARTITION = 'persist:shop'

const PREFERENCES = webPreferences(PARTITION)

/** Chromium's code for a load that something else replaced, which is not a failure. */
const ABORTED = -3

export class Shop {
  private current: { shop: ShopId; view: WebContentsView; window: BrowserWindow } | null = null
  private readonly popups = new Set<BrowserWindow>()
  /** The view closes whenever something has to be drawn over it, so remember the place. */
  private readonly last = new Map<ShopId, string>()
  private sessionReady = false
  private telling = false

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    /** Shows the user a short message. A plain dialog unless told otherwise. */
    private readonly note?: (message: string) => void
  ) {}

  open(shop: ShopId, bounds: ViewBounds): void {
    if (!isShop(shop)) throw new Error("Obsidian doesn't have that shop.")
    const window = this.getWindow()
    if (!window || window.isDestroyed()) throw new Error("Obsidian's window is closed.")
    const area = this.fit(window, bounds)
    if (this.current?.shop === shop && this.current.window === window) {
      this.current.view.setBounds(area)
      return
    }
    this.close()
    if (!this.sessionReady) {
      this.sessionReady = true
      lockSession(PARTITION, () =>
        this.tell("Obsidian doesn't download files from shops. Install the game from your library, or use your browser.")
      )
    }
    const view = new WebContentsView({ webPreferences: PREFERENCES })
    this.current = { shop, view, window }
    this.guard(view.webContents, shop)
    // The shop is a page of its own, so its keys never reach Obsidian's. Pass on those for quick launch and full screen.
    view.webContents.on('before-input-event', (event, input) => {
      const quickLaunch = input.control && !input.alt && input.key.toLowerCase() === 'k'
      if (input.type !== 'keyDown' || !(quickLaunch || input.key === 'F11')) return
      event.preventDefault()
      if (input.isAutoRepeat || window.isDestroyed()) return
      window.webContents.focus()
      const keys = quickLaunch ? { keyCode: 'K', modifiers: ['control' as const] } : { keyCode: 'F11' }
      window.webContents.sendInputEvent({ type: 'keyDown', ...keys })
      window.webContents.sendInputEvent({ type: 'keyUp', ...keys })
    })
    view.setBackgroundColor('#ffffff')
    view.setBounds(area)
    window.contentView.addChildView(view)
    // Without the page that placed it, the view would be stuck on top of the window.
    window.once('closed', this.close)
    window.webContents.once('did-navigate', this.close)
    window.webContents.once('render-process-gone', this.close)
    this.load(view.webContents, this.last.get(shop) ?? SHOP_HOME[shop])
  }

  move(bounds: ViewBounds): void {
    if (this.current) this.current.view.setBounds(this.fit(this.current.window, bounds))
  }

  navigate(action: 'back' | 'forward' | 'reload' | 'home'): void {
    if (!this.current) return
    const contents = this.current.view.webContents
    if (action === 'back') contents.navigationHistory.goBack()
    else if (action === 'forward') contents.navigationHistory.goForward()
    else if (action === 'reload') contents.reload()
    else if (action === 'home') this.load(contents, SHOP_HOME[this.current.shop])
    else throw new Error('Unknown shop button.')
  }

  readonly close = (): void => {
    const open = this.current
    if (!open) return
    this.current = null
    const url = open.view.webContents?.getURL() ?? ''
    if (destination(open.shop, url) === 'shop') this.last.set(open.shop, url)
    for (const popup of [...this.popups]) popup.destroy()
    if (!open.window.isDestroyed()) {
      open.window.off('closed', this.close)
      open.window.webContents.off('did-navigate', this.close)
      open.window.webContents.off('render-process-gone', this.close)
      open.window.contentView.removeChildView(open.view)
    }
    // A view's page outlives the window unless it is closed.
    if (open.view.webContents && !open.view.webContents.isDestroyed()) open.view.webContents.close()
  }

  /** The page measures in its own pixels, which differ from the window's when it is zoomed. */
  private fit(window: BrowserWindow, bounds: ViewBounds): ViewBounds {
    const { width, height } = window.getContentBounds()
    const zoom = window.webContents.getZoomFactor()
    const page = cleanBounds(bounds, { width: width / zoom, height: height / zoom })
    const scaled = { x: page.x * zoom, y: page.y * zoom, width: page.width * zoom, height: page.height * zoom }
    return cleanBounds(scaled, { width, height })
  }

  private load(contents: WebContents, url: string, httpReferrer?: Electron.Referrer): void {
    // Failures are reported by did-fail-load, which also covers links.
    contents.loadURL(url, { httpReferrer }).catch(() => {})
  }

  /** Applies the rules to a shop page, and to any window it opens. */
  private guard(contents: WebContents, shop: ShopId, popup?: BrowserWindow): void {
    const gesture = new GestureGate()
    contents.on('input-event', (_event, input) => gesture.input(input.type))

    const check = (event: { preventDefault(): void; url: string; isMainFrame: boolean }): void => {
      const { url, isMainFrame } = event
      const place = destination(shop, url)
      if (place === 'shop') return
      if (!isMainFrame) {
        // Bank checks and captchas run in frames from many hosts. They only have to be secure.
        if (place === 'nowhere' && !/^(about|blob|data):/.test(url)) event.preventDefault()
        return
      }
      event.preventDefault()
      if (place === 'browser' && gesture.take()) this.openInBrowser(url)
      else this.tell(`The shop tried to open ${siteName(url)}, which Obsidian doesn't show. Use your browser for this step.`)
      if (popup && !contents.getURL()) popup.close()
    }
    contents.on('will-frame-navigate', check)
    contents.on('will-redirect', check)

    contents.setWindowOpenHandler(({ url, disposition, referrer }) => {
      if (!gesture.take()) return { action: 'deny' }
      const place = destination(shop, url)
      // Sign-in and payment windows report back to the page that opened them, so they must be real windows.
      if (disposition === 'new-window' && (place === 'shop' || url === 'about:blank')) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: this.current?.window,
            autoHideMenuBar: true,
            webPreferences: PREFERENCES
          }
        }
      }
      if (place === 'shop') this.load(contents, url, referrer)
      else if (place === 'browser') this.openInBrowser(url)
      return { action: 'deny' }
    })
    contents.on('did-create-window', (child) => {
      this.popups.add(child)
      child.once('closed', () => this.popups.delete(child))
      // There is no address bar, so the title says whose page this is.
      child.on('page-title-updated', (event) => event.preventDefault())
      child.webContents.on('did-navigate', (_event, url) => child.setTitle(siteName(url)))
      this.guard(child.webContents, shop, child)
    })

    contents.on('will-prevent-unload', (event) => event.preventDefault())
    refuseCertificates(contents)
    contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
      if (isMainFrame && code !== ABORTED) {
        this.tell(`${siteName(url)} didn't load. Check your connection, then choose Reload.`)
      }
    })
  }

  private openInBrowser(url: string): void {
    shell.openExternal(new URL(url).href).catch(() => this.tell("Windows couldn't open your browser."))
  }

  private tell(message: string): void {
    const window = this.current?.window
    if (!window || window.isDestroyed()) return
    if (this.note) return this.note(message)
    if (this.telling) return // One at a time, however busy the page is.
    this.telling = true
    void dialog
      .showMessageBox(window, { type: 'info', title: 'Obsidian', message, buttons: ['OK'] })
      .finally(() => (this.telling = false))
  }
}

function siteName(url: string): string {
  return (URL.canParse(url) && new URL(url).hostname) || 'another program'
}
