/** What the page may ask about mods. Free of Electron, so tests can use it as it is. */
import { existsSync } from 'node:fs'
import { lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve as fullPath, sep } from 'node:path'
import {
  MOD_SORTS, type ModSort, type GameModList, type InstalledMod, type MinecraftSetup, type ModBatch, type ModChoice, type ModdableGame, type ModManagers, type ModPackage,
  type ModPage, type ModPlan, type ModReport, type ModsApi, type ThunderstoreGame
} from '../../shared/mods'
import type { Game } from '../../shared/types'
import { isObject, readWhenFree, replaceFile } from '../data'
import { backupFolder } from '../saves'
import { best, detect, GAME_VERSION, isLoader, Modrinth, type Wanted } from './modrinth'
import { managerPage, managersFor } from './managers'
import { checkGameFolder, entryPath, inside, ModError } from './paths'
import { place } from './place'
import { GameMods } from './store'
import { categoriesOf, communityFor, isNewer, resolve, route, routeLoader, search, Thunderstore, withLoader, type Community, type Package } from './thunderstore'
import type { Fetch } from './download'
import { Zip } from './zip'

export interface ModsDeps {
  handle<A extends unknown[]>(channel: keyof ModsApi, fn: (...args: A) => unknown): void
  /** Obsidian's data folder. Each game gets a folder of its own in mods/ inside it. */
  dir: string
  /** Throws for a game that isn't in the library. */
  game(id: string): Game
  games(): Game[]
  /** Runs while the game can't be started, and refuses while it is open, being updated, moved or tidied up after. */
  whileFree<T>(id: string, work: (game: Game) => Promise<T>): Promise<T>
  /** Asks the user for a .zip file. */
  pickArchive(): Promise<string | null>
  /** Whether the user chose this folder in a Windows dialog. */
  isPicked(path: string): boolean
  /** Opens a page in the user's browser. */
  openPage(url: string): Promise<void>
  /** Folders that hold more than one game, and those of Windows and Obsidian itself. Asked each time, as settings change. */
  shared(): string[]
  own(): string[]
  /** Not Electron's, which hides redirects from the host check. */
  fetch: Fetch
  /** Obsidian's own version, which mod sites ask to be told. */
  version: string
  /** Where Minecraft's own launcher keeps the game: .minecraft in the user's roaming folder. */
  minecraft: string
}

/** What was chosen for Minecraft: where its mods go, and which ones fit. */
interface Minecraft {
  folder: string
  loader: MinecraftSetup['loader'] & string
  gameVersion: string
}

/** Minecraft comes without a folder for mods in the place it is installed, and needs a loader to use any. */
export const isMinecraft = (game: Pick<Game, 'title'>): boolean => /^minecraft(:? java edition| launcher)?$/i.test(game.title.trim())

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
  /** Where Obsidian keeps what it knows of a game's mods. */
  const modsFolder = (id: string): string => join(deps.dir, 'mods', backupFolder(id))
  const minecraftId = (folder: string): string => `minecraft:${folder.toLowerCase()}`
  const modsOf = async (game: Game): Promise<GameMods> => {
    if (!game.installed || !game.installPath) throw new ModError(`${game.title} isn't installed, so there is nowhere to put mods.`)
    if (isMinecraft(game)) {
      // Its mods are in a folder of their own, which is the same whichever entry in the library the launcher has.
      const { folder } = await needMinecraft(game)
      await checkGameFolder(folder, deps.shared(), deps.own())
      return new GameMods(modsFolder(minecraftId(folder)), folder)
    }
    await checkGameFolder(game.installPath, deps.shared(), deps.own())
    return new GameMods(modsFolder(game.id), game.installPath)
  }

  // Minecraft's own setup. Kept in a file of its own, by game.

  const minecraftFile = join(deps.dir, 'mods', 'minecraft.json')
  const usualFolder = join(deps.minecraft, 'mods')
  const readMinecraft = async (): Promise<Record<string, Minecraft>> => {
    try {
      const saved: unknown = JSON.parse((await readWhenFree(minecraftFile)) ?? '{}')
      return Object.fromEntries(Object.entries(isObject(saved) ? saved : {}).filter((entry): entry is [string, Minecraft] => {
        const m = entry[1]
        return isObject(m) && typeof m['folder'] === 'string' && fullPath(m['folder']) === m['folder'] && isLoader(m['loader']) &&
          typeof m['gameVersion'] === 'string' && GAME_VERSION.test(m['gameVersion'])
      }))
    } catch (err) {
      console.error('The Minecraft setup could not be read:', err) // Chosen again in a moment.
      return {}
    }
  }
  const needMinecraft = async (game: Game): Promise<Minecraft> => {
    const all = await readMinecraft()
    const chosen = Object.hasOwn(all, game.id) ? all[game.id] : undefined
    if (!chosen) throw new ModError("Choose Minecraft's mods folder, its mod loader and its version first.")
    return chosen
  }
  const setupOf = async (game: Game): Promise<MinecraftSetup> => {
    const all = await readMinecraft()
    const chosen = Object.hasOwn(all, game.id) ? all[game.id] : undefined
    return {
      folder: chosen?.folder ?? null, usualFolder, loader: chosen?.loader ?? null, gameVersion: chosen?.gameVersion ?? null,
      detected: await detect(dirname(chosen?.folder ?? usualFolder))
    }
  }
  handle('minecraftSetup', async (id: string): Promise<MinecraftSetup | null> => {
    const game = deps.game(id)
    return isMinecraft(game) ? setupOf(game) : null
  })
  handle('setMinecraft', async (id: string, choice: unknown): Promise<MinecraftSetup> => {
    const game = deps.game(id)
    if (!isMinecraft(game)) throw new ModError(`${game.title} isn't Minecraft.`)
    const { folder, loader, gameVersion } = (isObject(choice) ? choice : {}) as Partial<Record<keyof Minecraft, unknown>>
    if (!isLoader(loader)) throw new ModError('Choose the mod loader your Minecraft uses.')
    if (typeof gameVersion !== 'string' || !GAME_VERSION.test(gameVersion)) throw new ModError('Give the version of Minecraft as it is written, such as 1.20.1.')
    if (typeof folder !== 'string' || (folder !== usualFolder && !deps.isPicked(folder))) throw new ModError('Choose that folder with the button next to it.')
    await checkGameFolder(folder, deps.shared(), deps.own())
    // The launcher only makes the folder once a loader has run, but the one around it has to be there.
    if (!(await lstat(dirname(folder)).catch(() => null))?.isDirectory()) {
      throw new ModError(`Obsidian can't find ${dirname(folder)}. Start Minecraft once, or choose the mods folder it uses.`)
    }
    await mkdir(folder, { recursive: true })
    await mkdir(dirname(minecraftFile), { recursive: true })
    replaceFile(minecraftFile, JSON.stringify({ ...(await readMinecraft()), [game.id]: { folder, loader, gameVersion } }, null, 2))
    return setupOf(game)
  })

  handle('listMods', async (id: string) => (await modsOf(deps.game(id))).list())
  handle('allMods', async (): Promise<GameModList[]> => {
    const lists: GameModList[] = []
    const seen = new Set<string>()
    const minecraft = await readMinecraft()
    for (const game of deps.games()) {
      if (!game.installed || !game.installPath) continue
      const own = isMinecraft(game) ? minecraft[game.id]?.folder : undefined
      const folder = modsFolder(own === undefined ? game.id : minecraftId(own))
      // Most games never had a mod, and a folder that isn't there says so at once. Two launchers can share one Minecraft.
      if (seen.has(folder) || !(await lstat(folder).catch(() => null))?.isDirectory()) continue
      seen.add(folder)
      try {
        const { mods } = await (await modsOf(game)).list()
        if (mods.length) lists.push({ gameId: game.id, mods })
      } catch (err) {
        lists.push({ gameId: game.id, mods: [], problem: err instanceof Error ? err.message : String(err) })
      }
    }
    return lists
  })

  const needArchive = (file: string): string => {
    if (!/\.zip$/i.test(file)) throw new ModError('Obsidian installs mods from .zip files. Unpack other archives and zip them first.')
    chosen.add(file)
    return file
  }
  const needArchives = (game: Game): void => {
    if (isMinecraft(game)) throw new ModError("Minecraft's mods aren't archives to unpack. Get them from Modrinth here.")
  }
  handle('pickModFile', async () => {
    const file = await deps.pickArchive()
    return file ? needArchive(file) : null
  })
  handle('dropModFile', async (file: unknown) => {
    // The path comes from Electron, which knows what was dropped.
    if (typeof file !== 'string' || !isAbsolute(file) || !(await lstat(file).catch(() => null))?.isFile()) {
      throw new ModError('Drop a .zip file from a folder on this PC.')
    }
    return needArchive(file)
  })
  handle('previewMod', async (id: string, file: unknown) => {
    const game = deps.game(id)
    needArchives(game)
    return (await modsOf(game)).preview(needChosen(file))
  })
  handle('pickMod', async (id: string) => {
    needArchives(deps.game(id))
    const mods = await modsOf(deps.game(id))
    const file = await deps.pickArchive()
    return file ? mods.preview(needArchive(file)) : null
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
      if (isMinecraft(game)) throw new ModError("Minecraft's mods aren't archives to unpack. Get them from Modrinth here.")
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

  // Modrinth, for Minecraft.

  const modrinth = new Modrinth(join(deps.dir, 'mods', 'modrinth'), deps.fetch, deps.version)
  void modrinth.clearDownloads()
  const ofModrinth = (mods: InstalledMod[]): Map<string, InstalledMod> =>
    new Map(mods.flatMap((m) => (m.source === 'modrinth' && m.ref ? [[m.ref, m] as const] : [])))
  /** What installing a mod means for each mod it needs, given what is in the folder. The one asked for comes last. */
  const modrinthSteps = (order: Wanted[], installed: Map<string, InstalledMod>): { step: ModPlan['steps'][number]; found: Wanted }[] =>
    order.map((found, i) => {
      const { title, version } = found
      const have = installed.get(version.projectId)
      // Something a mod needs is left as it is once it is there. Only what was asked for is brought up to date.
      const action = !have ? 'install' : i === order.length - 1 && have.version !== version.number ? 'update' : 'keep'
      return { step: { id: version.projectId, name: title, version: version.number, bytes: version.file.size, action }, found }
    })

  handle('modrinthSearch', async (id: string, query: unknown, page: unknown, sort: unknown): Promise<ModPage> => {
    const game = deps.game(id)
    const { loader, gameVersion } = await needMinecraft(game)
    const found = await modrinth.search(loader, gameVersion, text(query, 200), typeof page === 'number' && page >= 0 ? page : 0, sortOf(sort))
    const installed = ofModrinth((await (await modsOf(game)).list()).mods)
    return { ...found, packages: found.packages.map((p): ModPackage => ({ ...p, ...(installed.has(p.id) && { installed: installed.get(p.id)!.version ?? '' }) })) }
  })

  handle('modrinthPlan', async (id: string, projectId: unknown): Promise<ModPlan> => {
    const game = deps.game(id)
    const { loader, gameVersion } = await needMinecraft(game)
    const installed = ofModrinth((await (await modsOf(game)).list()).mods)
    return { steps: modrinthSteps(await modrinth.resolve(text(projectId, 64), loader, gameVersion), installed).map((s) => s.step) }
  })
  handle('modrinthInstall', async (id: string, projectId: unknown): Promise<ModBatch> => {
    // Said before anything is downloaded, not after.
    const { loader, gameVersion } = await deps.whileFree(id, needMinecraft)
    const game = deps.game(id)
    const order = await modrinth.resolve(text(projectId, 64), loader, gameVersion)
    const todo = modrinthSteps(order, ofModrinth((await (await modsOf(game)).list()).mods)).filter((s) => s.step.action !== 'keep')
    const files = new Map<string, string>()
    try {
      for (const { found } of todo) files.set(found.version.id, await modrinth.fetchFile(found.version))
      return await deps.whileFree(id, async (now) => {
        const mods = await modsOf(now)
        const result: ModBatch = { backedUp: 0, changed: [], kept: null, installed: [] }
        for (const { found: { title, version } } of todo) {
          const before = ofModrinth((await mods.list()).mods).get(version.projectId)
          try {
            merge(result, await mods.install(files.get(version.id)!, {
              name: title, version: version.number, source: 'modrinth', ref: version.projectId, whole: version.file.name,
              place: () => [{ entry: version.file.name, path: version.file.name }]
            }))
            // The new one is in place before the old one goes, so a failure leaves the old one.
            if (before) merge(result, await takePlace(mods, before))
          } catch (err) {
            if (!result.installed.length) throw err
            throw new ModError(`${result.installed.join(', ')} was installed, but ${title} wasn't: ${err instanceof Error ? err.message : String(err)}`)
          }
          result.installed.push(title)
        }
        return result
      })
    } finally {
      for (const file of files.values()) await rm(file, { force: true }).catch(() => {})
    }
  })
  handle('modrinthUpdates', async (id: string): Promise<Record<string, string>> => {
    const game = deps.game(id)
    if (!isMinecraft(game)) return {}
    const { loader, gameVersion } = await needMinecraft(game)
    const updates: Record<string, string> = {}
    for (const [ref, mod] of ofModrinth((await (await modsOf(game)).list()).mods)) {
      // One that can't be asked about now is simply not offered.
      const newest = best(await modrinth.versions(ref, loader, gameVersion).catch(() => []), loader, gameVersion)
      if (newest && newest.number !== mod.version) updates[mod.id] = newest.number
    }
    return updates
  })

  // Thunderstore.

  const thunderstore = new Thunderstore(join(deps.dir, 'mods', 'thunderstore'), deps.fetch, deps.version)
  void thunderstore.clearDownloads()
  const communityOf = async (game: Game): Promise<Community | null> => communityFor(await thunderstore.games(), game)
  /** The community of a game Obsidian can install for, with its program where Thunderstore says it is. */
  const needCommunity = async (game: Game): Promise<Community> => {
    const community = await communityOf(game)
    if (!community) throw new ModError(`Thunderstore has no mods for ${game.title}.`)
    if (await whyNot(game, community)) throw new ModError(`Obsidian can't install Thunderstore mods for ${game.title}. Use a mod manager made for it.`)
    return community
  }
  /** Mods go beside the game's program, so that has to be in the folder Obsidian knows. */
  const hasProgram = async (game: Game, community: Community): Promise<boolean> => {
    if (!game.installPath) return false
    if (!community.exeNames.length) return true
    const found = await Promise.all(community.exeNames.map((exe) => lstat(join(game.installPath!, exe)).then((f) => f.isFile(), () => false)))
    return found.includes(true)
  }
  /** What keeps Obsidian from installing for a game, if anything. */
  const whyNot = async (game: Game, community: Community): Promise<ThunderstoreGame['unsupported']> =>
    (community.unsupported as ThunderstoreGame['unsupported']) ?? ((await hasProgram(game, community)) ? undefined : 'folder')
  const installedOf = (mods: InstalledMod[]): Map<string, InstalledMod> =>
    new Map(mods.flatMap((m) => (m.source === 'thunderstore' && m.ref && m.version ? [[m.ref, m] as const] : [])))
  /** What installing a package means for each package it needs, given what is in the game. */
  const steps = (order: Package[], installed: Map<string, InstalledMod>, wanted: string): (ModPlan['steps'][number] & { found: Package })[] =>
    order.map((found) => {
      const have = installed.get(found.id)
      // Something a package needs is left as it is once it is there. Only what was asked for is brought up to date.
      const action = !have ? 'install' : found.id === wanted && isNewer(found.version, have.version!) ? 'update' : 'keep'
      return { id: found.id, name: shown(found.name), version: found.version, bytes: found.bytes, action, found }
    })
  const shown = (name: string): string => name.replaceAll('_', ' ')

  handle('modManagers', (id: string, unsupported: unknown): ModManagers => managersFor(deps.game(id), unsupported === true))
  handle('openModManager', (id: string, managerId: unknown) => {
    // The page names a manager, never an address.
    const page = managerPage(deps.game(id), managerId)
    if (!page) throw new ModError("Obsidian doesn't know that mod manager.")
    return deps.openPage(page)
  })

  handle('moddableGames', async (): Promise<ModdableGame[]> => {
    const found: ModdableGame[] = []
    const ecosystem = await thunderstore.games()
    for (const game of deps.games()) {
      if (!game.installed || !game.installPath) continue
      if (isMinecraft(game)) found.push({ gameId: game.id, site: 'modrinth' })
      const community = isMinecraft(game) ? null : communityFor(ecosystem, game)
      if (!community) continue
      const unsupported = await whyNot(game, community)
      found.push({ gameId: game.id, site: 'thunderstore', ...(unsupported && { unsupported }) })
    }
    return found
  })
  handle('thunderstoreGame', async (id: string): Promise<ThunderstoreGame | null> => {
    const game = deps.game(id)
    const community = await communityOf(game)
    if (!community) return null
    const unsupported = await whyNot(game, community)
    return { community: community.slug, name: community.name, ...(unsupported && { unsupported }) }
  })
  handle('thunderstoreSearch', async (id: string, query: unknown, page: unknown, refresh: unknown, sort: unknown, category: unknown): Promise<ModPage> => {
    const game = deps.game(id)
    const community = await needCommunity(game)
    const { at, packages } = await thunderstore.list(community, refresh === true)
    const installed = installedOf((await (await modsOf(game)).list()).mods)
    const loaders = (await thunderstore.games()).loaderPacks.map((p) => p.id)
    const found = search(packages, text(query, 200), typeof page === 'number' && page >= 0 ? page : 0, loaders, sortOf(sort), text(category ?? '', 60))
    return {
      at, total: found.total, categories: categoriesOf(packages),
      packages: found.packages.map((p): ModPackage => ({
        id: p.id, owner: p.owner, name: shown(p.name), version: p.version, description: p.description, icon: p.icon, downloads: p.downloads,
        bytes: p.bytes, deprecated: p.deprecated, ...(p.updated && { updated: p.updated }), ...(p.categories?.length && { categories: p.categories }), ...(installed.has(p.id) && { installed: installed.get(p.id)!.version! })
      }))
    }
  })
  handle('thunderstorePlan', async (id: string, packageId: unknown): Promise<ModPlan> => {
    const game = deps.game(id)
    const community = await needCommunity(game)
    const { packages } = await thunderstore.list(community)
    const installed = installedOf((await (await modsOf(game)).list()).mods)
    const order = withLoader(resolve(packages, text(packageId, 200)), packages, community, hasMelonLoader(game))
    return { steps: steps(order, installed, text(packageId, 200)).map(({ found: _, ...step }) => step) }
  })
  handle('thunderstoreInstall', async (id: string, packageId: unknown): Promise<ModBatch> => {
    const wanted = text(packageId, 200)
    // Said before anything is downloaded, not after.
    const community = await deps.whileFree(id, needCommunity)
    const game = deps.game(id)
    const { packages } = await thunderstore.list(community)
    const { loaderPacks } = await thunderstore.games()
    const order = withLoader(resolve(packages, wanted), packages, community, hasMelonLoader(game))
    const todo = steps(order, installedOf((await (await modsOf(game)).list()).mods), wanted).filter((s) => s.action !== 'keep')
    const files = new Map<string, string>()
    try {
      for (const { found } of todo) files.set(found.id, await checked(await thunderstore.fetchPackage(found), found))
      return await deps.whileFree(id, async (now) => {
        const mods = await modsOf(now)
        const result: ModBatch = { backedUp: 0, changed: [], kept: null, installed: [] }
        const add = (report: ModReport): void => merge(result, report)
        for (const { found, name } of todo) {
          const before = installedOf((await mods.list()).mods).get(found.id)
          const pack = loaderPacks.find((p) => p.id === found.id)
          try {
            add(await mods.install(files.get(found.id)!, {
              name, version: found.version, source: 'thunderstore', ref: found.id,
              place: (entries) => (pack ? routeLoader(entries, pack) : route(entries, community, found.id, found.needs))
            }))
            // The new one is in place before the old one goes, so a failure leaves the old one.
            if (before) add(await takePlace(mods, before))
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

const sortOf = (value: unknown): ModSort => MOD_SORTS.find((s) => s === value) ?? 'downloads'

/** The loader's own folder in the game's, however it came there. */
const hasMelonLoader = (game: Game): boolean => !!game.installPath && existsSync(join(game.installPath, 'MelonLoader'))

/** Removes the old version of a mod whose new one is in the game now. One that was off is off again after it. */
async function takePlace(mods: GameMods, old: InstalledMod): Promise<ModReport> {
  const report = await mods.remove(old.id)
  const now = old.enabled ? undefined : (await mods.list()).mods.find((m) => m.source === old.source && m.ref === old.ref)
  if (now) merge(report, await mods.setEnabled(now.id, false))
  return report
}

/** Adds what one step did to the game's files to what the steps before it did. */
function merge(all: ModReport, report: ModReport): void {
  all.backedUp += report.backedUp
  all.changed.push(...report.changed)
  all.kept ??= report.kept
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
