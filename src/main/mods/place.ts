/** Works out where the files of an archive go inside a game. No disk is touched here. */
import { entryPath, ModError, pathKey } from './paths'

/** Folders that games read mods from. Offered when the game has them. */
export const KNOWN_FOLDERS = ['BepInEx/plugins', 'Mods', 'Data']

/** One file of an archive and the place it gets, inside the game's folder. */
export interface Placed {
  entry: string
  path: string
  /** Settings and the like, which the game or the user changes: a file that is already there stays. */
  soft?: boolean
}

export interface Suggestion {
  folder: string
  strip: string
  why: 'layout' | 'known' | 'root'
}

const top = (path: string): string | null => (path.includes('/') ? path.slice(0, path.indexOf('/')) : null)
const lastPart = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** The one folder that holds everything in the archive, which many archives have just to be tidy. */
export function wrapper(files: string[]): string {
  const first = files[0] === undefined ? null : top(files[0])
  return first !== null && files.every((f) => top(f) === first) ? first : ''
}

/**
 * The places to offer, the most likely first. `has` says whether the game has a folder, whatever
 * its capitals. These are guesses, so the user always gets to choose.
 */
export function suggest(files: string[], has: (folder: string) => boolean): Suggestion[] {
  const out: Suggestion[] = []
  const add = (folder: string, strip: string, why: Suggestion['why']): void => {
    if (!out.some((s) => s.folder === folder && s.strip === strip)) out.push({ folder, strip, why })
  }
  const tops = (paths: string[]): string[] => [...new Set(paths.map(top).filter((t): t is string => t !== null))]
  const wrap = wrapper(files)
  // An archive laid out like the game itself goes on top of it, and then no other folder is likely.
  if (tops(files).some(has)) add('', '', 'layout')
  else if (wrap && tops(files.map((f) => f.slice(wrap.length + 1))).some(has)) add('', wrap, 'layout')
  for (const folder of out.length ? [] : KNOWN_FOLDERS) {
    if (!has(folder)) continue
    // "plugins/…" in the archive means the game's own plugins folder, not another one inside it.
    if (wrap && pathKey(wrap) === pathKey(lastPart(folder))) add(folder, wrap, 'known')
    add(folder, '', 'known')
  }
  add('', '', 'root')
  if (wrap) add('', wrap, 'root')
  return out
}

/** Gives each file its place. Files outside a folder that is stripped are left out. */
export function place(files: string[], folder: string, strip: string): Placed[] {
  if (folder !== '' && safe(folder) !== folder) throw new ModError('Choose a folder inside the game for the mod.')
  const placed: Placed[] = []
  for (const entry of files) {
    if (strip && !entry.startsWith(`${strip}/`)) continue
    const rest = strip ? entry.slice(strip.length + 1) : entry
    placed.push({ entry, path: entryPath(folder ? `${folder}/${rest}` : rest) })
  }
  if (!placed.length) throw new ModError('That archive has no files to install.')
  return placed
}

function safe(folder: string): string | null {
  try {
    return entryPath(folder)
  } catch {
    return null
  }
}

/** A name for a mod from the name of its file. */
export function nameFromFile(fileName: string): string {
  const name = fileName.replace(/\.zip$/i, '').replace(/[_]+/g, ' ').trim()
  return (name || 'Mod').slice(0, 120)
}
