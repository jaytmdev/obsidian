import { storageSummary } from './storage'
import { formatSize, formatPlaytime } from './view'
import { useState, type ReactNode } from 'react'
import type { BulkPatch, Game } from '../../shared/types'
import { t } from './i18n'
import { PickCollection, StatusDialog } from './LibraryDialogs'
import { useAttempt, useUndoOffer } from './ui'

interface Props {
  /** The selected games, drawn or not. */
  chosen: Game[]
  /** How many could be selected. */
  shown: number
  collections: string[]
  /** The Hidden shelf is showing, where games can only come back from. */
  hidden: boolean
  onAll: () => void
  onInvert: () => void
  onNone: () => void
  onDone: () => void
}

/** What a change did to that many games. */
function doneText({ hidden, favorite, addCollection, removeCollection }: BulkPatch, count: number): string {
  if (hidden !== undefined) return t(hidden ? 'undo.hidden' : 'undo.unhidden', { count })
  if (favorite !== undefined) return t(favorite ? 'undo.favorite' : 'undo.unfavorite', { count })
  if (addCollection !== undefined) return t('undo.added', { count, name: addCollection.trim() })
  if (removeCollection !== undefined) return t('undo.removed', { count, name: removeCollection })
  return t('undo.status', { count })
}

/** What can be done with the selected games. Uninstalling many at once is left out on purpose. */
export function SelectBar({ chosen, shown, collections, hidden, onAll, onInvert, onNone, onDone }: Props): ReactNode {
  const attempt = useAttempt()
  const [asking, setAsking] = useState<'status' | 'add' | 'remove' | null>(null)
  const storage = storageSummary(chosen)
  const none = !chosen.length
  const offerUndo = useUndoOffer()
  const patch = async (change: BulkPatch): Promise<void> => {
    const { changed, undo } = await window.obsidian.patchGames(chosen.map((g) => g.id), change)
    if (undo === null) return // They were all like that already.
    offerUndo(doneText(change, changed), async () => {
      const restored = await window.obsidian.undoGames(undo)
      return restored === changed ? t('undo.done') : restored ? t('undo.some', { count: restored }) : t('undo.none')
    })
  }
  const now = (change: BulkPatch) => () => void attempt(() => patch(change))
  const theirs = collections.filter((c) => chosen.some((g) => g.collections.includes(c)))
  const close = (): void => setAsking(null)

  return (
    <>
      <div className="select-bar" role="toolbar" aria-label={t('select.start')}>
        <div role="status" className="selection-summary">
          <b>{t('select.count', { count: chosen.length })}</b>
          {!none && <span>{formatPlaytime(chosen.reduce((sum, g) => sum + g.playtimeMin, 0))}</span>}
          {storage.measured + storage.unknown > 0 && (
            <span>{t('storage.total')} · {formatSize(storage.bytes || undefined)}
              {!!storage.unknown && ' · ' + t('storage.coverage', { measured: storage.measured, total: storage.measured + storage.unknown })}
            </span>
          )}
        </div>
        <button className="btn small" disabled={none || chosen.every((g) => g.favorite)} onClick={now({ favorite: true })}>{t('select.favorite')}</button>
        <button className="btn small" disabled={none || !chosen.some((g) => g.favorite)} onClick={now({ favorite: false })}>{t('select.unfavorite')}</button>
        {hidden
          ? <button className="btn small" disabled={none} onClick={now({ hidden: false })}>{t('select.unhide')}</button>
          : <button className="btn small" disabled={none} onClick={now({ hidden: true })}>{t('select.hide')}</button>}
        <button className="btn small" disabled={none} onClick={() => setAsking('status')}>{t('select.status')}</button>
        <button className="btn small" disabled={none} onClick={() => setAsking('add')}>{t('select.addTo')}</button>
        <button className="btn small" disabled={!theirs.length} onClick={() => setAsking('remove')}>{t('select.removeFrom')}</button>
        <span className="select-end">
          <button className="btn small" disabled={chosen.length >= shown} onClick={onAll}>{t('select.all')}</button>
          <button className="btn small" onClick={onInvert}>{t('select.invert')}</button>
          <button className="btn small" disabled={none} onClick={onNone}>{t('select.none')}</button>
          <button className="btn small primary" onClick={onDone}>{t('select.done')}</button>
        </span>
      </div>
      {asking === 'status' && <StatusDialog title={t('select.status')} onSave={(status) => patch({ status })} onClose={close} />}
      {asking === 'add' && <PickCollection title={t('select.addTo')} list={collections} create onPick={(c) => patch({ addCollection: c })} onClose={close} />}
      {asking === 'remove' && <PickCollection title={t('select.removeFrom')} list={theirs} onPick={(c) => patch({ removeCollection: c })} onClose={close} />}
    </>
  )
}
