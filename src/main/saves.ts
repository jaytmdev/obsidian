/** Backs up and restores save files for games without cloud saves. Never follows links out of a save folder. */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, realpath, rename, rm, stat, utimes } from 'node:fs/promises'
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
  const found = await Promise.all(paths.map(isFolder))
  return paths.filter((_, i) => found[i])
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
  files: Map<string, { size: number; date: number }>
  /** Links and junctions. They are only counted, never opened. */
  links: number
  bytes: number
  tooBig: boolean
}

async function readTree(root: string, limited = false): Promise<Tree> {
  const tree: Tree = { folders: [], files: new Map(), links: 0, bytes: 0, tooBig: false }
  const waiting = ['']
  while (waiting.length && !tree.tooBig) {
    const at = waiting.pop()!
    for (const name of await readdir(join(root, at))) {
      const path = join(at, name)
      // Not from readdir's own answer, which takes files that OneDrive looks after for links.
      const info = await lstat(join(root, path))
      if (info.isSymbolicLink()) tree.links++
      else if (info.isDirectory()) {
        tree.folders.push(path)
        waiting.push(path)
      } else if (info.isFile()) {
        tree.files.set(path, { size: info.size, date: info.mtimeMs })
        tree.bytes += info.size
        if (limited && (tree.files.size > MOST_FILES || tree.bytes > MOST_BYTES)) {
          tree.tooBig = true
          break
        }
      }
    }
  }
  return tree
}

export async function measureFolder(path: string): Promise<{ files: number; bytes: number; tooBig: boolean }> {
  const { files, bytes, tooBig } = await readTree(path, true)
  return { files: files.size, bytes, tooBig }
}

const sameFiles = (a: Tree, b: Tree): boolean =>
  a.files.size === b.files.size &&
  [...a.files].every(([path, one]) => {
    const other = b.files.get(path)
    return !!other && other.size === one.size && Math.abs(other.date - one.date) <= SAME_DATE_MS
  })

async function copyTree(from: string, tree: Tree, to: string): Promise<void> {
  try {
    await mkdir(to, { recursive: true })
    for (const folder of tree.folders) await mkdir(join(to, folder), { recursive: true })
    for (const [path, { date }] of tree.files) {
      await copyFile(join(from, path), join(to, path))
      await utimes(join(to, path), date / 1000, date / 1000)
    }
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
  const names = await readdir(folder).catch((err: unknown) => {
    if (codeOf(err) === 'ENOENT') return []
    throw err
  })
  return names.filter((name) => VERSION.test(name)).sort().reverse()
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
    const tree = await readTree(join(folder, id)).catch(() => null)
    if (!tree) continue // Deleted or unreadable since.
    const at = Date.parse(id.replace(VERSION, '$1T$2:$3:$4.$5Z'))
    list.push({ id, at, files: tree.files.size, bytes: tree.bytes, beforeRestore: isBeforeRestore(id) })
  }
  return list
}

/** Copies the saves to a version of their own. */
async function addVersion(saveFolder: string, tree: Tree, folder: string, ending: '' | '-before-restore'): Promise<string> {
  const temp = join(folder, `${UNFINISHED}${randomBytes(4).toString('hex')}`)
  try {
    await copyTree(saveFolder, tree, temp)
    const taken = await versions(folder)
    let name: string
    let at = Date.now()
    do name = new Date(at++).toISOString().replace(/[:.]/g, '-') + ending
    while (taken.includes(name))
    await renameWhenFree(temp, join(folder, name))
    return name
  } catch (err) {
    await tidy(temp)
    throw err
  }
}

/** Deletes the oldest of each kind. Only touches names Obsidian gives, and never the version just made. */
async function pruneVersions(folder: string, made: string): Promise<void> {
  const all = await versions(folder)
  const before = all.filter(isBeforeRestore)
  const ordinary = all.filter((name) => !isBeforeRestore(name))
  for (const name of [...ordinary.slice(KEPT), ...before.slice(KEPT_BEFORE_RESTORE)]) {
    if (name !== made) await tidy(join(folder, name))
  }
}

/** Backs up the saves, unless there are none or the newest backup already has them. */
export async function backupSaves(saveFolder: string, backupDir: string, gameId: string): Promise<'made' | 'unchanged' | 'empty'> {
  try {
    if (!(await isFolder(saveFolder))) throw noSaveFolder(saveFolder)
    await needBackupDrive(backupDir)
    const tree = await readTree(saveFolder)
    if (!tree.files.size) return 'empty'
    const folder = join(backupDir, backupFolder(gameId))
    await mkdir(folder, { recursive: true })
    for (const name of await readdir(folder)) if (name.startsWith(UNFINISHED)) await tidy(join(folder, name))
    const newest = (await versions(folder)).find((name) => !isBeforeRestore(name))
    if (newest && sameFiles(tree, await readTree(join(folder, newest)))) return 'unchanged'
    await pruneVersions(folder, await addVersion(saveFolder, tree, folder, ''))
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
    if (!(await versions(folder)).includes(version)) throw new Explained('That backup is no longer there. Choose another one.')
    if (!(await isFolder(parse(saveFolder).root))) throw noSaveFolder(saveFolder)
    // After Windows was set up again there is no folder yet, and that is when a backup matters most.
    const there = await isFolder(saveFolder)
    const live = there ? await readTree(saveFolder) : null
    if (live?.links) {
      throw new Explained(`${saveFolder} has links to other folders in it, which a restore would lose. Nothing was changed. Copy the files back by hand from ${join(folder, version)}.`)
    }
    const kept = live?.files.size ? await addVersion(saveFolder, live, folder, '-before-restore') : null
    try {
      await mkdir(dirname(saveFolder), { recursive: true })
      writeJournal(dataDir, [...readJournal(dataDir), swap]) // Before the copy, or one cut off would stay beside the saves.
      await copyTree(join(folder, version), await readTree(join(folder, version)), swap.fresh)
      if (there) await swapFolders(swap, dataDir)
      else {
        await renameWhenFree(swap.fresh, swap.live)
        forgetSwap(dataDir, swap)
      }
    } catch (err) {
      await tidy(swap.fresh)
      // Kept while the saves are away from their place, or while there is something left to delete.
      if ((!there || (await isFolder(swap.live))) && !(await isFolder(swap.fresh))) forgetSwap(dataDir, swap)
      throw err
    }
    if (kept) await pruneVersions(folder, kept)
  } catch (err) {
    throw await explain(err, 'restore', saveFolder, backupDir)
  }
}

async function swapFolders(swap: Swap, dataDir: string): Promise<void> {
  const { live, old, fresh } = swap
  await renameWhenFree(live, old)
  try {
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
