/**
 * Modrinth, for Minecraft: finds mods that fit a loader and a version of the game, picks the file
 * to use, and works out what else that mod needs. A mod here is one .jar file, which goes into the
 * mods folder as it is and is checked against the SHA-512 Modrinth gives for it.
 */
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { MINECRAFT_LOADERS, MOD_PAGE, type MinecraftLoader, type ModPackage, type ModPage, type ModSort } from '../../shared/mods'
import { isObject } from '../data'
import { download, fetchJson, type Fetch, type Source } from './download'
import { entryPath, ModError } from './paths'

export const MODRINTH_API = 'https://api.modrinth.com/v2'
const HOSTS = ['api.modrinth.com', 'cdn.modrinth.com']
const ANSWER_BYTES_MAX = 32 * 1024 ** 2
const FILE_BYTES_MAX = 1024 ** 3
const ASK_MS = 60_000
const REMEMBER_MS = 10 * 60_000
const MAX_NEEDED = 100
/** Ids and slugs, which go into addresses. */
const ID = /^[A-Za-z0-9_-]{1,64}$/
export const GAME_VERSION = /^\d+\.\d+(\.\d+)?$/

/** Modrinth asks every program to say who it is, in this form. */
export const modrinthSource = (version: string): Source => ({
  name: 'Modrinth', hosts: HOSTS, headers: { 'User-Agent': `jaytmdev/obsidian/${version}` }
})

export const isLoader = (value: unknown): value is MinecraftLoader => MINECRAFT_LOADERS.includes(value as MinecraftLoader)

/** Quilt also loads mods made for Fabric. */
export const loadersFor = (loader: MinecraftLoader): string[] => (loader === 'quilt' ? ['quilt', 'fabric'] : [loader])

// What this PC's Minecraft was last played with.

/** The loader and game version in the name of an installed version, such as fabric-loader-0.15.7-1.20.1. */
export function readVersionName(name: string): { loader: MinecraftLoader; gameVersion: string } | null {
  const fabric = /^(fabric|quilt)-loader-[\w.+-]+?-(\d+\.\d+(?:\.\d+)?)$/.exec(name)
  if (fabric) return { loader: fabric[1] as MinecraftLoader, gameVersion: fabric[2]! }
  const forge = /^(\d+\.\d+(?:\.\d+)?)-forge-/.exec(name)
  if (forge) return { loader: 'forge', gameVersion: forge[1]! }
  // NeoForge counts from the game's own number: 20.4.x is for 1.20.4, and 21.0.x for 1.21.
  const neo = /^neoforge-(\d+)\.(\d+)\./.exec(name)
  return neo ? { loader: 'neoforge', gameVersion: neo[2] === '0' ? `1.${neo[1]}` : `1.${neo[1]}.${neo[2]}` } : null
}

/** Looks at the launcher's own files beside a mods folder. A guess, so the user has the last word. */
export async function detect(minecraft: string): Promise<{ loader: MinecraftLoader; gameVersion: string } | null> {
  try {
    const file = join(minecraft, 'launcher_profiles.json')
    if ((await stat(file)).size <= 4 * 1024 ** 2) {
      const said: unknown = JSON.parse(await readFile(file, 'utf8'))
      const profiles = isObject(said) && isObject(said['profiles']) ? Object.values(said['profiles']).filter(isObject) : []
      const played = profiles
        .map((p) => ({ at: Date.parse(String(p['lastUsed'])) || 0, found: readVersionName(String(p['lastVersionId'])) }))
        .filter((p) => p.found).sort((a, b) => b.at - a.at)[0]
      if (played?.found) return played.found
    }
  } catch {
    // Another launcher, or none yet. The installed versions may still tell.
  }
  const names = await readdir(join(minecraft, 'versions')).catch(() => [])
  const found = names.map(readVersionName).filter((v) => v !== null)
  return found.length === 1 ? found[0]! : null
}

// What Modrinth says.

export interface Version {
  id: string
  projectId: string
  /** What its maker calls it, such as 0.5.8+mc1.20.1. */
  number: string
  type: 'release' | 'beta' | 'alpha'
  published: number
  loaders: string[]
  gameVersions: string[]
  file: { url: string; name: string; size: number; sha512: string }
  /** What it doesn't work without: a certain version, or any fitting one of a project. */
  needs: { projectId?: string; versionId?: string }[]
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const strings = (value: unknown): string[] => list(value).filter((v): v is string => typeof v === 'string')

/** One version as Modrinth describes it, or null when Obsidian couldn't install it. */
export function readVersion(raw: unknown): Version | null {
  if (!isObject(raw)) return null
  const files = list(raw['files']).filter(isObject)
  // Sources and the like are listed too. The mod itself is marked, or comes first.
  const file = files.find((f) => f['primary'] === true) ?? files.find((f) => !f['file_type']) ?? files[0]
  const name = text(file?.['filename'])
  const sha512 = text(isObject(file?.['hashes']) ? file['hashes']['sha512'] : '').toLowerCase()
  const size = file?.['size']
  const type = text(raw['version_type'])
  const status = raw['status'] ?? 'listed'
  if (!file || !ID.test(text(raw['id'])) || !ID.test(text(raw['project_id'])) || !/^[0-9a-f]{128}$/.test(sha512)) return null
  if (!Number.isSafeInteger(size) || (size as number) <= 0 || !['release', 'beta', 'alpha'].includes(type) || status !== 'listed') return null
  // The name becomes a file in the mods folder, so it has to be a plain one.
  if (!/\.jar$/i.test(name) || name.includes('/') || name.includes('\\') || safe(name) !== name) return null
  return {
    id: text(raw['id']), projectId: text(raw['project_id']), number: text(raw['version_number']).slice(0, 100) || text(raw['id']),
    type: type as Version['type'], published: Date.parse(text(raw['date_published'])) || 0, loaders: strings(raw['loaders']),
    gameVersions: strings(raw['game_versions']), file: { url: text(file['url']), name, size: size as number, sha512 },
    needs: list(raw['dependencies']).filter(isObject).filter((d) => d['dependency_type'] === 'required').flatMap((d) => {
      const [projectId, versionId] = [text(d['project_id']), text(d['version_id'])]
      if (!ID.test(projectId) && !ID.test(versionId)) return []
      return [{ ...(ID.test(projectId) && { projectId }), ...(ID.test(versionId) && { versionId }) }]
    })
  }
}

function safe(name: string): string | null {
  try {
    return entryPath(name)
  } catch {
    return null
  }
}

const fits = (version: Version, loader: MinecraftLoader, gameVersion: string): boolean =>
  version.gameVersions.includes(gameVersion) && version.loaders.some((l) => loadersFor(loader).includes(l))

/** The version to install: the newest full release that fits, or the newest of any kind when there is none. */
export function best(versions: Version[], loader: MinecraftLoader, gameVersion: string): Version | null {
  const fitting = versions.filter((v) => fits(v, loader, gameVersion)).sort((a, b) => b.published - a.published)
  // A mod made for this very loader comes before one that merely also loads.
  const own = fitting.filter((v) => v.loaders.includes(loader))
  const from = own.length ? own : fitting
  return from.find((v) => v.type === 'release') ?? from[0] ?? null
}

export function readHit(raw: unknown): ModPackage | null {
  if (!isObject(raw) || !ID.test(text(raw['project_id'])) || !text(raw['title'])) return null
  const icon = text(raw['icon_url'])
  return {
    id: text(raw['project_id']), name: text(raw['title']).slice(0, 120), owner: text(raw['author']).slice(0, 80),
    description: text(raw['description']).slice(0, 300), icon: icon.startsWith('https://') ? icon : '',
    downloads: typeof raw['downloads'] === 'number' ? raw['downloads'] : 0,
    ...(Date.parse(text(raw['date_modified'])) > 0 && { updated: Date.parse(text(raw['date_modified'])) })
  }
}

/** One thing to install, with the name its project goes by. */
export interface Wanted {
  title: string
  version: Version
}

export class Modrinth {
  private readonly source: Source
  private readonly remembered = new Map<string, { at: number; value: Promise<unknown> }>()

  /** @param dir Where downloads are kept while they are checked. */
  constructor(private readonly dir: string, private readonly fetchIt: Fetch, version: string, private readonly now: () => number = () => Date.now()) {
    this.source = modrinthSource(version)
  }

  /** Asks once for a while, as the same thing is needed for a search, a plan and an install. */
  private ask(path: string, query: Record<string, string> = {}): Promise<unknown> {
    const url = `${MODRINTH_API}${path}${Object.keys(query).length ? `?${new URLSearchParams(query).toString()}` : ''}`
    const known = this.remembered.get(url)
    if (known && this.now() - known.at < REMEMBER_MS) return known.value
    const value = fetchJson(this.fetchIt, this.source, url, { maxBytes: ANSWER_BYTES_MAX, timeoutMs: ASK_MS })
    this.remembered.set(url, { at: this.now(), value })
    value.catch(() => this.remembered.delete(url))
    if (this.remembered.size > 500) this.remembered.delete(this.remembered.keys().next().value!)
    return value
  }

  async search(loader: MinecraftLoader, gameVersion: string, query: string, page: number, sort: ModSort = 'downloads'): Promise<ModPage> {
    const facets = [['project_type:mod'], loadersFor(loader).map((l) => `categories:${l}`), [`versions:${gameVersion}`]]
    const answer = await this.ask('/search', {
      query, facets: JSON.stringify(facets), index: sort === 'updated' ? 'updated' : sort === 'rated' ? 'follows' : query.trim() ? 'relevance' : 'downloads', limit: String(MOD_PAGE),
      offset: String(Math.max(0, Math.floor(page)) * MOD_PAGE)
    })
    if (!isObject(answer) || !Array.isArray(answer['hits'])) throw new ModError("Modrinth's answer wasn't what Obsidian expected. Try again later.")
    const total = answer['total_hits']
    const packages = answer['hits'].map(readHit).filter((p) => p !== null)
    return { total: Number.isSafeInteger(total) ? (total as number) : packages.length, packages }
  }

  /** The versions of a project that fit, which is only part of what it has. */
  async versions(projectId: string, loader: MinecraftLoader, gameVersion: string): Promise<Version[]> {
    if (!ID.test(projectId)) throw new ModError('Modrinth no longer has that mod.')
    const answer = await this.ask(`/project/${projectId}/version`, {
      loaders: JSON.stringify(loadersFor(loader)), game_versions: JSON.stringify([gameVersion]), include_changelog: 'false'
    })
    if (!Array.isArray(answer)) throw new ModError("Modrinth's answer wasn't what Obsidian expected. Try again later.")
    return answer.map(readVersion).filter((v) => v !== null)
  }

  private async title(projectId: string): Promise<string> {
    const answer = await this.ask(`/project/${projectId}`)
    return (isObject(answer) ? text(answer['title']).slice(0, 120) : '') || projectId
  }

  /**
   * A mod and all it needs, the needed ones first. Where a mod names the exact version it needs,
   * that one is used if it fits this loader and game, and otherwise the best that does.
   */
  async resolve(projectId: string, loader: MinecraftLoader, gameVersion: string): Promise<Wanted[]> {
    const order: Wanted[] = []
    const seen = new Set<string>()
    const visit = async (need: { projectId?: string; versionId?: string }, neededBy: string | null): Promise<void> => {
      let named: Version | null = null
      if (need.versionId) {
        named = readVersion(await this.ask(`/version/${need.versionId}`))
        if (named && !fits(named, loader, gameVersion)) named = null
      }
      const project = named?.projectId ?? need.projectId
      if (!project) throw new ModError(`${neededBy ?? 'That mod'} needs a mod Modrinth no longer has.`)
      if (seen.has(project)) return
      seen.add(project)
      if (seen.size > MAX_NEEDED) throw new ModError('That mod needs more other mods than Obsidian installs in one go.')
      const version = named ?? best(await this.versions(project, loader, gameVersion), loader, gameVersion)
      const title = await this.title(project)
      if (!version) {
        throw new ModError(neededBy === null
          ? `${title} has no version for ${loader} on Minecraft ${gameVersion}.`
          : `${neededBy} needs ${title}, which has no version for ${loader} on Minecraft ${gameVersion}.`)
      }
      for (const next of version.needs) await visit(next, title)
      order.push({ title, version })
    }
    await visit({ projectId }, null)
    return order
  }

  /** Downloads a version's file to a place of its own. It only stays when its size and SHA-512 are the ones Modrinth gave. */
  async fetchFile(version: Version): Promise<string> {
    const folder = join(this.dir, 'downloads')
    await mkdir(folder, { recursive: true })
    const to = join(folder, `${version.id}-${this.now().toString(36)}.jar`)
    await rm(to, { force: true })
    await download(this.fetchIt, this.source, version.file.url, to, { maxBytes: FILE_BYTES_MAX, timeoutMs: 30 * 60_000 }, {
      size: version.file.size, hash: { algorithm: 'sha512', hex: version.file.sha512 }
    })
    return to
  }

  /** Deletes downloads a step that was cut off left behind. */
  async clearDownloads(): Promise<void> {
    await rm(join(this.dir, 'downloads'), { recursive: true, force: true }).catch(() => {})
  }
}
