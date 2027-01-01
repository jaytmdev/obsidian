import { useState, type ReactNode } from 'react'
import { DISCORD_APP_ID, DISCORD_ASSET, isDiscordAppId } from '../../shared/discord'
import type { Settings } from '../../shared/types'
import { rich, t } from './i18n'
import { controlId, hintId, SettingRow, Switch } from './SettingRow'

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
      <h3>{t('settings.discord')}</h3>
      <Switch id="discordPresence" on={settings.discordPresence} hint={t('settings.discordPresenceHint')} onChange={(discordPresence) => set({ discordPresence })} />
      <Switch id="discordPlaytime" on={settings.discordShowPlaytime} onChange={(discordShowPlaytime) => set({ discordShowPlaytime })} />
      {!DISCORD_APP_ID && (
        <>
          <SettingRow id="discordAppId" labels hint={rich('settings.discordAppIdHint', { asset: <code>{DISCORD_ASSET}</code> })}>
            <input
              id={controlId('discordAppId')} value={draft} inputMode="numeric" autoComplete="off" spellCheck={false} aria-invalid={bad} aria-describedby={hintId('discordAppId')}
              onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save() }}
            />
          </SettingRow>
          {bad && <p role="alert" className="bad">{t('settings.discordAppIdBad')}</p>}
          {!bad && settings.discordPresence && !settings.discordAppId && <p className="warn">{t('settings.discordNeedsId')}</p>}
        </>
      )}
    </section>
  )
}
