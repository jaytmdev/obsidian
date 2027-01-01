import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { AppState } from '../../shared/types'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import { t } from './i18n'
import { Icon } from './Icon'
import { findSettings, GROUPS, settingName, type SettingId } from './settings-list'

/** Finds a setting by its name, by what it does or by other words for it. */
export function SettingsSearch({ state, onChoose }: { state: AppState; onChoose: (id: SettingId) => void }): ReactNode {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  /** The list goes away with the focus, and comes back with it. */
  const [here, setHere] = useState(false)
  const found = findSettings(state, query)
  const open = here && !!query.trim()
  const active = found[index] ? index : 0
  useEffect(() => {
    if (open) document.getElementById(`settings-found-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active, query])

  const choose = (id: SettingId | undefined): void => {
    if (!id) return
    setQuery('')
    onChoose(id)
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    // With nothing to choose from, the arrows lead on to the rest of the page.
    if (e.nativeEvent.isComposing || !open) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (found.length) setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(found[active]?.id)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setQuery('')
    }
  }
  return (
    <div className="search settings-search">
      <Icon name="search" />
      <input
        type="text" role="combobox" maxLength={FILTER_TEXT_MAX} autoComplete="off" spellCheck={false}
        aria-label={t('settings.find')} placeholder={t('settings.find')}
        aria-expanded={open && !!found.length} aria-controls="settings-found" aria-autocomplete="list"
        aria-activedescendant={open && found[active] ? `settings-found-${active}` : undefined}
        value={query} onKeyDown={onKeyDown} onFocus={() => setHere(true)} onBlur={() => setHere(false)}
        onChange={(e) => {
          setQuery(e.target.value)
          setIndex(0)
        }}
      />
      {open && (
        <div className="settings-found">
          {/* A press would take the focus from the box, and the list with it, before it became a click. */}
          <ul id="settings-found" role="listbox" aria-label={t('settings.found')} onMouseDown={(e) => e.preventDefault()}>
            {found.map(({ id, group }, i) => (
              <li key={id} id={`settings-found-${i}`} role="option" aria-selected={i === active} onMouseMove={() => setIndex(i)} onClick={() => choose(id)}>
                <span>{settingName(id)}</span>
                <small>{t(GROUPS[group])}</small>
              </li>
            ))}
          </ul>
          <p role="status" className="hint">{!found.length && t('settings.findNone')}</p>
        </div>
      )}
    </div>
  )
}
