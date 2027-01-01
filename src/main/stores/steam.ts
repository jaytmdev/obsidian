import { open, readdir, readFile, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { ScannedGame } from '../../shared/types'
import { regQuery } from '../exec'
import { parseRegQuery, parseVdf, vdfNode, vdfString, type VdfNode } from '../parse'
import { answers } from './local'

const STATE_INSTALLED = 4
const STATE_UPDATE_REQUIRED = 2
/** Shared runtimes that Steam lists beside real games. */
const NOT_GAMES = /^(Steamworks Common Redistributables|Steam Linux Runtime|Proton[ -])/

/** What Steam calls the other things it installs, such as Wallpaper Engine, SteamVR and servers. */
const NOT_GAME_TYPES = new Set(['application', 'tool', 'config', 'music', 'video', 'series', 'driver', 'hardware'])

type PlayHistory = Map<string, { minutes: number; last: number }>

export async function findSteam(): Promise<string | null> {
  let unanswered: unknown
  const reg = await regQuery('HKCU\\Software\\Valve\\Steam', []).catch((err: unknown) => {
    unanswered = err
    return ''
  })
  const fromReg = Object.values(parseRegQuery(reg))[0]?.['steampath']
  const usual = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam')
  for (const dir of [fromReg?.replaceAll('/', '\\'), usual]) {
    if (dir && (await stat(join(dir, 'steam.exe')).catch(() => null))) return dir
  }
  if (unanswered) throw unanswered // Steam may well be here, so don't say it isn't.
  return null
}

/** The app Steam says is running right now, or null. */
export async function steamRunningApp(): Promise<string | null> {
  const reg = parseRegQuery(await regQuery('HKCU\\Software\\Valve\\Steam', ['/v', 'RunningAppID']))
  const id = Number(Object.values(reg)[0]?.['runningappid'] ?? 0)
  return id ? String(id) : null
}

export async function scanSteam(): Promise<ScannedGame[]> {
  const steam = await findSteam()
  return steam ? scanSteamFolder(steam) : []
}

export async function scanSteamFolder(steam: string): Promise<ScannedGame[]> {
  const libraries = await libraryFolders(steam)
  // Playtime is nice to have, but not worth losing the games over.
  const played = await playHistory(steam).catch((): PlayHistory => new Map())
  const found = await Promise.all(libraries.map((lib) => scanLibrary(steam, lib, played)))
  const installed = found.flat()
  try {
    return await addOwned(steam, installed, played)
  } catch {
    // Valve changes these cache files without notice. What is installed matters more.
    return installed
  }
}

async function libraryFolders(steam: string): Promise<string[]> {
  const file = join(steam, 'steamapps', 'libraryfolders.vdf')
  const list = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return '' // Steam writes it the first time someone signs in.
    throw err
  })
  const vdf = parseVdf(list)
  const dirs = Object.values(vdfNode(vdf, 'libraryfolders') ?? {})
    .map((entry) => (typeof entry === 'object' ? vdfString(entry, 'path') : undefined))
    .filter((p): p is string => !!p)
  return dirs.length ? dirs : [steam]
}

async function scanLibrary(
  steam: string,
  library: string,
  played: PlayHistory
): Promise<ScannedGame[]> {
  if (!(await answers(library))) return []
  const apps = join(library, 'steamapps')
  // A library on an unplugged drive is still listed, so a missing folder is normal.
  const files = await readdir(apps).catch(() => [])
  const games = await Promise.all(
    files
      .filter((f) => /^appmanifest_\d+\.acf$/.test(f))
      .map(async (f): Promise<ScannedGame | null> => {
        const text = await readFile(join(apps, f), 'utf8').catch(() => '')
        const app = vdfNode(parseVdf(text), 'AppState')
        const appId = vdfString(app, 'appid')
        const title = vdfString(app, 'name')
        if (!appId || !/^\d+$/.test(appId) || !title || NOT_GAMES.test(title)) return null
        const flags = Number(vdfString(app, 'StateFlags') ?? 0)
        const history = played.get(appId)
        const lastPlayed = Math.max(Number(vdfString(app, 'LastPlayed') ?? 0), history?.last ?? 0)
        const installed = (flags & STATE_INSTALLED) !== 0
        return {
          id: `steam:${appId}`,
          store: 'steam',
          appId,
          title,
          installed,
          installUri: installed ? undefined : installUri(appId),
          updateAvailable: (flags & STATE_UPDATE_REQUIRED) !== 0,
          installPath: gameFolder(join(apps, 'common'), vdfString(app, 'installdir') ?? ''),
          exe: join(steam, 'steam.exe'),
          sizeBytes: Number(vdfString(app, 'SizeOnDisk') ?? 0),
          updatedAt: Number(vdfString(app, 'lastupdated') ?? 0) * 1000,
          storePlaytimeMin: history?.minutes ?? 0,
          storeLastPlayed: lastPlayed * 1000,
          ...(await findArt(steam, appId))
        }
      })
  )
  return games.filter((g): g is ScannedGame => g !== null)
}

/** The user whose local config was written last, which is the one signed in. Named by its folder in userdata. */
export async function steamUser(steam: string): Promise<{ id: string; config: string } | null> {
  const users = await readdir(join(steam, 'userdata')).catch(() => [])
  const configs = await Promise.all(
    users.map(async (id) => {
      const config = join(steam, 'userdata', id, 'config', 'localconfig.vdf')
      return { id, config, mtime: (await stat(config).catch(() => null))?.mtimeMs ?? 0 }
    })
  )
  const newest = configs.filter((c) => c.mtime).sort((a, b) => b.mtime - a.mtime)[0]
  return newest ? { id: newest.id, config: newest.config } : null
}

/** Playtime lives in the signed-in user's local config. */
async function playHistory(steam: string): Promise<PlayHistory> {
  const history: PlayHistory = new Map()
  const newest = await steamUser(steam)
  if (!newest) return history
  const vdf = parseVdf(await readFile(newest.config, 'utf8'))
  const apps = vdfNode(vdf, 'UserLocalConfigStore', 'Software', 'Valve', 'Steam', 'apps')
  for (const [id, app] of Object.entries(apps ?? {})) {
    if (typeof app !== 'object') continue
    const node: VdfNode = app
    history.set(id, {
      minutes: Number(vdfString(node, 'Playtime') ?? 0),
      last: Number(vdfString(node, 'LastPlayed') ?? 0)
    })
  }
  return history
}

/** Steam keeps art either directly in the app's cache folder or in hashed subfolders. */
async function findArt(
  steam: string,
  appId: string
): Promise<Pick<ScannedGame, 'cover' | 'hero' | 'logo'>> {
  const dir = join(steam, 'appcache', 'librarycache', appId)
  const files = await readdir(dir, { recursive: true }).catch(() => [])
  const pick = (...names: string[]): string | undefined => {
    for (const name of names) {
      const hit = files.find((f) => f.split(/[\\/]/).at(-1) === name)
      if (hit) return join(dir, hit)
    }
    return undefined
  }
  return {
    cover: pick('library_600x900.jpg', 'library_capsule.jpg'),
    hero: pick('library_hero.jpg', 'library_header.jpg', 'header.jpg'),
    logo: pick('logo.png')
  }
}

/** Undefined when the name leads out of the library, as only a tampered file would. */
const gameFolder = (common: string, name: string): string | undefined =>
  name.split(/[\\/]/).includes('..') ? undefined : join(common, name)

const installUri = (appId: string): string => `steam://install/${appId}`

/**
 * Adds owned games that aren't installed, and store details for those that are. Steam caches
 * the packages behind an account's licences in packageinfo.vdf, and names each app in appinfo.
 */
async function addOwned(steam: string, installed: ScannedGame[], played: PlayHistory): Promise<ScannedGame[]> {
  const cached = await readFile(join(steam, 'appcache', 'packageinfo.vdf')).catch(() => null)
  let owned = new Set<number>()
  try {
    if (cached) owned = ownedApps(parsePackageInfo(cached))
  } catch {
    // Store details can still be added to the installed games.
  }
  if ((await accountCount(steam)) > 1) {
    // The cache is shared by every account on this PC, so keep only what this one has used.
    owned = new Set([...owned].filter((id) => played.has(String(id))))
  }
  const have = new Set(installed.map((g) => Number(g.appId)))
  const info = await readAppInfo(join(steam, 'appcache'), new Set([...owned, ...have]))

  const known = installed.flatMap((g): ScannedGame[] => {
    const app = info.get(Number(g.appId))
    if (!app) return [g]
    if (NOT_GAME_TYPES.has(text(node(app, 'common'), 'type')?.toLowerCase() ?? '')) return []
    const details = appDetails(app)
    return [{ ...details, ...g, cover: g.cover ?? details.cover }]
  })
  const rest = [...owned].filter((id) => !have.has(id) && isInstallableGame(info.get(id)))
  const more = await Promise.all(
    rest.map(async (id): Promise<ScannedGame> => {
      const app = info.get(id)!
      const appId = String(id)
      const details = appDetails(app)
      const art = await findArt(steam, appId)
      const history = played.get(appId)
      return {
        id: `steam:${appId}`,
        store: 'steam',
        appId,
        title: text(node(app, 'common'), 'name')!,
        installed: false,
        installUri: installUri(appId),
        storePlaytimeMin: history?.minutes ?? 0,
        storeLastPlayed: (history?.last ?? 0) * 1000,
        ...details,
        ...art,
        cover: art.cover ?? details.cover
      }
    })
  )
  return [...known, ...more]
}

async function accountCount(steam: string): Promise<number> {
  const vdf = parseVdf(await readFile(join(steam, 'config', 'loginusers.vdf'), 'utf8').catch(() => ''))
  return Object.keys(vdfNode(vdf, 'users') ?? {}).length
}

/** A node of Valve's binary KeyValues format. Keys are lower-cased. */
export interface KvNode {
  [key: string]: string | number | KvNode
}

const node = (from: KvNode | undefined, key: string): KvNode | undefined => {
  const value = from?.[key]
  return typeof value === 'object' ? value : undefined
}
const text = (from: KvNode | undefined, key: string): string | undefined => {
  const value = from?.[key]
  return typeof value === 'object' || value === undefined || value === '' ? undefined : String(value)
}

/** Reads one tree and says where it ended. Newer files hold keys as numbers into a string table. */
export function parseBinaryKv(buf: Buffer, start: number, strings?: string[]): { root: KvNode; end: number } {
  let at = start
  const cstring = (): string => {
    const end = buf.indexOf(0, at)
    if (end < 0) throw new Error('Steam data ended early.')
    const value = buf.toString('utf8', at, end)
    at = end + 1
    return value
  }
  const root: KvNode = {}
  const stack = [root]
  for (;;) {
    const type = buf.readUInt8(at++)
    if (type === 8 || type === 11) {
      stack.pop()
      if (stack.length === 0) return { root, end: at }
      continue
    }
    let key: string | undefined
    if (strings) {
      key = strings[buf.readUInt32LE(at)]
      at += 4
    } else key = cstring()
    if (key === undefined) throw new Error('Steam data names a string it does not have.')
    key = key.toLowerCase()
    const top = stack[stack.length - 1]!
    if (type === 0) {
      const child: KvNode = {}
      top[key] = child
      stack.push(child)
    } else if (type === 1) top[key] = cstring()
    else if (type === 2 || type === 4 || type === 6) {
      top[key] = buf.readInt32LE(at)
      at += 4
    } else if (type === 3) {
      top[key] = buf.readFloatLE(at)
      at += 4
    } else if (type === 7 || type === 10) {
      top[key] = String(buf.readBigUInt64LE(at))
      at += 8
    } else throw new Error(`Steam data has an unknown type, ${type}.`)
  }
}

export function parsePackageInfo(buf: Buffer): KvNode[] {
  // Version 40 added an eight-byte token to each record.
  const version = buf.readUInt32LE(0)
  if (version !== 0x06565527 && version !== 0x06565528) throw new Error('Unknown package cache version.')
  const header = version === 0x06565528 ? 36 : 28
  const packages: KvNode[] = []
  for (let at = 8; buf.readUInt32LE(at) !== 0xffffffff; ) {
    const { root, end } = parseBinaryKv(buf, at + header)
    const body = Object.values(root)[0]
    if (typeof body === 'object') packages.push(body)
    at = end
  }
  return packages
}

/** Apps in packages that are really kept. Trials and subscriptions run out without a trace here. */
export function ownedApps(packages: KvNode[]): Set<number> {
  const owned = new Set<number>()
  for (const p of packages) {
    // Package 0 is what every account has: tools, servers and Steam's own parts.
    if (!Number(p['packageid'])) continue
    const extra = node(p, 'extended')
    const temporary = ['freeweekend', 'timedtrialminutes', 'mastersubscriptionappid', 'betatesterpackage']
    if (temporary.some((key) => Number(extra?.[key] ?? 0))) continue
    for (const id of Object.values(node(p, 'appids') ?? {})) if (Number(id)) owned.add(Number(id))
  }
  return owned
}

function isInstallableGame(app: KvNode | undefined): boolean {
  const common = node(app, 'common')
  // This one check leaves out tools, DLC, demos, soundtracks, videos and playtests.
  if (text(common, 'type')?.toLowerCase() !== 'game' || !text(common, 'name')) return false
  const systems = text(common, 'oslist')
  if (systems && !systems.split(',').includes('windows')) return false
  const state = text(common, 'releasestate')?.toLowerCase()
  if (state && state !== 'released') return false
  if (Number(common!['steam_release_date'] ?? 0) * 1000 > Date.now()) return false
  return !Number(node(app, 'extended')?.['visibleonlywheninstalled'] ?? 0)
}

/** Steam's genre numbers, as its store names them. */
const GENRES: Record<string, string> = {
  1: 'Action', 2: 'Strategy', 3: 'RPG', 4: 'Casual', 9: 'Racing', 18: 'Sports', 23: 'Indie',
  25: 'Adventure', 28: 'Simulation', 29: 'Massively Multiplayer', 37: 'Free To Play',
  51: 'Animation & Modeling', 53: 'Design & Illustration', 55: 'Photo Editing', 57: 'Utilities',
  58: 'Video Production', 70: 'Early Access'
}
const ASSETS = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps'

function appDetails(app: KvNode): Pick<ScannedGame, 'genres' | 'releasedAt' | 'developer' | 'cover'> {
  const common = node(app, 'common')
  const genres = Object.values(node(common, 'genres') ?? {})
    .map((id) => GENRES[String(id)])
    .filter((g): g is string => !!g)
  const released = Number(common?.['steam_release_date'] ?? 0) || Number(common?.['original_release_date'] ?? 0)
  const capsule = node(node(node(common, 'library_assets_full'), 'library_capsule'), 'image')
  const file = text(capsule, 'english') ?? Object.values(capsule ?? {})[0]
  const appId = Number(app['appid'] ?? common?.['gameid'])
  return {
    genres: genres.length ? genres : undefined,
    releasedAt: released ? released * 1000 : undefined,
    developer: text(node(app, 'extended'), 'developer'),
    cover:
      appId && typeof file === 'string' && /^(?!.*\.\.)[\w./-]+$/.test(file)
        ? `${ASSETS}/${appId}/${file}`
        : undefined
  }
}

/** Finds the wanted apps, from the folder newer clients use or the single file older ones do. */
async function readAppInfo(appcache: string, wanted: Set<number>): Promise<Map<number, KvNode>> {
  const found = new Map<number, KvNode>()
  if (wanted.size === 0) return found
  const dir = join(appcache, 'appinfo')
  const shards = (await readdir(dir).catch(() => [])).filter((f) => /^appinfo_[0-9a-f]+\.vdf$/i.test(f))
  await Promise.all(
    shards.map(async (f) => {
      try {
        for (const [id, app] of parseAppInfoShard(await readFile(join(dir, f)), wanted)) found.set(id, app)
      } catch {
        // Steam may be writing this one. The rest are still good.
      }
    })
  )
  const missing = new Set([...wanted].filter((id) => !found.has(id)))
  const file = missing.size ? await open(join(appcache, 'appinfo.vdf')).catch(() => null) : null
  try {
    if (file) await readAppInfoFile(file, missing, found)
  } catch {
    // Keep whatever was read before the trouble.
  } finally {
    await file?.close()
  }
  return found
}

/**
 * One of the files in appcache/appinfo: a 44-byte header, an index, a string table, then data.
 * Index records state their own length, as some carry extra fields.
 */
export function parseAppInfoShard(buf: Buffer, wanted: Set<number>): Map<number, KvNode> {
  if (buf.readUInt32LE(0) !== 0x0756442a) throw new Error('Unknown app cache version.')
  const count = buf.readUInt32LE(16)
  const table = 44 + buf.readUInt32LE(20)
  const data = table + buf.readUInt32LE(28)
  const found = new Map<number, KvNode>()
  let strings: string[] | null = null
  for (let i = 0, at = 44; i < count; i++) {
    const id = buf.readUInt32LE(at)
    const offset = buf.readUInt32LE(at + 4)
    if (wanted.has(id)) {
      strings ??= buf.toString('utf8', table, data).split('\0')
      const { root } = parseBinaryKv(buf, data + offset + 20, strings) // A 20-byte hash comes first.
      found.set(id, node(root, 'appinfo') ?? root)
    }
    at += 16 + buf.readUInt32LE(at + 12)
  }
  return found
}

/** The single appinfo.vdf can be hundreds of MB, so step over apps nobody asked about. */
export async function readAppInfoFile(
  file: FileHandle,
  wanted: Set<number>,
  found: Map<number, KvNode>,
  windowBytes = 4 * 1024 * 1024
): Promise<void> {
  let window: Buffer = Buffer.alloc(0)
  let windowAt = 0
  const bytes = async (at: number, length: number): Promise<Buffer> => {
    if (at < windowAt || at + length > windowAt + window.length) {
      const next = Buffer.alloc(Math.max(length, windowBytes))
      const { bytesRead } = await file.read(next, 0, next.length, at)
      window = next.subarray(0, bytesRead)
      windowAt = at
      if (bytesRead < length) throw new Error('Steam data ended early.')
    }
    return window.subarray(at - windowAt, at - windowAt + length)
  }

  const version = (await bytes(0, 4)).readUInt32LE(0) - 0x07564400
  if (version < 0x27 || version > 0x29) throw new Error('Unknown app cache version.')
  let at = 8
  let strings: string[] | undefined
  if (version === 0x29) {
    const table = Number((await bytes(8, 8)).readBigUInt64LE(0))
    const { size } = await file.stat()
    if (table > size) throw new Error('Steam data ended early.')
    strings = (await bytes(table, size - table)).toString('utf8', 4).split('\0')
    at = 16
  }
  const header = version === 0x27 ? 40 : 60
  let left = wanted.size
  while (left > 0) {
    const id = (await bytes(at, 4)).readUInt32LE(0)
    if (id === 0) return
    const size = (await bytes(at + 4, 4)).readUInt32LE(0)
    if (wanted.has(id)) {
      const { root } = parseBinaryKv(await bytes(at + 8 + header, size - header), 0, strings)
      found.set(id, node(root, 'appinfo') ?? root)
      left--
    }
    at += 8 + size
  }
}
