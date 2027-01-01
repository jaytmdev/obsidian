/** Theme and language, which both Settings and the welcome ask for. */
import type { ReactNode } from 'react'
import { LANGUAGES } from '../../shared/languages'
import { Check, RotateCcw } from 'lucide-react'
import { accents } from './appearance'
import { ThemeArt } from './ThemeArt'
import { ACCENTS, THEMES, type AppState, type Settings } from '../../shared/types'
import { matchLanguage, t } from './i18n'
import { controlId, SettingRow, Switch } from './SettingRow'

export function ThemeChoice({ theme: chosen, set }: { theme: Settings['theme']; set: (patch: Partial<Settings>) => void }): ReactNode {
  return (
    <div className="themes" role="group" aria-label={t('settings.theme')}>
      {THEMES.map((theme) => (
        <button key={theme} className="theme" aria-pressed={chosen === theme} onClick={() => set({ theme })}>
          <ThemeArt theme={theme} />
          <span className="theme-name">
            <i data-theme={theme} aria-hidden="true" />
            {t(`settings.theme.${theme}`)}
            {chosen === theme && <Check aria-hidden="true" />}
          </span>
        </button>
      ))}
    </div>
  )
}

export function AccentChoice({ settings, set }: { settings: Settings; set: (patch: Partial<Settings>) => void }): ReactNode {
  const selected = settings.accent ?? 'auto'
  return (
    <>
      <SettingRow id="accent" wide beside={<span className="hint">{t(`settings.accent.${selected}`)}</span>}>
        <div className="row wrap" role="group" aria-label={t('settings.accent')}>
          {ACCENTS.map(id => (
            <button key={id} type="button" className="swatch" aria-pressed={selected === id}
              aria-label={t(`settings.accent.${id}`)} title={t(`settings.accent.${id}`)}
              onClick={() => set({ accent: id })}>
              <span data-theme={id === 'auto' ? settings.theme : undefined}
                style={id === 'auto' ? undefined : { background: `light-dark(${accents[id][1]}, ${accents[id][0]})` }}>
                {selected === id && <Check aria-hidden="true" />}
              </span>
            </button>
          ))}
        </div>
      </SettingRow>
      <Switch id="ambient" disabled={settings.theme === 'blackout'} on={settings.theme !== 'blackout' && settings.ambient !== false} onChange={ambient => set({ ambient })} />
      <div className="setting-buttons">
        <button className="btn small" data-setting="resetLook" onClick={() => set({ theme: 'obsidian', accent: 'auto', ambient: true })}>
          <RotateCcw aria-hidden="true" />{t('settings.resetLook')}
        </button>
      </div>
    </>
  )
}

function LanguageSelect({ state, set, id }: { state: AppState; set: (patch: Partial<Settings>) => void; id?: string }): ReactNode {
  const windowsLanguage = LANGUAGES.find((l) => l.code === matchLanguage(state.systemLanguage))?.name
  return (
    <select id={id} value={state.settings.language} onChange={(e) => set({ language: e.target.value })}>
      <option value="system">{windowsLanguage ? t('settings.sameAsWindowsNamed', { language: windowsLanguage }) : t('settings.sameAsWindows')}</option>
      {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}
    </select>
  )
}

/** As the welcome asks for it. */
export const LanguageChoice = (props: { state: AppState; set: (patch: Partial<Settings>) => void }): ReactNode => (
  <label className="field">{t('settings.language')}<LanguageSelect {...props} /></label>
)

/** The same as a row in Settings. */
export const LanguageRow = (props: { state: AppState; set: (patch: Partial<Settings>) => void }): ReactNode => (
  <SettingRow id="language" labels><LanguageSelect id={controlId('language')} {...props} /></SettingRow>
)
