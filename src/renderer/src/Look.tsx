/** Theme and language, which both Settings and the welcome ask for. */
import type { ReactNode } from 'react'
import { LANGUAGES } from '../../shared/languages'
import { THEMES, type AppState, type Settings } from '../../shared/types'
import { matchLanguage, t } from './i18n'

export function ThemeChoice({ theme: chosen, set }: { theme: Settings['theme']; set: (patch: Partial<Settings>) => void }): ReactNode {
  return (
    <div className="themes" role="group" aria-label={t('settings.theme')}>
      {THEMES.map((theme) => (
        <button key={theme} className="theme" aria-pressed={chosen === theme} onClick={() => set({ theme })}>
          <span className="theme-art" data-theme={theme} aria-hidden="true"><i /><i /><i /><i /><i /></span>
          {t(`settings.theme.${theme}`)}
        </button>
      ))}
    </div>
  )
}

export function LanguageChoice({ state, set }: { state: AppState; set: (patch: Partial<Settings>) => void }): ReactNode {
  const windowsLanguage = LANGUAGES.find((l) => l.code === matchLanguage(state.systemLanguage))?.name
  return (
    <label className="field">
      {t('settings.language')}
      <select value={state.settings.language} onChange={(e) => set({ language: e.target.value })}>
        <option value="system">{windowsLanguage ? t('settings.sameAsWindowsNamed', { language: windowsLanguage }) : t('settings.sameAsWindows')}</option>
        {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}
      </select>
    </label>
  )
}
