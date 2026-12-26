/**
 * GOG cloud saves. GOG says where a game keeps its saves, and gogdl moves the files. gogdl
 * decides which side is newer from the time of the last sync, which Obsidian remembers here.
 *
 * It never gets to overwrite files on this PC unless a copy has been made first, and when both
 * sides have changed Obsidian stops and asks instead of picking one.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { regQuery, type RunResult } from '../exec'
import { sameContents } from '../move'
import { lastErrorLine, parseRegQuery } from '../parse'

/** The places GOG's path variables stand for. */
export interface SaveFolders {
  DOCUMENTS?: string
  SAVED_GAMES?: string
  APPLICATION_DATA_LOCAL?: string
  APPLICATION_DATA_LOCAL_LOW?: string
  APPLICATION_DATA_ROAMING?: string
}

export interface SaveLocation {
  name: string
  path: string
}

/** Which side to keep when both have changed. */
export type KeepSaves = 'local' | 'cloud'

interface CloudStorage {
  enabled?: boolean
  locations?: { name?: string; location?: string }[]
}

interface SyncRecord {
  /** gogdl's own timestamp, passed back exactly as it printed it. */
  time: string
  /** A record only holds for the folder and account it was made with. */
  path: string
  user: string
  /** What the cloud held after the sync: a hash for each file. Missing in older records. */
  files?: Hashes
}

type Hashes = Record<string, string>

type SyncRecords = Record<string, Record<string, SyncRecord>>

export interface SaveDeps {
  dir: string
  exec(args: string[], timeoutMs: number): Promise<RunResult>
  fetch: typeof fetch
}

const KEEP_BACKUPS = 3
/** More than for local copies, as a game that tidies up old saves makes one at every sync. */
const KEEP_CLOUD_COPIES = 10
const MAX_CLOCK_ERROR_MS = 5 * 60_000
const NO_CLOUD_SAVES = "This game doesn't have GOG cloud saves."

/** Asks Windows, as people move Documents to other drives and into OneDrive. */
export async function windowsSaveFolders(query = regQuery): Promise<SaveFolders> {
  const text = await query(
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', []
  ).catch(() => '')
  const values = Object.values(parseRegQuery(text))[0]
  // gogdl makes a missing folder and syncs that, so a wrong guess would look like success.
  if (!values) throw new Error("Windows didn't say where your Documents folder is, so saves were not synced. Try again.")
  const env = new Map(Object.entries(process.env).map(([name, value]) => [name.toLowerCase(), value]))
  const folder = (value: string, fallback: string | undefined): string | undefined => {
    const path = values[value]?.replace(/%([^%]+)%/g, (all, name: string) => env.get(name.toLowerCase()) ?? all)
    return path && isAbsolute(path) && !path.includes('%') ? path : fallback
  }
  const home = env.get('userprofile')
  const local = folder('local appdata', env.get('localappdata'))
  return {
    DOCUMENTS: folder('personal', home && join(home, 'Documents')),
    SAVED_GAMES: folder('{4c5c32ff-bb9d-43b0-b5b4-2d72e54eaaa4}', home && join(home, 'Saved Games')),
    APPLICATION_DATA_LOCAL: local,
    APPLICATION_DATA_LOCAL_LOW: folder('{a520a1a4-1780-4ff6-bd18-167343c5af16}', local && join(dirname(local), 'LocalLow')),
    APPLICATION_DATA_ROAMING: folder('appdata', env.get('appdata'))
  }
}

/** Turns GOG's save locations into folders on this PC, each strictly inside a place it named. */
export function saveLocations(
  storage: CloudStorage,
  clientId: string,
  folders: SaveFolders,
  installPath: string
): SaveLocation[] {
  if (!storage.enabled) throw new Error(NO_CLOUD_SAVES)
  const listed = storage.locations?.length
    ? storage.locations
    : // Where GOG's own library puts files when a game doesn't choose.
      [{ name: '__default', location: `<?APPLICATION_DATA_LOCAL?>/GOG.com/Galaxy/Applications/${clientId}/Storage/Shared/Files` }]
  const roots: Record<string, string | undefined> = { ...folders, INSTALL: installPath }
  return listed.map(({ name = '', location = '' }) => {
    // The name ends up in a web address and in the name of a folder.
    if (!/^\w([\w .-]*[\w-])?$/.test(name)) throw new Error('GOG sent an unusable save location.')
    const [, variable = '', rest = ''] = /^<\?(\w+)\?>(.*)$/.exec(location) ?? []
    const root = Object.hasOwn(roots, variable) ? roots[variable] : undefined
    if (!root) throw new Error(`Obsidian doesn't know where this game keeps its saves (${location || 'not given'}).`)
    const path = resolve(root, `.${sep}${rest}`)
    if (/[%<>?*:|"]/.test(rest) || !isInside(path, root)) throw new Error('GOG sent an unusable save location.')
    return { name, path }
  })
}

export class GogSaves {
  private running = new Map<string, Promise<void>>()

  constructor(private readonly deps: SaveDeps) {}

  async locate(clientId: string | undefined, folders: SaveFolders, installPath: string): Promise<SaveLocation[]> {
    if (!clientId || !/^\d+$/.test(clientId)) throw new Error(NO_CLOUD_SAVES)
    const response = await this.deps.fetch(
      `https://remote-config.gog.com/components/galaxy_client/clients/${clientId}?component_version=2.0.45`,
      { signal: AbortSignal.timeout(20_000) }
    )
    if (response.status === 404) throw new Error(NO_CLOUD_SAVES)
    if (!response.ok) throw new Error(`GOG answered with error ${response.status}.`)
    checkClock(response.headers)
    const config = (await response.json()) as { content?: { Windows?: { cloudStorage?: CloudStorage } } }
    return saveLocations(config.content?.Windows?.cloudStorage ?? {}, clientId, folders, installPath)
  }

  /** Syncs every location, even if one fails. A second request for the same game joins the first. */
  sync(id: string, user: string, locations: SaveLocation[], keep?: KeepSaves): Promise<void> {
    const current = this.running.get(id)
    // A choice of side still has to be carried out, after the sync that didn't know about it.
    if (current) return keep ? current.catch(() => {}).then(() => this.sync(id, user, locations, keep)) : current
    const job = (async () => {
      const problems: string[] = []
      for (const location of locations) {
        await this.syncLocation(id, user, location, keep).catch((err: Error) => problems.push(err.message))
      }
      if (problems.length) throw new Error([...new Set(problems)].join(' '))
    })().finally(() => this.running.delete(id))
    this.running.set(id, job)
    return job
  }

  private async syncLocation(id: string, user: string, { name, path }: SaveLocation, keep?: KeepSaves): Promise<void> {
    const record = (await this.records())[id]?.[name]
    const known = record && record.user === user && samePath(record.path, path) ? record : undefined
    const since = known?.time ?? '0'
    const kept = join(this.deps.dir, 'saves', id, name)
    const run = (folder: string, time: string, choice: string): Promise<SyncResult> => this.run(id, name, folder, time, choice)
    let result: SyncResult

    const here = await listFiles(path)
    const gone = Object.entries(known?.files ?? {}).filter(([file]) => !here.includes(file))
    const uploads = !!keep || (await anyNewer(path, here, Number(since) * 1000))
    // Uploading deletes what is missing here from the cloud, and it may have been lost by accident.
    if (known && !keep && uploads && (gone.length || !known.files)) await this.copyCloud(id, name, kept)

    if (keep === 'cloud') {
      result = await this.withBackup(path, kept, () => run(path, since, '--force-download'))
    } else if (keep === 'local') {
      await this.fetchCloud(id, name, kept)
      result = await run(path, since, '--force-upload')
    } else {
      // Refuses to replace anything on this PC, so it is safe to try first.
      result = await run(path, since, '--skip-download')
      if (result.state === 'cloud-newer') {
        result = await this.withBackup(path, kept, () => run(path, since, '--skip-upload'))
      }
      if (result.state !== 'synced') {
        // The first sync always lands here when both sides have files, even matching ones.
        const cloud = await this.fetchCloud(id, name, kept)
        const same = await sameSaves(path, cloud)
        if (!same && known?.files && sameHashes(await hashFiles(cloud), known.files)) {
          // The cloud's only look new, as they do when this PC's clock runs slow.
          result = await run(path, since, '--force-upload')
        } else if (!same) {
          throw new Error(
            `Your saves on this PC and in GOG's cloud are both new, so neither was changed. The cloud's saves are in ${cloud} ` +
              `to compare with ${path}. Choose which to keep on the game's page, after Sync cloud saves.`
          )
        }
      }
    }
    // Without an upload the cloud still has what is gone here, and a later one has to copy it.
    const files = { ...(uploads ? {} : Object.fromEntries(gone)), ...(await hashFiles(path)) }
    await this.update((all) => {
      ;(all[id] ??= {})[name] = { time: result.time, path, user, files }
    })
  }

  private async run(id: string, name: string, folder: string, time: string, choice: string): Promise<SyncResult> {
    const { code, stdout, stderr } = await this.deps.exec(
      ['save-sync', folder, id, '--os', 'windows', '--ts', time, '--name', name, choice],
      30 * 60_000
    )
    // gogdl carries on after a file fails, and then reports success.
    if (code !== 0 || /\] (ERROR|CRITICAL):/.test(stderr)) {
      const crashed = /Traceback \(most recent call last\)/.test(stderr)
      const reason = crashed ? undefined : lastErrorLine(stderr)
      throw new Error(`GOG's cloud saves could not be synced${reason ? `: ${reason}` : '. Check your connection and try again.'}`)
    }
    const printed = /(\d+(?:\.\d+)?)\s*$/.exec(stdout)?.[1]
    if (!printed) throw new Error("gogdl didn't say whether the sync worked. Try again.")
    const state =
      /Files in conflict/i.test(stderr) ? 'conflict'
      : /newer files in the cloud/i.test(stderr) ? 'cloud-newer'
      : /newer files locally/i.test(stderr) ? 'conflict' // Changed while syncing.
      : 'synced'
    return { state, time: printed }
  }

  /** Downloads the cloud's saves into a folder of their own. */
  private async fetchCloud(id: string, name: string, kept: string, as = 'cloud'): Promise<string> {
    const folder = join(kept, as)
    await rm(folder, { recursive: true, force: true })
    await mkdir(folder, { recursive: true })
    await this.run(id, name, folder, '0', '--skip-upload')
    return folder
  }

  /** Keeps a dated copy of the cloud's saves, which later syncs don't replace. */
  private async copyCloud(id: string, name: string, kept: string): Promise<void> {
    await this.fetchCloud(id, name, kept, `cloud-${Date.now()}`)
    await prune(kept, /^cloud-\d+$/, KEEP_CLOUD_COPIES)
  }

  /** Copies the saves on this PC first, and puts them back if the job fails. */
  private async withBackup<T>(path: string, kept: string, job: () => Promise<T>): Promise<T> {
    if (!(await listFiles(path)).length) return job()
    const backup = join(kept, `local-${Date.now()}`)
    await mkdir(kept, { recursive: true })
    // Save folders can be links to another drive. A copy of the link would protect nothing.
    const options = { recursive: true, preserveTimestamps: true, dereference: true }
    await cp(path, backup, options)
    try {
      const result = await job()
      await prune(kept, /^local-\d+$/, KEEP_BACKUPS)
      return result
    } catch (err) {
      await cp(backup, path, options)
      throw err
    }
  }

  /** The game's folder moved, and any saves in it went along. */
  moved(id: string, from: string, to: string): Promise<void> {
    return this.update((all) => {
      for (const record of Object.values(all[id] ?? {})) {
        if (isInside(record.path, from)) record.path = join(to, record.path.slice(resolve(from).length))
      }
    })
  }

  /** Saves inside the game's folder are gone, so the next sync mustn't take that for a change. */
  removed(id: string, installPath: string): Promise<void> {
    return this.update((all) => {
      const records = all[id] ?? {}
      for (const [name, record] of Object.entries(records)) if (isInside(record.path, installPath)) delete records[name]
    })
  }

  private async records(): Promise<SyncRecords> {
    try {
      return JSON.parse(await readFile(join(this.deps.dir, 'saves.json'), 'utf8')) as SyncRecords
    } catch {
      return {}
    }
  }

  private async update(change: (all: SyncRecords) => void): Promise<void> {
    const all = await this.records()
    change(all)
    const file = join(this.deps.dir, 'saves.json')
    await writeFile(`${file}.tmp`, JSON.stringify(all, null, 2))
    await rename(`${file}.tmp`, file)
  }
}

interface SyncResult {
  state: 'synced' | 'cloud-newer' | 'conflict'
  time: string
}

/** Newer and older are judged by this PC's clock, so a wrong one could lose saves. */
function checkClock(headers: Headers): void {
  const sent = Date.parse(headers.get('date') ?? '')
  if (Number.isNaN(sent)) return
  const now = sent + (Number(headers.get('age')) || 0) * 1000
  if (Math.abs(Date.now() - now) > MAX_CLOCK_ERROR_MS) {
    throw new Error("This PC's clock is wrong, which could lose saves. Set the time in Windows Settings, then sync again.")
  }
}

/** Empty files are left out: GOG's cloud uses them to mark deleted ones. */
async function sameSaves(a: string, b: string): Promise<boolean> {
  const [one, two] = [await listFiles(a), await listFiles(b)]
  const names = new Set(two.map((f) => f.toLowerCase()))
  if (one.length !== two.length || !one.every((f) => names.has(f.toLowerCase()))) return false
  for (const file of one) if (!(await sameContents(join(a, file), join(b, file)))) return false
  return true
}

/** Relative paths of every file that isn't empty. Goes into linked folders, as gogdl does. */
async function listFiles(root: string): Promise<string[]> {
  if (!existsSync(root)) return []
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const name of await readdir(join(root, dir))) {
      const path = join(dir, name)
      const info = await stat(join(root, path))
      if (info.isDirectory()) await walk(path)
      else if (info.size) found.push(path)
    }
  }
  await walk('')
  return found
}

async function anyNewer(root: string, files: string[], than: number): Promise<boolean> {
  for (const file of files) if ((await stat(join(root, file))).mtimeMs > than) return true
  return false
}

async function hashFiles(root: string): Promise<Hashes> {
  const hashes: Hashes = {}
  for (const file of await listFiles(root)) {
    hashes[file] = createHash('sha256').update(await readFile(join(root, file))).digest('hex')
  }
  return hashes
}

function sameHashes(a: Hashes, b: Hashes): boolean {
  const files = Object.keys(a)
  return files.length === Object.keys(b).length && files.every((f) => a[f] === b[f])
}

async function prune(folder: string, names: RegExp, keep: number): Promise<void> {
  const old = (await readdir(folder)).filter((f) => names.test(f)).sort().slice(0, -keep)
  await Promise.all(old.map((f) => rm(join(folder, f), { recursive: true, force: true })))
}

const samePath = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase()

export function isInside(path: string, parent: string): boolean {
  const root = resolve(parent).toLowerCase()
  return path.toLowerCase().startsWith(root.endsWith(sep) ? root : root + sep)
}
