/**
 * Games owned on Battle.net and EA accounts. Neither store offers programs an official way to ask,
 * so this reads what their own websites and apps read. Free of Electron, so tests can import it.
 */
import type { ScannedGame, StoreAccountId } from '../../shared/types'
import { BNET_CODES } from './battlenet'
import { cleanTitle } from './local'

export interface StoreWeb {
  /** Opens a page as the signed-in user, and returns what it says and where it ended up. */
  page(url: string): Promise<{ url: string; status: number; text: string }>
  /** Sends a question to a store's server, without the user's cookies. */
  post(url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; text: string }>
}

/** The store wants the user to sign in again. */
export class SignedOut extends Error {}

export const OWNED: Record<StoreAccountId, (web: StoreWeb) => Promise<ScannedGame[]>> = {
  battlenet: battlenetGames,
  ea: eaGames
}

type Json = Record<string, unknown>
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : [])
const words = (value: unknown): string => (typeof value === 'string' ? value : '')

function parse(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' ? (value as Json) : null
  } catch {
    return null
  }
}

export const BNET_ACCOUNT = 'https://account.battle.net/oauth2/authorization/account-settings'
const BNET_API = 'https://account.battle.net/api/'

async function battlenetGames(web: StoreWeb): Promise<ScannedGame[]> {
  const ask = async (name: string): Promise<Json> => {
    const { url, status, text } = await web.page(BNET_API + name)
    if (status === 401 || status === 403 || !isBnetAccount(url)) throw new SignedOut()
    const answer = parse(text)
    if (!answer) throw new Error("Battle.net's answer made no sense to Obsidian. Try again later.")
    return answer
  }
  // Going through here renews the sign-in, or ends on the sign-in page when it has run out.
  if (!isBnetAccount((await web.page(BNET_ACCOUNT)).url)) throw new SignedOut()
  const accounts = await ask('games-and-subs')
  if (!Array.isArray(accounts['gameAccounts'])) throw new Error("Battle.net's answer had no games in it. Try again later.")
  const classics = await ask('classic-games').catch((err: unknown) => {
    if (err instanceof SignedOut) throw err
    return {} as Json // Only a few very old games, so don't lose the others over it.
  })

  const games = new Map<string, ScannedGame>()
  // One game can have several accounts, such as World of Warcraft's.
  for (const g of list(accounts['gameAccounts'])) {
    const code = fourLetters(g['titleId'])
    const title = cleanTitle(words(g['localizedGameName']))
    if (!code || !title) continue
    const uid = BNET_CODES.get(code) ?? code.toLowerCase()
    if (!games.has(uid)) {
      games.set(uid, { ...bnetGame(uid, title), installUri: `battlenet://${code}` })
    }
  }
  // These are only downloaded from the website. Their keys are in the answer too, and are left there.
  for (const g of list(classics['classicGames'])) {
    const title = cleanTitle(words(g['localizedGameName']))
    const uid = `classic-${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}`
    if (title && !games.has(uid)) games.set(uid, bnetGame(uid, title))
  }
  return [...games.values()]
}

const bnetGame = (uid: string, title: string): ScannedGame => ({
  id: `battlenet:${uid}`,
  store: 'battlenet',
  appId: uid,
  title,
  installed: false
})

const isBnetAccount = (url: string): boolean =>
  URL.canParse(url) && new URL(url).hostname === 'account.battle.net'

/** Battle.net numbers its games by the letters of their code: 5730135 is "WoW". */
export function fourLetters(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 0xffffffff) return null
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  const code = bytes.toString('latin1').replace(/^\0+/, '')
  return /^\w+$/.test(code) ? code : null
}

/** Gives out a short-lived pass while the user is signed in, and never shows a page. */
const EA_PASS =
  'https://accounts.ea.com/connect/auth?client_id=ORIGIN_JS_SDK&response_type=token&redirect_uri=nucleus%3Arest&prompt=none'
const EA_API = 'https://service-aggregation-layer.juno.ea.com/graphql'
const EA_AT_ONCE = 100
const EA_MAX_PAGES = 100

const EA_OWNED = `query owned($limit: Int, $next: String) {
  me {
    ownedGameProducts(
      locale: "DEFAULT", entitlementEnabled: true, storefronts: [EA], platforms: [PC],
      type: [DIGITAL_FULL_GAME, PACKAGED_FULL_GAME], paging: { limit: $limit, next: $next }
    ) {
      next
      items { originOfferId product { baseItem { gameType } } }
    }
  }
}`

const EA_DETAILS = `query details($offers: [String!]!) {
  legacyOffers(offerIds: $offers, locale: "DEFAULT") { offerId: id contentId }
  gameProducts(offerIds: $offers, locale: "DEFAULT") {
    items {
      originOfferId
      baseItem {
        title
        keyArt { largestImage { path } }
        packArt { largestImage { path } }
        primaryLogo { largestImage { path } }
      }
    }
  }
}`

async function eaGames(web: StoreWeb): Promise<ScannedGame[]> {
  const pass = parse((await web.page(EA_PASS)).text)
  const token = words(pass?.['access_token'])
  if (!token) {
    if (pass?.['error'] === 'login_required') throw new SignedOut()
    throw new Error("EA didn't let Obsidian in. Try again later.")
  }
  const ask = async (query: string, variables: Json): Promise<Json> => {
    const { status, text } = await web.post(EA_API, { Authorization: `Bearer ${token}` }, { query, variables })
    const answer = parse(text)
    // A list with parts missing would make owned games disappear, so take all of it or nothing.
    if (status !== 200 || !answer || answer['errors']) {
      throw new Error(`EA couldn't list your games (error ${status}). Try again later.`)
    }
    return object(answer['data'])
  }

  const offers = new Set<string>()
  let next: unknown = null
  for (let page = 0; page < EA_MAX_PAGES; page++) {
    const data = await ask(EA_OWNED, { limit: EA_AT_ONCE, next })
    const owned = object(object(data['me'])['ownedGameProducts'])
    if (!Array.isArray(owned['items'])) throw new Error("EA's answer had no games in it. Try again later.")
    for (const item of list(owned['items'])) {
      const isGame = object(object(item['product'])['baseItem'])['gameType'] === 'BASE_GAME'
      const offer = words(item['originOfferId'])
      if (isGame && offer) offers.add(offer)
    }
    if (!owned['next'] || owned['next'] === next) break
    next = owned['next']
  }

  const games = new Map<string, ScannedGame>()
  const all = [...offers]
  for (let at = 0; at < all.length; at += EA_AT_ONCE) {
    const data = await ask(EA_DETAILS, { offers: all.slice(at, at + EA_AT_ONCE) })
    const contents = new Map(list(data['legacyOffers']).map((o) => [words(o['offerId']), words(o['contentId'])]))
    for (const product of list(object(data['gameProducts'])['items'])) {
      const offer = words(product['originOfferId'])
      const about = object(product['baseItem'])
      const title = cleanTitle(words(about['title']))
      const appId = contents.get(offer) || offer
      if (!title || !/^[\w.:-]+$/.test(appId) || games.has(appId)) continue
      const art = (key: string): string | undefined => {
        const path = words(object(object(about[key])['largestImage'])['path'])
        return path.startsWith('https://') ? path : undefined
      }
      games.set(appId, {
        id: `ea:${appId}`,
        store: 'ea',
        appId,
        aliases: appId === offer ? undefined : [offer],
        title,
        installed: false,
        // Named after starting a game, but the EA app offers the download when it isn't there.
        installUri: `origin2://game/launch?offerIds=${encodeURIComponent(appId)}&autoDownload=1`,
        cover: art('packArt'),
        hero: art('keyArt'),
        logo: art('primaryLogo')
      })
    }
  }
  return [...games.values()]
}

const JOINED = new Set(['ea', 'battlenet', 'ubisoft'])
const plain = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * An account can know a game by another id than its installed copy does. This gives both the id of
 * the installed copy, as that is where the user's changes are kept. `links` are the pairs already
 * found, which hold after the game is uninstalled. `moves` are the ids whose changes now belong
 * under another one.
 */
export function joinOwned(
  games: ScannedGame[],
  links: Record<string, string>
): { games: ScannedGame[]; links: Record<string, string>; moves: [from: string, to: string][] } {
  const mine = games.filter((g) => JOINED.has(g.store))
  const here = mine.filter((g) => g.installPath)
  const owned = mine.filter((g) => !g.installPath)
  const idsOf = (g: ScannedGame): string[] => [g.appId, ...(g.aliases ?? [])]
  const sameTitle = (a: ScannedGame, b: ScannedGame): boolean =>
    a.store === b.store && plain(a.title) !== '' && plain(a.title) === plain(b.title)

  const matches = new Map<ScannedGame, string>()
  for (const g of owned) {
    const ids = new Set(idsOf(g))
    const near = here.filter((h) => h.store === g.store)
    const match = near.find((h) => h.id === g.id) ?? near.find((h) => idsOf(h).some((id) => ids.has(id)))
    if (match) matches.set(g, match.id)
  }
  // Different games can share a name, such as a remake, so a name only counts when there is one of each.
  const taken = new Set(matches.values())
  const byTitle = new Map<ScannedGame, string>()
  for (const g of owned) {
    if (matches.has(g) || owned.some((o) => o !== g && sameTitle(o, g))) continue
    const near = here.filter((h) => sameTitle(h, g))
    if (near.length === 1 && !taken.has(near[0]!.id)) byTitle.set(g, near[0]!.id)
  }

  const next = { ...links }
  const moves: [string, string][] = []
  const ids = new Map<ScannedGame, string>()
  for (const g of owned) {
    const known = Object.hasOwn(links, g.id) ? links[g.id] : undefined
    const match = matches.get(g) ?? byTitle.get(g)
    // A copy that proved to be another game's was only paired with this one by name.
    if (!match && known && taken.has(known)) {
      delete next[g.id]
      continue
    }
    const id = match ?? known ?? g.id
    if (id === g.id) continue
    ids.set(g, id)
    if (id === known) continue
    next[g.id] = id
    moves.push([g.id, id])
    // Installed again under another id, such as another language's.
    if (known && !games.some((other) => other.id === known)) moves.push([known, id])
  }
  return { games: games.map((g) => (ids.has(g) ? { ...g, id: ids.get(g)! } : g)), links: next, moves }
}
