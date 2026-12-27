import { useState, type ReactNode } from 'react'
import { COLLECTION_MAX } from '../../shared/details'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { Dialog, errorText } from './ui'

interface Props {
  name: string
  collections: string[]
  onRenamed: (to: string) => void
  onClose: () => void
}

export function RenameCollection({ name, collections, onRenamed, onClose }: Props): ReactNode {
  const [draft, setDraft] = useState(name)
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const clean = draft.trim()
  const title = t('collection.renameTitle', { name })

  const save = async (): Promise<void> => {
    if (clean === name) return onClose()
    setSaving(true)
    setError('')
    try {
      await window.obsidian.renameCollection(name, clean)
      onRenamed(clean)
      onClose()
    } catch (err) {
      setError(errorText(err))
      setSaving(false)
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save() }}>
        <h2>{title}</h2>
        <label className="field">
          {t('game.name')}
          <input value={draft} maxLength={COLLECTION_MAX} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
        </label>
        <p className="hint" role="status">{clean !== name && collections.includes(clean) && t('collection.merge', { name: clean })}</p>
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={saving || !clean}>{t('collection.save')}</button>
        </div>
      </form>
    </Dialog>
  )
}

/** The collections of one game, to switch on and off, and a box for a new one. */
export function Collections({ game, all, onChange }: { game: Game; all: string[]; onChange: (c: string[]) => void }): ReactNode {
  const [name, setName] = useState('')
  const toggle = (c: string): void =>
    onChange(game.collections.includes(c) ? game.collections.filter((x) => x !== c) : [...game.collections, c])
  return (
    <>
      <div className="chips">
        {all.map((c) => (
          <button key={c} className="chip" aria-pressed={game.collections.includes(c)} onClick={() => toggle(c)}>{c}</button>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          const clean = name.trim()
          if (clean && !game.collections.includes(clean)) onChange([...game.collections, clean])
          setName('')
        }}
      >
        <input aria-label={t('game.newCollection')} placeholder={t('game.newCollection')} maxLength={COLLECTION_MAX} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn" disabled={!name.trim()}>{t('game.addCollection')}</button>
      </form>
    </>
  )
}
