/**
 * Where a mod's files may go. Names come from archives other people made, so each one is checked
 * before it is joined to a folder: nothing may lead out of the game, or be a name Windows can't hold.
 */
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** An error whose text is fit to show as it is. */
export class ModError extends Error {}

const SEGMENT_MAX = 255
const PATH_MAX = 1024
/** Windows opens these as devices, whatever comes after the first dot. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)$/i
// A colon also names a drive or a second stream of a file.
const FORBIDDEN = /[<>:"|?*\u0000-\u001f]/

/**
 * The path of a file inside an archive, with forward slashes and no slash at the end. Throws for
 * anything that could land outside the folder it is unpacked to.
 */
export function entryPath(name: string): string {
  const refuse = (why: string): never => {
    throw new ModError(`The archive has a file named "${printable(name)}", which ${why}.`)
  }
  if (typeof name !== 'string' || !name) return refuse('has no name')
  // Windows takes either slash, so both are separators here.
  const path = name.replaceAll('\\', '/').replace(/\/$/, '')
  if (!path || path.length > PATH_MAX || !path.isWellFormed()) return refuse('is empty, damaged or too long')
  if (path.startsWith('/')) return refuse('is a full path')
  for (const part of path.split('/')) {
    if (!part) return refuse('has an empty folder name')
    if (part === '.' || part === '..') return refuse('leads out of its folder')
    if (FORBIDDEN.test(part)) return refuse("has a character Windows doesn't allow")
    if (part.length > SEGMENT_MAX) return refuse('is too long')
    if (/[ .]$/.test(part)) return refuse('ends in a dot or a space, which Windows drops')
    if (DEVICE.test(part.split('.')[0]!.trimEnd())) return refuse('is a name Windows keeps for devices')
  }
  return path
}

/** File names can hold anything, and this one goes into a message. */
const printable = (name: unknown): string => String(name).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 120)

/** How Windows tells two names apart: capitals don't count. */
export const pathKey = (path: string): string => path.toLowerCase()

/** Whether a path is a folder or somewhere inside it. */
export function inside(path: string, folder: string): boolean {
  const way = relative(folder, path)
  return way === '' || (!isAbsolute(way) && way !== '..' && !way.startsWith(`..${sep}`))
}

/** The place on disk of a path with forward slashes. */
export const onDisk = (root: string, path: string): string => join(root, ...path.split('/'))

/** A path with its links followed, as far as it exists. */
async function follow(path: string): Promise<string> {
  const full = resolve(path)
  for (let at = full, rest = ''; ; rest = join(basename(at), rest), at = dirname(at)) {
    const found = await realpath(at).catch(() => null)
    if (found) return rest ? join(found, rest) : found
    if (at === dirname(at)) return full
  }
}

/**
 * Refuses a game folder that holds more than the game: a whole drive, the user's own folders, or
 * Windows. A program added by hand can sit anywhere, and a mod may replace whatever is beside it.
 * `shared` are folders the game's may not hold, and `own` ones it may not be inside of either.
 */
export async function checkGameFolder(root: string, shared: string[], own: string[]): Promise<void> {
  const folder = await follow(root)
  const refuse = (): never => {
    throw new ModError(`${folder} holds more than this game, so Obsidian won't put mods there.`)
  }
  if (dirname(folder) === folder) refuse()
  for (const place of await Promise.all([...shared, ...own].map(follow))) if (inside(place, folder)) refuse()
  for (const place of await Promise.all(own.map(follow))) if (inside(folder, place)) refuse()
}

/**
 * Checks where files are about to be written. A folder inside the game may be a link to somewhere
 * else, so the real place of each one has to be inside the game's real folder.
 */
export class Places {
  private readonly folders = new Map<string, boolean>()
  private realRoot: string | undefined

  constructor(readonly root: string) {}

  /** The full path for a checked relative one. Throws when it leads out of the game, or is a link or a folder. */
  async file(path: string): Promise<string> {
    const full = onDisk(this.root, path)
    const folder = dirname(full)
    let fine = this.folders.get(folder)
    if (fine === undefined) {
      this.realRoot ??= await realpath(this.root)
      fine = inside(full, this.root) && full !== resolve(this.root) && inside(await follow(folder), this.realRoot)
      this.folders.set(folder, fine)
    }
    if (!fine) throw new ModError(`${path} would be written outside the game's folder, so nothing was changed.`)
    const there = await lstat(full).catch(() => null)
    if (there && !there.isFile()) {
      throw new ModError(`${full} is a folder or a link, which a mod's file can't take the place of. Nothing was changed.`)
    }
    return full
  }
}
