/** Which pages a shop may show inside Obsidian, and where. Free of Electron, so tests can import it. */
import type { ShopId, ViewBounds } from '../shared/types'

export const SHOP_HOME: Record<ShopId, string> = {
  epic: 'https://store.epicgames.com/',
  gog: 'https://www.gog.com/',
  amazon: 'https://luna.amazon.com/claims/home',
  steam: 'https://store.steampowered.com/'
}

// '*.example.com' covers example.com and everything under it. Anything else is an exact host.
const PAYMENT = ['*.paypal.com', '*.adyen.com', '*.paysafecard.com', '*.klarna.com']

/** Amazon sends people to the site for their own country, for the shop as well as for sign-in. */
const AMAZON = [
  'com', 'ca', 'co.uk', 'de', 'fr', 'it', 'es', 'nl', 'se', 'pl', 'ie', 'in', 'sg', 'ae', 'sa', 'eg', 'co.za',
  'com.au', 'com.be', 'com.br', 'com.mx', 'com.tr', 'co.jp'
].map((country) => `*.amazon.${country}`)

const HOSTS: Record<ShopId, string[]> = {
  epic: [
    '*.epicgames.com', ...PAYMENT,
    // Accounts Epic lets people sign in with.
    'accounts.google.com', 'appleid.apple.com', 'www.facebook.com', 'login.live.com', 'steamcommunity.com',
    'accounts.nintendo.com', '*.account.sony.com'
  ],
  gog: ['*.gog.com', ...PAYMENT, 'accounts.google.com', 'discord.com', 'steamcommunity.com'],
  amazon: [...AMAZON, '*.primegaming.com'],
  steam: ['*.steampowered.com', 'steamcommunity.com', ...PAYMENT]
}

export function isShop(value: unknown): value is ShopId {
  return typeof value === 'string' && Object.hasOwn(SHOP_HOME, value)
}

/** The address, if it is plain https with no sign-in details or odd port in it. */
function httpsUrl(url: string): URL | null {
  if (!URL.canParse(url)) return null
  const parsed = new URL(url)
  return parsed.protocol === 'https:' && !parsed.port && !parsed.username && !parsed.password ? parsed : null
}

export const hostAllowed = (shop: ShopId, url: string): boolean => hostIn(HOSTS[shop], url)

/** Whether an address is secure and on one of these hosts. */
export function hostIn(rules: string[], url: string): boolean {
  const host = httpsUrl(url)?.hostname
  return !!host && rules.some((rule) =>
    rule.startsWith('*.') ? host === rule.slice(2) || host.endsWith(rule.slice(1)) : host === rule
  )
}

/** Whether a page opens in the shop, goes to the user's own browser, or doesn't open at all. */
export function destination(shop: ShopId, url: string): 'shop' | 'browser' | 'nowhere' {
  if (hostAllowed(shop, url)) return 'shop'
  return httpsUrl(url) ? 'browser' : 'nowhere'
}

/** Checks bounds sent by the page and trims them to the window, which may just have been resized. */
export function cleanBounds(bounds: unknown, area: { width: number; height: number }): ViewBounds {
  const { x, y, width, height } = (bounds ?? {}) as Partial<Record<keyof ViewBounds, unknown>>
  const sides = [x, y, width, height]
  if (!sides.every((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)) {
    throw new Error("The shop can't be shown there.")
  }
  const [left, top, w, h] = sides.map(Math.round) as [number, number, number, number]
  const cleanX = Math.min(left, area.width)
  const cleanY = Math.min(top, area.height)
  return {
    x: cleanX,
    y: cleanY,
    width: Math.min(w, area.width - cleanX),
    height: Math.min(h, area.height - cleanY)
  }
}

const GESTURES = ['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'gestureTap', 'touchEnd']
const GESTURE_MS = 2000

/** Lets each click or key press open one thing, so a page can't open windows by itself. */
export class GestureGate {
  private at = -Infinity

  constructor(private readonly now: () => number = Date.now) {}

  input(type: string): void {
    if (GESTURES.includes(type)) this.at = this.now()
  }

  take(): boolean {
    const recent = this.now() - this.at <= GESTURE_MS
    this.at = -Infinity
    return recent
  }
}
