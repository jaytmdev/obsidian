/** Small dialogs opened from the library: from the menu of a game, and for the games that are selected. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { COLLECTION_MAX } from '../../shared/details'
import { PLAY_STATUSES, type Game, type PlayStatus } from '../../shared/types'
import { Collections } from './Collections'
import { t } from './i18n'
import { Dialog, errorText } from './ui'

/** Errors are shown in the dialog itself because a message on the page would be behind it. */
function useSaving(): { error: ReactNode; saving: boolean; save: (action: () => Promise<unknown>, then?: () => void) => void } {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const save = async (action: () => Promise<unknown>, then?: () => void): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      await action()
      then?.()
    } catch (err) {
      setError(errorText(err))
    }
    setSaving(false)
  }
  return {
    error: error && <p className="notice" role="alert">{error}</p>,
    saving,
    save: (action, then) => void save(action, then)
  }
}

export function StatusDialog({ title, value, onSave, onClose }: {
  title: string
  /** Undefined when several games may each have another one. */
  value?: PlayStatus | ''
  onSave: (status: PlayStatus | '') => Promise<unknown>
  onClose: () => void
}): ReactNode {
  const [chosen, setChosen] = useState(value)
  const { error, saving, save } = useSaving()
  const list = useRef<HTMLDivElement>(null)
  const name = useId()
  useEffect(() => list.current?.querySelector<HTMLElement>(':checked')?.focus(), [])
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (chosen !== undefined) save(() => onSave(chosen), onClose) }}>
        <h2>{title}</h2>
        <div ref={list} className="choices" role="radiogroup" aria-label={t('status.label')}>
          {(['', ...PLAY_STATUSES] as const).map((s) => (
            <label key={s} className="check">
              <input type="radio" name={name} checked={chosen === s} onChange={() => setChosen(s)} />
              {s ? t(`status.${s}`) : t('status.none')}
            </label>
          ))}
        </div>
        {error}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={saving || chosen === undefined}>{t('details.save')}</button>
        </div>
      </form>
    </Dialog>
  )
}

export function CollectionsDialog({ game, all, onClose }: { game: Game; all: string[]; onClose: () => void }): ReactNode {
  const { error, save } = useSaving()
  const title = `${t('game.collections')}: ${game.title}`
  return (
    <Dialog title={title} onClose={onClose}>
      <h2>{title}</h2>
      <Collections game={game} all={all} onChange={(collections) => save(() => window.obsidian.patchGame(game.id, { collections }))} />
      {error}
      <div className="row end"><button className="btn" onClick={onClose}>{t('common.close')}</button></div>
    </Dialog>
  )
}

/** One collection for many games: an existing one or, with `create`, a new one. */
export function PickCollection({ title, list, create, onPick, onClose }: {
  title: string
  list: string[]
  create?: boolean
  onPick: (name: string) => Promise<unknown>
  onClose: () => void
}): ReactNode {
  const [name, setName] = useState('')
  const { error, saving, save } = useSaving()
  const pick = (collection: string): void => save(() => onPick(collection), onClose)
  return (
    <Dialog title={title} onClose={onClose}>
      <h2>{title}</h2>
      {list.length > 0 && (
        <div className="chips" role="group" aria-label={t('game.collections')}>
          {list.map((c) => <button key={c} className="chip" disabled={saving} onClick={() => pick(c)}>{c}</button>)}
        </div>
      )}
      {create && (
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) pick(name) }}>
          <div className="row">
            <input aria-label={t('game.newCollection')} placeholder={t('game.newCollection')} maxLength={COLLECTION_MAX} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="btn" disabled={saving || !name.trim()}>{t('game.addCollection')}</button>
          </div>
        </form>
      )}
      {error}
      <div className="row end"><button className="btn" onClick={onClose}>{t('common.cancel')}</button></div>
    </Dialog>
  )
}

/** The name of a shelf made from filters, for a new one or one that is there. */
export function NameShelf({ title, name, action, onSave, onClose }: {
  title: string
  name: string
  action: string
  onSave: (name: string) => Promise<unknown>
  onClose: () => void
}): ReactNode {
  const [draft, setDraft] = useState(name)
  const { error, saving, save } = useSaving()
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); save(() => onSave(draft.trim()), onClose) }}>
        <h2>{title}</h2>
        <label className="field">
          {t('smart.name')}
          <input value={draft} maxLength={COLLECTION_MAX} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
        </label>
        {error}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={saving || !draft.trim()}>{action}</button>
        </div>
      </form>
    </Dialog>
  )
}
