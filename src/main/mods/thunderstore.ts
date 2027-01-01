/**
 * Thunderstore: which of its communities a game belongs to, what packages that community has, and
 * where a package's files go. Its list of games (the "ecosystem schema") says, for each game, which
 * mod loader it uses and how mod managers lay out a package's files.
 *
 * Mod managers install into a profile folder of their own and start the game with that folder
 * named. Obsidian installs into the game's folder itself, which is only the same thing for loaders
 * that live there: BepInEx and MelonLoader. Other games are left alone.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isObject } from '../data'
import { download, fetchChunks, fetchJson, type Fetch, type Source } from './download'
import { entryPath, ModError, pathKey } from './paths'
import { MOD_PAGE as PAGE, type ModSort } from '../../shared/mods'
import type { Placed } from './place'

export const SCHEMA_URL = 'https://thunderstore.io/api/experimental/schema/dev/latest/'
const HOSTS = ['*.thunderstore.io']
const SCHEMA_BYTES_MAX = 64 * 1024 ** 2
/** The list of a large community is well over a hundred megabytes, as it holds every version of every package. */
const LIST_BYTES_MAX = 768 * 1024 ** 2
const PACKAGE_BYTES_MAX = 2 * 1024 ** 3
const SCHEMA_FRESH_MS = 24 * 60 * 60_000
const LIST_FRESH_MS = 60 * 60_000
/** Loaders that sit in the game's own folder, so a profile's layout is the game's layout. */
const SUPPORTED_LOADERS = ['bepinex', 'melonloader', 'recursive-melonloader']
/**
 * MelonLoader since 0.7 gives each mod a folder of its own. Thunderstore's list has no rules for that, as there is
 * only this one way. MelonLoader passes over a folder without a manifest.json, so here that is part of the mod.
 */
const FOLDER_LOADER = 'recursive-melonloader'
const FOLDER_RULES: Rule[] = [
  { route: 'Mods', leaf: '', tracking: 'subdir-no-flatten', isDefault: true, extensions: [] },
  { route: 'UserData', leaf: 'userdata', tracking: 'subdir-no-flatten', isDefault: false, extensions: [], top: true }
]
export const MELON_LOADER = 'LavaGang-MelonLoader'
/** What every package has for the site, which is no part of the mod. */
const PACKAGE_FILES = ['manifest.json', 'icon.png', 'readme.md', 'changelog.md']
const MAX_DEPENDENCIES = 300

export const thunderstoreSource = (version: string): Source => ({
  name: 'Thunderstore', hosts: HOSTS, headers: { 'User-Agent': `Obsidian-Launcher/${version}` }
})

// The list of games.

export type Tracking = 'subdir' | 'subdir-no-flatten' | 'state' | 'none'

/** Where one kind of file of a package goes, inside the game's folder. */
export interface Rule {
  route: string
  /** The last part of the route, in small letters: a folder of this name in a package means this rule. */
  leaf: string
  /** Only a folder at the top of the package means this rule. */
  top?: true
  tracking: Tracking
  extensions: string[]
  isDefault: boolean
}

export interface LoaderPack {
  /** Owner-Name */
  id: string
  /** The folder in the pack whose contents go into the game's folder, or '' for all of it. */
  rootFolder: string
}

export interface Community {
  slug: string
  name: string
  loader: string
  /** Where its list of packages is. */
  listUrl: string
  exeNames: string[]
  rules: Rule[]
  /** Each mod has a folder of its own, which the loader knows by the manifest.json in it. */
  folders?: true
  exclusions: string[]
  /** Store ids of the game: platform and identifier. */
  ids: { platform: string; id: string }[]
  /** Set when Obsidian can't install for this game, and why. */
  unsupported?: string
}

export interface Ecosystem {
  communities: Community[]
  loaderPacks: LoaderPack[]
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const safeRoute = (value: unknown): string | null => {
  try {
    return typeof value === 'string' && entryPath(value) === value.replaceAll('\\', '/').replace(/\/$/, '') ? entryPath(value) : null
  } catch {
    return null
  }
}

/** Flattens the rules of a game, with each nested one under its parent's route. Null when one of them is beyond Obsidian. */
function readRules(raw: unknown, under = ''): Rule[] | null {
  const rules: Rule[] = []
  for (const entry of list(raw)) {
    if (!isObject(entry)) return null
    const route = safeRoute(under ? `${under}/${text(entry['route'])}` : entry['route'])
    const tracking = text(entry['trackingMethod']) || 'subdir'
    if (route === null || !['subdir', 'subdir-no-flatten', 'state', 'none'].includes(tracking)) return null
    rules.push({
      route, leaf: pathKey(route.slice(route.lastIndexOf('/') + 1)), tracking: tracking as Tracking, isDefault: entry['isDefaultLocation'] === true,
      extensions: list(entry['defaultFileExtensions']).filter((e): e is string => typeof e === 'string' && !!e).map(pathKey)
    })
    const nested = readRules(entry['subRoutes'], route)
    if (nested === null) return null
    rules.push(...nested)
  }
  return rules
}

/** Reads the schema, leaving out what makes no sense. Throws when it isn't one at all. */
export function readEcosystem(raw: unknown): Ecosystem {
  if (!isObject(raw) || !isObject(raw['games'])) throw new ModError("Thunderstore's list of games wasn't what Obsidian expected. Try again later.")
  const communities: Community[] = []
  for (const [key, game] of Object.entries(raw['games'])) {
    if (!isObject(game)) continue
    // One entry for each way of running the game. Servers are no use here.
    const profile = list(game['r2modman']).find((p): p is Record<string, unknown> => isObject(p) && (p['gameInstanceType'] ?? 'game') === 'game')
    if (!profile) continue
    const listUrl = text(profile['packageIndex'])
    const slug = /\/c\/([a-z0-9-]+)\//.exec(listUrl)?.[1] ?? (/^[a-z0-9-]+$/.test(key) ? key : '')
    if (!slug) continue
    const meta = isObject(game['meta']) ? game['meta'] : isObject(profile['meta']) ? profile['meta'] : {}
    const loader = text(profile['packageLoader'])
    const rules = loader === FOLDER_LOADER ? FOLDER_RULES : readRules(profile['installRules'])
    const ids = [...list(game['distributions']), ...list(profile['distributions'])]
      .filter(isObject).map((d) => ({ platform: text(d['platform']), id: text(d['identifier']) })).filter((d) => d.platform && d.id)
    communities.push({
      slug, name: text(meta['displayName']) || slug, loader, ids, rules: rules ?? [],
      ...(loader === FOLDER_LOADER && { folders: true as const }),
      listUrl: `https://thunderstore.io/c/${slug}/api/v1/package/`,
      exeNames: list(profile['exeNames']).filter((e): e is string => typeof e === 'string' && /^[^\\/:*?"<>|]+$/.test(e)),
      exclusions: list(profile['relativeFileExclusions']).filter((e): e is string => typeof e === 'string').map(pathKey),
      ...(!SUPPORTED_LOADERS.includes(loader) ? { unsupported: 'loader' } : rules === null || !rules.length ? { unsupported: 'rules' } : {})
    })
  }
  const loaderPacks = list(raw['modloaderPackages']).filter(isObject).flatMap((p) => {
    const rootFolder = text(p['rootFolder']) === '' ? '' : safeRoute(p['rootFolder'])
    return PACKAGE_ID.test(text(p['packageId'])) && rootFolder !== null ? [{ id: text(p['packageId']), rootFolder }] : []
  })
  return { communities, loaderPacks }
}

/** A name without its capitals, accents, signs and trade marks. */
export const plainTitle = (title: string): string => title.replace(/[\u2122\u00ae\u00a9]/g, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '')
const PLATFORMS: Partial<Record<string, string>> = { steam: 'steam', epic: 'epic-games-store', xbox: 'xbox-game-pass' }

/** The community of a game: by the store's own id where the schema has it, else by a name that is exactly the same. */
export function communityFor(ecosystem: Ecosystem, game: { store: string; appId: string; title: string }): Community | null {
  const platform = PLATFORMS[game.store]
  const byId = platform && ecosystem.communities.find((c) => c.ids.some((d) => d.platform === platform && d.id === game.appId))
  if (byId) return byId
  const title = plainTitle(game.title)
  const named = title ? ecosystem.communities.filter((c) => plainTitle(c.name) === title) : []
  return named.length === 1 ? named[0]! : null
}

// Where a package's files go.

/**
 * Gives each file of a package its place, by the game's rules. A folder named like the end of a
 * rule's route sends what is in it there. Other files go by their ending, or to the default place.
 */
export function route(files: string[], community: Pick<Community, 'rules' | 'exclusions' | 'folders'>, packageId: string, needs: readonly string[] = []): Placed[] {
  // A dependency-only pack has an installed record, but owns none of its dependencies' files.
  const keys = files.map(pathKey)
  if (needs.length && keys.includes('manifest.json') && keys.every((key) => PACKAGE_FILES.includes(key))) return []
  const { rules } = community
  const fallback = rules.find((r) => r.isDefault)
  const placed = new Map<string, Placed>()
  for (const entry of files) {
    const key = pathKey(entry)
    const known = community.folders && key === 'manifest.json'
    if (community.exclusions.includes(key) || (PACKAGE_FILES.includes(key) && !known)) continue
    const parts = entry.split('/')
    const name = parts.at(-1)!
    let rule: Rule | undefined
    let rest = ''
    for (let i = 0; i < parts.length - 1 && !rule; i++) {
      rule = rules.find((r) => r.leaf === pathKey(parts[i]!) && (!r.top || i === 0))
      rest = parts.slice(i + 1).join('/')
    }
    if (!rule) {
      // The longest ending wins, so that ".plugin.dll" can go elsewhere than ".dll".
      const byEnding = rules.flatMap((r) => r.extensions.filter((e) => pathKey(name).endsWith(e)).map((e) => ({ r, e })))
        .sort((a, b) => b.e.length - a.e.length)[0]
      rule = byEnding?.r ?? fallback
      if (!rule) continue
      rest = rule.tracking === 'subdir' ? name : entry
    }
    const own = rule.tracking === 'subdir' || rule.tracking === 'subdir-no-flatten'
    const path = entryPath(own ? `${rule.route}/${packageId}/${rest}` : `${rule.route}/${rest}`)
    // Two files flattened to one name: the later one stays, as in a mod manager.
    placed.set(pathKey(path), { entry, path, ...(rule.tracking === 'none' && { soft: true }) })
  }
  if (![...placed.values()].some((p) => pathKey(p.entry) !== 'manifest.json')) throw new ModError("That package has no files for the game's folder.")
  return [...placed.values()]
}

/** The same for a mod loader's own package, which goes into the game's folder as it is. */
export function routeLoader(files: string[], pack: LoaderPack): Placed[] {
  const placed = files.flatMap((entry) => {
    if (pack.rootFolder) return entry.startsWith(`${pack.rootFolder}/`) ? [{ entry, path: entry.slice(pack.rootFolder.length + 1) }] : []
    return PACKAGE_FILES.includes(pathKey(entry)) ? [] : [{ entry, path: entry }]
  })
  if (!placed.length) throw new ModError("That mod loader's package isn't laid out the way Thunderstore says, so Obsidian left it alone.")
  return placed
}

// The packages of a community.

const PACKAGE_ID = /^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/
const VERSION = /^\d+\.\d+\.\d+$/

/** The newest version of a package, which is the one Obsidian installs. */
export interface Package {
  /** Owner-Name */
  id: string
  owner: string
  name: string
  version: string
  description: string
  icon: string
  /** Owner-Name of each package it needs. */
  needs: string[]
  url: string
  bytes: number
  downloads: number
  rating: number
  deprecated: boolean
  nsfw: boolean
  updated: number
  /** Missing in a list that an older Obsidian kept. */
  categories?: string[]
}

/** One package as the list has it, or null when it has no version Obsidian could install. */
export function readPackage(raw: unknown): Package | null {
  if (!isObject(raw)) return null
  const versions = list(raw['versions']).filter(isObject)
  // Newest first in the list, and only ones that are still offered.
  const latest = versions.find((v) => v['is_active'] !== false)
  const id = text(raw['full_name'])
  if (!latest || !PACKAGE_ID.test(id) || !VERSION.test(text(latest['version_number']))) return null
  const bytes = latest['file_size']
  const url = text(latest['download_url'])
  if (!Number.isSafeInteger(bytes) || (bytes as number) <= 0 || !url.startsWith('https://')) return null
  const needs = list(latest['dependencies']).flatMap((d) => {
    const owner = typeof d === 'string' ? /^([A-Za-z0-9_]+-[A-Za-z0-9_]+)-\d+\.\d+\.\d+$/.exec(d)?.[1] : undefined
    return owner ? [owner] : []
  })
  const icon = text(latest['icon'])
  return {
    id, owner: text(raw['owner']), name: text(raw['name']), version: text(latest['version_number']), needs, url, bytes: bytes as number,
    description: text(latest['description']).slice(0, 300), icon: icon.startsWith('https://') ? icon : '',
    downloads: versions.reduce((sum, v) => sum + (typeof v['downloads'] === 'number' ? v['downloads'] : 0), 0),
    categories: list(raw['categories']).flatMap((c) => (typeof c === 'string' && c.trim() ? [c.trim().slice(0, 60)] : [])).slice(0, 20),
    rating: typeof raw['rating_score'] === 'number' ? raw['rating_score'] : 0,
    deprecated: raw['is_deprecated'] === true, nsfw: raw['has_nsfw_content'] === true, updated: Date.parse(text(raw['date_updated'])) || 0
  }
}

/** For what Obsidian wrote itself and reads back. */
function isPackage(p: unknown): p is Package {
  return isObject(p) && PACKAGE_ID.test(text(p['id'])) && VERSION.test(text(p['version'])) && Array.isArray(p['needs']) &&
    p['needs'].every((n) => typeof n === 'string') && Number.isSafeInteger(p['bytes']) && typeof p['downloads'] === 'number' &&
    ['owner', 'name', 'description', 'icon', 'url'].every((key) => typeof p[key] === 'string') &&
    (p['categories'] === undefined || (Array.isArray(p['categories']) && p['categories'].every((c) => typeof c === 'string')))
}

/**
 * Cuts a JSON list that arrives in pieces into its items, so a list of any length is read one small
 * item at a time and never as one huge text.
 */
export class ItemSplitter {
  private depth = 0
  private inString = false
  private escaped = false
  private item: Buffer[] = []
  private started = false

  constructor(private readonly onItem: (text: string) => void, private readonly itemBytesMax = 8 * 1024 ** 2) {}

  push(chunk: Uint8Array): void {
    let from = 0
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i]!
      if (this.inString) {
        if (this.escaped) this.escaped = false
        else if (byte === 0x5c) this.escaped = true
        else if (byte === 0x22) this.inString = false
        continue
      }
      if (byte === 0x22) this.inString = true
      else if (byte === 0x7b || byte === 0x5b) {
        // The list itself is depth one. An item starts at depth two.
        if (++this.depth === 2) from = i
        if (this.depth === 1 && byte !== 0x5b && !this.started) throw new ModError("Thunderstore's list of packages wasn't what Obsidian expected.")
        this.started = true
      } else if (byte === 0x7d || byte === 0x5d) {
        if (--this.depth === 1) {
          this.item.push(Buffer.from(chunk.subarray(from, i + 1)))
          this.onItem(Buffer.concat(this.item).toString('utf8'))
          this.item = []
          from = i + 1
        }
      }
    }
    if (this.depth >= 2) {
      this.item.push(Buffer.from(chunk.subarray(from)))
      if (this.item.reduce((sum, part) => sum + part.length, 0) > this.itemBytesMax) throw new ModError("Thunderstore's list of packages wasn't what Obsidian expected.")
    }
  }

  /** Whether the list was closed, which a download that was cut short isn't. */
  get complete(): boolean {
    return this.started && this.depth === 0 && !this.inString
  }
}

/**
 * What to install for a package: itself and everything it needs, the needed ones first. Each is the
 * newest version, as a mod manager would take. Packages that need each other are each taken once.
 */
export function resolve(packages: ReadonlyMap<string, Package>, id: string): Package[] {
  const order: Package[] = []
  const seen = new Set<string>()
  const visit = (at: string, neededBy: string | null): void => {
    if (seen.has(at)) return
    seen.add(at)
    const found = packages.get(at)
    if (!found) {
      throw new ModError(neededBy === null ? 'Thunderstore no longer has that package.' : `${neededBy} needs ${at}, which Thunderstore doesn't have for this game.`)
    }
    if (seen.size > MAX_DEPENDENCIES) throw new ModError('That package needs more other packages than Obsidian installs in one go.')
    for (const need of found.needs) visit(need, found.id)
    order.push(found)
  }
  visit(id, null)
  return order
}

/**
 * Where mods have folders of their own, many don't say that they need MelonLoader, and would do nothing without it.
 * So it comes along, unless the game already has one.
 */
export function withLoader(order: Package[], packages: ReadonlyMap<string, Package>, community: Pick<Community, 'folders'>, hasLoader: boolean): Package[] {
  const loader = packages.get(MELON_LOADER)
  return !community.folders || hasLoader || !loader || order.some((p) => p.id === MELON_LOADER) ? order : [loader, ...order]
}

/** Whether a version is newer than another. Both are three numbers. */
export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if ((a![i] ?? 0) !== (b![i] ?? 0)) return (a![i] ?? 0) > (b![i] ?? 0)
  return false
}

export interface SearchResult {
  total: number
  packages: Package[]
}

/** What packages are filed under, the most used first. */
export function categoriesOf(packages: ReadonlyMap<string, Package>): string[] {
  const counts = new Map<string, number>()
  for (const p of packages.values()) if (!p.nsfw && !p.deprecated) for (const c of p.categories ?? []) counts.set(c, (counts.get(c) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name).slice(0, 60)
}

const ORDERS: Record<ModSort, (p: Package) => number> = { downloads: (p) => p.downloads, updated: (p) => p.updated || 0, rated: (p) => p.rating || 0 }

/** The packages that match, in the order asked for. Deprecated ones only show when asked for by name. */
export function search(
  packages: ReadonlyMap<string, Package>, query: string, page: number, loaderPacks: string[] = [], sort: ModSort = 'downloads', category = ''
): SearchResult {
  const by = ORDERS[sort]
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = [...packages.values()].filter((p) => {
    if (p.nsfw || (p.deprecated && !words.length) || loaderPacks.includes(p.id)) return false
    if (category && !p.categories?.includes(category)) return false
    const where = `${p.name} ${p.owner} ${p.description}`.toLowerCase().replaceAll('_', ' ')
    return words.every((w) => where.includes(w.replaceAll('_', ' ')))
  }).sort((a, b) => by(b) - by(a) || b.downloads - a.downloads || a.id.localeCompare(b.id))
  const at = Math.max(0, Math.floor(page)) * PAGE
  return { total: found.length, packages: found.slice(at, at + PAGE) }
}

// Asking Thunderstore, and remembering its answers.

interface Cached<T> {
  at: number
  value: T
}

export class Thunderstore {
  private ecosystem: Cached<Ecosystem> | null = null
  /** The last community looked at. Its list is large, so only one is held. */
  private packages: (Cached<Map<string, Package>> & { slug: string }) | null = null
  private readonly loading = new Map<string, Promise<unknown>>()
  private readonly source: Source

  /** @param dir Where answers are kept between starts, and downloads while they are checked. */
  constructor(private readonly dir: string, private readonly fetchIt: Fetch, version: string, private readonly now: () => number = () => Date.now()) {
    this.source = thunderstoreSource(version)
  }

  /** One request at a time for each thing, however often the page asks. */
  private once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const going = this.loading.get(key) as Promise<T> | undefined
    if (going) return going
    const started = work().finally(() => this.loading.delete(key))
    this.loading.set(key, started)
    return started
  }

  private async readCache<T>(name: string): Promise<Cached<T> | null> {
    try {
      const saved: unknown = JSON.parse(await readFile(join(this.dir, name), 'utf8'))
      return isObject(saved) && typeof saved['at'] === 'number' && saved['at'] <= this.now() ? (saved as unknown as Cached<T>) : null
    } catch {
      return null
    }
  }

  private async writeCache(name: string, cached: Cached<unknown>): Promise<void> {
    const file = join(this.dir, name)
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(`${file}.tmp`, JSON.stringify(cached))
      await rename(`${file}.tmp`, file)
    } catch (err) {
      console.error('Could not keep an answer from Thunderstore:', err) // It is asked again next time.
    }
  }

  /** The list of games. A day old at most, unless Thunderstore can't be reached, when an older one still does. */
  games(): Promise<Ecosystem> {
    return this.once('games', async () => {
      const fresh = (c: Cached<unknown> | null): boolean => !!c && this.now() - c.at < SCHEMA_FRESH_MS
      if (this.ecosystem && fresh(this.ecosystem)) return this.ecosystem.value
      const saved = await this.readCache<unknown>('schema.json')
      try {
        const raw = saved && fresh(saved)
          ? saved
          : { at: this.now(), value: await fetchJson(this.fetchIt, this.source, SCHEMA_URL, { maxBytes: SCHEMA_BYTES_MAX, timeoutMs: 120_000 }) }
        this.ecosystem = { at: raw.at, value: readEcosystem(raw.value) }
        if (raw !== saved) await this.writeCache('schema.json', raw)
      } catch (err) {
        if (!saved) throw err
        console.error('Using an older list of games from Thunderstore:', err)
        this.ecosystem = { at: this.now() - SCHEMA_FRESH_MS + 10 * 60_000, value: readEcosystem(saved.value) } // Asked again in ten minutes.
      }
      return this.ecosystem.value
    })
  }

  /** The packages of a community, an hour old at most unless `refresh` asks for new ones. */
  list(community: Community, refresh = false): Promise<{ at: number; packages: Map<string, Package> }> {
    return this.once(`list:${community.slug}`, async () => {
      const fresh = (c: Cached<unknown> | null): boolean => !!c && !refresh && this.now() - c.at < LIST_FRESH_MS
      if (this.packages?.slug === community.slug && fresh(this.packages)) return { at: this.packages.at, packages: this.packages.value }
      const name = `packages-${community.slug}.json`
      const saved = await this.readCache<unknown>(name)
      let at = saved?.at ?? 0
      let items: Package[]
      if (saved && fresh(saved)) items = list(saved.value).filter(isPackage)
      else {
        items = []
        const splitter = new ItemSplitter((item) => {
          const read = readPackage(JSON.parse(item))
          if (read) items.push(read)
        })
        try {
          await fetchChunks(this.fetchIt, this.source, community.listUrl, { maxBytes: LIST_BYTES_MAX, timeoutMs: 10 * 60_000 }, (chunk) => splitter.push(chunk))
        } catch (err) {
          throw err instanceof SyntaxError ? new ModError("Thunderstore's list of packages wasn't what Obsidian expected. Try again later.") : err
        }
        if (!splitter.complete) throw new ModError("Thunderstore's list of packages was cut short. Try again.")
        at = this.now()
        await this.writeCache(name, { at, value: items })
      }
      this.packages = { slug: community.slug, at, value: new Map(items.map((p) => [p.id, p])) }
      return { at, packages: this.packages.value }
    })
  }

  /**
   * Downloads a package to a file of its own and returns where it is. The list gives no checksum,
   * only the size, so the archive's own checksums are what the installer goes by after that.
   */
  async fetchPackage(found: Package): Promise<string> {
    const folder = join(this.dir, 'downloads')
    await mkdir(folder, { recursive: true })
    const to = join(folder, `${found.id}-${found.version}-${this.now().toString(36)}.zip`)
    await rm(to, { force: true })
    await download(this.fetchIt, this.source, found.url, to, { maxBytes: PACKAGE_BYTES_MAX, timeoutMs: 30 * 60_000 }, { size: found.bytes })
    return to
  }

  /** Deletes downloads a step that was cut off left behind. */
  async clearDownloads(): Promise<void> {
    await rm(join(this.dir, 'downloads'), { recursive: true, force: true }).catch(() => {})
  }
}
