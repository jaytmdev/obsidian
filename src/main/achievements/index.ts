/** Puts the sources, the tracker and the popups together for the main process. */
import { nativeImage } from 'electron'
import { currentLanguage } from '../../shared/i18n'
import type { Achievement, AchievementsChange, Game, HelperId } from '../../shared/types'
import { achievementMessages, achievementNotice, type Message } from '../notify'
import type { Helpers } from '../stores/helpers'
import { findSteam, steamUser } from '../stores/steam'
import type { AchievementCache } from './cache'
import { EpicSource } from './epic'
import { GogSource } from './gog'
import { fetchIcon } from './net'
import { SteamSource } from './steam'
import { AchievementTracker } from './tracker'

/** Where word of an unlocked achievement goes. */
export interface Announcer {
  /** Whether the user wants to be told of what they unlock. */
  popups(): boolean
  /** Shows a Windows notification, unless those are off or Obsidian is what the user is looking at. */
  tell(message: Message): void
  /** Whether Obsidian's window can be seen, so that a message in it would be. */
  visible(): boolean
  send(change: AchievementsChange): void
}

export interface AchievementsSetup extends Announcer {
  cache: AchievementCache
  helpers: Pick<Helpers, 'gog' | 'epicAchievements'>
  /** The account a store tool is signed in to, or null when it isn't set up or signed in. */
  account(id: HelperId): string | null
  game(id: string): Game | undefined
}

/**
 * Tells the page that a game's list changed, and the user what was unlocked just now: in Obsidian's
 * window when that can be seen, and with a Windows notification for each achievement.
 */
export async function announce(to: Announcer, game: Game, fresh: Achievement[], fetcher: typeof fetch): Promise<void> {
  const news = fresh.length > 0 && to.popups()
  to.send({ gameId: game.id, ...(news && to.visible() ? { notice: achievementNotice(game.title, fresh) } : {}) })
  // Steam shows its own popup over the game, and a second one for the same achievement is one too many.
  if (!news || game.store === 'steam') return
  const messages = achievementMessages(game.title, fresh)
  for (const [i, message] of messages.entries()) {
    // With one message for many achievements, no single picture fits. Windows only takes one from this PC.
    const bytes = messages.length === fresh.length ? await fetchIcon(fetcher, fresh[i]?.icon) : null
    const icon = bytes ? nativeImage.createFromBuffer(bytes) : undefined
    to.tell(icon && !icon.isEmpty() ? { ...message, icon } : message)
  }
}

export function trackAchievements(setup: AchievementsSetup): AchievementTracker {
  const fetcher: typeof fetch = (...args) => fetch(...args)
  return new AchievementTracker({
    cache: setup.cache,
    sources: [
      new SteamSource({ findSteam, user: async (steam) => (await steamUser(steam))?.id ?? null }),
      new GogSource({ account: () => setup.account('gogdl'), access: () => setup.helpers.gog.access(), fetch: fetcher }),
      new EpicSource({ signedIn: () => setup.account('legendary') !== null, run: (id) => setup.helpers.epicAchievements(id) })
    ],
    game: setup.game,
    language: currentLanguage,
    onChange: (game, fresh) =>
      void announce(setup, game, fresh, fetcher).catch((err: unknown) => console.error('Could not show an achievement:', err))
  })
}
