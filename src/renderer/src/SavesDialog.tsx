import { useCallback, useEffect, useState, type ReactNode } from 'react'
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
export function SavesDialog(props: { game: Game; locked: boolean; onChanged: () => void; onClose: () => void }): ReactNode {
  const { game, locked, onChanged, onClose } = props
  const notice = useNotice()
  const [backups, setBackups] = useState<SaveBackup[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const picked = backups?.find((b) => b.id === chosen)

  const load = useCallback(async (): Promise<void> => {
    try {
      const list = await window.obsidian.listSaveBackups(game.id)
      setBackups(list)
      setChosen((id) => (list.some((b) => b.id === id) ? id : (list[0]?.id ?? null)))
    } catch (err) {
      setBackups([])
      setError(errorText(err))
    }
  }, [game.id])
  useEffect(() => void load(), [load])

  const restore = async (id: string): Promise<void> => {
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
      onChanged()
      await load() // It may have failed because the backup is gone.
    }
  }

  const title = t('saves.restoreTitle', { title: game.title })
  return (
    <Dialog title={title} onClose={() => !busy && onClose()}>
      <h2>{title}</h2>
      {backups?.length === 0 && !error && <p>{t('saves.noBackups')}</p>}
      {!!backups?.length && <BackupList backups={backups} chosen={chosen} onChoose={setChosen} />}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end">
        <button className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" disabled={busy || locked || !picked} onClick={() => setAsking(true)}>{t('saves.restore')}</button>
      </div>
      {asking && picked && (
        <Confirm
          title={t('saves.confirmTitle')}
          body={t('saves.confirmBody', { title: game.title, when: formatDateTime(picked.at) })}
          action={t('saves.restore')}
          safe
          onConfirm={() => void restore(picked.id)}
          onClose={() => setAsking(false)}
        />
      )}
    </Dialog>
  )
}
