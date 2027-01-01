import { FolderSearch } from 'lucide-react'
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

/** Backing up on demand and by itself both need these two folders. */
export const canBackUp = (game: Game, state: AppState): boolean => !!game.savePath && !!state.settings.saveBackupDir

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
  const [info, setInfo] = useState<SaveFolderInfo | null>(null)
  const [backups, setBackups] = useState<SaveBackup[]>([])
  const [problem, setProblem] = useState('')
  /** Counts up to read everything again. */
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [large, setLarge] = useState<{ folder: string; info: SaveFolderInfo } | null>(null)
  const { saveBackupDir } = state.settings
  const running = !!state.running[game.id]
  const tidying = state.tidying.includes(game.id)

  useEffect(() => {
    let current = true
    // Shown here rather than as a message, as nobody asked for anything yet.
    window.obsidian.saveFolderInfo(game.id).then(
      (next) => current && setInfo(next),
      (err) => current && setProblem(errorText(err))
    )
    window.obsidian.listSaveBackups(game.id).then(
      (next) => {
        if (!current) return
        setBackups(next)
        setProblem('')
      },
      (err) => current && setProblem(errorText(err))
    )
    return () => { current = false }
  }, [game.id, game.savePath, saveBackupDir, running, tidying, round])

  const work = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    await attempt(action)
    setBusy(false)
    setRound((n) => n + 1)
  }
  const setFolder = (savePath: string): Promise<void> => window.obsidian.patchGame(game.id, { savePath })
  const consider = async (folder: string, about: SaveFolderInfo): Promise<void> => {
    if (about.tooBig || about.bytes > LARGE) setLarge({ folder, info: about })
    else await setFolder(folder)
  }
  const choose = (): Promise<void> =>
    work(async () => {
      const folder = await window.obsidian.pick('folder')
      if (folder) await consider(folder, await window.obsidian.saveFolderInfo(game.id, folder))
    })
  const backUp = (): Promise<void> =>
    work(async () => notice(t((await window.obsidian.backupSaves(game.id)) === 'made' ? 'saves.made' : 'saves.unchanged')))

  const path = game.savePath
  const detected = path ? null : info?.detected
  // What was measured may still be the folder from before.
  const measured = info && (info.path ?? info.detected) === (path ?? detected) ? info : null
  const last = backups[0]
  const ready = canBackUp(game, state)
  const auto = !!game.options.autoBackupSaves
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
              : <small>{folderSize(measured)}</small>)}
          </div>
        ) : <EmptyState icon={<FolderSearch />}>{t('saves.none')}</EmptyState>}
        {detected && <p className="hint">{t('saves.suggested')}</p>}
        <div className="row wrap">
          {detected && measured && (
            <button className="btn primary" disabled={busy} onClick={() => void work(() => consider(detected, measured))}>{t('saves.use')}</button>
          )}
          <button className="btn" disabled={busy} onClick={() => void choose()}>{t('saves.choose')}</button>
          {path && <button className="btn" disabled={busy} onClick={() => void work(() => setFolder(''))}>{t('saves.clear')}</button>}
        </div>
      </section>
      <section className="card">
        <h2>{t('saves.backups')}</h2>
        {saveBackupDir ? (
          <p className={problem ? 'warn' : 'hint'}>
            {problem || (last ? t('saves.last', { when: formatDateTime(last.at) }) : t('saves.never'))}
          </p>
        ) : (
          <div className="row wrap asks">
            <p className="hint grow">{t('saves.needsBackupFolder')}</p>
            <button className="btn small" onClick={onSettings}>{t('saves.openSettings')}</button>
          </div>
        )}
        {backups.length > 0 && (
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
          <button className={ready ? 'btn primary' : 'btn'} disabled={busy || locked || !ready} onClick={() => void backUp()}>{t('game.backupSaves')}</button>
          <button className="btn" disabled={busy || locked || !ready} onClick={() => setRestoring(true)}>{t('game.restoreSaves')}</button>
        </div>
        <SwitchRow
          name={t('options.autoBackup')} hint={!ready && t('options.autoBackupNeeds')} on={auto} disabled={busy || (!ready && !auto)}
          onChange={(on) => void work(() => window.obsidian.patchGame(game.id, { options: { ...game.options, autoBackupSaves: on || undefined } }))}
        />
      </section>
      {restoring && (
        <SavesDialog game={game} locked={locked} onChanged={() => setRound((n) => n + 1)} onClose={() => setRestoring(false)} />
      )}
      {large && (
        <Confirm
          title={t('saves.largeTitle')}
          body={t('saves.large', { folder: large.folder, size: folderSize(large.info) })}
          action={t('saves.use')}
          safe
          onConfirm={() => void work(() => setFolder(large.folder))}
          onClose={() => setLarge(null)}
        />
      )}
    </div>
  )
}
