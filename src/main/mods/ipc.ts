/** What the page may ask about mods. Free of Electron, so tests can use it as it is. */
import { lstat, realpath, rm } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type {
  InstalledMod, ModChoice, ModReport, ModsApi, ThunderstoreGame, ThunderstorePackage, ThunderstorePage, ThunderstorePlan, ThunderstoreResult
} from '../../shared/mods'
import type { Game } from '../../shared/types'
import { backupFolder } from '../saves'
import { checkGameFolder, entryPath, inside, ModError } from './paths'
import { place } from './place'
import { GameMods } from './store'
import { communityFor, isNewer, resolve, route, routeLoader, search, Thunderstore, type Community, type Package } from './thunderstore'
import type { Fetch } from './download'
import { Zip } from './zip'

export interface ModsDeps {
  handle<A extends unknown[]>(channel: keyof ModsApi, fn: (...args: A) => unknown): void
  /** Obsidian's data folder. Each game gets a folder of its own in mods/ inside it. */
  dir: string
  /** Throws for a game that isn't in the library. */
  game(id: string): Game
  /** Runs while the game can't be started, and refuses while it is open, being updated, moved or tidied up after. */
  whileFree<T>(id: string, work: (game: Game) => Promise<T>): Promise<T>
  /** Asks the user for a .zip file. */
  pickArchive(): Promise<string | null>
  /** Whether the user chose this folder in a Windows dialog. */
  isPicked(path: string): boolean
  /** Folders that hold more than one game, and those of Windows and Obsidian itself. Asked each time, as settings change. */
  shared(): string[]
  own(): string[]
  /** Not Electron's, which hides redirects from the host check. */
  fetch: Fetch
  /** Obsidian's own version, which mod sites ask to be told. */
  version: string
}

export function registerMods(deps: ModsDeps): void {
  const { handle } = deps
  /** Archives the user chose in a Windows dialog. The page can't name any others. */
  const chosen = new Set<string>()
  const needChosen = (file: unknown): string => {
    if (typeof file !== 'string' || !chosen.has(file)) throw new ModError('Choose the mod\'s file with "Add mod from file" first.')
    return file
  }
  const text = (value: unknown, max: number): string => {
    if (typeof value !== 'string' || value.length > max) throw new ModError("Those details of the mod aren't valid. Check them and try again.")
    return value
  }
  /** A folder inside the game or inside an archive: empty, or a path that is safe to join. */
  const folderIn = (value: unknown): string => {
    const folder = text(value, 1024)
    if (folder === '') return folder
    try {
      if (entryPath(folder) === folder) return folder
    } catch {
      // Said below, in words that fit a folder.
    }
    throw new ModError('Choose a folder inside the game for the mod.')
  }
  const modsOf = async (game: Game): Promise<GameMods> => {
    if (!game.installed || !game.installPath) throw new ModError(`${game.title} isn't installed, so there is nowhere to put mods.`)
    await checkGameFolder(game.installPath, deps.shared(), deps.own())
    return new GameMods(join(deps.dir, 'mods', backupFolder(game.id)), game.installPath)
  }

  handle('listMods', async (id: string) => (await modsOf(deps.game(id))).list())
  handle('pickMod', async (id: string) => {
    const mods = await modsOf(deps.game(id))
    const file = await deps.pickArchive()
    if (!file) return null
    if (!/\.zip$/i.test(file)) throw new ModError('Obsidian installs mods from .zip files. Unpack other archives and zip them first.')
    chosen.add(file)
    return mods.preview(file)
  })
  handle('modTarget', async (id: string, file: unknown, folder: unknown) => {
    const game = deps.game(id)
    const mods = await modsOf(game)
    if (typeof folder !== 'string' || !deps.isPicked(folder)) throw new ModError('Choose that folder with the button next to it.')
    // With links followed, as the same folder can be reached by more than one path.
    const [root, picked] = await Promise.all([realpath(game.installPath!), realpath(folder)])
    if (!inside(picked, root)) throw new ModError(`Choose a folder inside ${game.installPath}. Mods only go into the game's own folder.`)
    return mods.targetFor(needChosen(file), folderIn(relative(root, picked).split(sep).join('/')))
  })
  handle('installMod', (id: string, file: unknown, choice: unknown) =>
    deps.whileFree(id, async (game) => {
      const { name, folder, strip } = (choice && typeof choice === 'object' ? choice : {}) as Partial<Record<keyof ModChoice, unknown>>
      const to = folderIn(folder)
      const without = folderIn(strip)
      return (await modsOf(game)).install(needChosen(file), {
        name: text(name, 200), source: 'file', folder: to, place: (files) => place(files, to, without)
      })
    }))
  handle('enableMod', (id: string, modId: unknown, enabled: unknown) =>
    deps.whileFree(id, async (game) => {
      if (typeof enabled !== 'boolean') throw new ModError('Choose whether the mod is on or off.')
      return (await modsOf(game)).setEnabled(text(modId, 100), enabled)
    }))
  handle('removeMod', (id: string, modId: unknown) =>
    deps.whileFree(id, async (game) => (await modsOf(game)).remove(text(modId, 100))))

  // Thunderstore.

  const thunderstore = new Thunderstore(join(deps.dir, 'mods', 'thunderstore'), deps.fetch, deps.version)
  void thunderstore.clearDownloads()
  const communityOf = async (game: Game): Promise<Community | null> => communityFor(await thunderstore.games(), game)
  /** The community of a game Obsidian can install for, with its program where Thunderstore says it is. */
  const needCommunity = async (game: Game): Promise<Community> => {
    const community = await communityOf(game)
    if (!community) throw new ModError(`Thunderstore has no mods for ${game.title}.`)
    const why = community.unsupported ?? ((await hasProgram(game, community)) ? undefined : 'folder')
    if (why) throw new ModError(`Obsidian can't install Thunderstore mods for ${game.title}. Use a mod manager made for it.`)
    return community
  }
  /** Mods go beside the game's program, so that has to be in the folder Obsidian knows. */
  const hasProgram = async (game: Game, community: Community): Promise<boolean> => {
    if (!game.installPath) return false
    if (!community.exeNames.length) return true
    const found = await Promise.all(community.exeNames.map((exe) => lstat(join(game.installPath!, exe)).then((f) => f.isFile(), () => false)))
    return found.includes(true)
  }
  const installedOf = (mods: InstalledMod[]): Map<string, InstalledMod> =>
    new Map(mods.flatMap((m) => (m.source === 'thunderstore' && m.ref && m.version ? [[m.ref, m] as const] : [])))
  /** What installing a package means for each package it needs, given what is in the game. */
  const steps = (order: Package[], installed: Map<string, InstalledMod>, wanted: string): (ThunderstorePlan['steps'][number] & { found: Package })[] =>
    order.map((found) => {
      const have = installed.get(found.id)
      // Something a package needs is left as it is once it is there. Only what was asked for is brought up to date.
      const action = !have ? 'install' : found.id === wanted && isNewer(found.version, have.version!) ? 'update' : 'keep'
      return { id: found.id, name: shown(found.name), version: found.version, bytes: found.bytes, action, found }
    })
  const shown = (name: string): string => name.replaceAll('_', ' ')

  handle('thunderstoreGame', async (id: string): Promise<ThunderstoreGame | null> => {
    const game = deps.game(id)
    const community = await communityOf(game)
    if (!community) return null
    const unsupported = community.unsupported as ThunderstoreGame['unsupported'] ?? ((await hasProgram(game, community)) ? undefined : 'folder')
    return { community: community.slug, name: community.name, ...(unsupported && { unsupported }) }
  })
  handle('thunderstoreSearch', async (id: string, query: unknown, page: unknown, refresh: unknown): Promise<ThunderstorePage> => {
    const game = deps.game(id)
    const community = await needCommunity(game)
    const { at, packages } = await thunderstore.list(community, refresh === true)
    const installed = installedOf((await (await modsOf(game)).list()).mods)
    const loaders = (await thunderstore.games()).loaderPacks.map((p) => p.id)
    const found = search(packages, text(query, 200), typeof page === 'number' && page >= 0 ? page : 0, loaders)
    return {
      at, total: found.total,
      packages: found.packages.map((p): ThunderstorePackage => ({
        id: p.id, owner: p.owner, name: shown(p.name), version: p.version, description: p.description, icon: p.icon, downloads: p.downloads,
        bytes: p.bytes, deprecated: p.deprecated, ...(installed.has(p.id) && { installed: installed.get(p.id)!.version! })
      }))
    }
  })
  handle('thunderstorePlan', async (id: string, packageId: unknown): Promise<ThunderstorePlan> => {
    const game = deps.game(id)
    const { packages } = await thunderstore.list(await needCommunity(game))
    const installed = installedOf((await (await modsOf(game)).list()).mods)
    return { steps: steps(resolve(packages, text(packageId, 200)), installed, text(packageId, 200)).map(({ found: _, ...step }) => step) }
  })
  handle('thunderstoreInstall', async (id: string, packageId: unknown): Promise<ThunderstoreResult> => {
    const wanted = text(packageId, 200)
    // Said before anything is downloaded, not after.
    const community = await deps.whileFree(id, needCommunity)
    const game = deps.game(id)
    const { packages } = await thunderstore.list(community)
    const { loaderPacks } = await thunderstore.games()
    const todo = steps(resolve(packages, wanted), installedOf((await (await modsOf(game)).list()).mods), wanted).filter((s) => s.action !== 'keep')
    const files = new Map<string, string>()
    try {
      for (const { found } of todo) files.set(found.id, await checked(await thunderstore.fetchPackage(found), found))
      return await deps.whileFree(id, async (now) => {
        const mods = await modsOf(now)
        const result: ThunderstoreResult = { backedUp: 0, changed: [], kept: null, installed: [] }
        const add = (report: ModReport): void => {
          result.backedUp += report.backedUp
          result.changed.push(...report.changed)
          result.kept ??= report.kept
        }
        for (const { found, name } of todo) {
          const before = installedOf((await mods.list()).mods).get(found.id)
          const pack = loaderPacks.find((p) => p.id === found.id)
          try {
            add(await mods.install(files.get(found.id)!, {
              name, version: found.version, source: 'thunderstore', ref: found.id,
              place: (entries) => (pack ? routeLoader(entries, pack) : route(entries, community, found.id))
            }))
            // The new one is in place before the old one goes, so a failure leaves the old one.
            if (before) add(await mods.remove(before.id))
          } catch (err) {
            if (!result.installed.length) throw err
            throw new ModError(`${result.installed.join(', ')} was installed, but ${name} wasn't: ${err instanceof Error ? err.message : String(err)}`)
          }
          result.installed.push(name)
        }
        return result
      })
    } finally {
      for (const file of files.values()) await rm(file, { force: true }).catch(() => {})
    }
  })
  handle('thunderstoreUpdates', async (id: string): Promise<Record<string, string>> => {
    const game = deps.game(id)
    const installed = installedOf((await (await modsOf(game)).list()).mods)
    // The list is large, so it is only asked for when there is something to compare it with.
    if (!installed.size) return {}
    const community = await communityOf(game)
    if (!community || community.unsupported) return {}
    const { packages } = await thunderstore.list(community)
    return Object.fromEntries([...installed].flatMap(([ref, mod]) => {
      const latest = packages.get(ref)
      return latest && isNewer(latest.version, mod.version!) ? [[mod.id, latest.version]] : []
    }))
  })
}

/** A package says who it is in its manifest.json. One that says something else isn't the one that was asked for. */
async function checked(file: string, wanted: Package): Promise<string> {
  try {
    const zip = await Zip.open(file)
    try {
      const entry = zip.files.find((e) => e.path === 'manifest.json')
      const said: unknown = entry ? JSON.parse((await zip.read(entry, 256 * 1024)).toString('utf8').replace(/^\ufeff/, '')) : null
      const { name, version_number: version } = (said && typeof said === 'object' ? said : {}) as Record<string, unknown>
      if (name !== wanted.name || version !== wanted.version) {
        throw new ModError(`The file Thunderstore sent isn't ${wanted.id} ${wanted.version}, so Obsidian didn't install it.`)
      }
      return file
    } finally {
      await zip.close()
    }
  } catch (err) {
    await rm(file, { force: true }).catch(() => {})
    throw err instanceof SyntaxError ? new ModError(`The file Thunderstore sent isn't ${wanted.id} ${wanted.version}, so Obsidian didn't install it.`) : err
  }
}
