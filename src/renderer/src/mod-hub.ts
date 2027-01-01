/** What the Mods page lists, and how it updates all mods of a game. Nothing here needs a page to be drawn. */
import type { GameModList, InstalledMod, ModBatch, ModdableGame, ModReport } from '../../shared/mods'
import type { AppState, Game, Task } from '../../shared/types'
import { matches } from './view'

/** Newer versions by the id of the mod, for each game. */
export type ModUpdates = Record<string, Record<string, string>>
export type ModShow = 'all' | 'updates' | 'off' | 'attention'

export interface GameMods extends GameModList {
  game: Game
}

const needsAttention = (mod: InstalledMod): boolean => mod.unfinished || mod.changed > 0

const SHOWS: Record<ModShow, (mod: InstalledMod, updates: Record<string, string>) => boolean> = {
  all: () => true,
  updates: (mod, updates) => mod.id in updates,
  off: (mod) => !mod.enabled,
  attention: needsAttention
}

/** The games with the mods that are wanted. A search for a game's name shows all its mods, and one for a mod's only that mod. */
export function findMods(lists: GameModList[], library: ReadonlyMap<string, Game>, updates: ModUpdates, query: string, show: ModShow): GameMods[] {
  return lists
    .flatMap((list): GameMods[] => {
      const game = library.get(list.gameId)
      if (!game) return []
      const named = matches(game.title, query)
      const mods = list.mods.filter((mod) => SHOWS[show](mod, updates[list.gameId] ?? {}) && (named || matches(mod.name, query)))
      return mods.length || (list.problem && named && show !== 'updates' && show !== 'off') ? [{ ...list, mods, game }] : []
    })
    .sort((a, b) => a.game.title.localeCompare(b.game.title))
}

export function modCounts(lists: GameModList[], updates: ModUpdates): Record<ModShow, number> {
  const count = (show: ModShow): number =>
    lists.reduce((sum, list) => sum + list.mods.filter((mod) => SHOWS[show](mod, updates[list.gameId] ?? {})).length, 0)
  return { all: count('all'), updates: count('updates'), off: count('off'), attention: count('attention') }
}

/** Only these come from a place that can have a newer one. */
export const hasSource = (mods: Pick<InstalledMod, 'source'>[], source: InstalledMod['source']): boolean => mods.some((mod) => mod.source === source)

/** What "Update all" of a game takes. A mod that is off is left alone, as it may be off for a reason. */
export const toUpdate = (mods: InstalledMod[], updates: Record<string, string> = {}): InstalledMod[] =>
  mods.filter((mod) => mod.enabled && !mod.unfinished && !!mod.ref && mod.id in updates)

export interface UpdateResult extends ModReport {
  installed: string[]
  failed: { name: string; error: string }[]
}

/** Updates one after the other, as each changes the game's files. One that fails doesn't keep the rest from being updated. */
export async function updateMods(
  mods: InstalledMod[], install: (mod: InstalledMod) => Promise<ModBatch>, errorText: (err: unknown) => string
): Promise<UpdateResult> {
  const result: UpdateResult = { installed: [], failed: [], backedUp: 0, changed: [], kept: null }
  for (const mod of mods) {
    try {
      const { installed, backedUp, changed, kept } = await install(mod)
      result.installed.push(...installed)
      result.backedUp += backedUp
      result.changed.push(...changed)
      result.kept ??= kept
    } catch (err) {
      result.failed.push({ name: mod.name, error: errorText(err) })
    }
  }
  return result
}

/** The game's files are off limits, for the reasons the main process has for refusing. */
export const isLocked = (id: string, state: Pick<AppState, 'running' | 'tidying'>, tasks: Pick<Task, 'gameId' | 'status'>[]): boolean =>
  id in state.running || state.tidying.includes(id) || tasks.some((task) => task.gameId === id && task.status !== 'done' && task.status !== 'failed')

/** Games that an archive can be added to, the one played last first. */
export const gamesForFile = (games: Game[], query: string, count = 40): Game[] =>
  games
    .filter((g) => g.installed && !!g.installPath && matches(g.title, query))
    .sort((a, b) => b.lastPlayed - a.lastPlayed || a.title.localeCompare(b.title))
    .slice(0, count)

/** Games to browse mods for first, and those a site knows but Obsidian can't install for after them. */
export function browsable(found: ModdableGame[], library: ReadonlyMap<string, Game>): (ModdableGame & { game: Game })[] {
  return found
    .flatMap((entry) => {
      const game = library.get(entry.gameId)
      return game ? [{ ...entry, game }] : []
    })
    .sort((a, b) => Number(!!a.unsupported) - Number(!!b.unsupported) || a.game.title.localeCompare(b.game.title))
}

/** The first .zip among what was dropped. */
export const droppedArchive = <F extends { name: string }>(files: ArrayLike<F>): F | undefined =>
  Array.from(files).find((file) => /\.zip$/i.test(file.name))
