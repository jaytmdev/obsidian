/** Moves a game's folder. The original is only given up once the new copy is known to be good. */
import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { copyFile, mkdir, open, readdir, realpath, rename, rm, stat, statfs } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'

interface Tree {
  /** Relative paths, parents before children. */
  dirs: string[]
  /** Keyed by relative path. */
  files: Map<string, { size: number; modified: number }>
}

/** Copies this process is working on. */
const inUse = new Set<string>()

/** Deletes what a move that was cut short, by closing Obsidian for example, left in a folder. */
export async function clearLeftovers(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    const path = join(folder, name)
    // Not .obsidian-moved ones, which are the original until the move has been recorded.
    if (/\.obsidian-(partial|done)-[0-9a-f]{8}$/.test(name) && !inUse.has(path)) await discard(path)
  }
}

/** For copies nothing depends on, so a stubborn one isn't a failure. */
async function discard(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() =>
    console.warn(`Obsidian could not delete ${path}`)
  )
}

/**
 * Moves `from` into `toParent`, keeping its name, and returns the new path. `commit` records
 * the new place, and if it throws the move is undone. Stopping it through `signal` leaves the
 * game where it was.
 */
export async function moveFolder(
  from: string,
  toParent: string,
  commit: (path: string) => Promise<void> = async () => {},
  signal?: AbortSignal
): Promise<string> {
  if (!isAbsolute(from) || !isAbsolute(toParent)) throw new Error('Choose a full folder path to move to.')
  const source = resolve(from)
  const parent = resolve(toParent)
  if (source === parse(source).root) throw new Error("A whole drive can't be moved.")
  if (!(await stat(source).catch(() => null))?.isDirectory()) throw new Error(`${source} is missing.`)
  const target = join(parent, basename(source))
  const refuse = (): void => {
    throw new Error("A game can't be moved into its own folder. Choose another one.")
  }
  if (contains(source, parent)) refuse()
  if (existsSync(target)) throw new Error(`${target} already exists. Choose another folder.`)
  // Windows refuses to make the top of a drive, even though it is there.
  if (parent !== parse(parent).root) await mkdir(parent, { recursive: true })
  // The same check again without shortcuts, as a junction could lead back into the source.
  if (contains(await realpath(source), await realpath(parent))) refuse()

  // Before looking at free space, which an unfinished copy may be taking up.
  for (const folder of new Set([parent, dirname(source)])) await clearLeftovers(folder)

  if ((await stat(source)).dev === (await stat(parent)).dev && (await renameHere(source, target))) {
    try {
      await commit(target)
    } catch (err) {
      await rename(target, source)
      throw err
    }
    return target
  }

  await copyAcross(source, target, parent, signal)
  // Renaming fails if a file is in use, which is found out before anything is deleted.
  const tag = randomUUID().slice(0, 8)
  const leaving = `${source}.obsidian-moved-${tag}`
  try {
    signal?.throwIfAborted() // The last chance to stop. From here on it is quicker to finish.
    await renameBusy(source, leaving)
  } catch (err) {
    await rm(target, { recursive: true, force: true, maxRetries: 3 })
    throw err
  }
  try {
    await commit(target)
  } catch (err) {
    await rename(leaving, source)
    await rm(target, { recursive: true, force: true, maxRetries: 3 })
    throw err
  }
  // The move is complete by now. The new name lets clearLeftovers finish this if Obsidian is closed.
  const done = `${source}.obsidian-done-${tag}`
  inUse.add(done)
  await discard(await rename(leaving, done).then(() => done, () => leaving))
  inUse.delete(done)
  return target
}

/** Returns false when the folders turn out to be on different drives. */
async function renameHere(from: string, to: string): Promise<boolean> {
  try {
    await renameBusy(from, to)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') return false
    throw err
  }
}

async function renameBusy(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
      // Virus scanners hold on to files for a moment.
      if (attempt >= 3) throw new Error(`Windows won't let ${from} be moved. Close anything using it and try again.`)
      await new Promise((done) => setTimeout(done, 200))
    }
  }
}

/** Copies under a temporary name, so an unfinished copy never looks like the game. */
async function copyAcross(source: string, target: string, parent: string, signal?: AbortSignal): Promise<void> {
  const tree = await readTree(source)
  const bytes = [...tree.files.values()].reduce((sum, f) => sum + f.size, 0)
  const { bavail, bsize } = await statfs(parent)
  if (bavail * bsize < bytes) throw new Error(`There isn't enough free space in ${parent}.`)

  const partial = `${target}.obsidian-partial-${randomUUID().slice(0, 8)}`
  inUse.add(partial)
  try {
    await mkdir(partial)
    for (const dir of tree.dirs) await mkdir(join(partial, dir))
    for (const file of tree.files.keys()) {
      signal?.throwIfAborted()
      await copyFile(join(source, file), join(partial, file), constants.COPYFILE_EXCL)
    }
    for (const file of tree.files.keys()) {
      signal?.throwIfAborted()
      if (!(await sameContents(join(source, file), join(partial, file)))) {
        throw new Error(`${file} did not copy correctly, so nothing was moved. Try again.`)
      }
    }
    if (!sameTree(tree, await readTree(source))) {
      throw new Error("The game's files changed during the move, so nothing was moved. Close the game and try again.")
    }
    await renameBusy(partial, target)
  } catch (err) {
    await rm(partial, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    throw err
  } finally {
    inUse.delete(partial)
  }
}

async function readTree(root: string): Promise<Tree> {
  const tree: Tree = { dirs: [], files: new Map() }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        tree.dirs.push(path)
        await walk(path)
      } else if (entry.isFile()) {
        const { size, mtimeMs } = await stat(join(root, path))
        tree.files.set(path, { size, modified: mtimeMs })
      } else throw new Error(`${join(root, path)} is a link, which can't be moved to another drive.`)
    }
  }
  await walk('')
  return tree
}

function sameTree(a: Tree, b: Tree): boolean {
  return (
    a.dirs.length === b.dirs.length &&
    a.files.size === b.files.size &&
    a.dirs.every((dir, i) => b.dirs[i] === dir) &&
    [...a.files].every(([path, file]) => {
      const other = b.files.get(path)
      return other?.size === file.size && other.modified === file.modified
    })
  )
}

export async function sameContents(a: string, b: string): Promise<boolean> {
  if ((await stat(a)).size !== (await stat(b)).size) return false
  const [one, two] = [await open(a), await open(b).catch(() => null)]
  try {
    if (!two) return false
    const [left, right] = [Buffer.allocUnsafe(1 << 20), Buffer.allocUnsafe(1 << 20)]
    for (let at = 0; ; ) {
      const [x, y] = await Promise.all([one.read(left, 0, left.length, at), two.read(right, 0, right.length, at)])
      if (x.bytesRead !== y.bytesRead) return false
      if (!x.bytesRead) return true
      if (!left.subarray(0, x.bytesRead).equals(right.subarray(0, y.bytesRead))) return false
      at += x.bytesRead
    }
  } finally {
    await one.close()
    await two?.close()
  }
}

/** True when `path` is `folder` or somewhere inside it. */
function contains(folder: string, path: string): boolean {
  const [outer, inner] = [folder.toLowerCase(), path.toLowerCase()]
  return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep)
}
