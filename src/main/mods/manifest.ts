/**
 * The list of what Obsidian put into one game: every file of every mod, and every file of the game
 * that had to make way. Files are written and deleted by this list, so nothing odd is read from it.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ModSource } from '../../shared/mods'
import { isObject, readWhenFree, replaceFile } from '../data'
import { entryPath, ModError, pathKey } from './paths'

export const MOD_SOURCES: ModSource[] = ['file', 'thunderstore', 'modrinth']

/** One file a mod wrote. */
export interface ModFile {
  /** Inside the game's folder, with forward slashes. */
  path: string
  /** Its name in the archive, to unpack it again. */
  entry: string
  size: number
  sha256: string
  /** Settings and the like. Whatever else is in its place is left there, and that is nothing to report. */
  soft?: true
}

export interface ModRecord {
  id: string
  name: string
  version?: string
  source: ModSource
  /** What the source calls it, to look for updates. */
  ref?: string
  enabled: boolean
  /** Work on its files has begun and not ended. */
  unfinished?: true
  /** Obsidian's copy is the mod's one file itself, such as a .jar, and not an archive of its files. */
  whole?: true
  installedAt: number
  files: ModFile[]
}

/** A file of the game that a mod took the place of. */
export interface Original {
  path: string
  /** Its name in the backups folder. */
  file: string
  size: number
  sha256: string
}

export interface Manifest {
  version: 1
  /** The folder the last mod went to. */
  folder?: string
  /** Folders Obsidian made for mods. They go again once they are empty. */
  made?: string[]
  /** In the order they were installed. Where two have the same file, the later one's is used. */
  mods: ModRecord[]
  /** By pathKey. */
  originals: Record<string, Original>
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HASH = /^[0-9a-f]{64}$/
const isSize = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isName = (value: unknown, max = 200): value is string => typeof value === 'string' && !!value.trim() && value.length <= max

/** The path if it is one a mod's file may have. */
function safePath(value: unknown): string | null {
  try {
    return typeof value === 'string' && entryPath(value) === value ? value : null
  } catch {
    return null
  }
}

function readFile(value: unknown): ModFile | null {
  if (!isObject(value)) return null
  const { path, entry, size, sha256, soft } = value
  if (safePath(path) === null || typeof entry !== 'string' || !isSize(size) || typeof sha256 !== 'string' || !HASH.test(sha256)) return null
  return { path: path as string, entry, size, sha256, ...(soft === true && { soft }) }
}

function readMod(value: unknown): ModRecord | null {
  if (!isObject(value)) return null
  const { id, name, version, source, ref, enabled, unfinished, whole, installedAt, files } = value
  if (typeof id !== 'string' || !ID.test(id) || !isName(name) || !MOD_SOURCES.includes(source as ModSource)) return null
  if (typeof enabled !== 'boolean' || !isSize(installedAt) || !Array.isArray(files)) return null
  const read = files.map(readFile)
  if (read.includes(null)) return null
  return {
    id, name, source: source as ModSource, enabled, installedAt, files: read as ModFile[],
    ...(isName(version, 100) && { version }), ...(isName(ref, 300) && { ref }), ...(unfinished === true && { unfinished }),
    ...(whole === true && read.length === 1 && { whole })
  }
}

/** Throws when any part of it makes no sense: guessing would leave files in the game that nothing remembers. */
export function parseManifest(text: string): Manifest {
  const raw: unknown = JSON.parse(text)
  if (!isObject(raw) || raw['version'] !== 1 || !Array.isArray(raw['mods']) || !isObject(raw['originals'])) throw new Error('Not a list of mods.')
  const mods = raw['mods'].map(readMod)
  if (mods.includes(null) || new Set(mods.map((m) => m!.id)).size !== mods.length) throw new Error('A mod in the list makes no sense.')
  const originals: Manifest['originals'] = {}
  for (const [key, value] of Object.entries(raw['originals'])) {
    const { path, file, size, sha256 } = isObject(value) ? value : {}
    const fine = safePath(path) !== null && pathKey(path as string) === key && typeof file === 'string' && ID.test(file) &&
      isSize(size) && typeof sha256 === 'string' && HASH.test(sha256)
    if (!fine) throw new Error('A kept file in the list makes no sense.')
    originals[key] = { path: path as string, file: file as string, size: size as number, sha256: sha256 as string }
  }
  const folder = safePath(raw['folder'])
  const made = Array.isArray(raw['made']) ? raw['made'].filter((f): f is string => safePath(f) !== null) : []
  return { version: 1, mods: mods as ModRecord[], originals, ...(folder !== null && { folder }), ...(made.length && { made }) }
}

const fileOf = (dir: string): string => join(dir, 'mods.json')

/** What is recorded for a game. Nothing yet is fine, but a list that can't be read stops everything. */
export async function readManifest(dir: string): Promise<Manifest> {
  const file = fileOf(dir)
  const text = await readWhenFree(file)
  if (text === null) return { version: 1, mods: [], originals: {} }
  try {
    return parseManifest(text)
  } catch (err) {
    console.error(`The list of mods in ${file} could not be read:`, err)
    throw new ModError(
      `Obsidian can't read its list of this game's mods (${file}), so it won't change the game's files. ` +
      `The copy from before the last change is beside it, as mods.json.bak.`
    )
  }
}

/** In place before any of the game's files is touched, and with the list from before it kept beside it. */
export function saveManifest(dir: string, manifest: Manifest): void {
  const file = fileOf(dir)
  mkdirSync(dir, { recursive: true })
  if (existsSync(file)) copyFileSync(file, `${file}.bak`)
  replaceFile(file, JSON.stringify(manifest, null, 2))
}

/** Each mod's files by pathKey. Worked out once, as a mod's files never change. */
const byKey = new WeakMap<ModRecord, Map<string, ModFile>>()

/** The mod whose copy of a file is the one in the game: the last one that is on. */
export function ownerOf(manifest: Manifest, key: string, except?: ModRecord): { mod: ModRecord; file: ModFile } | null {
  for (const mod of manifest.mods.toReversed()) {
    if (!mod.enabled || mod === except) continue
    let files = byKey.get(mod)
    if (!files) byKey.set(mod, (files = new Map(mod.files.map((f) => [pathKey(f.path), f]))))
    const file = files.get(key)
    if (file) return { mod, file }
  }
  return null
}
