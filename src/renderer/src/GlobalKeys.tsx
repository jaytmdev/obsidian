import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { t } from './i18n'
import { controlId, hintId, SettingRow } from './SettingRow'
import { globalKeys, showKeys } from './shortcuts'

interface Props {
  id: 'globalKey' | 'overlayKey'
  keys: string
  hint: string
  onChange: (keys: string) => void
}

/** Shows a system-wide shortcut, and takes the next keys pressed as the new one. */
export function GlobalKeys({ id, keys, hint, onChange }: Props): ReactNode {
  const [recording, setRecording] = useState(false)
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!recording) return
    // Leaves the ordinary way, so that nobody is stuck here.
    if (e.key === 'Tab') return setRecording(false)
    // Every other key is meant for this, whatever it does elsewhere in Obsidian.
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return setRecording(false)
    const pressed = globalKeys(e)
    if (!pressed || e.repeat) return
    setRecording(false)
    onChange(pressed)
  }
  return (
    <SettingRow id={id} hint={hint} beside={keys && <kbd id={`${id}-now`}>{showKeys(keys)}</kbd>}>
      <button className="btn" aria-pressed={recording} aria-describedby={`${controlId(id)}-name ${keys ? `${id}-now ` : ''}${hintId(id)}`} onKeyDown={onKeyDown} onBlur={() => setRecording(false)} onClick={() => setRecording(!recording)}>
        {recording ? t('settings.globalKeyPress') : t('settings.globalKeyRecord')}
      </button>
      {keys && <button className="btn" onClick={() => onChange('')}>{t('settings.globalKeyClear')}</button>}
    </SettingRow>
  )
}
