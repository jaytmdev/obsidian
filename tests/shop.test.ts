import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanBounds, destination, GestureGate, hostAllowed, isShop, SHOP_HOME } from '../src/main/shop-policy'
import { Shop } from '../src/main/shop'
import type { ShopId } from '../src/shared/types'

/** Stands in for Electron, keeping what Shop asks of it. */
const fake = vi.hoisted(() => ({
  external: [] as string[],
  views: [] as any[],
  ses: null as any
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Contents extends EventEmitter {
    loaded: string[] = []
    closed = false
    openHandler: any
    navigationHistory = { goBack: vi.fn(), goForward: vi.fn() }
    reload = vi.fn()
    loadURL(url: string) {
      this.loaded.push(url)
      return Promise.resolve()
    }
    getURL() { return this.loaded.at(-1) ?? '' }
    setWindowOpenHandler(handler: any) { this.openHandler = handler }
    isDestroyed() { return this.closed }
    close() { this.closed = true }
  }
  class WebContentsView {
    webContents = new Contents()
    bounds: any
    constructor(readonly options: any) { fake.views.push(this) }
    setBackgroundColor() {}
    setBounds(bounds: any) { this.bounds = bounds }
  }
  const ses: any = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: (fn: any) => { ses.request = fn },
    setPermissionCheckHandler: (fn: any) => { ses.check = fn },
    setDevicePermissionHandler: (fn: any) => { ses.device = fn },
    webRequest: { onBeforeRequest: (filter: any, fn: any) => { Object.assign(ses, { filter, before: fn }) } }
  })
  fake.ses = ses
  return {
    WebContentsView,
    session: { fromPartition: (name: string) => Object.assign(ses, { partition: name }) },
    shell: { openExternal: async (url: string) => void fake.external.push(url) },
    dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) }
  }
})

const AREA = { x: 10, y: 60, width: 500, height: 400 }
let window: any
let notes: string[]
let shop: Shop

beforeEach(() => {
  fake.external.length = 0
  fake.views.length = 0
  fake.ses.removeAllListeners()
  notes = []
  const children: unknown[] = []
  window = Object.assign(new EventEmitter(), {
    children,
    contentView: {
      addChildView: (v: unknown) => children.push(v),
      removeChildView: (v: unknown) => children.splice(children.indexOf(v), 1)
    },
    webContents: Object.assign(new EventEmitter(), { getZoomFactor: () => 1 }),
    getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
    isDestroyed: () => false
  })
  shop = new Shop(() => window as BrowserWindow, (message) => notes.push(message))
})

const page = () => fake.views.at(-1).webContents
const click = (contents = page()) => contents.emit('input-event', {}, { type: 'mouseDown' })

function go(url: string, isMainFrame = true, event = 'will-frame-navigate', contents = page()): boolean {
  let stopped = false
  contents.emit(event, { url, isMainFrame, preventDefault: () => (stopped = true) })
  return !stopped
}

describe('which pages a shop shows', () => {
  it('shows every home page', () => {
    for (const id of Object.keys(SHOP_HOME) as ShopId[]) expect(hostAllowed(id, SHOP_HOME[id])).toBe(true)
  })

  it.each<[ShopId, string]>([
    ['epic', 'https://www.epicgames.com/id/login'],
    ['epic', 'https://www.paypal.com/checkoutnow'],
    ['gog', 'https://login.gog.com/auth'],
    ['amazon', 'https://luna.amazon.ca/claims/home'],
    ['amazon', 'https://www.amazon.co.uk/ap/signin'],
    ['steam', 'https://login.steampowered.com/'],
    ['steam', 'https://steamcommunity.com/login']
  ])('%s shows %s', (id, url) => expect(hostAllowed(id, url)).toBe(true))

  it.each([
    'https://epicgames.com.example.com/', 'https://notepicgames.com/', 'https://example.com/?x=.epicgames.com',
    'http://store.epicgames.com/', 'https://store.epicgames.com:8443/', 'https://me:pw@store.epicgames.com/',
    'https://store.epicgames.com@example.com/', 'obsidian-art://art/x/cover', 'file:///C:/x', 'javascript:alert(1)', 'nonsense',
    'https://store.steampowered.com/'
  ])('epic does not show %s', (url) => expect(hostAllowed('epic', url)).toBe(false))

  it('only sends plain https addresses to the browser', () => {
    expect(destination('gog', 'https://example.com/')).toBe('browser')
    for (const url of ['http://example.com/', 'steam://run/1', 'ms-settings:', 'https://a:b@example.com/']) {
      expect(destination('gog', url)).toBe('nowhere')
    }
  })

  it('knows its own shops', () => {
    expect(isShop('gog')).toBe(true)
    for (const id of ['constructor', 'ubisoft', null, 1]) expect(isShop(id)).toBe(false)
  })
})

describe('bounds', () => {
  const area = { width: 1000, height: 700 }

  it('trims to the window', () => {
    expect(cleanBounds(AREA, area)).toEqual(AREA)
    expect(cleanBounds({ x: 900.4, y: 800, width: 500, height: 50 }, area)).toEqual({ x: 900, y: 700, width: 100, height: 0 })
  })

  it.each([
    null, {}, { ...AREA, x: -1 }, { ...AREA, y: NaN }, { ...AREA, width: Infinity }, { ...AREA, height: '400' }
  ])('refuses %j', (bounds) => expect(() => cleanBounds(bounds, area)).toThrow("can't be shown"))
})

it('allows one thing per gesture, for a short time', () => {
  let now = 0
  const gate = new GestureGate(() => now)
  expect(gate.take()).toBe(false)
  gate.input('mouseMove')
  expect(gate.take()).toBe(false)
  gate.input('mouseDown')
  expect(gate.take()).toBe(true)
  expect(gate.take()).toBe(false)
  gate.input('rawKeyDown')
  now = 2001
  expect(gate.take()).toBe(false)
})

describe('Shop', () => {
  it('opens a locked-down view in its own session', () => {
    shop.open('gog', AREA)
    const { options, bounds } = fake.views[0]
    expect(options.webPreferences).toMatchObject({
      partition: 'persist:shop', sandbox: true, contextIsolation: true, nodeIntegration: false
    })
    expect(options.webPreferences.preload).toBeUndefined()
    expect(bounds).toEqual(AREA)
    expect(page().loaded).toEqual([SHOP_HOME.gog])
    expect(window.children).toHaveLength(1)
    const answer = vi.fn()
    fake.ses.request(null, 'media', answer)
    expect(answer).toHaveBeenCalledWith(false)
    expect(fake.ses.check()).toBe(false)
    expect(fake.ses.partition).toBe('persist:shop')
    fake.ses.before({}, answer)
    expect(answer).toHaveBeenLastCalledWith({ cancel: true })
  })

  it('moves an open shop, and replaces it for another', () => {
    shop.open('gog', AREA)
    shop.open('gog', { ...AREA, x: 20 })
    expect(fake.views).toHaveLength(1)
    expect(fake.views[0].bounds.x).toBe(20)
    shop.open('epic', AREA)
    expect(fake.views[0].webContents.closed).toBe(true)
    expect(window.children).toEqual([fake.views[1]])
  })

  it('refuses unknown shops and bad bounds before showing anything', () => {
    expect(() => shop.open('constructor' as ShopId, AREA)).toThrow("doesn't have that shop")
    expect(() => shop.open('gog', { ...AREA, x: -5 })).toThrow("can't be shown")
    expect(fake.views).toHaveLength(0)
  })

  it('follows the page when Obsidian is zoomed', () => {
    window.webContents.getZoomFactor = () => 1.5
    shop.open('gog', AREA)
    expect(fake.views[0].bounds).toEqual({ x: 15, y: 90, width: 750, height: 600 })
  })

  it('moves with the page when the text size or full screen changes its zoom', () => {
    shop.open('gog', AREA)
    window.webContents.getZoomFactor = () => 1.5
    shop.move(AREA) // The page's own figures needn't change.
    expect(fake.views[0].bounds).toEqual({ x: 15, y: 90, width: 750, height: 600 })
    window.webContents.getZoomFactor = () => 1.875
    window.getContentBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 })
    shop.move({ x: 60, y: 80, width: 964, height: 496 })
    expect(fake.views[0].bounds).toEqual({ x: 113, y: 150, width: 1807, height: 930 })
  })

  it('passes on the keys for quick launch and full screen, and no others', () => {
    const sent: string[] = []
    Object.assign(window.webContents, { focus: () => {}, sendInputEvent: (e: any) => sent.push(`${e.type} ${e.modifiers ?? ''} ${e.keyCode}`) })
    shop.open('gog', AREA)
    const press = (input: object): boolean => {
      let stopped = false
      page().emit('before-input-event', { preventDefault: () => { stopped = true } }, { type: 'keyDown', control: false, alt: false, isAutoRepeat: false, ...input })
      return stopped
    }
    expect([press({ key: 'k', control: true }), press({ key: 'F11' })]).toEqual([true, true])
    expect(sent).toEqual(['keyDown control K', 'keyUp control K', 'keyDown  F11', 'keyUp  F11'])
    expect([press({ key: 'k' }), press({ key: 'c', control: true }), press({ key: 'F5' }), press({ key: 'F11', type: 'keyUp' })]).toEqual([false, false, false, false])
    expect(sent).toHaveLength(4)
  })

  it.each(['will-frame-navigate', 'will-redirect'])('keeps to the allowed hosts on %s', (event) => {
    shop.open('gog', AREA)
    expect(go('https://login.gog.com/', true, event)).toBe(true)
    expect(go('https://example.com/', true, event)).toBe(false)
    expect(fake.external).toEqual([])
    expect(notes[0]).toContain('example.com')
    click()
    expect(go('https://example.com/a', true, event)).toBe(false)
    expect(fake.external).toEqual(['https://example.com/a'])
    click()
    expect(go('steam://run/1', true, event)).toBe(false)
    expect(fake.external).toHaveLength(1)
  })

  it('lets frames use other secure hosts only', () => {
    shop.open('gog', AREA)
    expect(go('https://bank.example.com/', false)).toBe(true)
    expect(go('http://127.0.0.1/', false)).toBe(false)
    expect(go('steam://run/1', false)).toBe(false)
  })

  it('handles new windows by the same rules', () => {
    shop.open('gog', AREA)
    const open = (url: string, disposition = 'foreground-tab') => page().openHandler({ url, disposition }).action
    expect(open('https://example.com/')).toBe('deny')
    expect(open('https://www.gog.com/x', 'new-window')).toBe('deny')
    expect(fake.external).toEqual([])
    click()
    expect(open('https://example.com/')).toBe('deny')
    expect(fake.external).toEqual(['https://example.com/'])
    click()
    expect(open('https://www.gog.com/x')).toBe('deny')
    expect(page().loaded.at(-1)).toBe('https://www.gog.com/x')
    click()
    expect(open('https://example.com/pop', 'new-window')).toBe('deny')
    click()
    expect(open('https://www.paypal.com/x', 'new-window')).toBe('allow')
  })

  it('guards windows a shop opens, and closes them with it', () => {
    shop.open('gog', AREA)
    const contents = new (page().constructor)()
    const child = Object.assign(new EventEmitter(), { webContents: contents, destroy: vi.fn(), close: vi.fn(), setTitle: vi.fn() })
    page().emit('did-create-window', child)
    expect(go('https://www.paypal.com/', true, 'will-frame-navigate', contents)).toBe(true)
    expect(go('https://example.com/', true, 'will-frame-navigate', contents)).toBe(false)
    contents.emit('did-navigate', {}, 'https://www.paypal.com/x')
    expect(child.setTitle).toHaveBeenCalledWith('www.paypal.com')
    shop.close()
    expect(child.destroy).toHaveBeenCalled()
  })

  it('cancels downloads and says so', () => {
    shop.open('gog', AREA)
    const preventDefault = vi.fn()
    fake.ses.emit('will-download', { preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(notes[0]).toContain("doesn't download")
  })

  it('goes away with the page that placed it', () => {
    shop.open('gog', AREA)
    window.webContents.emit('did-navigate')
    expect(window.children).toEqual([])
    expect(page().closed).toBe(true)
    expect(window.listenerCount('closed')).toBe(0)
    shop.move(AREA)
    shop.navigate('back')
    shop.close()
  })
})
