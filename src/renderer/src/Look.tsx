/** Theme and language, which both Settings and the welcome ask for. */
import type { ReactNode } from 'react'
import { LANGUAGES } from '../../shared/languages'
import { Check } from 'lucide-react'
import { deriveTheme, FIRST_COLOURS } from '../../shared/custom-theme'
import { compare, revert } from '../../shared/undo'
import { accents, coloursOf, customStyle, LOOK_KEYS, lookOf, PLAIN_LOOK } from './appearance'
import { CustomTheme, useCustomColours } from './CustomTheme'
import { Icon } from './Icon'
import { ThemeArt } from './ThemeArt'
import { ACCENTS, THEMES, type AppState, type Settings } from '../../shared/types'
import { matchLanguage, t } from './i18n'
import { controlId, SettingRow, Switch } from './SettingRow'
import { useAttempt, useUndoOffer } from './ui'

export function ThemeChoice({ theme: chosen, set, builtIn }: {
  theme: Settings['theme']
  set: (patch: Partial<Settings>) => void
  /** Without the custom theme, where there is no room to make one. */
  builtIn?: boolean
}): ReactNode {
  const colours = useCustomColours()
  const custom = customStyle(colours)
  const themes = builtIn && chosen !== 'custom' ? THEMES : ([...THEMES, 'custom'] as const)
  return (
    <div className="themes" role="group" aria-label={t('settings.theme')}>
      {themes.map((theme) => (
        <button key={theme} className="theme" aria-pressed={chosen === theme} onClick={() => set({ theme })}>
          <span className="theme-preview" data-theme={theme} style={theme === 'custom' ? custom : undefined} aria-hidden="true">
            <ThemeArt theme={theme} style={theme === 'custom' ? custom : undefined} />
            {/* The actual palette of the interface, not just the landscape associated with it. */}
            <span className="theme-sample">
              <span className="sample-rail" />
              <span className="sample-content"><i /><i /><i /></span>
            </span>
          </span>
          <span className="theme-name">
            <i data-theme={theme} style={theme === 'custom' ? custom : undefined} aria-hidden="true" />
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
      <SettingRow id="accent" wide beside={<span className="hint">{t(`settings.accent.${selected}`)}</span>}>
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
      </SettingRow>
      <Switch id="ambient" disabled={noGlow} on={!noGlow && settings.ambient !== false} onChange={ambient => set({ ambient })} />
      <div className="setting-buttons">
        <button className="btn small" data-setting="resetLook" onClick={() => void reset()}>
          <Icon name="reset" />{t('settings.resetLook')}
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
