/**
 * Keeps each game's achievements up to date: often while the game is open, once more when it closes,
 * and otherwise only when someone looks. No Electron here, so tests can run it.
 */
import type { LanguageCode } from '../../shared/languages'
import type { Achievement, Game, GameAchievements } from '../../shared/types'
import type { AchievementCache } from './cache'
import { keepUnlocked, newUnlocks, summarise, type AchievementSource } from './model'

export interface TrackerDeps {
  cache: AchievementCache
  sources: AchievementSource[]
  game(id: string): Game | undefined
  language(): LanguageCode
  /** A game's list is no longer what it was. `fresh` are the ones unlocked just now, while it was open. */
  onChange(game: Game, fresh: Achievement[]): void
}

/** How often the games that are open are looked at. Files are only read again when they have changed. */
export const LOOK_EVERY_MS = 12_000
/** A store on the network is asked no more often than this while its game is open. */
export const ASK_EVERY_MS = 60_000
/** And this seldom for a game that is closed, however often its page is opened. */
const ASK_CLOSED_EVERY_MS = 5 * 60_000
/** Stores take a moment to hear of what was unlocked as the game closed. */
export const LAST_LOOK_AFTER_MS = 5000

interface Seen {
  /** The source's stamp at the last good read. */
  stamp?: string
  askedAt: number
}

export class AchievementTracker {
  /** Games that are open, with when Obsidian first saw each of them so. */
  private readonly open = new Map<string, number>()
  private readonly seen = new Map<string, Seen>()
  /** One read at a time for each game. */
  private readonly reading = new Map<string, Promise<boolean>>()
  /** Problems already in the log, so that one a minute doesn't fill it. */
  private readonly logged = new Map<string, string>()
  private timer: NodeJS.Timeout | undefined

  private readonly cache: AchievementCache

  constructor(private readonly deps: TrackerDeps) {
    this.cache = deps.cache
  }

  private sourceOf(game: Game): AchievementSource | undefined {
    return this.deps.sources.find((source) => source.covers(game))
  }

  /**
   * What is known of a game's achievements, at once. It is read again out of sight when that is due,
   * and onChange says so if it differs. Only a game that was never read makes the caller wait.
   */
  async get(game: Game): Promise<GameAchievements | null> {
    const kept = await this.cache.read(game.id)
    if (!this.sourceOf(game)) return kept
    if (this.open.has(game.id)) return kept ?? (await this.reading.get(game.id)?.then(() => this.cache.read(game.id))) ?? null
    const look = this.look(game, null, ASK_CLOSED_EVERY_MS)
    if (kept) return kept
    await look
    return this.cache.read(game.id)
  }

  /** Reads a game that is closed again if it may have changed, and waits for that. */
  async renew(game: Game): Promise<void> {
    if (!this.open.has(game.id)) await this.look(game, null, ASK_CLOSED_EVERY_MS)
  }

  /** Tells which games are open now. Call it whenever that changes. */
  follow(running: string[]): void {
    const now = Date.now()
    for (const id of running) {
      const game = this.open.has(id) ? undefined : this.deps.game(id)
      if (!game || !this.sourceOf(game)) continue
      this.open.set(id, now)
      void this.look(game, now, 0)
    }
    for (const [id, since] of this.open) {
      if (running.includes(id)) continue
      this.open.delete(id)
      // Whatever was unlocked in the last moments still counts as unlocked while it was open.
      setTimeout(() => {
        const game = this.deps.game(id)
        if (game && !this.open.has(id)) void this.look(game, since, 0)
      }, LAST_LOOK_AFTER_MS).unref()
    }
    if (this.open.size && !this.timer) {
      this.timer = setInterval(() => this.lookAtOpen(), LOOK_EVERY_MS)
      this.timer.unref()
    } else if (!this.open.size) this.stop()
  }

  /** The game goes on under another id, and what was unlocked goes with it. */
  async move(from: string, to: string): Promise<void> {
    const old = await this.cache.read(from)
    if (!old || from === to) return
    const now = await this.cache.read(to)
    this.cache.write(summarise(to, now ? keepUnlocked(old.achievements, now.achievements) : old.achievements))
  }

  /** Resolves once no read is under way. */
  async idle(): Promise<void> {
    while (this.reading.size) await Promise.allSettled([...this.reading.values()])
  }

  /** Ends the regular looks. Following the games again starts them again. */
  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }

  private lookAtOpen(): void {
    for (const [id, since] of this.open) {
      const game = this.deps.game(id)
      if (game) void this.look(game, since, ASK_EVERY_MS)
    }
  }

  /**
   * Reads a game's achievements again if they may have changed. `since` is when the game was opened,
   * or null when it is closed and nothing can be news. False when the read failed.
   */
  private look(game: Game, since: number | null, askEveryMs: number): Promise<boolean> {
    const under = this.reading.get(game.id)
    if (under) return under
    const work = this.read(game, since, askEveryMs)
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        if (this.logged.get(game.id) !== message) console.error(`The achievements of ${game.title} could not be read: ${message}`)
        this.logged.set(game.id, message)
        return false
      })
      .finally(() => this.reading.delete(game.id))
    this.reading.set(game.id, work)
    return work
  }

  private async read(game: Game, since: number | null, askEveryMs: number): Promise<boolean> {
    const source = this.sourceOf(game)
    if (!source) return true
    const language = this.deps.language()
    const seen = this.seen.get(game.id) ?? { askedAt: -Infinity }
    this.seen.set(game.id, seen)
    const stamp = await source.stamp?.(game, language)
    if (stamp !== undefined ? stamp === seen.stamp : Date.now() - seen.askedAt < askEveryMs) return true
    const askedBefore = seen.askedAt
    seen.askedAt = Date.now() // Before the answer, so that a store in trouble isn't asked all the more.

    const answer = await source.read(game, language)
    this.logged.delete(game.id)
    seen.stamp = stamp // Only now, so that a file caught half written is read again at the next look.
    if (!answer) {
      seen.askedAt = askedBefore // The store wasn't asked after all, such as while signed out or busy.
      return true
    }
    const before = await this.cache.read(game.id)
    // Achievements don't go away, so a store that suddenly has none is having a bad moment.
    if (!answer.length && before?.achievements.length) return true
    const list = keepUnlocked(before?.achievements ?? null, answer)
    if (before && JSON.stringify(before.achievements) === JSON.stringify(list)) return true
    this.cache.write(summarise(game.id, list))
    if (!before && !list.length) return true // Nothing before and nothing now: no news for anyone.
    this.deps.onChange(game, since === null ? [] : newUnlocks(before?.achievements ?? null, list, since))
    return true
  }
}
