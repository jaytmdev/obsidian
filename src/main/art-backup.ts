import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

/** Only Obsidian's own copies, never a selected source image or a file supplied by imported JSON. */
const OWN_ART = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpe?g|png|webp|avif|gif)$/
const VAULT = ['backups', 'artwork'] as const
const COVERS = ['covers'] as const
const STALE_MS = 24 * 60 * 60 * 1000

export function managedArtworkName(dir: string, file: string): string | undefined {
  const name = basename(file)
  return OWN_ART.test(name) && dirname(resolve(file)) === resolve(dir, 'covers') ? name : undefined
}

async function info(file: string) {
  return lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
    return undefined
  })
}

/** Walks only app-owned directory components. A Windows junction is a link, not a directory here. */
async function managedDir(dir: string, parts: readonly string[], create = false): Promise<string | undefined> {
  let path = resolve(dir)
  if (!(await info(path))?.isDirectory()) return
  for (const part of parts) {
    path = join(path, part)
    let entry = await info(path)
    if (!entry && create) {
      await mkdir(path).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err })
      entry = await info(path)
    }
    if (!entry?.isDirectory()) return
  }
  return path
}

export const managedCoverDir = (dir: string, create = false): Promise<string | undefined> => managedDir(dir, COVERS, create)

async function digest(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}

async function copyAtomically(dir: string, source: readonly string[], target: readonly string[], name: string, verify = false): Promise<boolean> {
  const from = await managedDir(dir, source)
  if (!from) return false
  const input = join(from, name)
  const stat = await info(input)
  if (!stat?.isFile() || !stat.size) return false
  const to = await managedDir(dir, target, true)
  if (!to) return false
  const path = join(to, name)
  const exists = await info(path)
  if (exists && (!exists.isFile() || !verify)) return exists.isFile() && !!exists.size
  if (exists?.size) {
    // Two different nonempty files are evidence to keep, not a reason to overwrite the only good one.
    if (exists.size !== stat.size) return false
    const [original, copy] = await Promise.all([digest(input), digest(path)])
    return original === copy
  }
  // A zero-byte mirror cannot contain an image. Replace it with the nonempty original.
  const temp = join(to, `.art-${randomUUID()}.tmp`)
  try {
    await copyFile(input, temp, constants.COPYFILE_EXCL)
    const copied = await open(temp, 'r+')
    try {
      await copied.sync()
    } finally {
      await copied.close()
    }
    if ((await managedDir(dir, target)) !== to) return false
    await rename(temp, path)
    return true
  } finally {
    if ((await managedDir(dir, target).catch(() => undefined)) === to) await rm(temp, { force: true }).catch(() => {})
  }
}

export async function backUpArtwork(dir: string, file: string, verify = false): Promise<boolean> {
  const name = managedArtworkName(dir, file)
  return !!name && copyAtomically(dir, COVERS, VAULT, name, verify)
}

async function inGroups(files: Iterable<string>, action: (file: string) => Promise<unknown>): Promise<void> {
  let group: Promise<unknown>[] = []
  for (const file of new Set(files)) {
    group.push(action(file))
    if (group.length < 8) continue
    await Promise.allSettled(group)
    group = []
  }
  await Promise.allSettled(group)
}

/** Heals missing active pictures without replacing an existing file with an older one. */
export async function restoreArtwork(dir: string, files: Iterable<string>): Promise<void> {
  await inGroups(files, async (file) => {
    const name = managedArtworkName(dir, file)
    if (name) await copyAtomically(dir, VAULT, COVERS, name)
  })
}

/** Each picture is immutable and shared by all of the snapshots that reference it. */
export async function keepArtwork(dir: string, active: Iterable<string>, kept: Iterable<string>): Promise<void> {
  await inGroups(active, (file) => backUpArtwork(dir, file))
  const used = new Set([...kept, ...active].flatMap((file) => managedArtworkName(dir, file) ?? []))
  const folder = await managedDir(dir, VAULT)
  if (!folder) return
  const entries = await readdir(folder, { withFileTypes: true })
  const old = Date.now() - STALE_MS
  for (const entry of entries) {
    if (!entry.isFile() || !OWN_ART.test(entry.name) || used.has(entry.name)) continue
    const file = join(folder, entry.name)
    // A fresh pick may only get its library reference after the copy is made.
    const saved = await info(file)
    if (saved?.isFile() && saved.ctimeMs < old) {
      if ((await managedDir(dir, VAULT)) !== folder) return
      await rm(file, { force: true }).catch(() => {})
    }
  }
}
