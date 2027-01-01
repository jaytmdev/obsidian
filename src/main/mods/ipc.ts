/** What the page may ask about mods. Free of Electron, so tests can use it as it is. */
import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { ModChoice, ModsApi } from '../../shared/mods'
import type { Game } from '../../shared/types'
import { backupFolder } from '../saves'
import { checkGameFolder, entryPath, inside, ModError } from './paths'
import { place } from './place'
import { GameMods } from './store'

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
}
