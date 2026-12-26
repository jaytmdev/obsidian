import { randomUUID } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { dirname, isAbsolute, parse, resolve } from 'node:path'
import type { Drive, Game, GameMeta, ManualGameInput, ScannedGame, StoreId } from '../shared/types'
import type { DataStore } from './data'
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
  drives: Drive[] = []
  errors: Partial<Record<StoreId, string>> = {}

  constructor(
    private readonly store: DataStore,
    private readonly helpers: Helpers,
    private readonly accounts: OwnedGames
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
    for (const [from, to] of moves) this.store.moveMeta(from, to)
    this.scanned = mergeScans(games)
    this.errors = errors

    const now = Date.now()
    for (const g of this.scanned.values()) this.store.meta(g.id).firstSeen ??= now
    this.store.save()
    this.drives = await readDrives([...this.scanned.values()])
  }

  games(): Game[] {
    const manual = this.store.data.manual.map(
      (m): ScannedGame => ({
        id: m.id,
        store: 'manual',
        appId: m.id,
        title: m.title,
        installed: true,
        exe: m.exe,
        installPath: dirname(m.exe),
        baseArgs: m.args, // Only games added before 1.0.0 have these.
        cover: m.cover
      })
    )
    return [...this.scanned.values(), ...manual].map((g) => toGame(g, this.store.data.meta[g.id] ?? {}))
  }

  get(id: string): Game {
    const game = this.games().find((g) => g.id === id)
    if (!game) throw new Error('That game is no longer in your library.')
    return game
  }

  addManual(input: ManualGameInput): string {
    const id = `manual:${randomUUID()}`
    this.store.data.manual.push({ ...input, id, args: '' })
    Object.assign(this.store.meta(id), { firstSeen: Date.now(), args: input.args })
    this.store.save()
    return id
  }

  removeManual(id: string): void {
    if (!this.store.data.manual.some((m) => m.id === id)) return
    this.store.data.manual = this.store.data.manual.filter((m) => m.id !== id)
    delete this.store.data.meta[id]
    this.store.save()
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

export function toGame(scan: ScannedGame, meta: GameMeta): Game {
  const { storePlaytimeMin, storeLastPlayed, aliases: _aliases, ...rest } = scan
  return {
    ...rest,
    title: meta.title || scan.title,
    cover: meta.cover || scan.cover,
    savePath: meta.savePath,
    favorite: meta.favorite ?? false,
    hidden: meta.hidden ?? false,
    collections: meta.collections ?? [],
    args: meta.args ?? '',
    options: meta.options ?? {},
    firstSeen: meta.firstSeen ?? 0,
    updatedAt: scan.updatedAt ?? meta.updatedAt,
    lastPlayed: Math.max(storeLastPlayed ?? 0, meta.lastPlayed ?? 0),
    playtimeMin: storePlaytimeMin ?? meta.playtimeMin ?? 0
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
