import { useState, type ReactNode } from 'react'
import { DISCORD_APP_ID, DISCORD_ASSET, isDiscordAppId } from '../../shared/discord'
import type { Settings } from '../../shared/types'
import { rich, t } from './i18n'

/** Whether Discord is told which game is open. While Obsidian has no application of its own there, the user names one. */
export function DiscordSettings({ settings, set }: { settings: Settings; set: (patch: Partial<Settings>) => void }): ReactNode {
  const [draft, setDraft] = useState(settings.discordAppId)
  const id = draft.trim()
  const bad = !isDiscordAppId(id)
  // Not while typing, as Discord would be asked about every id on the way to the whole one.
  const save = (): void => {
    if (!bad && id !== settings.discordAppId) set({ discordAppId: id })
  }
  return (
    <section className="card">
      <h2>{t('settings.discord')}</h2>
      <label className="check">
        <input type="checkbox" checked={settings.discordPresence} aria-describedby="discord-hint" onChange={(e) => set({ discordPresence: e.target.checked })} />
        {t('settings.discordPresence')}
      </label>
      <p id="discord-hint" className="hint">{t('settings.discordPresenceHint')}</p>
      <label className="check">
        <input type="checkbox" checked={settings.discordShowPlaytime} onChange={(e) => set({ discordShowPlaytime: e.target.checked })} />
        {t('settings.discordPlaytime')}
      </label>
      {!DISCORD_APP_ID && (
        <>
          <label className="field">
            {t('settings.discordAppId')}
            <input
              value={draft} inputMode="numeric" autoComplete="off" spellCheck={false} aria-invalid={bad} aria-describedby="discord-id-hint"
              onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save() }}
            />
          </label>
          {bad && <p role="alert" className="bad">{t('settings.discordAppIdBad')}</p>}
          {!bad && settings.discordPresence && !settings.discordAppId && <p className="warn">{t('settings.discordNeedsId')}</p>}
          <p id="discord-id-hint" className="hint">{rich('settings.discordAppIdHint', { asset: <code>{DISCORD_ASSET}</code> })}</p>
        </>
      )}
    </section>
  )
}
