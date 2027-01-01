/**
 * GOG achievements, from the service GOG's own app asks. It answers for a game and a user at once,
 * to the sign-in Obsidian already has through gogdl, so nothing new is asked of the user or kept.
 */
import type { LanguageCode } from '../../shared/languages'
import type { Achievement, Game } from '../../shared/types'
import { ask, jsonOf } from './net'
import { storeTime, tidyList, type AchievementSource } from './model'

export interface GogAccess {
  token: string
  userId: string
}

export interface GogDeps {
  /** Whether Obsidian is signed in to GOG. Without that nothing is asked. */
  signedIn(): boolean
  /** The current sign-in, which gogdl renews when it has run out. */
  access(): Promise<GogAccess>
  fetch: typeof fetch
}

/** The languages GOG writes achievements in, where a game has them. */
const LOCALES: Record<LanguageCode, string> = {
  en: 'en-US', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', 'pt-BR': 'pt-BR', it: 'it-IT'
}

/** GOG's sign-ins last an hour. Asking gogdl starts a program, so one is kept for a part of that. */
const ACCESS_KEPT_MS = 20 * 60_000

type Json = Record<string, unknown>
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})

/** Reads GOG's answer, or returns null when it isn't a list of achievements. */
export function gogAchievements(answer: unknown): Achievement[] | null {
  const items = object(answer)['items']
  if (!Array.isArray(items)) return null
  return tidyList(
    items.map(object).map((item) => {
      const when = item['date_unlocked']
      return {
        id: item['achievement_id'] ?? item['achievement_key'],
        name: item['name'],
        description: item['description'],
        icon: item['image_url_unlocked'],
        iconLocked: item['image_url_locked'],
        hidden: item['visible'] === false,
        unlocked: typeof when === 'string' && when !== '',
        unlockedAt: storeTime(when),
        rarity: item['rarity']
      }
    })
  )
}

export class GogSource implements AchievementSource {
  private kept: { at: number; access: GogAccess } | null = null

  constructor(private readonly deps: GogDeps) {}

  covers(game: Game): boolean {
    return game.store === 'gog' && /^\d+$/.test(game.appId)
  }

  private async access(): Promise<GogAccess> {
    if (this.kept && Date.now() - this.kept.at < ACCESS_KEPT_MS) return this.kept.access
    const access = await this.deps.access()
    // Both end up in a web address or a header.
    if (!/^\d+$/.test(access.userId) || !/^[\x21-\x7e]+$/.test(access.token)) throw new Error("GOG's sign-in made no sense to Obsidian.")
    this.kept = { at: Date.now(), access }
    return access
  }

  async read(game: Game, language: LanguageCode): Promise<Achievement[] | null> {
    if (!this.deps.signedIn()) {
      this.kept = null
      return null
    }
    for (let tries = 0; ; tries++) {
      const { token, userId } = await this.access()
      const answer = await ask(this.deps.fetch, `https://gameplay.gog.com/clients/${game.appId}/users/${userId}/achievements`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Gog-Lc': LOCALES[language] }
      })
      if (answer.status === 404) return [] // GOG doesn't know the game, so there is nothing to unlock in it.
      if (answer.status === 401 || answer.status === 403) {
        this.kept = null // It may only have run out early, so ask gogdl for a new one, once.
        if (tries === 0) continue
        throw new Error('GOG turned the sign-in down. Sign out and in again on the Accounts page.')
      }
      if (answer.status !== 200) throw new Error(`GOG answered with error ${answer.status}.`)
      const list = gogAchievements(jsonOf(answer))
      if (!list) throw new Error("GOG's answer had no achievements in it.")
      return list
    }
  }
}
