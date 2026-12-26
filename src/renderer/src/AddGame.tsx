import { useState, type ReactNode } from 'react'
import { t } from './i18n'
import { Dialog, errorText } from './ui'

export function AddGame({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }): ReactNode {
  const [title, setTitle] = useState('')
  const [exe, setExe] = useState('')
  const [args, setArgs] = useState('')
  const [cover, setCover] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  // Errors are shown here because a message on the page would be behind this dialog.
  const pick = async (kind: 'exe' | 'image', use: (file: string) => void): Promise<void> => {
    try {
      const file = await window.obsidian.pick(kind)
      if (file) use(file)
    } catch (err) {
      setError(errorText(err))
    }
  }

  const useExe = (file: string): void => {
    setExe(file)
    if (!title) setTitle(file.split('\\').at(-1)!.replace(/\.exe$/i, ''))
  }

  const add = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      onAdded(await window.obsidian.addManual({ title, exe, args, cover: cover || undefined }))
    } catch (err) {
      setError(errorText(err))
      setSaving(false)
    }
  }

  return (
    <Dialog title={t('add.title')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <h2>{t('add.title')}</h2>
        <label className="field">
          {t('add.program')}
          <span className="row">
            <input aria-label={t('add.program')} value={exe} placeholder={t('add.programExample')} spellCheck={false} required onChange={(e) => setExe(e.target.value)} />
            <button type="button" className="btn" onClick={() => void pick('exe', useExe)}>{t('add.browse')}</button>
          </span>
        </label>
        <label className="field">{t('add.name')}<input value={title} required onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="field">{t('add.args')}<input value={args} spellCheck={false} placeholder={t('common.optional')} onChange={(e) => setArgs(e.target.value)} /></label>
        <div className="field" role="group" aria-label={t('add.cover')}>
          {t('add.cover')}
          <span className="row">
            <button type="button" className="btn" onClick={() => void pick('image', setCover)}>{t('add.chooseImage')}</button>
            <small className="clip">{cover ? cover.split('\\').at(-1) : t('common.optional')}</small>
            {cover && <button type="button" className="btn small" aria-label={t('add.removeCover')} onClick={() => setCover('')}>{t('add.remove')}</button>}
          </span>
        </div>
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={saving}>{saving ? t('add.submitting') : t('add.submit')}</button>
        </div>
      </form>
    </Dialog>
  )
}
