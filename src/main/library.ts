import { randomUUID } from 'node:crypto'
import { stat, statfs } from 'node:fs/promises'
import { dirname, isAbsolute, parse, resolve } from 'node:path'
import type { Drive, Game, GameMeta, ManualGameInput, ScannedGame, StoreId } from '../shared/types'
import { playedSeconds, type DataStore, type ManualGame } from './data'
import { scanBattlenet } from './stores/battlenet'
import { scanEa } from './stores/ea'
import { answers, scanEpicClient, scanGog, scanUbisoft } from './stores/local'
import type { Helpers } from './stores/helpers'
import { joinOwned } from './stores/owned'
import { scanSteam } from './stores/steam'
import { scanUbisoftOwned } from './stores/ubisoft-owned'
import { scanXbox } from './stores/xbox'

/** Games on store accounts that have no helper program. */
export interface OwnedGames {
  owned(): ScannedGame[]
}

export class Library {
  private scanned = new Map<string, ScannedGame>()
  private lastGood = new Map<string, ScannedGame[]>()
  /** Games added by hand whose program wasn't there at the last look. */
  private missing = new Set<string>()
  drives: Drive[] = []
  errors: Partial<Record<StoreId, string>> = {}

  constructor(
    private readonly store: DataStore,
    private readonly helpers: Helpers,
    private readonly accounts: OwnedGames,
    /** Told when a game goes on under another id, so that what is kept elsewhere can follow it. */
    private readonly onMoved: (from: string, to: string) => void = () => {}
  ) {}

  /** Reads every store. One store failing never hides the others. */
  async scan(): Promise<void> {
    const sources: [string, StoreId, () => Promise<ScannedGame[]>][] = [
      ['steam', 'steam', scanSteam],
      ['epic-client', 'epic', scanEpicClient],
      ['legendary', 'epic', () => this.helpers.scan('legendary')],
      // Before the registry scan, so games Obsidian installed stay under its control.
      ['gogdl', 'gog', () => this.helpers.scan('gogdl')],
      ['nile', 'amazon', () => this.helpers.scan('nile')],
      ['gog', 'gog', scanGog],
      ['ubisoft', 'ubisoft', scanUbisoft],
      ['ubisoft-owned', 'ubisoft', scanUbisoftOwned],
      ['ea', 'ea', scanEa],
      ['battlenet', 'battlenet', scanBattlenet],
      ['xbox', 'xbox', scanXbox]
    ]
    const errors: Partial<Record<StoreId, string>> = {}
    const looking = Promise.all(this.store.data.manual.map((m) => this.look(m)))
    const lists = await Promise.all(
      sources.map(async ([key, id, scan]) => {
        try {
          const list = await scan()
          this.lastGood.set(key, list)
          return list
        } catch (err) {
          errors[id] = err instanceof Error ? err.message : String(err)
          return this.lastGood.get(key) ?? []
        }
      })
    )
    const { games, links, moves } = joinOwned([...lists.flat(), ...this.accounts.owned()], this.store.data.links)
    this.store.data.links = links
    for (const [from, to] of moves) {
      this.store.moveMeta(from, to)
      this.onMoved(from, to)
    }
    await looking
    this.scanned = mergeScans(games)
    this.errors = errors

    const now = Date.now()
    for (const g of this.scanned.values()) {
      const meta = this.store.meta(g.id)
      meta.firstSeen ??= now
      if (g.storePlaytimeMin) meta.storePlaytimeMin = Math.max(meta.storePlaytimeMin ?? 0, g.storePlaytimeMin)
      if (g.storeLastPlayed) meta.lastPlayed = Math.max(meta.lastPlayed ?? 0, g.storeLastPlayed)
    }
    this.store.save()
    this.drives = await readDrives([...this.scanned.values()])
  }

  games(): Game[] {
    const games = Array.from(this.scanned.values(), (scan) => this.makeGame(scan))
    for (const manual of this.store.data.manual) games.push(this.makeGame(manualScan(manual)))
    return games
  }

  /** One game is enough for launching, patching and looking up a running game's title. */
  find(id: string): Game | undefined {
    const scan = this.scanned.get(id)
    if (scan) return this.makeGame(scan)
    const manual = this.store.data.manual.find((game) => game.id === id)
    return manual && this.makeGame(manualScan(manual))
  }

  private makeGame(scan: ScannedGame): Game {
    const game = toGame(scan, this.store.data.meta[scan.id] ?? {})
    if (this.missing.has(scan.id)) game.missing = true
    return game
  }

  /** Looks for the program of a game added by hand, and remembers whether it is there. */
  private async look({ id, exe }: ManualGame): Promise<boolean> {
    const there = await isThere(exe)
    // The user may have chosen another program, or removed the game, in the meantime.
    if (!this.store.data.manual.some((m) => m.id === id && m.exe === exe)) return there
    if (there) this.missing.delete(id)
    else this.missing.add(id)
    return there
  }

  /** Where one picture of a game is. Asked for every cover on the way past, so it doesn't build all games. */
  art(id: string, kind: 'cover' | 'hero' | 'logo'): string | undefined {
    const scan: Pick<ScannedGame, 'cover' | 'hero' | 'logo'> | undefined = this.scanned.get(id) ?? this.store.data.manual.find((m) => m.id === id)
    const meta = Object.hasOwn(this.store.data.meta, id) ? this.store.data.meta[id] : undefined
    return scan && (meta?.[kind] || scan[kind])
  }

  /** Looks now, as its drive may have come or gone since the last scan. Says yes for the games of stores. */
  async hasProgram(id: string): Promise<boolean> {
    const game = this.store.data.manual.find((m) => m.id === id)
    return !game || this.look(game)
  }

  get(id: string): Game {
    const game = this.find(id)
    if (!game) throw new Error('That game is no longer in your library.')
    return game
  }

  addManual(input: ManualGameInput): string {
    return this.addManuals([input])[0]!
  }

  /** Adds all of them with one save. */
  addManuals(inputs: ManualGameInput[]): string[] {
    const ids = inputs.map((input) => {
      const id = `manual:${randomUUID()}`
      this.store.data.manual.push({ ...input, id, args: '' })
      Object.assign(this.store.meta(id), { firstSeen: Date.now(), args: input.args })
      return id
    })
    this.store.save()
    return ids
  }

  /** Everything else about the game stays as it is. */
  setManualExe(id: string, exe: string): void {
    const game = this.store.data.manual.find((m) => m.id === id)
    if (!game) throw new Error('You can only choose the program of a game you added yourself.')
    game.exe = exe
    this.missing.delete(id)
    this.store.save()
  }

  /** Forgets the cover a game was added with, and returns it. Leaves the saving to the caller. */
  dropManualCover(id: string): string | undefined {
    const game = this.store.data.manual.find((m) => m.id === id)
    const cover = game?.cover
    if (game) delete game.cover
    return cover
  }

  /** Returns the images the user chose for the game. */
  removeManual(id: string): string[] {
    const game = this.store.data.manual.find((m) => m.id === id)
    if (!game) return []
    const meta = this.store.data.meta[id]
    const images = [game.cover, meta?.cover, meta?.hero, meta?.logo].filter((file): file is string => !!file)
    this.store.data.manual = this.store.data.manual.filter((m) => m.id !== id)
    delete this.store.data.meta[id]
    this.missing.delete(id)
    this.store.save()
    return images
  }
}

/** The same inputs as a store scan for a game someone added on their own. */
function manualScan(m: ManualGame): ScannedGame {
  return {
    id: m.id,
    store: 'manual',
    appId: m.id,
    title: m.title,
    installed: true,
    exe: m.exe,
    installPath: dirname(m.exe),
    baseArgs: m.args, // Only games added before 1.0.0 have these.
    cover: m.cover
  }
}

/**
 * Joins records for the same game. The Epic client and legendary can both know a title:
 * the account record supplies the art, and whoever installed it supplies the install.
 * When both have it, Obsidian has taken it over, so its own record wins.
 */
export function mergeScans(list: ScannedGame[]): Map<string, ScannedGame> {
  const out = new Map<string, ScannedGame>()
  for (const next of list) {
    const prev = out.get(next.id)
    if (!prev) {
      out.set(next.id, next)
      continue
    }
    const rank = (g: ScannedGame): number => (g.installed ? (g.helper ? 2 : 1) : 0)
    const [install, other] = rank(next) > rank(prev) ? [next, prev] : [prev, next]
    const merged = { ...other, ...defined(install) }
    if (install.installed) {
      merged.helper = install.helper
      merged.adoptBy = install.helper ? undefined : other.helper
    }
    out.set(next.id, merged)
  }
  return out
}

function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

/** Whether a program is there. One that Windows won't let us look at is. */
async function isThere(exe: string): Promise<boolean> {
  if (!(await answers(exe))) return false
  return stat(exe).then(
    (file) => file.isFile(),
    (err: NodeJS.ErrnoException) => err.code !== 'ENOENT' && err.code !== 'ENOTDIR'
  )
}

/** The details that can be the user's own. */
const OWN = ['cover', 'hero', 'logo', 'developer', 'description', 'genres', 'releasedAt'] as const

function ownDetails(scan: ScannedGame, meta: GameMeta): string[] {
  const said = (value: unknown): boolean => value !== undefined && value !== '' && !(Array.isArray(value) && !value.length)
  // Without a store, the cover a game was added with is the user's too.
  return OWN.filter((key) => said(meta[key]) || (key === 'cover' && scan.store === 'manual' && !!scan.cover))
}

export function toGame(scan: ScannedGame, meta: GameMeta): Game {
  const { storePlaytimeMin, storeLastPlayed, aliases: _aliases, ...rest } = scan
  // Steam forgets when its files are deleted or another account signs in, so what it once said still counts.
  const byStore = storePlaytimeMin === undefined && !meta.storePlaytimeMin ? undefined : Math.max(storePlaytimeMin ?? 0, meta.storePlaytimeMin ?? 0)
  const fromStore = byStore !== undefined && byStore * 60 >= playedSeconds(meta)
  const seconds = fromStore ? byStore * 60 : playedSeconds(meta)
  return {
    ...rest,
    title: meta.title || scan.title,
    cover: meta.cover || scan.cover,
    hero: meta.hero || scan.hero,
    logo: meta.logo || scan.logo,
    developer: meta.developer || scan.developer,
    description: meta.description || scan.description,
    genres: meta.genres?.length ? meta.genres : scan.genres,
    releasedAt: meta.releasedAt ?? scan.releasedAt,
    status: meta.status,
    notes: meta.notes,
    rating: meta.rating,
    custom: ownDetails(scan, meta),
    savePath: meta.savePath || undefined,
    favorite: meta.favorite ?? false,
    hidden: meta.hidden ?? false,
    collections: meta.collections ?? [],
    args: meta.args ?? '',
    options: meta.options ?? {},
    firstSeen: meta.firstSeen ?? 0,
    updatedAt: scan.updatedAt ?? meta.updatedAt,
    lastPlayed: Math.max(storeLastPlayed ?? 0, meta.lastPlayed ?? 0),
    playtimeMin: Math.floor(seconds / 60),
    playtimeSec: seconds,
    ...(fromStore && { playtimeFromStore: true as const })
  }
}

/** Looks up through parent folders, as the install folder may not have been created yet. */
export async function freeSpace(folder: string): Promise<number | null> {
  if (!isAbsolute(folder)) return null
  for (let path = resolve(folder); ; path = dirname(path)) {
    const fs = await statfs(path).catch(() => null)
    if (fs) return fs.bavail * fs.bsize
    if (path === dirname(path)) return null
  }
}

async function readDrives(games: ScannedGame[]): Promise<Drive[]> {
  const roots = new Set(
    games.filter((g) => g.installed && g.installPath).map((g) => parse(g.installPath!).root.toUpperCase())
  )
  const drives = await Promise.all(
    [...roots].filter(Boolean).map(async (root): Promise<Drive | null> => {
      const fs = (await answers(root)) ? await statfs(root).catch(() => null) : null
      return fs && { root, totalBytes: fs.blocks * fs.bsize, freeBytes: fs.bavail * fs.bsize }
    })
  )
  return drives.filter((d): d is Drive => d !== null).sort((a, b) => a.root.localeCompare(b.root))
}
