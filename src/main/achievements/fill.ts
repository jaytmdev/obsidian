/**
 * Reads the achievements of installed Steam games that nobody has looked at yet, out of sight. Only from the files
 * Steam keeps on this PC, so no store is asked anything. One game at a time with a pause after each, every game
 * once while Obsidian is open, and never while a game runs.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { Game } from '../../shared/types'

export const FILL_PAUSE_MS = 400
/** A library with more installed games than this gets the rest the next time. */
export const FILL_MAX = 500

export interface FillDeps {
  games(): Game[]
  /** A game is open, or Obsidian is about to close. */
  busy(): boolean
  read(game: Game): Promise<void>
  pauseMs?: number
  max?: number
}

export class AchievementFill {
  private readonly done = new Set<string>()
  private going: Promise<void> | null = null

  constructor(private readonly deps: FillDeps) {}

  /** Begins, or goes on where a game that was opened cut it short. Resolves when there is nothing left to do for now. */
  go(): Promise<void> {
    this.going ??= this.work().finally(() => { this.going = null })
    return this.going
  }

  /** The one played last first, as that is the most likely to be looked for. Asked anew each time, as the library changes. */
  private next(): Game | undefined {
    if (this.done.size >= (this.deps.max ?? FILL_MAX) || this.deps.busy()) return undefined
    return this.deps.games()
      .filter((g) => g.store === 'steam' && g.installed && !this.done.has(g.id))
      .reduce<Game | undefined>((best, g) => (best && best.lastPlayed >= g.lastPlayed ? best : g), undefined)
  }

  private async work(): Promise<void> {
    for (let game = this.next(); game; game = this.next()) {
      this.done.add(game.id) // Before it is read, so that one that can't be read isn't tried for ever.
      await this.deps.read(game).catch((err: unknown) => console.error(`The achievements of ${game!.title} could not be read:`, err))
      await sleep(this.deps.pauseMs ?? FILL_PAUSE_MS, undefined, { ref: false })
    }
  }
}
