/**
 * Epic achievements, through legendary, which is how Obsidian is signed in to Epic. Its `achievements`
 * command asks Epic as Epic's own launcher does, and renews the sign-in by itself. The command came
 * with legendary 0.21, so an older copy can't answer.
 */
import type { Achievement, Game } from '../../shared/types'
import type { RunResult } from '../exec'
import { lastErrorLine, lastJson } from '../parse'
import { storeTime, tidyList, type AchievementSource } from './model'

export interface EpicDeps {
  /** Whether legendary is set up and signed in. Without that it isn't started. */
  signedIn(): boolean
  /** Runs `legendary achievements <id> --json`. Null when legendary is busy with a download. */
  run(id: string): Promise<RunResult | null>
}

/** How long to leave a legendary alone that turned out too old to answer. */
const TOO_OLD_FOR_MS = 30 * 60_000

type Json = Record<string, unknown>
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})

/** legendary sorts them into these, and leaves each out of the others. */
const GROUPS = ['completed', 'in_progress', 'uninitiated', 'hidden'] as const

/** Reads what legendary printed, or returns null when it isn't a list of achievements. */
export function epicAchievements(answer: unknown): Achievement[] | null {
  const groups = object(answer)
  if (!GROUPS.some((name) => Array.isArray(groups[name]))) return null
  const all = GROUPS.flatMap((name) => (Array.isArray(groups[name]) ? (groups[name] as unknown[]).map(object) : []))
  return tidyList(
    all.map((item) => {
      const unlocked = item['unlocked'] === true
      // It gives one name, description and picture: those of the state the achievement is in.
      return {
        id: item['name'],
        name: item['display_name'],
        description: item['description'],
        icon: unlocked ? item['icon_link'] : undefined,
        iconLocked: unlocked ? undefined : item['icon_link'],
        hidden: item['hidden'] === true,
        unlocked,
        unlockedAt: storeTime(item['unlock_date']),
        rarity: object(item['rarity'])['percent']
      }
    })
  )
}

export class EpicSource implements AchievementSource {
  private tooOldSince = -Infinity
  /** Settles when legendary has answered the last question. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: EpicDeps) {}

  covers(game: Game): boolean {
    // The id is handed to legendary as an argument, so it mustn't look like an option.
    return game.store === 'epic' && /^\w[\w.-]*$/.test(game.appId)
  }

  /**
   * One game at a time. legendary takes turns with save syncs, and with several games waiting in that
   * line, a sync before the start of a game would have to wait for all of them.
   */
  read(game: Game): Promise<Achievement[] | null> {
    const answer = this.last.then(() => this.ask(game))
    this.last = answer.catch(() => {})
    return answer
  }

  private async ask(game: Game): Promise<Achievement[] | null> {
    if (!this.deps.signedIn() || Date.now() - this.tooOldSince < TOO_OLD_FOR_MS) return null
    const result = await this.deps.run(game.appId)
    if (!result) return null
    const { code, stdout, stderr, stopped } = result
    if (/invalid choice: '?achievements/.test(stderr)) {
      this.tooOldSince = Date.now()
      throw new Error('This copy of legendary is too old to read Epic achievements. Update it on the Accounts page.')
    }
    if (stopped) throw new Error('legendary took too long to answer.')
    const answer = lastJson<Json>(stdout)
    const list = answer && epicAchievements(answer)
    if (list) return list
    if (code === 0 && /No achievements found for/.test(stderr)) return []
    throw new Error(lastErrorLine(stderr) ?? "legendary didn't list any achievements.")
  }
}
