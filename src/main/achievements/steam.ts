/**
 * Steam achievements, with no sign-in and no API key. Steam's own client keeps two files for each game
 * it has started, in appcache\stats: UserGameStatsSchema_<app>.bin says what there is to unlock, and
 * UserGameStats_<user>_<app>.bin what this user has. Both are binary KeyValues (kv.ts).
 *
 * So this knows what Steam on this PC knows: nothing about a game that was never started here, and
 * nothing unlocked on another PC until Steam has fetched it, which it does when the game starts.
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { LanguageCode } from '../../shared/languages'
import type { Achievement, Game } from '../../shared/types'
import { KV_MAX_BYTES, kvNode, kvNumber, kvText, readKv, type KvNode } from './kv'
import { tidyList, type AchievementSource } from './model'

/** What Steam calls the languages Obsidian has. */
const LANGUAGES: Record<LanguageCode, string> = {
  en: 'english', de: 'german', fr: 'french', es: 'spanish', 'pt-BR': 'brazilian', it: 'italian'
}

const ICONS = 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps'

/** Stats that count something. Only the other kind, a row of 32 on-off bits, holds achievements. */
const NUMBER_STATS = new Set(['1', '2', '3', 'int', 'integer', 'float', 'avgrate', 'averagerate'])

/** A name or description: one text for each language, or just the text. */
function localised(display: KvNode | undefined, key: string, language: LanguageCode): string | undefined {
  const texts = kvNode(display, key)
  if (!texts) return kvText(display, key)
  const other = Object.keys(texts).find((k) => k !== 'token' && kvText(texts, k) !== undefined)
  return kvText(texts, LANGUAGES[language]) ?? kvText(texts, 'english') ?? (other === undefined ? undefined : kvText(texts, other))
}

/** The schema names a picture by its file, a hash that newer files give the .jpg already. */
function iconAddress(appId: string, file: string | undefined): string | undefined {
  if (!file || !/^[\w-]{1,100}(\.(jpe?g|png))?$/i.test(file)) return undefined
  return `${ICONS}/${appId}/${file.includes('.') ? file : `${file}.jpg`}`
}

/**
 * Puts what a game has to unlock together with what the user has. `stats` is null when Steam has
 * nothing about this user and game, which leaves everything locked.
 */
export function steamAchievements(appId: string, schema: KvNode, stats: KvNode | null, language: LanguageCode): Achievement[] {
  // The schema's one top node is named after the app, and the user's is called "cache".
  const first = (tree: KvNode | null): KvNode | undefined => Object.values(tree ?? {}).find((v) => typeof v === 'object')
  const groups = kvNode(schema, appId, 'stats') ?? kvNode(first(schema), 'stats')
  const mine = kvNode(stats ?? undefined, 'cache') ?? first(stats)
  const found: Parameters<typeof tidyList>[0] = []
  for (const [groupId, group] of Object.entries(groups ?? {})) {
    if (typeof group !== 'object') continue
    const type = (kvText(group, 'type') ?? kvText(group, 'type_int') ?? '').toLowerCase()
    const bits = kvNode(group, 'bits')
    if (!bits || NUMBER_STATS.has(type)) continue
    const unlocked = kvNumber(kvNode(mine, groupId), 'data') ?? 0
    const times = kvNode(mine, groupId, 'achievementtimes')
    for (const [key, entry] of Object.entries(bits)) {
      if (typeof entry !== 'object') continue
      const bit = kvNumber(entry, 'bit') ?? Number(key)
      if (!Number.isInteger(bit) || bit < 0 || bit > 31) continue
      const display = kvNode(entry, 'display')
      const isUnlocked = ((unlocked >>> bit) & 1) === 1
      const time = kvNumber(times, String(bit)) ?? 0
      found.push({
        id: kvText(entry, 'name'),
        name: localised(display, 'name', language),
        description: localised(display, 'desc', language),
        icon: iconAddress(appId, kvText(display, 'icon')),
        iconLocked: iconAddress(appId, kvText(display, 'icon_gray')),
        hidden: Number(kvText(display, 'hidden') ?? 0) !== 0,
        unlocked: isUnlocked,
        unlockedAt: time > 0 ? time * 1000 : undefined // Steam counts in seconds.
      })
    }
  }
  return tidyList(found)
}

export interface SteamFiles {
  /** Steam's folder, or null when it isn't installed. */
  findSteam(): Promise<string | null>
  /** The folder name in userdata of the user who is signed in. */
  user(steam: string): Promise<string | null>
}

/** How long to go by the Steam folder and user that were last found. Steam restarts to change either. */
const SAME_PLACE_MS = 10 * 60_000
/** And how soon to look again when there was no Steam, as it may only have been slow to answer. */
const LOOK_AGAIN_MS = 60_000

interface Place {
  steam: string
  user: string | null
}

export class SteamSource implements AchievementSource {
  private place: { at: number; missing: boolean; found: Promise<Place | null> } | null = null

  constructor(private readonly deps: SteamFiles) {}

  covers(game: Game): boolean {
    return game.store === 'steam' && /^\d+$/.test(game.appId)
  }

  /** Asking Windows where Steam is starts a program, so it isn't done at every look. */
  private where(): Promise<Place | null> {
    const last = this.place
    if (last && Date.now() - last.at < (last.missing ? LOOK_AGAIN_MS : SAME_PLACE_MS)) return last.found
    const found = (async (): Promise<Place | null> => {
      const steam = await this.deps.findSteam()
      const user = steam ? await this.deps.user(steam) : null
      return steam ? { steam, user: user && /^\d+$/.test(user) ? user : null } : null
    })().catch(() => null)
    const place = { at: Date.now(), missing: false, found }
    void found.then((where) => { place.missing = !where })
    this.place = place
    return found
  }

  private async files(game: Game): Promise<{ schema: string; stats: string | null } | null> {
    const place = await this.where()
    if (!place) return null
    const folder = join(place.steam, 'appcache', 'stats')
    return {
      schema: join(folder, `UserGameStatsSchema_${game.appId}.bin`),
      stats: place.user ? join(folder, `UserGameStats_${place.user}_${game.appId}.bin`) : null
    }
  }

  async stamp(game: Game, language: LanguageCode): Promise<string> {
    const files = await this.files(game)
    if (!files) return ''
    const of = async (file: string | null): Promise<string> => {
      const info = file ? await stat(file).catch(() => null) : null
      return info ? `${info.mtimeMs}/${info.size}` : '-'
    }
    return [language, files.schema, await of(files.schema), files.stats ?? '', await of(files.stats)].join('|')
  }

  async read(game: Game, language: LanguageCode): Promise<Achievement[] | null> {
    const files = await this.files(game)
    if (!files) return null
    const schemaBytes = await readSmall(files.schema)
    if (!schemaBytes) return null // Steam hasn't started this game here, so nothing is known.
    const schema = readKv(schemaBytes)
    if (!schema) throw new Error(`Steam's list of achievements for ${game.title} can't be read right now.`)
    const statsBytes = files.stats ? await readSmall(files.stats) : null
    const stats = statsBytes ? readKv(statsBytes) : null
    // Steam may be writing it this moment. Taking it for empty would show everything as locked.
    if (statsBytes && !stats) throw new Error(`Steam's record of your achievements in ${game.title} can't be read right now.`)
    return steamAchievements(game.appId, schema, stats, language)
  }
}

/** Null when there is no such file. One too big to be what it should be counts as unreadable. */
async function readSmall(file: string): Promise<Buffer | null> {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) return null
  if (info.size > KV_MAX_BYTES) throw new Error(`${file} is far too big to be Steam's.`)
  return readFile(file)
}
