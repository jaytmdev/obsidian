import { useEffect, useState, type ReactNode } from 'react'
import type { Game, SaveBackup } from '../../shared/types'
import { formatDateTime, t } from './i18n'
import { Confirm, Dialog, errorText, useNotice } from './ui'
import { formatSmallSize } from './view'

export function BackupList(props: { backups: SaveBackup[]; chosen: string | null; onChoose: (id: string) => void }): ReactNode {
  return (
    <div className="backups" role="radiogroup" aria-label={t('saves.title')}>
      {props.backups.map((b) => (
        <label key={b.id} className="check">
          <input type="radio" name="backup" checked={props.chosen === b.id} onChange={() => props.onChoose(b.id)} />
          <span>
            {formatDateTime(b.at)}
            <small>
              {t('saves.size', { size: formatSmallSize(b.bytes), files: t('saves.files', { count: b.files }) })}
              {b.beforeRestore && <b>{t('saves.beforeRestore')}</b>}
            </small>
          </span>
        </label>
      ))}
    </div>
  )
}

/** Lets the user pick the backup to go back to. */
export function SavesDialog(props: {
  game: Game
  backups: SaveBackup[] | null
  loadError: string
  locked: boolean
  onChanged: () => void
  onClose: () => void
}): ReactNode {
  const { game, backups, loadError, locked, onChanged, onClose } = props
  const notice = useNotice()
  const [chosen, setChosen] = useState<string | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  // The parent already checked the right destination; don't walk its inventory a second time.
  const picked = backups?.find((b) => b.id === chosen) ?? backups?.[0]
  useEffect(() => { setAsking(null) }, [backups, locked])

  const restore = async (id: string): Promise<void> => {
    if (busy || locked || !backups?.some((b) => b.id === id)) return
    setBusy(true)
    setError('')
    try {
      await window.obsidian.restoreSaves(game.id, id)
      notice(t('saves.restored'))
      onChanged()
      onClose()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
      onChanged() // A drive may have disconnected or the selected backup may no longer exist.
    }
  }

  const title = t('saves.restoreTitle', { title: game.title })
  return (
    <Dialog title={title} onClose={() => !busy && onClose()}>
      <h2>{title}</h2>
      {busy ? (
        <p role="status">{t('saves.working')}</p>
      ) : loadError ? (
        <p className="notice" role="alert">{t('saves.destinationError', { error: loadError })}</p>
      ) : !backups ? (
        <p role="status">{t('saves.checking')}</p>
      ) : backups.length ? (
        <BackupList backups={backups} chosen={picked?.id ?? null} onChoose={setChosen} />
      ) : <p>{t('saves.noBackups')}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end">
        {!busy && loadError && <button className="btn" onClick={onChanged}>{t('saves.checkAgain')}</button>}
        <button className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" disabled={busy || locked || !picked} onClick={() => picked && setAsking(picked.id)}>{t('saves.restore')}</button>
      </div>
      {!busy && !locked && picked && asking === picked.id && (
        <Confirm
          title={t('saves.confirmTitle')}
          body={t('saves.confirmBody', { title: game.title, when: formatDateTime(picked.at) })}
          action={t('saves.restore')}
          safe
          onConfirm={() => void restore(picked.id)}
          onClose={() => setAsking(null)}
        />
      )}
    </Dialog>
  )
}
