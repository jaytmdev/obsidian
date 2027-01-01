/**
 * Puts mods into a game and takes them out again, by copying files and nothing else: no file of a
 * mod is ever run.
 *
 * Every file written is in the game's list (manifest.ts) before it is in the game. A file of the
 * game that a mod replaces is copied away first and comes back when the mod goes. Where two mods
 * have the same file, the one installed later wins, and the other's copy returns when it leaves.
 * A file that something else has changed since is never overwritten or deleted without a copy.
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, rename, rm, rmdir, statfs } from 'node:fs/promises'
import { basename, dirname, join, parse } from 'node:path'
import type { InstalledMod, ModList, ModPreview, ModReport, ModSource, ModTarget } from '../../shared/mods'
import { ownerOf, readManifest, saveManifest, type Manifest, type ModFile, type ModRecord, type Original } from './manifest'
import { entryPath, ModError, onDisk, pathKey, Places } from './paths'
import { nameFromFile, place, suggest, wrapper, type Placed } from './place'
import { Zip, ZIP_LIMITS, type ZipLimits } from './zip'

/** Left beside a file while its new contents are written. */
const PARTIAL = /\.obsidian-mod-[0-9a-f]{8}$/
const NAME_MAX = 120
const LOADER_FOLDERS = ['bepinex', 'melonloader']

export interface NewMod {
  name: string
  version?: string
  source: ModSource
  ref?: string
  /** Gives each file of the archive its place inside the game. */
  place(files: string[]): Placed[]
  /** Remembered as the folder to offer next time. */
  folder?: string
  /** The file is the mod itself, such as a .jar, and goes into the game under this name without being unpacked. */
  whole?: string
}

/** Obsidian's copy of a mod: an archive of its files, or its one file. */
interface Pack {
  files: string[]
  /** Writes one file to `to`, which must not exist yet, or nowhere when only its checksum is wanted. */
  unpack(entry: string, to: string | null): Promise<Wanted>
  close(): Promise<void>
}

async function zipPack(file: string, limits: ZipLimits): Promise<Pack> {
  const zip = await Zip.open(file, limits)
  const byPath = new Map(zip.files.map((e) => [e.path, e]))
  return {
    files: [...byPath.keys()],
    unpack: async (entry, to) => {
      const found = byPath.get(entry)
      if (!found) throw new ModError("Obsidian's copy of that mod has changed, so it wasn't used.")
      return zip.unpack(found, to)
    },
    close: () => zip.close()
  }
}

function wholePack(file: string, name: string): Pack {
  return {
    files: [name],
    unpack: async (_entry, to) => {
      if (to !== null) await copyFile(file, to, constants.COPYFILE_EXCL)
      const at = to ?? file
      return { size: (await lstat(at)).size, sha256: await sha256Of(at) }
    },
    close: async () => {}
  }
}

type Wanted = Pick<ModFile, 'size' | 'sha256'>

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException | null)?.code ?? ''
const gone = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(codeOf(err))

function sha256Of(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256')
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('error', fail).on('end', () => done(hash.digest('hex')))
  })
}

/** What is at a place now. The file is only read when its size leaves a question open. */
async function look(path: string): Promise<{ there: boolean; is(wanted: Wanted | undefined): Promise<boolean> }> {
  const info = await lstat(path).catch((err: unknown) => {
    if (gone(err)) return null
    throw err
  })
  let hash: Promise<string> | undefined
  return {
    there: !!info,
    is: async (wanted) => !!wanted && !!info?.isFile() && info.size === wanted.size && (await (hash ??= sha256Of(path))) === wanted.sha256
  }
}

/** A virus scanner often holds a file that was just written, so this tries for a moment. */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(codeOf(err)) || attempt >= 4) throw err
      await new Promise((done) => setTimeout(done, 150))
    }
  }
}

/** One at a time for each game, as each step starts from what the list says. */
const queues = new Map<string, Promise<unknown>>()

export class GameMods {
  /**
   * @param dir Obsidian's own folder for this game's mods.
   * @param root The game's folder. Nothing is written outside it.
   */
  constructor(private readonly dir: string, private readonly root: string, private readonly limits: ZipLimits = ZIP_LIMITS) {}

  private alone<T>(work: () => Promise<T>): Promise<T> {
    const turn = (queues.get(this.dir) ?? Promise.resolve()).then(work, work)
    const settled = turn.catch(() => {})
    queues.set(this.dir, settled)
    void settled.then(() => {
      if (queues.get(this.dir) === settled) queues.delete(this.dir)
    })
    return turn
  }

  /** A mod's one file keeps another ending, so that it is never taken for an archive. */
  private archive = (mod: Pick<ModRecord, 'id' | 'whole'>): string => join(this.dir, 'archives', `${mod.id}.${mod.whole ? 'file' : 'zip'}`)
  private kept = (file: string): string => join(this.dir, 'backups', file)

  async list(): Promise<ModList> {
    const manifest = await readManifest(this.dir)
    const mods: InstalledMod[] = []
    for (const mod of manifest.mods) {
      let replaced = 0
      let changed = 0
      for (const file of mod.enabled ? mod.files : []) {
        if (ownerOf(manifest, pathKey(file.path))?.mod !== mod) replaced++
        else if (!file.soft && (await lstat(onDisk(this.root, file.path)).catch(() => null))?.size !== file.size) changed++
      }
      mods.push({
        id: mod.id, name: mod.name, source: mod.source, enabled: mod.enabled, installedAt: mod.installedAt,
        files: mod.files.length, bytes: mod.files.reduce((sum, f) => sum + f.size, 0), unfinished: !!mod.unfinished, replaced,
        changed: mod.unfinished ? 0 : changed, ...(mod.version && { version: mod.version }), ...(mod.ref && { ref: mod.ref })
      })
    }
    return { mods, folder: manifest.folder ?? null }
  }

  /** Looks into an archive without unpacking it, and says where its files could go. */
  async preview(file: string): Promise<ModPreview> {
    const zip = await Zip.open(file, this.limits)
    try {
      const files = zip.files.map((e) => e.path)
      if (!files.length) throw new ModError('That archive has no files in it.')
      const manifest = await readManifest(this.dir)
      const folders = await this.folders()
      const has = (folder: string): boolean => folders.has(pathKey(folder))
      const targets: ModTarget[] = []
      for (const s of suggest(files, has)) targets.push(await this.target(manifest, files, s.folder, s.strip, s.why))
      return {
        file, files: files.length, bytes: zip.files.reduce((sum, e) => sum + e.size, 0), targets, ...(await about(zip, file))
      }
    } finally {
      await zip.close()
    }
  }

  /** The same for a folder the user chose. */
  async targetFor(file: string, folder: string): Promise<ModTarget> {
    const zip = await Zip.open(file, this.limits)
    try {
      const files = zip.files.map((e) => e.path)
      // Chosen by hand, so the archive's own top folder is most likely wanted inside it.
      return await this.target(await readManifest(this.dir), files, folder, '', 'chosen')
    } finally {
      await zip.close()
    }
  }

  private async target(manifest: Manifest, files: string[], folder: string, strip: string, why: ModTarget['why']): Promise<ModTarget> {
    const placed = place(files, folder, strip)
    let replaces = 0
    for (const { path } of placed) {
      if (!ownerOf(manifest, pathKey(path)) && (await lstat(onDisk(this.root, path)).catch(() => null))) replaces++
    }
    return { folder, strip, why, sample: placed[0]!.path, replaces }
  }

  /** The game's folders that matter for a suggestion, in small letters. */
  private async folders(): Promise<Set<string>> {
    const found = new Set<string>()
    const read = async (inside: string): Promise<string[]> => {
      const entries = await readdir(onDisk(this.root, inside), { withFileTypes: true }).catch(() => [])
      const names = entries.filter((e) => e.isDirectory()).map((e) => (inside ? `${inside}/${e.name}` : e.name))
      for (const name of names) found.add(pathKey(name))
      return names
    }
    // One level more where a mod loader keeps its own folders.
    for (const folder of await read('')) if (LOADER_FOLDERS.includes(pathKey(folder))) await read(folder)
    return found
  }

  /**
   * Installs an archive. Obsidian keeps its own copy, so the mod can be turned off and on again
   * when the file it came from is long gone.
   */
  install(file: string, details: NewMod): Promise<ModReport> {
    return this.alone(async () => {
      const manifest = await readManifest(this.dir)
      await this.needGame()
      await this.clearLeftovers(manifest)
      const id = randomUUID()
      const self = { id, ...(details.whole !== undefined && { whole: true as const }) }
      const report = newReport()
      const zips = new Zips(this.archive, this.limits)
      let added: ModRecord | undefined
      try {
        await mkdir(dirname(this.archive(self)), { recursive: true })
        await needRoom(this.dir, (await lstat(file)).size)
        await copyFile(file, this.archive(self), constants.COPYFILE_EXCL)
        const pack = await zips.open({ ...self, files: details.whole === undefined ? [] : [{ entry: details.whole }] })
        const placed = details.place(pack.files)
        const places = new Set<string>()
        const files: ModFile[] = []
        // Everything is unpacked once to nowhere, so a damaged archive is found before the game is touched.
        for (const { entry, path, soft } of placed) {
          if (!pack.files.includes(entry) || entryPath(path) !== path || places.has(pathKey(path))) throw new ModError('Obsidian got the places of that mod wrong, so nothing was installed.')
          places.add(pathKey(path))
          files.push({ path, entry, ...(await pack.unpack(entry, null)), ...(soft && { soft: true as const }) })
        }
        await needRoom(this.root, files.reduce((sum, f) => sum + f.size, 0))
        const mod: ModRecord = {
          ...self, name: cleanName(details.name), source: details.source, enabled: true, unfinished: true, installedAt: Date.now(), files,
          ...(details.version && { version: details.version.slice(0, 100) }), ...(details.ref && { ref: details.ref })
        }
        manifest.mods.push((added = mod))
        if (details.folder !== undefined) {
          if (details.folder) manifest.folder = details.folder
          else delete manifest.folder
        }
        saveManifest(this.dir, manifest)
        await this.arrive(manifest, mod, zips, report)
        delete mod.unfinished
        saveManifest(this.dir, manifest)
        return report
      } catch (err) {
        if (added) await this.takeBack(manifest, added, zips, true)
        else {
          await zips.close()
          await rm(this.archive(self), { force: true }).catch(() => {})
        }
        throw explain(err, 'Nothing was installed.')
      } finally {
        await zips.close()
      }
    })
  }

  /** Puts a mod's files into the game, or takes them out and brings back what was there. */
  setEnabled(id: string, enabled: boolean): Promise<ModReport> {
    return this.alone(async () => {
      const manifest = await readManifest(this.dir)
      const mod = find(manifest, id)
      const report = newReport()
      if (mod.enabled === enabled && !mod.unfinished) return report
      await this.needGame()
      await this.clearLeftovers(manifest)
      const zips = new Zips(this.archive, this.limits)
      try {
        mod.enabled = enabled
        mod.unfinished = true
        saveManifest(this.dir, manifest)
        if (enabled) {
          try {
            await this.arrive(manifest, mod, zips, report)
          } catch (err) {
            await this.takeBack(manifest, mod, zips, false)
            throw err
          }
        } else await this.leave(manifest, mod, zips, report)
        delete mod.unfinished
        saveManifest(this.dir, manifest)
        return report
      } catch (err) {
        throw explain(err, enabled ? 'The mod is still off.' : "The mod isn't fully off yet. Try again.")
      } finally {
        await zips.close()
      }
    })
  }

  /** Takes a mod out of the game and forgets it. */
  remove(id: string): Promise<ModReport> {
    return this.alone(async () => {
      const manifest = await readManifest(this.dir)
      const mod = find(manifest, id)
      const report = newReport()
      const zips = new Zips(this.archive, this.limits)
      try {
        // A mod that is off has nothing in the game.
        if (mod.enabled || mod.unfinished) {
          await this.needGame()
          await this.clearLeftovers(manifest)
          mod.enabled = false
          mod.unfinished = true
          saveManifest(this.dir, manifest)
          await this.leave(manifest, mod, zips, report)
        }
        await zips.close()
        manifest.mods = manifest.mods.filter((m) => m !== mod)
        saveManifest(this.dir, manifest)
        await rm(this.archive(mod), { force: true }).catch((err: unknown) => console.error('Could not delete the archive of a removed mod:', err))
        return report
      } catch (err) {
        throw explain(err, "The mod isn't fully removed yet. Try again.")
      } finally {
        await zips.close()
      }
    })
  }

  /** The game's folder has to be there: on a drive that is away, every file would look deleted. */
  private async needGame(): Promise<void> {
    if (!(await lstat(this.root).catch(() => null))?.isDirectory()) {
      throw new ModError(`Obsidian can't find the game's folder ${this.root}. Connect its drive, or install the game again.`)
    }
  }

  /** Undoes a step that failed. If that fails too, the mod stays in the list as unfinished, to be tried again. */
  private async takeBack(manifest: Manifest, mod: ModRecord, zips: Zips, forget: boolean): Promise<void> {
    try {
      mod.enabled = false
      mod.unfinished = true
      saveManifest(this.dir, manifest)
      await this.leave(manifest, mod, zips, newReport())
      delete mod.unfinished
      if (forget) manifest.mods = manifest.mods.filter((m) => m !== mod)
      saveManifest(this.dir, manifest)
      if (forget) {
        await zips.close()
        await rm(this.archive(mod), { force: true })
      }
    } catch (err) {
      console.error(`Could not undo the changes of the mod ${mod.name}:`, err)
    }
  }

  /** Puts in the game every file of a mod that no later mod has its own copy of. */
  private async arrive(manifest: Manifest, mod: ModRecord, zips: Zips, report: ModReport): Promise<void> {
    const places = new Places(this.root)
    const todo: { file: ModFile; full: string }[] = []
    // First look at every place, and put the game's own files aside. Nothing in the game changes yet.
    for (const file of mod.files) {
      const key = pathKey(file.path)
      if (ownerOf(manifest, key)?.mod !== mod) continue
      const full = await places.file(file.path)
      const seen = await look(full)
      if (await seen.is(file)) continue
      const under = ownerOf(manifest, key, mod)
      const original = manifest.originals[key]
      if (seen.there && !(await seen.is(under?.file)) && !(await seen.is(original))) {
        if (file.soft) continue // Settings that are there already are the ones to use.
        if (under || original) await this.keepCopy(full, file.path, report) // Someone changed it since.
        else {
          manifest.originals[key] = await this.putAside(full, file.path)
          report.backedUp++
        }
      }
      todo.push({ file, full })
    }
    for (const { file } of todo) await this.makeFolders(manifest, dirname(file.path))
    saveManifest(this.dir, manifest)
    const pack = await zips.open(mod)
    for (const { file, full } of todo) await this.write(pack, file, full)
  }

  /** Takes a mod's files out, and brings back what was there before it: another mod's copy, or the game's own file. */
  private async leave(manifest: Manifest, mod: ModRecord, zips: Zips, report: ModReport): Promise<void> {
    const places = new Places(this.root)
    const spent: string[] = []
    const originals = { ...manifest.originals }
    for (const file of mod.files) {
      const key = pathKey(file.path)
      const full = await places.file(file.path).catch(() => null)
      const next = ownerOf(manifest, key, mod)
      const original = originals[key]
      const seen = full === null ? null : await look(full)
      const untouched = !!seen && (await seen.is(file))
      const changed = (): void => void (file.soft || report.changed.push(file.path))
      if (next) {
        if (untouched && !(await seen!.is(next.file))) await this.write(await zips.open(next.mod), next.file, full!)
        else if (!seen || !(await seen.is(next.file))) changed()
        continue
      }
      if (original) {
        // Already back when a repair of the game, or an earlier try, has put it there.
        if (!(seen && (await seen.is(original)))) {
          if (!untouched || !(await this.putBack(original, full!))) {
            changed()
            await this.keepOriginal(original, report)
          }
        }
        spent.push(original.file)
        delete originals[key]
        continue
      }
      if (untouched) await rm(full!)
      else if (seen?.there || !seen) changed()
    }
    // Only now, so that a step that failed half way leaves the list as it was and can be done again.
    manifest.originals = originals
    const left: string[] = []
    // The longest first, as a folder can only go after those inside it.
    for (const folder of (manifest.made ?? []).toSorted((a, b) => b.length - a.length)) {
      // Only goes when it is empty. One that is gone already needs no remembering either.
      const stays = await rmdir(onDisk(this.root, folder)).then(() => false, (err: unknown) => !gone(err))
      if (stays) left.push(folder)
    }
    if (left.length) manifest.made = left
    else delete manifest.made
    saveManifest(this.dir, manifest)
    for (const file of spent) await rm(this.kept(file), { force: true }).catch(() => {})
  }

  /** Unpacks one file beside its place and moves it there in one step, so the game never has half a file. */
  private async write(pack: Pack, file: ModFile, full: string): Promise<void> {
    const partial = `${full}.obsidian-mod-${randomUUID().slice(0, 8)}`
    try {
      if ((await pack.unpack(file.entry, partial)).sha256 !== file.sha256) throw new ModError("Obsidian's copy of that mod has changed, so it wasn't used.")
      await renameOver(partial, full)
    } catch (err) {
      await rm(partial, { force: true }).catch(() => {})
      throw err
    }
  }

  /** Copies a file of the game away before a mod takes its place, and checks the copy. */
  private async putAside(full: string, path: string): Promise<Original> {
    const file = randomUUID()
    await mkdir(join(this.dir, 'backups'), { recursive: true })
    const { size } = await lstat(full)
    await needRoom(this.dir, size)
    const sha256 = await sha256Of(full)
    await copyFile(full, this.kept(file), constants.COPYFILE_EXCL)
    if ((await sha256Of(this.kept(file))) !== sha256) {
      await rm(this.kept(file), { force: true }).catch(() => {})
      throw new ModError(`Obsidian couldn't make a good copy of ${full}, so it left the file alone.`)
    }
    return { path, file, size, sha256 }
  }

  /** Brings a file of the game back. False when the copy is gone or damaged, which leaves the game as it is. */
  private async putBack(original: Original, full: string): Promise<boolean> {
    const partial = `${full}.obsidian-mod-${randomUUID().slice(0, 8)}`
    try {
      await copyFile(this.kept(original.file), partial, constants.COPYFILE_EXCL)
      if ((await sha256Of(partial)) !== original.sha256) throw Object.assign(new Error('The copy has changed.'), { code: 'ENOENT' })
      await renameOver(partial, full)
      return true
    } catch (err) {
      await rm(partial, { force: true }).catch(() => {})
      if (!gone(err)) throw err
      console.error(`The kept copy of ${original.path} could not be used:`, err)
      return false
    }
  }

  private keptFolder(report: ModReport): string {
    return (report.kept ??= join(this.dir, 'kept', new Date().toISOString().replace(/[:.]/g, '-')))
  }

  /** Keeps what is about to be overwritten, when it is neither the game's own file nor a mod's. */
  private async keepCopy(full: string, path: string, report: ModReport): Promise<void> {
    const to = onDisk(this.keptFolder(report), path)
    await mkdir(dirname(to), { recursive: true })
    await copyFile(full, to)
    report.changed.push(path)
  }

  /** The game's own file can't go back, as something else is in its place now. It is kept where the user can find it. */
  private async keepOriginal(original: Original, report: ModReport): Promise<void> {
    const to = onDisk(this.keptFolder(report), original.path)
    await mkdir(dirname(to), { recursive: true })
    await copyFile(this.kept(original.file), to).catch((err: unknown) => {
      if (!gone(err)) throw err // Gone means an earlier try has kept it already.
    })
  }

  /** Makes the folders a file needs, and notes the new ones so they can go again. */
  private async makeFolders(manifest: Manifest, folder: string): Promise<void> {
    const parts = folder === '.' ? [] : folder.split('/')
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join('/')
      const made = await mkdir(onDisk(this.root, path)).then(() => true, (err: unknown) => {
        if (codeOf(err) === 'EEXIST') return false
        throw err
      })
      if (made && !manifest.made?.includes(path)) manifest.made = [...(manifest.made ?? []), path]
    }
  }

  /** Deletes what a step that was cut off left behind: copies nothing refers to, and half-written files. */
  private async clearLeftovers(manifest: Manifest): Promise<void> {
    const sweep = async (folder: string, wanted: (name: string) => boolean): Promise<void> => {
      for (const name of await readdir(folder).catch(() => [])) {
        if (!wanted(name)) await rm(join(folder, name), { force: true }).catch(() => {})
      }
    }
    const ids = new Set(manifest.mods.map((m) => basename(this.archive(m))))
    const kept = new Set(Object.values(manifest.originals).map((o) => o.file))
    await sweep(join(this.dir, 'archives'), (name) => ids.has(name))
    await sweep(join(this.dir, 'backups'), (name) => kept.has(name))
    const folders = new Set(manifest.mods.filter((m) => m.unfinished).flatMap((m) => m.files.map((f) => dirname(onDisk(this.root, f.path)))))
    for (const folder of folders) await sweep(folder, (name) => !PARTIAL.test(name))
  }
}

/** Obsidian's copies of mods that are open for one step. */
class Zips {
  private readonly open_ = new Map<string, Pack>()

  constructor(private readonly path: (mod: Pick<ModRecord, 'id' | 'whole'>) => string, private readonly limits: ZipLimits) {}

  async open(mod: Pick<ModRecord, 'id' | 'whole'> & { files: Pick<ModFile, 'entry'>[] }): Promise<Pack> {
    let pack = this.open_.get(mod.id)
    if (!pack) {
      const file = this.path(mod)
      const missing = (err: unknown): never => {
        if (gone(err)) throw new ModError("Obsidian's copy of that mod is missing, so it can't put its files back. Remove the mod and install it again.")
        throw err
      }
      if (mod.whole) {
        await lstat(file).catch(missing)
        pack = wholePack(file, mod.files[0]!.entry)
      } else pack = await zipPack(file, this.limits).catch(missing)
      this.open_.set(mod.id, pack)
    }
    return pack
  }

  async close(): Promise<void> {
    for (const pack of this.open_.values()) await pack.close().catch(() => {})
    this.open_.clear()
  }
}

const newReport = (): ModReport => ({ backedUp: 0, changed: [], kept: null })

function find(manifest: Manifest, id: unknown): ModRecord {
  const mod = manifest.mods.find((m) => m.id === id)
  if (!mod) throw new ModError('That mod is no longer in the list.')
  return mod
}

function cleanName(name: unknown): string {
  const clean = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
  if (!clean || clean.length > NAME_MAX) throw new ModError(`Give the mod a name of 1 to ${NAME_MAX} characters.`)
  return clean
}

async function needRoom(folder: string, bytes: number): Promise<void> {
  const room = await statfs(folder).catch(() => null)
  if (room && room.bavail * room.bsize < bytes) {
    throw new ModError(`There isn't enough free space on ${parse(folder).root} for that mod. Free some up and try again.`)
  }
}

/** Thunderstore packages say their own name and version. For any other archive, its file name has to do. */
async function about(zip: Zip, file: string): Promise<{ name: string; version?: string }> {
  const wrap = wrapper(zip.files.map((e) => e.path))
  const entry = zip.files.find((e) => e.path === 'manifest.json') ?? (wrap ? zip.files.find((e) => e.path === `${wrap}/manifest.json`) : undefined)
  try {
    const said: unknown = entry ? JSON.parse((await zip.read(entry, 256 * 1024)).toString('utf8').replace(/^\ufeff/, '')) : null
    const { name, version_number: version } = (said && typeof said === 'object' ? said : {}) as Record<string, unknown>
    if (typeof name === 'string' && name.trim() && typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)) {
      return { name: cleanName(name.replaceAll('_', ' ').slice(0, NAME_MAX)), version }
    }
  } catch {
    // Not such a file after all.
  }
  return { name: nameFromFile(basename(file)) }
}

/** Says what went wrong in words that help, and what state things are in now. */
function explain(err: unknown, outcome: string): Error {
  if (err instanceof ModError) return new ModError(`${err.message} ${outcome}`)
  console.error('A change to a mod failed:', err)
  const code = codeOf(err)
  const path = (err as NodeJS.ErrnoException | null)?.path
  if (['EBUSY', 'EPERM', 'EACCES'].includes(code)) {
    return new ModError(`Windows won't let Obsidian change ${path ?? "the game's files"}. Close the game and anything else using its folder, then try again. ${outcome}`)
  }
  if (code === 'ENOSPC') return new ModError(`The drive is full. Free some space and try again. ${outcome}`)
  return new ModError(`Obsidian couldn't change the game's files: ${err instanceof Error ? err.message : String(err)} ${outcome}`)
}
