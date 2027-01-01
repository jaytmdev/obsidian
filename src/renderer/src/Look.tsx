/** Theme and language, which both Settings and the welcome ask for. */
import type { ReactNode } from 'react'
import { LANGUAGES } from '../../shared/languages'
import { Check, RotateCcw } from 'lucide-react'
import { deriveTheme, FIRST_COLOURS } from '../../shared/custom-theme'
import { compare, revert } from '../../shared/undo'
import { accents, coloursOf, customStyle, LOOK_KEYS, lookOf, PLAIN_LOOK } from './appearance'
import { CustomTheme, useCustomColours } from './CustomTheme'
import { ThemeArt } from './ThemeArt'
import { ACCENTS, THEMES, type AppState, type Settings } from '../../shared/types'
import { matchLanguage, t } from './i18n'
import { useAttempt, useUndoOffer } from './ui'

export function ThemeChoice({ theme: chosen, set, builtIn }: {
  theme: Settings['theme']
  set: (patch: Partial<Settings>) => void
  /** Without the custom theme, where there is no room to make one. */
  builtIn?: boolean
}): ReactNode {
  const colours = useCustomColours()
  const themes = builtIn && chosen !== 'custom' ? THEMES : ([...THEMES, 'custom'] as const)
  return (
    <div className="themes" role="group" aria-label={t('settings.theme')}>
      {themes.map((theme) => (
        <button key={theme} className="theme" aria-pressed={chosen === theme} onClick={() => set({ theme })}>
          <ThemeArt theme={theme} style={theme === 'custom' ? customStyle(colours) : undefined} />
          <span className="theme-name">
            <i data-theme={theme} style={theme === 'custom' ? customStyle(colours) : undefined} aria-hidden="true" />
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
  const attempt = useAttempt()
  const offerUndo = useUndoOffer()
  const custom = settings.theme === 'custom'
  const own = settings.customTheme ?? FIRST_COLOURS
  // What the stylesheet and a custom theme without room for it leave out can't be switched on.
  const noGlow = settings.theme === 'blackout' || (custom && !deriveTheme(coloursOf(settings)).glow)
  const reset = async (): Promise<void> => {
    const change = compare<ReturnType<typeof lookOf>>(lookOf(settings), PLAIN_LOOK, LOOK_KEYS)
    if (!change || !(await attempt(() => window.obsidian.updateSettings(change.now)))) return
    offerUndo(t('undo.look'), async () => {
      // As it is by then, since this page may be gone.
      const back = revert(lookOf((await window.obsidian.getState()).settings), change)
      const count = Object.keys(back).length
      if (count) await window.obsidian.updateSettings(back)
      return t(count ? 'undo.done' : 'undo.none')
    })
  }
  return (
    <>
      {custom && <CustomTheme settings={settings} set={set} />}
      <div className="accents">
        <div className="row wrap">
          <strong>{t('settings.accent')}</strong>
          <span className="hint">{t(`settings.accent.${selected}`)}</span>
        </div>
        <div className="row wrap" role="group" aria-label={t('settings.accent')}>
          {ACCENTS.map(id => (
            <button key={id} type="button" className="swatch" aria-pressed={selected === id}
              aria-label={t(`settings.accent.${id}`)} title={t(`settings.accent.${id}`)}
              onClick={() => set({ accent: id })}>
              <span data-theme={id === 'auto' ? settings.theme : undefined}
                style={id === 'auto' ? (custom ? customStyle(own) : undefined) : { background: `light-dark(${accents[id][1]}, ${accents[id][0]})` }}>
                {selected === id && <Check aria-hidden="true" />}
              </span>
            </button>
          ))}
        </div>
        <div className="row wrap">
          <label className="check grow">
            <input type="checkbox" disabled={noGlow} checked={!noGlow && settings.ambient !== false} onChange={e => set({ ambient: e.target.checked })} />
            {t('settings.ambient')}
          </label>
          <button className="btn small" onClick={() => void reset()}>
            <RotateCcw aria-hidden="true" />{t('settings.resetLook')}
          </button>
        </div>
      </div>
    </>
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
