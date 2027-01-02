/** Backs up and restores save files for games without cloud saves. Never follows links out of a save folder. */
import { createHash, randomBytes } from 'node:crypto'
import { constants, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import type { SaveBackup } from '../shared/types'

const KEPT = 10
const KEPT_BEFORE_RESTORE = 3
/** Drives formatted for sharing, such as USB sticks, only keep dates to two seconds. */
const SAME_DATE_MS = 2000
/** Where measuring stops. No game's saves are this large, so more detail helps nobody. */
const MOST_FILES = 50_000
const MOST_BYTES = 5 * 1024 ** 3

const VERSION = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z(-before-restore)?$/
const UNFINISHED = '.saving-'
const LAST_STAMP = Date.parse('9999-12-31T23:59:59.999Z')

/** Reject impossible dates too: Date.parse alone silently normalizes e.g. February 31. */
function versionTime(id: string): number {
  if (!VERSION.test(id)) return NaN
  const iso = id.replace(VERSION, '$1T$2:$3:$4.$5Z')
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && new Date(ms).toISOString() === iso ? ms : NaN
}


/** An error whose text is already fit to show. */
class Explained extends Error {}

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code
const isFolder = async (path: string): Promise<boolean> => !!(await stat(path).catch(() => null))?.isDirectory()

/** Whether a path is a folder or somewhere inside it. Windows ignores case, and so does `relative`. */
export function within(path: string, folder: string): boolean {
  const way = relative(folder, path)
  return !isAbsolute(way) && way !== '..' && !way.startsWith(`..${sep}`)
}

/** A path with its links followed, as far as it exists. */
async function follow(path: string): Promise<string> {
  const full = resolve(path)
  for (let at = full, rest = ''; ; rest = join(basename(at), rest), at = dirname(at)) {
    const found = await realpath(at).catch(() => null)
    if (found) return rest ? join(found, rest) : found
    if (at === dirname(at)) return full
  }
}

// Which folders may be used.

/** Folders of this Windows account. */
export interface Places {
  home: string
  documents: string
  roaming: string
  local: string
}

export function usualPlaces(over: Partial<Places> = {}): Places {
  const home = over.home ?? homedir()
  return {
    home,
    documents: join(home, 'Documents'),
    roaming: join(home, 'AppData', 'Roaming'),
    local: join(home, 'AppData', 'Local'),
    ...over
  }
}

const localLow = (places: Places): string => join(dirname(places.local), 'LocalLow')

export interface SaveFolderLimits {
  places: Places
  dataDir: string
  /** Empty when none is chosen. */
  backupDir: string
  installPath?: string
}

/**
 * Refuses folders that hold more than one game's saves, as a restore replaces the whole folder.
 * Returns the folder with its links followed.
 */
export async function checkSaveFolder(path: string, limits: SaveFolderLimits): Promise<string> {
  const { places, dataDir, backupDir, installPath } = limits
  const folder = await follow(path)
  if (parse(folder).root.toLowerCase() === folder.toLowerCase() || dirname(folder) === folder) {
    throw new Error("Obsidian can't use a whole drive as a save folder. Choose the game's own folder on it.")
  }
  const { env } = process
  const windows = env['SystemRoot'] ?? 'C:\\Windows'
  const shared = [
    places.home, places.documents, join(places.documents, 'My Games'), join(places.home, 'Documents'),
    join(places.home, 'Documents', 'My Games'), join(places.home, 'Saved Games'), join(places.home, 'Desktop'),
    join(places.home, 'Downloads'), join(places.home, 'AppData'), places.roaming, places.local, localLow(places), windows,
    env['ProgramFiles'], env['ProgramFiles(x86)'], env['ProgramData'], env['PUBLIC'], env['OneDrive']
  ].filter((p): p is string => !!p)
  const real = await Promise.all(shared.map(follow))
  if (real.some((place) => within(place, folder)) || within(folder, await follow(windows))) {
    throw new Error(`${folder} holds more than one game's saves. Choose the folder that belongs to this game alone.`)
  }
  const data = await follow(dataDir)
  if (within(folder, data) || within(data, folder)) {
    throw new Error('That folder belongs to Obsidian itself. Choose the folder where the game keeps its saves.')
  }
  if (installPath && within(await follow(installPath), folder)) {
    throw new Error('That folder holds the game itself. Choose the folder inside it that has only the saves.')
  }
  if (backupDir && (await overlaps(folder, backupDir))) {
    throw new Error("The save folder and the backup folder can't be inside one another. Choose another folder for one of them.")
  }
  return folder
}

/** Whether one of two folders is the other, or inside it. */
export async function overlaps(one: string, other: string): Promise<boolean> {
  const [a, b] = await Promise.all([follow(one), follow(other)])
  return within(a, b) || within(b, a)
}

// Finding a folder to suggest.

const SAVE_SUBDIRS = ['saves', 'save', 'savegame', 'savegames']

function titleVariations(title: string): string[] {
  const stripped = title.replace(/[^a-zA-Z0-9 ]/g, '')
  return [title, stripped, stripped.replace(/\s+/g, '')].map((v) => v.trim().toLowerCase()).filter(Boolean)
}

async function foldersIn(parent: string, names?: string[]): Promise<string[]> {
  const entries = await readdir(parent).catch(() => [])
  const paths = entries.filter((e) => !names || names.includes(e.toLowerCase())).map((e) => join(parent, e))
  const found = new Set<string>()
  await bounded(paths, 8, async path => { if (await isFolder(path)) found.add(path) })
  return paths.filter(path => found.has(path))
}

/** The first folder named like the game that `usable` accepts. It is a guess, so the user has to agree to it. */
export async function detectSavePath(
  title: string, installPath: string | undefined, places: Places, usable: (path: string) => Promise<unknown>
): Promise<string | null> {
  const names = titleVariations(title)
  const low = localLow(places)
  // Unity games save in LocalLow, in a folder named after whoever made them.
  const makers = await foldersIn(low)
  const roots = [
    join(places.home, 'Saved Games'), places.roaming, places.local, low, ...makers, join(places.documents, 'My Games'),
    places.documents
  ]
  const candidates = async function* (): AsyncGenerator<string> {
    for (const root of roots) yield* await foldersIn(root, names)
    if (installPath) yield* await foldersIn(installPath, SAVE_SUBDIRS)
  }
  for await (const path of candidates()) {
    if (await usable(path).then(() => true, () => false)) return path
  }
  return null
}

// Reading and copying folders.

interface Tree {
  folders: string[]
  files: Map<string, { size: number; date: number; change: number; ino: number; dev: number }>
  /** Links and junctions. They are only counted, never opened. */
  links: number
  bytes: number
  tooBig: boolean
}

/** Drive-friendly work queue. If one job fails, drain every in-flight job before cleaning up staging. */
async function bounded<T>(items: T[], width: number, act: (item: T) => Promise<void>): Promise<void> {
  let next = 0, failed = false, error: unknown
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (!failed && next < items.length) {
      const item = items[next++]!
      try { await act(item) } catch (err) { failed = true; error = err }
    }
  }))
  if (failed) throw error
}

async function plainFolder(path: string): Promise<void> {
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Explained(`Cannot safely read ${path}: it isn't a regular folder.`)
}

async function readTree(root: string, limited = false): Promise<Tree> {
  await plainFolder(root)
  const base = await realpath(root)
  const tree: Tree = { folders: [], files: new Map(), links: 0, bytes: 0, tooBig: false }
  const waiting = ['']
  while (waiting.length && !tree.tooBig) {
    const at = waiting.pop()!
    const dir = join(base, at)
    if (at && relative(dir, await realpath(dir)) !== '') throw new Explained('A save folder changed while it was being read. Try again.')
    const names = await readdir(dir)
    await bounded(names, 8, async name => {
      if (tree.tooBig) return
      const path = join(at, name)
      // lstat, rather than Dirent, distinguishes real links from OneDrive-managed files.
      const info = await lstat(join(base, path))
      if (info.isSymbolicLink()) tree.links++
      else if (info.isDirectory()) { tree.folders.push(path); waiting.push(path) }
      else if (info.isFile()) {
        tree.files.set(path, { size: info.size, date: info.mtimeMs, change: info.ctimeMs, ino: info.ino, dev: info.dev })
        tree.bytes += info.size
        if (limited && (tree.files.size > MOST_FILES || tree.bytes > MOST_BYTES)) tree.tooBig = true
      } else tree.links++ // A device, pipe or other non-file cannot be backed up safely.
    })
  }
  return tree
}

export async function measureFolder(path: string): Promise<{ files: number; bytes: number; tooBig: boolean }> {
  const { files, bytes, tooBig } = await readTree(path, true)
  return { files: files.size, bytes, tooBig }
}

const sameFolders = (a: Tree, b: Tree): boolean => {
  if (a.folders.length !== b.folders.length) return false
  const seen = new Set(b.folders)
  return a.folders.every(path => seen.has(path))
}

const sameFiles = (a: Tree, b: Tree, strict = false): boolean =>
  a.links === b.links && a.files.size === b.files.size && sameFolders(a, b) &&
  [...a.files].every(([path, one]) => {
    const other = b.files.get(path)
    return !!other && other.size === one.size && (strict
      ? other.date === one.date && other.change === one.change && other.ino === one.ino && other.dev === one.dev
      : Math.abs(other.date - one.date) <= SAME_DATE_MS)
  })

const changed = (): Explained => new Explained('The save files changed while Obsidian was working. Close the game or sync program and try again.')
async function stillSame(root: string, baseline: Tree): Promise<void> {
  if (!sameFiles(baseline, await readTree(root), true)) throw changed()
}

/** A deterministic whole-tree checksum including empty directories, file names, sizes and bytes.
 * No paths read from a manifest are ever used on the filesystem. Memory is bounded per file.
 */
async function fingerprint(root: string, tree: Tree): Promise<string> {
  await plainFolder(root)
  const base = await realpath(root)
  const files = [...tree.files.keys()].sort()
  const hashes = new Map<string, string>()
  await bounded(files, 4, async rel => {
    const path = join(base, rel)
    if (relative(path, await realpath(path)) !== '') throw changed()
    const file = await open(path, 'r')
    try {
      const expected = tree.files.get(rel)!
      const matches = async (): Promise<boolean> => {
        const f = await file.stat()
        return f.isFile() && f.ino === expected.ino && f.dev === expected.dev && f.size === expected.size &&
          f.ctimeMs === expected.change && f.mtimeMs === expected.date
      }
      if (!(await matches())) throw changed()
      const h = createHash('sha256')
      const buf = Buffer.allocUnsafe(Math.min(Math.max(expected.size, 1), 64 * 1024))
      let offset = 0
      while (offset < expected.size) {
        const { bytesRead } = await file.read(buf, 0, Math.min(buf.length, expected.size - offset), offset)
        if (!bytesRead) throw changed()
        h.update(buf.subarray(0, bytesRead))
        offset += bytesRead
      }
      if (!(await matches())) throw changed()
      hashes.set(rel, h.digest('hex'))
    } finally { await file.close() }
  })
  const portable = (name: string): string => name.split(sep).join('/')
  // Sort the portable names, so the same folder on another OS has the same signature.
  const rows = [
    ...tree.folders.map(path => JSON.stringify(['d', portable(path)])),
    ...files.map(path => JSON.stringify(['f', portable(path), tree.files.get(path)!.size, hashes.get(path)!]))
  ].sort()
  const result = createHash('sha256')
  for (const row of rows) result.update(row).update('\n')
  return result.digest('hex')
}

interface Summary { format: 2; files: number; bytes: number; digest: string }
const invalidCopy = (): Explained => new Explained('This save backup is incomplete or damaged. Choose a different version. Your current saves were not replaced.')
const sidecar = (folder: string, id: string): string => join(folder, `.${id}.manifest.json`)
async function summaryOf(folder: string, id: string): Promise<Summary | null> {
  const path = sidecar(folder, id)
  const meta = await lstat(path).catch((err: unknown) => {
    if (codeOf(err) === 'ENOENT') return null // Pre-checksum version, or a manually removed sidecar.
    throw err
  })
  if (!meta) return null
  if (!meta.isFile() || meta.isSymbolicLink() || meta.size > 1024 || meta.size === 0) throw invalidCopy()
  const f = await open(path, 'r')
  try {
    const stat = await f.stat()
    if (!stat.isFile() || stat.ino !== meta.ino || stat.dev !== meta.dev || stat.size !== meta.size) throw invalidCopy()
    const buf = Buffer.alloc(meta.size)
    for (let offset = 0; offset < buf.length;) {
      const read = await f.read(buf, offset, buf.length - offset, offset)
      if (!read.bytesRead) throw invalidCopy()
      offset += read.bytesRead
    }
    let m: Summary & { version: string }
    try { m = JSON.parse(buf.toString('utf8')) } catch { throw invalidCopy() }
    if (!m || m.version !== id || m.format !== 2 || !Number.isSafeInteger(m.files) || m.files < 1 || !Number.isSafeInteger(m.bytes) || m.bytes < 0 ||
      typeof m.digest !== 'string' || !/^[a-f0-9]{64}$/.test(m.digest)) throw invalidCopy()
    return m
  } finally { await f.close() }
}

async function copyTree(from: string, tree: Tree, to: string): Promise<Summary> {
  if (tree.links) throw new Explained(`${from} has links to other folders or unsupported entries. Choose a save folder that contains regular files only.`)
  try {
    const base = await realpath(from)
    await plainFolder(to) // The caller exclusively reserved this new staging directory.
    const target = await realpath(to)
    await bounded(tree.folders, 4, async folder => { await mkdir(join(to, folder), { recursive: true }) })
    await bounded([...tree.files], 4, async ([path, { date }]) => {
      const source = join(base, path)
      if (relative(source, await realpath(source)) !== '') throw changed()
      const destination = join(target, path)
      if (relative(dirname(destination), await realpath(dirname(destination))) !== '') throw changed()
      await copyFile(source, destination, constants.COPYFILE_EXCL)
      if (relative(destination, await realpath(destination)) !== '') throw changed()
      await utimes(destination, date / 1000, date / 1000)
    })
    const staged = await readTree(to)
    // Clock resolution differs between disks. Verify content and names, not destination timestamps.
    if (staged.links || staged.files.size !== tree.files.size || staged.bytes !== tree.bytes || !sameFolders(tree, staged)) {
      await stillSame(base, tree) // Identify a changing source separately from a failed copy.
      throw invalidCopy()
    }
    const digest = await fingerprint(to, staged)
    if (digest !== await fingerprint(base, tree)) throw changed()
    await stillSame(base, tree) // Also catches a new/deleted file or late edit after its copy finished.
    return { format: 2, files: staged.files.size, bytes: staged.bytes, digest }
  } catch (err) {
    if (codeOf(err) === 'ENOSPC') {
      throw new Explained(`There isn't enough free space on ${parse(to).root}. Free some up and try again.`)
    }
    throw err
  }
}

/** A virus scanner often holds files that were just written, so this tries for a moment. */
async function renameWhenFree(from: string, to: string): Promise<void> {
  for (const end = Date.now() + 2000; ; await new Promise((r) => setTimeout(r, 100))) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(err) ?? '') || Date.now() > end) throw err
    }
  }
}

const remove = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: 3 })
const tidy = (path: string): Promise<void> =>
  remove(path).catch((err: unknown) => console.error(`Could not delete ${path}:`, err))

const noBackupDrive = (backupDir: string): Explained =>
  new Explained(`Obsidian can't reach the backup folder ${backupDir}. Connect its drive, or choose another folder in Settings.`)
const noSaveFolder = (folder: string): Explained =>
  new Explained(`Obsidian can't find the save folder ${folder}. Connect its drive, start the game once, or choose the folder again on the game's page.`)

/** Says what went wrong in words that help. */
async function explain(err: unknown, action: string, saveFolder: string, backupDir: string): Promise<Error> {
  if (err instanceof Explained) return err
  console.error(`Could not ${action} saves:`, err)
  if (!(await isFolder(parse(resolve(backupDir)).root))) return noBackupDrive(backupDir)
  if (['EBUSY', 'EPERM', 'EACCES'].includes(codeOf(err) ?? '')) {
    return new Error(`Obsidian couldn't ${action} the saves, because Windows or another program is holding the files. Close the game and anything else using ${saveFolder}, then try again.`)
  }
  if (!(await isFolder(saveFolder))) return noSaveFolder(saveFolder)
  return new Error(`Obsidian couldn't ${action} the saves: ${err instanceof Error ? err.message : String(err)}`)
}

// Backups.

/** The folder with one game's backups. Ids hold characters Windows doesn't allow, and cleaned up they could be alike. */
export function backupFolder(id: string): string {
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 8)
  return `${id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)}-${hash}`
}

const isBeforeRestore = (version: string): boolean => version.endsWith('-before-restore')

/** Names of the versions there are, newest first. */
async function versions(folder: string): Promise<string[]> {
  try {
    await plainFolder(folder)
    const versions: string[] = []
    await bounded((await readdir(folder)).filter(name => Number.isFinite(versionTime(name))), 8, async name => {
      // Use lstat (including for cloud-managed directories) rather than following a version link.
      const info = await lstat(join(folder, name)).catch((err: unknown) => {
        if (codeOf(err) === 'ENOENT') return null
        throw err
      })
      if (info?.isDirectory() && !info.isSymbolicLink()) versions.push(name)
    })
    return versions.sort().reverse()
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return []
    throw err
  }
}

/** Whether a game has any backup, without looking into it. */
export const hasBackup = async (backupDir: string, gameId: string): Promise<boolean> =>
  (await versions(join(backupDir, backupFolder(gameId)))).length > 0

async function needBackupDrive(backupDir: string): Promise<void> {
  if (!(await isFolder(parse(resolve(backupDir)).root))) throw noBackupDrive(backupDir)
}

export async function listSaveBackups(backupDir: string, gameId: string): Promise<SaveBackup[]> {
  await needBackupDrive(backupDir)
  const folder = join(backupDir, backupFolder(gameId))
  const list: SaveBackup[] = []
  for (const id of await versions(folder)) {
    let summary: { files: number; bytes: number } | null
    try {
      summary = await summaryOf(folder, id)
      if (!summary) {
        const tree = await readTree(join(folder, id))
        summary = { files: tree.files.size, bytes: tree.bytes }
      }
    } catch { continue } // Deleted or unreadable since.
    const at = versionTime(id)
    list.push({ id, at, files: summary.files, bytes: summary.bytes, beforeRestore: isBeforeRestore(id) })
  }
  return list
}

/** Copies the saves to a version of their own. */
async function addVersion(saveFolder: string, tree: Tree, folder: string, ending: '' | '-before-restore'): Promise<{ id: string; digest: string }> {
  const temp = join(folder, `${UNFINISHED}${randomBytes(4).toString('hex')}`)
  const note = `${temp}.json`
  let publishedNote = ''
  await mkdir(temp, { mode: 0o700 }) // Reserve it before entering cleanup; never remove a pre-existing path.
  try {
    const summary = await copyTree(saveFolder, tree, temp)
    const taken = new Set(await readdir(folder))
    let name: string
    // IDs also order the list and its retention policy. A backward clock step must not
    // make a brand-new version older than an existing ordinary or before-restore copy.
    const [latest] = await versions(folder)
    let at = Math.max(Date.now(), latest ? versionTime(latest) + 1 : 0)
    do {
      if (!Number.isSafeInteger(at) || at > LAST_STAMP) {
        throw new Explained('No valid timestamp is available for the next backup. Your existing saves and backups were not changed.')
      }
      name = new Date(at++).toISOString().replace(/[:.]/g, '-') + ending
    } while (taken.has(name) || taken.has(basename(sidecar(folder, name))))
    // Publish the tiny metadata first; a crash here leaves an invisible orphan, never a partial version.
    // The raw version directory remains completely compatible with older Obsidian installers.
    await writeFile(note, JSON.stringify({ ...summary, version: name }), { flag: 'wx', flush: true })
    await renameWhenFree(note, sidecar(folder, name))
    publishedNote = sidecar(folder, name)
    await renameWhenFree(temp, join(folder, name))
    return { id: name, digest: summary.digest }
  } catch (err) {
    await tidy(temp)
    await tidy(note)
    if (publishedNote) await tidy(publishedNote)
    throw err
  }
}

/** Deletes the oldest of each kind. Only touches names Obsidian gives, and never the version just made. */
async function pruneVersions(folder: string, made: string): Promise<void> {
  const all = await versions(folder)
  const before = all.filter(isBeforeRestore)
  const ordinary = all.filter((name) => !isBeforeRestore(name))
  for (const name of [...ordinary.slice(KEPT), ...before.slice(KEPT_BEFORE_RESTORE)]) {
    if (name !== made) {
      try { await remove(join(folder, name)); await rm(sidecar(folder, name), { force: true }) }
      catch (err) { console.error('Could not prune save backup:', err) }
    }
  }
}

/** Backs up the saves, unless there are none or the newest backup already has them. */
export async function backupSaves(saveFolder: string, backupDir: string, gameId: string): Promise<'made' | 'unchanged' | 'empty'> {
  try {
    if (!(await isFolder(saveFolder))) throw noSaveFolder(saveFolder)
    await needBackupDrive(backupDir)
    if (await overlaps(saveFolder, backupDir)) throw new Explained('Save folders and backup folders must not overlap. Choose a different backup folder.')
    const tree = await readTree(saveFolder)
    if (tree.links) throw new Explained(`${saveFolder} has links to other folders or unsupported entries; a complete backup cannot be made. No previous backup was changed.`)
    if (!tree.files.size) return 'empty'
    const folder = join(backupDir, backupFolder(gameId))
    await mkdir(folder, { recursive: true })
    await plainFolder(folder)
    for (const name of await readdir(folder)) {
      // A crash can leave the staging tree or its temporary note. Don't touch unrecognised names.
      if (/^\.saving-[0-9a-f]{8}(?:\.json)?$/.test(name)) await tidy(join(folder, name))
    }
    const newest = (await versions(folder)).find((name) => !isBeforeRestore(name))
    if (newest) {
      const prev = join(folder, newest)
      const summary = await summaryOf(folder, newest).catch(() => false as const)
      // A missing or corrupt modern snapshot must never prevent creation of a fresh one.
      if (summary !== false && (!summary || (summary.files === tree.files.size && summary.bytes === tree.bytes))) {
        const old = await readTree(prev).catch(() => null)
        if (old && sameFiles(tree, old)) {
          const stored = await fingerprint(prev, old).catch(() => null)
          if (stored && (!summary || summary.digest === stored) && stored === await fingerprint(saveFolder, tree)) {
            await stillSame(saveFolder, tree)
            return 'unchanged'
          }
        }
      }
    }
    await pruneVersions(folder, (await addVersion(saveFolder, tree, folder, '')).id)
    return 'made'
  } catch (err) {
    throw await explain(err, 'back up', saveFolder, backupDir)
  }
}

/**
 * Lets the backups of a game follow it to a new id, unless that one has backups of its own. Throws when
 * the backup folder isn't there now, as it may be on a drive that comes back.
 */
export async function moveBackups(backupDir: string, from: string, to: string): Promise<void> {
  if (!(await isFolder(backupDir))) throw noBackupDrive(backupDir)
  const [old, next] = [join(backupDir, backupFolder(from)), join(backupDir, backupFolder(to))]
  if ((await isFolder(old)) && !(await isFolder(next))) await rename(old, next)
}

// Restoring.

/** One restore under way, so that the next start can put things right if Obsidian is cut off. */
interface Swap {
  live: string
  old: string
  fresh: string
  /** The new folder is in place, so the old one may go. */
  done?: boolean
}

const journalFile = (dataDir: string): string => join(dataDir, 'restoring.json')

function readJournal(dataDir: string): Swap[] {
  let list: unknown
  try {
    list = JSON.parse(readFileSync(journalFile(dataDir), 'utf8'))
  } catch {
    return []
  }
  // These folders get renamed and deleted, so take only names Obsidian itself would have given.
  return (Array.isArray(list) ? list : []).filter((s): s is Swap =>
    [s?.live, s?.old, s?.fresh].every((p) => typeof p === 'string' && isAbsolute(p)) &&
    /^\.obsidian-old-[0-9a-f]{8}$/.test(s.old.slice(s.live.length)) && s.old.startsWith(s.live) &&
    /^\.obsidian-new-[0-9a-f]{8}$/.test(s.fresh.slice(s.live.length)) && s.fresh.startsWith(s.live))
}

function writeJournal(dataDir: string, list: Swap[]): void {
  const file = journalFile(dataDir)
  if (!list.length) return rmSync(file, { force: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(list), { flush: true })
  renameSync(`${file}.tmp`, file)
}

/** Notes that the old saves are no longer needed. If this fails they are left where they are. */
function markDone(dataDir: string, swap: Swap): void {
  writeJournal(dataDir, readJournal(dataDir).map((s) => (s.old === swap.old ? { ...s, done: true } : s)))
}

function forgetSwap(dataDir: string, swap: Swap): void {
  try {
    writeJournal(dataDir, readJournal(dataDir).filter((s) => s.old !== swap.old))
  } catch (err) {
    console.error('Could not clear the note about a restore:', err) // The next start finds nothing left to do.
  }
}

/** Call at the start, before any game can be played. Never throws. */
export async function recoverRestores(dataDir: string): Promise<void> {
  for (const swap of readJournal(dataDir)) {
    const { live, old, fresh } = swap
    try {
      const [hasLive, hasOld, hasFresh] = await Promise.all([live, old, fresh].map(isFolder))
      if (!hasLive && !hasOld && !hasFresh) continue // Their drive isn't connected. Try again at the next start.
      if (!hasLive && hasOld) await renameWhenFree(old, live)
      else if (hasOld && swap.done === true) await remove(old)
      // The game may have made a new folder meanwhile, so the old one can hold the only good saves.
      else if (hasOld) console.warn(`Saves from before a restore that was cut off are still in ${old}.`)
      if (hasFresh) await remove(fresh)
      forgetSwap(dataDir, swap)
    } catch (err) {
      console.error('Could not finish a restore that was cut off:', err)
    }
  }
}

/** Puts a version back in the place of the saves, which are kept as a backup first. */
export async function restoreSaves(saveFolder: string, backupDir: string, gameId: string, version: string, dataDir: string): Promise<void> {
  const folder = join(backupDir, backupFolder(gameId))
  const tag = randomBytes(4).toString('hex')
  const swap: Swap = { live: saveFolder, old: `${saveFolder}.obsidian-old-${tag}`, fresh: `${saveFolder}.obsidian-new-${tag}` }
  try {
    await needBackupDrive(backupDir)
    if (await overlaps(saveFolder, backupDir)) throw new Explained('Save folders and backup folders must not overlap. Choose a different backup folder.')
    if (!(await versions(folder)).includes(version)) throw new Explained('That backup is no longer there. Choose another one.')
    if (!(await isFolder(parse(saveFolder).root))) throw noSaveFolder(saveFolder)
    // After Windows was set up again there is no folder yet, and that is when a backup matters most.
    const there = await lstat(saveFolder).then(() => true, (err: unknown) => {
      if (codeOf(err) === 'ENOENT') return false
      throw err
    })
    const source = join(folder, version)
    const expected = await summaryOf(folder, version).catch(() => { throw invalidCopy() })
    const snapshot = await readTree(source)
    if (!snapshot.files.size || snapshot.links || (expected && (expected.files !== snapshot.files.size || expected.bytes !== snapshot.bytes))) throw invalidCopy()
    const live = there ? await readTree(saveFolder) : null
    if (live?.links) {
      throw new Explained(`${saveFolder} has links to other folders in it, which a restore would lose. Nothing was changed. Copy the files back by hand from ${join(folder, version)}.`)
    }
    let kept: Awaited<ReturnType<typeof addVersion>> | null = null
    await mkdir(dirname(saveFolder), { recursive: true })
    await mkdir(swap.fresh, { mode: 0o700 })
    try {
      writeJournal(dataDir, [...readJournal(dataDir), swap]) // Before the copy, or one cut off would stay beside the saves.
      const verified = await copyTree(source, snapshot, swap.fresh)
      if (expected && verified.digest !== expected.digest) throw invalidCopy()
      // A damaged candidate must not create or prune even a single version of the user's live saves.
      if (live?.files.size) kept = await addVersion(saveFolder, live, folder, '-before-restore')
      if (there && live) await swapFolders(swap, dataDir, live, kept?.digest)
      else {
        const appeared = await lstat(saveFolder).then(() => true, (err: unknown) => {
          if (codeOf(err) === 'ENOENT') return false
          throw err
        })
        if (appeared) throw changed()
        await renameWhenFree(swap.fresh, swap.live)
        forgetSwap(dataDir, swap)
      }
    } catch (err) {
      await tidy(swap.fresh)
      // Kept while the saves are away from their place, or while there is something left to delete.
      if ((!there || (await isFolder(swap.live))) && !(await isFolder(swap.fresh))) forgetSwap(dataDir, swap)
      throw err
    }
    if (kept) await pruneVersions(folder, kept.id)
  } catch (err) {
    throw await explain(err, 'restore', saveFolder, backupDir)
  }
}

async function swapFolders(swap: Swap, dataDir: string, baseline: Tree, safetyDigest?: string): Promise<void> {
  const { live, old, fresh } = swap
  await stillSame(live, baseline)
  const reserved = await lstat(old).then(() => true, (err: unknown) => {
    if (codeOf(err) === 'ENOENT') return false
    throw err
  })
  if (reserved) throw changed()
  await renameWhenFree(live, old)
  try {
    await stillSame(old, baseline) // A sync client could have written between the earlier check and rename.
    // Coarse filesystem timestamps can hide same-size edits. Only replace the old folder if
    // its actual bytes still match the pre-restore safety copy we preserved.
    if (safetyDigest && await fingerprint(old, baseline) !== safetyDigest) throw changed()
    await renameWhenFree(fresh, live)
  } catch (err) {
    await renameWhenFree(old, live).catch((again: unknown) => {
      console.error('Could not put the saves back:', again)
      throw new Explained(`Obsidian couldn't restore the saves or put the folder back. Your saves are safe in ${old}. Obsidian tries again at its next start.`)
    })
    throw err
  }
  try {
    markDone(dataDir, swap)
    await remove(old)
    forgetSwap(dataDir, swap)
  } catch (err) {
    console.error('Could not delete the replaced saves. The next start tries again:', err)
  }
}
