import type { ReactNode } from 'react'
import { t } from './i18n'
import { SHORTCUTS, showKeys } from './shortcuts'
import { Dialog } from './ui'

export function KeysDialog({ onClose }: { onClose: () => void }): ReactNode {
  return (
    <Dialog title={t('keys.title')} className="keys" onClose={onClose}>
      {/* The button comes first, as opening the dialog scrolls to what gets the focus. */}
      <div className="row">
        <h2 className="grow">{t('keys.title')}</h2>
        <button className="btn" autoFocus onClick={onClose}>{t('common.close')}</button>
      </div>
      <dl className="key-list">
        {SHORTCUTS.map(({ id, keys, textKey }) => (
          <div key={id}>
            <dt>{t(textKey)}</dt>
            <dd>{keys.map((k) => <kbd key={k}>{showKeys(k)}</kbd>)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
