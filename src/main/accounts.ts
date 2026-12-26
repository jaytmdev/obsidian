/**
 * Store accounts that need no helper program. The user signs in on the store's own page, in a
 * window and a session of its own. Obsidian never reads what is typed there, and keeps only the list
 * of games: the sign-in itself stays in that session, whose cookies the installed app encrypts
 * for this Windows user (electronFuses in package.json).
 */
import { BrowserWindow, dialog, type Session, type WebContents } from 'electron'
import { join } from 'node:path'
import {
  STORE_NAMES, type ScannedGame, type StoreAccount, type StoreAccountId
} from '../shared/types'
import { readWhenFree, SavedFile } from './data'
import { GestureGate, hostIn } from './shop-policy'
import { BNET_ACCOUNT, OWNED, SignedOut, type StoreWeb } from './stores/owned'
import { lockSession, refuseCertificates, webPreferences } from './web-session'

export const STORE_ACCOUNT_IDS: StoreAccountId[] = ['battlenet', 'ea']

/** Accounts these stores let people sign in with. */
const SIGN_IN_WITH = [
  'accounts.google.com', 'appleid.apple.com', 'www.facebook.com', 'login.live.com', 'steamcommunity.com',
  'accounts.nintendo.com', '*.account.sony.com', 'discord.com'
]

const SITES: Record<StoreAccountId, { signIn: string; hosts: string[]; arrived: (url: URL) => boolean }> = {
  battlenet: {
    signIn: BNET_ACCOUNT,
    hosts: ['*.battle.net', '*.blizzard.com', ...SIGN_IN_WITH],
    arrived: (url) => url.hostname === 'account.battle.net' && !/^\/(oauth2|login)\b/.test(url.pathname)
  },
  ea: {
    signIn: `https://accounts.ea.com/connect/auth?${new URLSearchParams({
      client_id: 'DX_DROP_JS_WEB_APP',
      response_type: 'token',
      redirect_uri: 'https://www.ea.com/static-pages/auth.html'
    }).toString()}`,
    hosts: ['*.ea.com', ...SIGN_IN_WITH],
    arrived: (url) => url.hostname === 'www.ea.com' && url.pathname === '/static-pages/auth.html'
  }
}

const PAGE_MS = 45_000
/** Chromium's code for a load that something else replaced, which is not a failure. */
const ABORTED = 'ERR_ABORTED'
/** An answer such as 401 with nothing on the page. The status says enough. */
const EMPTY_ERROR = 'ERR_HTTP_RESPONSE_CODE_FAILURE'

interface Saved {
  accounts: Partial<Record<StoreAccountId, { games: ScannedGame[]; expired?: boolean }>>
}

export class StoreAccounts {
  private readonly out: SavedFile
  private readonly signingIn = new Map<StoreAccountId, { window: BrowserWindow; done: Promise<boolean> }>()
  /** Counts sign-outs, so that work begun before one can't undo it. */
  private readonly signOuts: Record<StoreAccountId, number> = { battlenet: 0, ea: 0 }

  private constructor(
    dir: string,
    private readonly saved: Saved,
    private readonly getWindow: () => BrowserWindow | null
  ) {
    this.out = new SavedFile(join(dir, 'accounts.json'))
  }

  static async open(dir: string, getWindow: () => BrowserWindow | null): Promise<StoreAccounts> {
    const text = await readWhenFree(join(dir, 'accounts.json')).catch((err: unknown) => {
      console.error('The list of owned games could not be read:', err) // The stores can send it again.
      return null
    })
    return new StoreAccounts(dir, readSaved(text), getWindow)
  }

  status(): StoreAccount[] {
    return STORE_ACCOUNT_IDS.map((id) => {
      const account = this.saved.accounts[id]
      return {
        id,
        status: !account ? 'out' : account.expired ? 'expired' : 'in',
        count: account?.games.length ?? 0
      }
    })
  }

  signedIn(): StoreAccountId[] {
    return STORE_ACCOUNT_IDS.filter((id) => this.saved.accounts[id])
  }

  owned(): ScannedGame[] {
    return STORE_ACCOUNT_IDS.flatMap((id) => this.saved.accounts[id]?.games ?? [])
  }

  settle(): Promise<void> {
    return this.out.settle()
  }

  /** Shows the store's sign-in page. False when the user closed it instead. */
  async signIn(id: StoreAccountId): Promise<boolean> {
    this.check(id)
    const open = this.signingIn.get(id)
    if (open) {
      if (!open.window.isDestroyed()) open.window.focus()
      return open.done
    }
    const { window, arrived } = this.signInWindow(id)
    const turn = this.signOuts[id]
    const cancelled = (): boolean => this.signOuts[id] !== turn
    const done = (async () => {
      if (!(await arrived) || cancelled()) return false
      try {
        const games = await this.fetch(id)
        if (cancelled()) return false
        this.saved.accounts[id] = { games }
        this.save()
        return true
      } catch (err) {
        if (cancelled()) return false
        // Without an account there is no Sign out button, so leave no sign-in behind either.
        if (!this.saved.accounts[id]) await forget(id)
        if (err instanceof SignedOut) throw new Error(`${STORE_NAMES[id]} didn't keep you signed in. Try once more.`)
        throw err
      }
    })().finally(() => this.signingIn.delete(id))
    this.signingIn.set(id, { window, done })
    return done
  }

  /** Forgets the sign-in and the games it listed. */
  async signOut(id: StoreAccountId): Promise<void> {
    this.check(id)
    this.signOuts[id]++
    delete this.saved.accounts[id]
    this.save()
    const open = this.signingIn.get(id)?.window
    if (open && !open.isDestroyed()) open.destroy()
    await forget(id)
  }

  /** Asks the store again. The last list stays when that fails. */
  async sync(id: StoreAccountId): Promise<void> {
    const account = this.saved.accounts[id]
    if (!account) return
    try {
      const games = await this.fetch(id)
      if (this.saved.accounts[id] !== account) return // Signed out, or in again, meanwhile.
      this.saved.accounts[id] = { games }
    } catch (err) {
      if (this.saved.accounts[id] !== account) return
      if (!(err instanceof SignedOut)) throw err
      account.expired = true
      throw new Error(`Sign in to ${STORE_NAMES[id]} again on the Accounts page.`)
    } finally {
      this.save()
    }
  }

  private check(id: StoreAccountId): void {
    if (!STORE_ACCOUNT_IDS.includes(id)) throw new Error("Obsidian doesn't know that store.")
  }

  private save(): void {
    this.out.save(JSON.stringify(this.saved))
  }

  private signInWindow(id: StoreAccountId): { window: BrowserWindow; arrived: Promise<boolean> } {
    const site = SITES[id]
    sessionOf(id)
    const parent = this.getWindow()
    const window = new BrowserWindow({
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      width: 520,
      height: 780,
      title: STORE_NAMES[id],
      autoHideMenuBar: true,
      webPreferences: webPreferences(partition(id))
    })
    guard(window, id)
    const arrived = new Promise<boolean>((done) => {
      window.once('closed', () => done(false))
      window.webContents.on('did-navigate', (_event, url) => {
        if (!URL.canParse(url) || !site.arrived(new URL(url))) return
        done(true)
        window.destroy()
      })
    })
    window.webContents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || window.isDestroyed()) return
      void dialog.showMessageBox(window, {
        type: 'info', title: 'Obsidian', buttons: ['OK'],
        message: `${siteName(url)} didn't load. Check your connection, close this window and try again.`
      })
    })
    window.loadURL(site.signIn).catch(() => {}) // Reported above.
    return { window, arrived }
  }

  private fetch(id: StoreAccountId): Promise<ScannedGame[]> {
    const ses = sessionOf(id)
    const web: StoreWeb = {
      page: (url) => readPage(id, url),
      post: async (url, headers, body) => {
        const answer = await ses.fetch(url, {
          method: 'POST',
          credentials: 'omit',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(PAGE_MS)
        }).catch(() => {
          throw new Error(unreachable(id))
        })
        return { status: answer.status, text: await answer.text() }
      }
    }
    return OWNED[id](web)
  }
}

const partition = (id: StoreAccountId): string => `persist:account-${id}`

const sessions = new Map<StoreAccountId, Session>()
function sessionOf(id: StoreAccountId): Session {
  // Nothing is cached, as answers can hold more than Obsidian keeps, such as the keys of old games.
  const ses = sessions.get(id) ?? lockSession(partition(id), undefined, false)
  sessions.set(id, ses)
  return ses
}

/** Pages being read out of sight. */
const reading = new Map<BrowserWindow, StoreAccountId>()

/** Closes a store's pages first, as they could still save a cookie. */
async function forget(id: StoreAccountId): Promise<void> {
  for (const [window, store] of [...reading]) if (store === id && !window.isDestroyed()) window.destroy()
  const ses = sessionOf(id)
  await ses.clearStorageData()
  await ses.clearCache()
}

const unreachable = (id: StoreAccountId): string =>
  `Obsidian couldn't reach ${STORE_NAMES[id]}. Check your connection and try again.`

/** Opens a page out of sight. A real page load sends the store's cookies exactly as its site expects. */
async function readPage(id: StoreAccountId, url: string): Promise<{ url: string; status: number; text: string }> {
  sessionOf(id)
  const window = new BrowserWindow({ show: false, webPreferences: webPreferences(partition(id)) })
  reading.set(window, id)
  const contents = window.webContents
  let status = 0
  contents.on('did-navigate', (_event, _url, code) => { status = code })
  contents.setAudioMuted(true)
  quietGuard(contents, SITES[id].hosts)
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_done, fail) => {
    timer = setTimeout(() => fail(new Error(`${STORE_NAMES[id]} took too long to answer. Try again later.`)), PAGE_MS)
    window.once('closed', () => fail(new Error(unreachable(id))))
  })
  late.catch(() => {})
  const read = async (): Promise<{ url: string; status: number; text: string }> => {
    try {
      await contents.loadURL(url)
    } catch (err) {
      const { code } = err as { code?: string }
      if (code === EMPTY_ERROR) return { url, status, text: '' }
      if (code !== ABORTED) {
        throw new Error(unreachable(id))
      }
      // The page went straight on to another one.
      if (contents.isLoading()) await new Promise<void>((done) => contents.once('did-stop-loading', () => done()))
    }
    const text: unknown = await contents.executeJavaScriptInIsolatedWorld(1, [
      { code: "document.querySelector('body > pre')?.textContent ?? document.body?.innerText ?? ''" }
    ])
    return { url: contents.getURL(), status, text: String(text) }
  }
  const work = read()
  work.catch(() => {}) // Closing the window makes it fail when time has run out.
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
    reading.delete(window)
    if (!window.isDestroyed()) window.destroy()
  }
}

const siteName = (url: string): string => (URL.canParse(url) && new URL(url).hostname) || 'another program'

/** Keeps a page nobody can see on the store's own sites. */
function quietGuard(contents: WebContents, hosts: string[], blocked: (url: string) => void = () => {}): void {
  const check = (event: { preventDefault(): void; url: string; isMainFrame: boolean }): void => {
    if (!event.isMainFrame || hostIn(hosts, event.url)) return
    event.preventDefault()
    blocked(event.url)
  }
  contents.on('will-frame-navigate', check)
  contents.on('will-redirect', check)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-prevent-unload', (event) => event.preventDefault())
  refuseCertificates(contents)
}

/** The same for a sign-in window, which may also open one of its own for a Google or Apple account. */
function guard(window: BrowserWindow, id: StoreAccountId): void {
  const { hosts } = SITES[id]
  const contents = window.webContents
  let telling = false
  quietGuard(contents, hosts, (url) => {
    if (telling || window.isDestroyed()) return // One at a time, however busy the page is.
    telling = true
    void dialog.showMessageBox(window, {
      type: 'info', title: 'Obsidian', buttons: ['OK'],
      message: `This page tried to open ${siteName(url)}, which Obsidian doesn't show here. Try another way to sign in.`
    }).finally(() => { telling = false })
  })
  const gesture = new GestureGate()
  contents.on('input-event', (_event, input) => gesture.input(input.type))
  contents.setWindowOpenHandler(({ url }) => {
    if (!gesture.take() || !(url === 'about:blank' || hostIn(hosts, url))) return { action: 'deny' }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        parent: window,
        autoHideMenuBar: true,
        webPreferences: webPreferences(partition(id))
      }
    }
  })
  contents.on('did-create-window', (child) => guard(child, id))
  // There is no address bar, so the title says whose page this is.
  window.on('page-title-updated', (event) => event.preventDefault())
  contents.on('did-navigate', (_event, url) => {
    if (!window.isDestroyed()) window.setTitle(siteName(url))
  })
}

/** What was saved, leaving out whatever makes no sense. The stores can always send it again. */
export function readSaved(text: string | null): Saved {
  const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  let raw: Record<string, unknown> = {}
  try {
    raw = object(JSON.parse(text ?? '{}'))
  } catch {
    // Damaged, so the user signs in again.
  }
  const saved: Saved = { accounts: {} }
  for (const id of STORE_ACCOUNT_IDS) {
    const account = object(object(raw['accounts'])[id])
    if (!Array.isArray(account['games'])) continue
    const games = account['games'].map(object).filter(
      (g) => g['store'] === id && [g['id'], g['appId'], g['title']].every((v) => typeof v === 'string')
    ) as unknown as ScannedGame[]
    saved.accounts[id] = { games, ...(account['expired'] === true ? { expired: true } : {}) }
  }
  return saved
}
