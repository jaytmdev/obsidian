/** How one setting is laid out: its name and what it does on the left, and what changes it on the right. */
import { Check } from 'lucide-react'
import { createContext, useContext, type ReactNode } from 'react'
import { t } from './i18n'
import { settingName, type SettingId } from './settings-list'

/** The setting that was just stored, for as long as that is shown. */
export const SavedContext = createContext<SettingId | null>(null)

/** The id of what changes a setting, which its name is the label of. */
export const controlId = (id: SettingId): string => `setting-${id}`
export const hintId = (id: SettingId): string => `setting-${id}-hint`

function Saved({ id }: { id: SettingId }): ReactNode {
  // Read out by the page, which has one place for it.
  return useContext(SavedContext) === id && <small className="saved" aria-hidden="true"><Check />{t('notes.saved')}</small>
}

interface RowProps {
  id: SettingId
  hint?: ReactNode
  /** What changes it has the id from `controlId`, so the name is its label. */
  labels?: boolean
  /** Beside the name, such as the keys that were chosen. */
  beside?: ReactNode
  /** The control needs the whole width, so it goes below. */
  wide?: boolean
  children: ReactNode
}

export function SettingRow({ id, hint, labels, beside, wide, children }: RowProps): ReactNode {
  const name = settingName(id)
  return (
    <div className={wide ? 'setting wide' : 'setting'} data-setting={id}>
      <div className="setting-text">
        {labels ? <label htmlFor={controlId(id)}>{name}</label> : <strong id={`${controlId(id)}-name`}>{name}</strong>}
        {beside && <> {beside}</>}
        {hint && <p id={hintId(id)} className="hint">{hint}</p>}
      </div>
      <div className="setting-control">{children}<Saved id={id} /></div>
    </div>
  )
}

interface SwitchProps {
  id: SettingId
  on: boolean
  hint?: ReactNode
  disabled?: boolean
  onChange: (on: boolean) => void
}

/** On or off. It is an ordinary checkbox that looks like a switch. */
export function Switch({ id, on, hint, disabled, onChange }: SwitchProps): ReactNode {
  return (
    <SettingRow id={id} hint={hint} labels>
      <input
        type="checkbox" className="switch" id={controlId(id)} checked={on} disabled={disabled}
        aria-describedby={hint ? hintId(id) : undefined} onChange={(e) => onChange(e.target.checked)}
      />
    </SettingRow>
  )
}
