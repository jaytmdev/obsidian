import { useEffect, useState, type ReactNode } from 'react'
import type { AppState, Game, SaveBackup, SaveFolderInfo } from '../../shared/types'
import { formatDateTime, t } from './i18n'
import { Icon } from './Icon'
import { EmptyState, SwitchRow } from './kit'
import { SavesDialog } from './SavesDialog'
import { Confirm, errorText, useAttempt, useNotice } from './ui'
import { formatSmallSize } from './view'

/** Above this a folder is asked about, as it probably holds more than saves. */
const LARGE = 1024 ** 3

/** Backups listed on the page itself. The dialog for restoring has all of them. */
const LISTED = 4

export function folderSize({ bytes, files, tooBig }: Pick<SaveFolderInfo, 'bytes' | 'files' | 'tooBig'>): string {
  const size = formatSmallSize(bytes)
  return tooBig ? t('saves.sizeOver', { size }) : t('saves.size', { size, files: t('saves.files', { count: files }) })
}

/** Configuration only. On the Saves page, both folders are also checked. */
export const canBackUp = (game: Game, state: AppState): boolean => !!game.savePath && !!state.settings.saveBackupDir

type SaveResult<T> = { value: T } | { error: string }
export type SaveRead<T> = { target: string; result: SaveResult<T> }

/** Prevents a render or late result from exposing a previous game's or folder's data. */
export function readSaveTarget<T>(reading: SaveRead<T> | null, target: string): SaveResult<T> | null {
  return reading?.target === target ? reading.result : null
}

export function saveActions(path: string | undefined, destination: string, info: SaveFolderInfo | null, backups: SaveBackup[] | null) {
  const checked = !!destination && !!path && info?.path === path && backups !== null
  return {
    backUp: checked && !info?.missing && (info?.files ?? 0) > 0,
    // Restore can recreate a missing source folder. The main process still validates its path and drive.
    restore: checked && !!backups?.length
  }
}

interface Props {
  game: Game
  state: AppState
  /** The game is open, or something is working on it. */
  locked: boolean
  onSettings: () => void
}

export function Saves({ game, state, locked, onSettings }: Props): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const [folderRead, setFolderRead] = useState<SaveRead<SaveFolderInfo> | null>(null)
  const [backupRead, setBackupRead] = useState<SaveRead<SaveBackup[]> | null>(null)
  /** Counts up to read everything again. */
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const [restoring, setRestoring] = useState<string | null>(null)
  const [large, setLarge] = useState<{ target: string; folder: string; info: SaveFolderInfo } | null>(null)
  const { saveBackupDir } = state.settings
  const path = game.savePath || undefined
  const running = !!state.running[game.id]
  const tidying = state.tidying.includes(game.id)
  const waiting = running || tidying
  const target = JSON.stringify([game.id, path ?? null, saveBackupDir])
  const readTarget = JSON.stringify([target, round])

  useEffect(() => {
    if (waiting) return // Don't read a save tree or its backups while the game is using them.
    let current = true
    const load = <T,>(check: () => Promise<T>, save: (result: SaveRead<T> | null) => void): void => {
      save(null)
      void check().then(
        (value) => { if (current) save({ target: readTarget, result: { value } }) },
        (err) => { if (current) save({ target: readTarget, result: { error: errorText(err) } }) }
      )
    }
    load(() => window.obsidian.saveFolderInfo(game.id), setFolderRead)
    if (saveBackupDir) load(() => window.obsidian.listSaveBackups(game.id), setBackupRead)
    return () => { current = false }
  }, [game.id, saveBackupDir, readTarget, waiting])

  const refresh = (): void => setRound((n) => n + 1)
  const work = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try { await attempt(action) } finally {
      setBusy(false)
      refresh()
    }
  }
  const setFolder = (savePath: string): Promise<void> => window.obsidian.patchGame(game.id, { savePath })
  const consider = async (folder: string, about: SaveFolderInfo): Promise<void> => {
    if (about.missing) throw new Error(t('saves.missing'))
    if (about.tooBig || about.bytes > LARGE) setLarge({ target, folder, info: about })
    else await setFolder(folder)
  }
  const choose = (): Promise<void> =>
    work(async () => {
      const folder = await window.obsidian.pick('folder')
      if (folder) await consider(folder, await window.obsidian.saveFolderInfo(game.id, folder))
    })
  const backUp = (): Promise<void> =>
    work(async () => notice(t((await window.obsidian.backupSaves(game.id)) === 'made' ? 'saves.made' : 'saves.unchanged')))

  const folder = readSaveTarget(folderRead, readTarget)
  const inventory = readSaveTarget(backupRead, readTarget)
  // The main process can see a folder change before its updated library state reaches this window.
  const measured = folder && 'value' in folder && folder.value.path === (path ?? null) ? folder.value : null
  const sourceError = folder && 'error' in folder
    ? folder.error
    : folder && !measured ? t('saves.folderChanged') : ''
  const detected = path ? null : measured?.detected
  const backups = inventory && 'value' in inventory ? inventory.value : null
  const destinationError = inventory && 'error' in inventory ? inventory.error : ''
  const last = backups?.[0]
  const actions = saveActions(path, saveBackupDir, measured, backups)
  const auto = !!game.options.autoBackupSaves
  const disabled = busy || locked || waiting
  const checking = t(waiting ? 'saves.checkWhenIdle' : 'saves.checking')
  const confirmation = large?.target === target ? large : null
  return (
    <div className="columns">
      <section className="card">
        <h2>{t('saves.folder')}</h2>
        {path || detected ? (
          <div className="path-box" role="group" aria-label={t('saves.folder')}>
            <Icon name="folder" />
            <span className="save-path">{path || detected}</span>
            {measured && (measured.missing
              ? <small className="warn">{t('saves.missing')}</small>
              : <small>{measured.files > 0 ? folderSize(measured) : t('saves.noFilesVerified')}</small>)}
          </div>
        ) : !folder ? (
          <p className="hint" role="status">{checking}</p>
        ) : !sourceError && <EmptyState icon={<Icon name="folder" />}>{t('saves.none')}</EmptyState>}
        {path && !folder && <p className="hint" role="status">{checking}</p>}
        {sourceError && <p className="warn" role="alert">{t('saves.sourceError', { error: sourceError })}</p>}
        {detected && <p className="hint">{t('saves.suggested')}</p>}
        <div className="row wrap">
          {detected && measured && !measured.missing && (
            <button className="btn primary" disabled={disabled} onClick={() => void work(() => consider(detected, measured))}>{t('saves.use')}</button>
          )}
          <button className="btn" disabled={disabled} onClick={() => void choose()}>{t('saves.choose')}</button>
          {path && <button className="btn" disabled={disabled} onClick={() => void work(() => setFolder(''))}>{t('saves.clear')}</button>}
          {!saveBackupDir && (sourceError || measured?.missing) && <button className="btn" disabled={disabled} onClick={refresh}>{t('saves.checkAgain')}</button>}
        </div>
      </section>
      <section className="card">
        <h2>{t('saves.backups')}</h2>
        {saveBackupDir ? (
          <>
            <div className="path-box" role="group" aria-label={t('saves.destination')}>
              <Icon name="folder" />
              <span className="save-path">{saveBackupDir}</span>
            </div>
            {destinationError ? (
              <p className="warn" role="alert">{t('saves.destinationError', { error: destinationError })}</p>
            ) : (
              <p className="hint" role="status">
                {last ? t('saves.last', { when: formatDateTime(last.at) }) : backups ? t('saves.noneHere') : checking}
              </p>
            )}
          </>
        ) : (
          <div className="row wrap asks">
            <p className="hint grow">{t('saves.needsBackupFolder')}</p>
            <button className="btn small" onClick={onSettings}>{t('saves.openSettings')}</button>
          </div>
        )}
        {!!backups?.length && (
          <ul className="backup-list">
            {backups.slice(0, LISTED).map((b) => (
              <li key={b.id}>
                <span>{formatDateTime(b.at)}</span>
                {b.beforeRestore && <small className="tag">{t('saves.beforeRestore')}</small>}
                <small>{folderSize({ ...b, tooBig: false })}</small>
              </li>
            ))}
          </ul>
        )}
        <div className="row wrap">
          <button className={actions.backUp ? 'btn primary' : 'btn'} disabled={disabled || !actions.backUp} onClick={() => void backUp()}>{t('game.backupSaves')}</button>
          <button className="btn" disabled={disabled || !actions.restore} onClick={() => setRestoring(target)}>{t('game.restoreSaves')}</button>
          {saveBackupDir && <button className="btn" disabled={disabled || !inventory} onClick={refresh}>{t('saves.checkAgain')}</button>}
        </div>
        {busy && <p className="hint" role="status">{t('saves.working')}</p>}
        <SwitchRow
          name={t('options.autoBackup')}
          hint={!actions.backUp && t(auto ? 'saves.autoNeedsCheck' : canBackUp(game, state) ? 'saves.autoNotReady' : 'options.autoBackupNeeds')}
          on={auto}
          disabled={disabled || (!actions.backUp && !auto)}
          onChange={(on) => void work(() => window.obsidian.patchGame(game.id, { options: { ...game.options, autoBackupSaves: on || undefined } }))}
        />
      </section>
      {restoring === target && (
        <SavesDialog game={game} backups={backups} loadError={destinationError} locked={disabled || !actions.restore} onChanged={refresh} onClose={() => setRestoring(null)} />
      )}
      {confirmation && !disabled && (
        <Confirm
          title={t('saves.largeTitle')}
          body={t('saves.large', { folder: confirmation.folder, size: folderSize(confirmation.info) })}
          action={t('saves.use')}
          safe
          onConfirm={() => void work(() => setFolder(confirmation.folder))}
          onClose={() => setLarge(null)}
        />
      )}
    </div>
  )
}
