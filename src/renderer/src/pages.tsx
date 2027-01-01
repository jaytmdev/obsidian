import { useEffect, useState, type ReactNode } from 'react'
import {
  UI_SCALES, type AppState, type Game, type HelperId, type LibrarySummary, type Settings, type StoreAccount, type Task, type TaskKind, type UpdateStatus
} from '../../shared/types'
import { driveOf, inactive, storageRows, storageSummary } from './storage'
import { CoverSize } from './CoverSize'
import { DiscordSettings } from './DiscordSettings'
import { GlobalKeys } from './GlobalKeys'
import { formatDateTime, formatNumber, formatPercent, rich, storeName, t } from './i18n'
import { ImportLibrary } from './ImportLibrary'
import type { Place } from './LibraryPage'
import { AccentChoice, LanguageChoice, ThemeChoice } from './Look'
import { retryableDownloads, runBatch, transferText } from './queue-tools'
import { QueueOrder } from './QueueOrder'
import { useReturnTo } from './return-to'
import { CONSOLE_KEY } from './shortcuts'
import { Art, Confirm, useAttempt, useNotice } from './ui'
import { GameUpdates } from './Updates'
import { formatAgo, formatPlaytime, formatSize, sortGames } from './view'

/**
 * Stopping these halfway could leave things in a mess. Obsidian moves games and syncs saves itself,
 * whatever the store, and the queue refuses to pause that.
 */
const UNPAUSABLE: TaskKind[] = ['setup', 'uninstall', 'import', 'sync']

export const canPause = ({ status, kind }: Pick<Task, 'status' | 'kind'>): boolean =>
  status === 'queued' || (status === 'running' && !UNPAUSABLE.includes(kind))

function taskText(task: Task): string {
  const { kind, status, percent, speedMiB, eta, error, waitingFor } = task
  if (status === 'queued' && waitingFor === 'game') return t('task.waitingGame')
  if (status === 'queued') return t(`task.${kind}.waiting`)
  if (status === 'paused') return percent ? t(`task.${kind}.pausedAt`, { percent: formatPercent(percent) }) : t(`task.${kind}.paused`)
  if (status === 'failed') return t('task.failed', { error: String(error) })
  if (status === 'done') return t(`task.${kind}.done`)
  // Separate facts in a row rather than a sentence, so each is a text of its own.
  return [
    t(`task.${kind}.running`),
    percent !== undefined && formatPercent(percent),
    transferText(task),
    speedMiB !== undefined && t('task.speed', { n: formatNumber(speedMiB, 1) }),
    eta && t('task.left', { time: eta })
  ].filter(Boolean).join(', ')
}

export function TaskProgress({ task, children }: { task: Task; children?: ReactNode }): ReactNode {
  const attempt = useAttempt()
  const { id, status } = task
  return (
    <div className="task">
      <p className={status === 'failed' ? 'bad' : ''}>{taskText(task)}</p>
      {(status === 'running' || (status === 'paused' && !!task.percent)) && (
        <progress className={status === 'paused' ? 'paused' : undefined} max={100} value={task.percent} aria-label={t('task.progress', { title: task.title })} />
      )}
      <div className="row wrap">
        {children}
        {canPause(task) && <button className="btn small" onClick={() => void attempt(() => window.obsidian.pauseTask(id))}>{t('task.pause')}</button>}
        {status === 'paused' && <button className="btn small" onClick={() => void attempt(() => window.obsidian.resumeTask(id))}>{t('task.resume')}</button>}
        {status === 'failed' && <button className="btn small" onClick={() => void attempt(() => window.obsidian.resumeTask(id))}>{t('common.tryAgain')}</button>}
        {status !== 'running' && <button className="btn small" onClick={() => void attempt(() => window.obsidian.dismissTask(id))}>{status === 'done' ? t('task.clear') : t('task.remove')}</button>}
      </div>
    </div>
  )
}

export function DownloadsPage({ tasks, games, running }: { tasks: Task[]; games: Game[]; running: AppState['running'] }): ReactNode {
  const attempt = useAttempt()
  const [batch, setBatch] = useState(false)
  const all = (list: Task[], act: (id: string) => Promise<void>): void => {
    if (batch) return
    setBatch(true)
    void attempt(() => runBatch(list, act)).finally(() => setBatch(false))
  }
  const retry = retryableDownloads(tasks)
  const covers = new Map(games.map(g => [g.id, g.cover]))
  const group = (heading: string, list: Task[], extra?: ReactNode): ReactNode => list.length > 0 && (
    <section className="queue">
      <header><h2>{heading} <small>({formatNumber(list.length)})</small></h2>{extra}</header>
      <ul className="list">
        {list.map((task) => (
          <li key={task.id} className="task-row">
            <Art className="thumb" src={covers.get(task.gameId)} title="" />
            <div className="grow" role="group" aria-label={task.title}><h3>{task.title}</h3><TaskProgress task={task}>{task.status === 'queued' && <QueueOrder task={task} waiting={waiting} />}</TaskProgress></div>
          </li>
        ))}
      </ul>
    </section>
  )
  const waiting = tasks.filter((x) => x.status === 'queued')
  const paused = tasks.filter((x) => x.status === 'paused')
  const done = tasks.filter((x) => x.status === 'done')
  return (
    <div className="page">
      <h1>{t('downloads.title')}</h1>
      <GameUpdates tasks={tasks} games={games} running={running} />
      {tasks.length === 0 && (
        <p className="empty">{t('downloads.empty')}</p>
      )}
      {group(t('downloads.active'), tasks.filter((x) => x.status === 'running' || x.status === 'queued'), tasks.filter(canPause).length > 1 && (
        <button className="btn small" onClick={() => void attempt(() => window.obsidian.pauseAllTasks())}>{t('downloads.pauseAll')}</button>
      ))}
      {group(t('downloads.failed'), tasks.filter((x) => x.status === 'failed'), retry.length > 1 && (
        <button className="btn small" disabled={batch} onClick={() => all(retry, window.obsidian.resumeTask)}>
          {t('downloads.retry')} ({formatNumber(retry.length)})
        </button>
      ))}
      {group(t('downloads.paused'), paused, <>
        <p className="hint grow">{t('downloads.pausedHint')}</p>
        {paused.length > 1 && <button className="btn small" disabled={batch} onClick={() => all(paused, window.obsidian.resumeTask)}>{t('downloads.resumeAll')}</button>}
      </>)}
      {group(t('downloads.finished'), done, done.length > 1 && <button className="btn small" disabled={batch} onClick={() => all(done, window.obsidian.dismissTask)}>{t('downloads.clearAll')}</button>)}
    </div>
  )
}

/** What the pointer or the focus is on: a game, or "other". With a place, its details show under that drive's bar. */
interface Pointed {
  id: string
  at?: { root: string; x: number }
}

export function StoragePage({ state, returnTo, onOpen }: { state: AppState; returnTo: Place | null; onOpen: (g: Game) => void }): ReactNode {
  useReturnTo(returnTo)
  const [pointed, setPointed] = useState<Pointed | null>(null)
  const leave = (): void => setPointed(null)
  const [drive, setDrive] = useState('')
  const [staleOnly, setStaleOnly] = useState(false)
  const now = Date.now()
  const installed = sortGames(storageRows(state.games, '', false, now), 'size')
  const drives = [...new Set(installed.map(driveOf).filter(Boolean))].sort()
  const selected = drives.includes(drive) ? drive : ''
  const rows = storageRows(installed, selected, staleOnly, now)
  const summary = storageSummary(rows)
  const isStale = (g: Game): boolean => inactive(g, now)
  const total = (list: Game[]): number => list.reduce((sum, g) => sum + (g.sizeBytes ?? 0), 0)
  return (
    <div className="page">
      <h1>{t('storage.title')}</h1>
      {state.drives.map((d) => {
        const here = installed.filter((g) => g.sizeBytes && g.sizeBytes > 0 && driveOf(g) === d.root.slice(0, 2).toUpperCase())
        const used = d.totalBytes - d.freeBytes
        const other = Math.max(0, used - total(here))
        const nameOf = (g: Game): string => t('storage.game', { title: g.title, size: formatSize(g.sizeBytes) })
        const pct = (n: number): string => `${(n / d.totalBytes) * 100}%`
        const point = (id: string) => ({ currentTarget: el }: { currentTarget: HTMLElement }): void =>
          setPointed({ id, at: { root: d.root, x: el.offsetLeft + el.offsetWidth / 2 } })
        const over = (id: string) => ({ onMouseEnter: point(id), onMouseLeave: leave })
        const x = pointed?.at?.root === d.root ? pointed.at.x : null
        const game = here.find((g) => g.id === pointed?.id)
        return (
          <section key={d.root} className="drive">
            <header><h2>{d.root.replace('\\', '')}</h2><span>{t('storage.free', { free: formatSize(d.freeBytes), total: formatSize(d.totalBytes) })}</span></header>
            <div className="drive-chart">
              {x !== null && (
                <div className="drive-tip" aria-hidden="true" style={{ left: `clamp(120px, ${x}px, calc(100% - 120px))` }}>
                  <b>{game ? game.title : t('storage.other')}</b>
                  <span>{formatSize(game ? game.sizeBytes : other)}</span>
                  {game && <small className={isStale(game) ? 'warn' : ''}>{t('storage.columnLastPlayed')}: {formatAgo(game.lastPlayed)}</small>}
                </div>
              )}
              <div className="drive-bar">
                {here.map((g) => (
                  <button key={g.id} className={`${isStale(g) ? 'stale' : ''} ${pointed?.id === g.id ? 'pointed' : ''}`} style={{ width: pct(g.sizeBytes!) }} {...over(g.id)} onFocus={point(g.id)} onBlur={leave} aria-label={nameOf(g)} onClick={() => onOpen(g)} />
                ))}
                <i className={x !== null && !game ? 'pointed' : ''} style={{ width: pct(other) }} {...over('other')} />
              </div>
            </div>
            <p className="legend">
              <span><i className="key" /> {t('storage.legendGames', { size: formatSize(total(here)) })}</span>
              <span><i className="key stale" /> {t('storage.legendStale', { size: formatSize(total(here.filter(isStale))) })}</span>
              <span><i className="key other" /> {t('storage.legendOther', { size: formatSize(other) })}</span>
            </p>
          </section>
        )
      })}
      {installed.length > 0 && (
        <div className="storage-filters">
          <select aria-label={t('storage.allDrives')} value={selected} onChange={e => setDrive(e.target.value)}>
            <option value="">{t('storage.allDrives')}</option>
            {drives.map(root => <option key={root} value={root}>{root}</option>)}
          </select>
          <label><input type="checkbox" checked={staleOnly} onChange={e => setStaleOnly(e.target.checked)} /> {t('storage.inactive')}</label>
          {rows.length > 0 && <span role="status">
            <b>{t('storage.total')} · {formatSize(summary.bytes || undefined)}</b>
            {' · '}{t('storage.coverage', { measured: summary.measured, total: rows.length })}
          </span>}
        </div>
      )}
      {installed.length === 0 ? <p className="empty">{t('storage.empty')}</p> : !rows.length ? (
        <p role="status" className="empty">{t('storage.noMatches')}</p>
      ) : (
        <table>
          <thead><tr><th>{t('storage.columnGame')}</th><th>{t('storage.columnLastPlayed')}</th><th>{t('storage.columnPlaytime')}</th><th className="num">{t('storage.columnSize')}</th></tr></thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.id} className={pointed?.id === g.id ? 'pointed' : ''} onMouseEnter={() => setPointed({ id: g.id })} onMouseLeave={leave}>
                <td><button className="link" data-game={g.id} onClick={() => onOpen(g)}>{g.title}</button></td>
                <td className={isStale(g) ? 'warn' : ''}>{formatAgo(g.lastPlayed)}</td>
                <td>{formatPlaytime(g.playtimeMin)}</td>
                <td className="num">{formatSize(g.sizeBytes || undefined)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

const ACCOUNTS: Record<HelperId, { store: string; file: string }> = {
  legendary: { store: 'Epic Games', file: 'legendary_windows_x64.exe' },
  gogdl: { store: 'GOG', file: 'gogdl_windows_x86_64.exe' },
  nile: { store: 'Amazon Games', file: 'nile_windows_x86_64.exe' }
}

export function AccountsPage({ state }: { state: AppState }): ReactNode {
  const local = (['steam', 'epic', 'gog', 'ubisoft', 'ea', 'battlenet', 'xbox'] as const).map((s) => ({
    name: storeName(s),
    count: state.games.filter((g) => g.store === s && g.installed && !g.helper).length
  }))
  return (
    <div className="page">
      <h1>{t('accounts.title')}</h1>
      <p className="lede">{t('accounts.intro')}</p>
      {state.helpers.map((h) => (
        <Account key={h.id} id={h.id} path={h.path} account={h.account} settings={state.settings} progress={state.helperInstalls[h.id]} newer={state.helperUpdates[h.id]} />
      ))}
      {state.storeAccounts.map((a) => <OwnedAccount key={a.id} account={a} />)}
      <section className="card">
        <h2>{t('accounts.local')}</h2>
        <p>{t('accounts.localHint')}</p>
        <dl className="facts">
          {local.map((l) => <div key={l.name}><dt>{l.name}</dt><dd>{t('accounts.gameCount', { count: l.count })}</dd></div>)}
        </dl>
      </section>
    </div>
  )
}

/** A store that only tells Obsidian which games are owned. Its own app installs them. */
function OwnedAccount({ account: { id, status, count } }: { account: StoreAccount }): ReactNode {
  const attempt = useAttempt()
  const [busy, setBusy] = useState(false)
  const store = storeName(id)
  const signIn = async (): Promise<void> => {
    setBusy(true)
    await attempt(() => window.obsidian.storeSignIn(id))
    setBusy(false)
  }
  return (
    <section className="card">
      <h2>{store}</h2>
      {status === 'in' ? <p>{t('accounts.signedIn')} {t('accounts.gameCount', { count })}</p>
        : status === 'expired' ? <p className="warn">{t('accounts.owned.expired', { store })}</p>
        : <p>{t('accounts.owned.hint', { store })}</p>}
      {busy && <p role="status">{t('accounts.owned.waiting')}</p>}
      <div className="row wrap">
        {status !== 'in' && <button className="btn primary" disabled={busy} onClick={() => void signIn()}>{t('accounts.signIn', { store })}</button>}
        {status !== 'out' && <button className="btn" disabled={busy} onClick={() => void attempt(() => window.obsidian.storeSignOut(id))}>{t('accounts.signOut')}</button>}
      </div>
    </section>
  )
}

interface AccountProps {
  id: HelperId
  path: string | null
  account: string | null
  settings: Settings
  /** Download progress, set while Obsidian is fetching the program. */
  progress?: number
  /** A newer version of the program Obsidian can fetch. */
  newer?: string
}

function Account({ id, path, account, settings, progress, newer }: AccountProps): ReactNode {
  const attempt = useAttempt()
  const [step, setStep] = useState<'idle' | 'paste' | 'busy'>('idle')
  const [code, setCode] = useState('')
  const [asked, setAsked] = useState(false)
  const info = ACCOUNTS[id]
  const fetching = asked || progress !== undefined

  const setUp = async (): Promise<void> => {
    setAsked(true)
    await attempt(() => window.obsidian.installHelper(id))
    setAsked(false)
  }
  const locate = async (): Promise<void> => {
    const file = await window.obsidian.pick('exe')
    if (file) await attempt(() => window.obsidian.updateSettings({ helperPaths: { ...settings.helperPaths, [id]: file } }))
  }
  const begin = async (): Promise<void> => {
    if (await attempt(() => window.obsidian.beginLogin(id))) setStep('paste')
  }
  const finish = async (): Promise<void> => {
    setStep('busy')
    const ok = await attempt(() => window.obsidian.finishLogin(id, code))
    setCode('')
    setStep(ok ? 'idle' : 'paste')
  }

  return (
    <section className="card">
      <h2>{info.store}</h2>
      {!path ? (
        <>
          {fetching ? (
            <div className="task wide">
              <p role="status">{progress !== undefined && progress >= 100 ? t('accounts.checking', { tool: id }) : t('accounts.downloading', { tool: id })}</p>
              <progress max={100} value={progress} aria-label={t('accounts.downloadProgress', { tool: id })} />
            </div>
          ) : (
            <>
              <p>{t('accounts.needsTool', { tool: id })}</p>
              <button className="btn primary" onClick={() => void setUp()}>{t('accounts.setUp', { store: info.store })}</button>
            </>
          )}
          <details>
            <summary>{t('accounts.byHand')}</summary>
            <p>{rich('accounts.byHandSteps', { file: <code>{info.file}</code> })}</p>
            <div className="row wrap">
              <button className="btn" onClick={() => void attempt(() => window.obsidian.openHelperDownload(id))}>{t('accounts.openDownload')}</button>
              <button className="btn" disabled={fetching} onClick={() => void locate()}>{t('accounts.locate', { tool: id })}</button>
            </div>
          </details>
        </>
      ) : account ? (
        <>
          <p>{account === 'Signed in' ? t('accounts.signedIn') : t('accounts.signedInAs', { account })}</p>
          <button className="btn" onClick={() => void attempt(() => window.obsidian.logout(id))}>{t('accounts.signOut')}</button>
        </>
      ) : step === 'idle' ? (
        <>
          <p>{t('accounts.ready')}</p>
          <button className="btn primary" onClick={() => void begin()}>{t('accounts.signIn', { store: info.store })}</button>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void finish() }}>
          <p>{t(`accounts.${id}.steps`)}</p>
          <div className="row">
            <input type="password" autoComplete="off" autoFocus aria-label={t(`accounts.${id}.paste`)} placeholder={t(`accounts.${id}.paste`)} value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn primary" disabled={!code.trim() || step === 'busy'}>{step === 'busy' ? t('accounts.finishing') : t('accounts.finish')}</button>
            <button type="button" className="btn" onClick={() => setStep('idle')}>{t('common.cancel')}</button>
          </div>
        </form>
      )}
      {path && newer && (
        <p>
          {fetching ? t('accounts.updating', { tool: id }) : t('accounts.newer', { tool: id, version: newer })}{' '}
          <button className="btn small" disabled={fetching} onClick={() => void setUp()}>{t('accounts.update', { tool: id })}</button>
        </p>
      )}
    </section>
  )
}


interface SettingsProps {
  state: AppState
  /** Whether Obsidian is in full screen now. */
  big: boolean
  onBig: () => void
  onKeys: () => void
  onWelcome: () => void
  /** The console was just left, so the button that opens it gets the focus back. */
  fromConsole: boolean
  onConsole: () => void
  /** The user asked to look for a new version. */
  onUpdateCheck: () => void
  /** Opens what is new in the update that is ready, or in the version that is running. */
  onNotes: (of: 'update' | 'version') => void
}

export function SettingsPage({ state, big, onBig, onKeys, onWelcome, fromConsole, onConsole, onUpdateCheck, onNotes }: SettingsProps): ReactNode {
  const { settings } = state
  const attempt = useAttempt()
  const set = (patch: Partial<Settings>): void => void attempt(() => window.obsidian.updateSettings(patch))
  return (
    <div className="page">
      <h1>{t('settings.title')}</h1>
      <section className="card">
        <h2>{t('settings.appearance')}</h2>
        <ThemeChoice theme={settings.theme} set={set} />
        <AccentChoice settings={settings} set={set} />
        <CoverSize size={settings.coverSize} onChange={(coverSize) => set({ coverSize })} />
        <label className="field">
          {t('settings.textSize')}
          <select value={settings.uiScale} onChange={(e) => set({ uiScale: Number(e.target.value) })}>
            {UI_SCALES.map((scale) => (
              <option key={scale} value={scale}>{scale === 1 ? t('settings.textSizeValue', { percent: formatPercent(100) }) : formatPercent(scale * 100)}</option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.showOneCopy} aria-describedby="one-copy-hint" onChange={(e) => set({ showOneCopy: e.target.checked })} />
          {t('settings.oneCopy')}
        </label>
        <p id="one-copy-hint" className="hint">{t('settings.oneCopyHint')}</p>
        <LanguageChoice state={state} set={set} />
        <label className="check">
          <input type="checkbox" checked={settings.startFullScreen} onChange={(e) => set({ startFullScreen: e.target.checked })} />
          {t('settings.startFullScreen')}
        </label>
        <div className="row wrap">
          <button className="btn" onClick={onBig}>{big ? t('big.exit') : t('big.enter')}</button>
          <button className="btn" onClick={onWelcome}>{t('welcome.again')}</button>
        </div>
      </section>
      <section className="card">
        <h2>{t('settings.playing')}</h2>
        <label className="check">
          <input type="checkbox" checked={settings.minimizeOnLaunch} onChange={(e) => set({ minimizeOnLaunch: e.target.checked })} />
          {t('settings.minimise')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.pauseWhilePlaying} onChange={(e) => set({ pauseWhilePlaying: e.target.checked })} />
          {t('settings.pauseWhilePlaying')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.achievementPopups !== false} aria-describedby="achievement-popups-hint" onChange={(e) => set({ achievementPopups: e.target.checked })} />
          {t('settings.achievementPopups')}
        </label>
        <p id="achievement-popups-hint" className="hint">{t('settings.achievementPopupsHint')}</p>
      </section>
      <DiscordSettings settings={settings} set={set} />
      <section className="card">
        <h2>{t('settings.windows')}</h2>
        <label className="check">
          <input type="checkbox" checked={settings.startWithWindows} onChange={(e) => set({ startWithWindows: e.target.checked })} />
          {t('settings.startWithWindows')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.closeToTray} onChange={(e) => set({ closeToTray: e.target.checked })} />
          {t('settings.tray')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.notifications} onChange={(e) => set({ notifications: e.target.checked })} />
          {t('settings.notifications')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.keepAwake} onChange={(e) => set({ keepAwake: e.target.checked })} />
          {t('settings.keepAwake')}
        </label>
      </section>
      <section className="card">
        <h2>{t('settings.installFolder')}</h2>
        <p>{rich('settings.installFolderHint', { folder: <code>{settings.installDir}</code> })}</p>
        <button className="btn" onClick={() => void window.obsidian.pick('folder').then((f) => f && set({ installDir: f }))}>{t('settings.changeFolder')}</button>
        <label className="check">
          <input type="checkbox" checked={settings.autoUpdate} aria-describedby="auto-update-hint" onChange={(e) => set({ autoUpdate: e.target.checked })} />
          {t('settings.autoUpdate')}
        </label>
        <p id="auto-update-hint" className="hint">{t('settings.autoUpdateHint')}</p>
      </section>
      <section className="card">
        <h2>{t('settings.saveBackup')}</h2>
        <p>{settings.saveBackupDir
          ? rich('settings.saveBackupHint', { folder: <code>{settings.saveBackupDir}</code> })
          : t('settings.noBackupFolder')}</p>
        <div className="row wrap">
          <button className="btn" onClick={() => void window.obsidian.pick('folder').then((f) => f && set({ saveBackupDir: f }))}>{t('settings.changeBackupFolder')}</button>
          {settings.saveBackupDir && <button className="btn" onClick={() => set({ saveBackupDir: '' })}>{t('settings.disableBackup')}</button>}
        </div>
      </section>
      <section className="card">
        <h2>{t('settings.controls')}</h2>
        <p>{rich('settings.controlsHint', { keys: <kbd>{t('common.quickLaunchKeys')}</kbd> })}</p>
        <button className="btn" onClick={onKeys}>{t('keys.title')}</button>
        <GlobalKeys keys={settings.globalShortcut} onChange={(globalShortcut) => set({ globalShortcut })} />
      </section>
      <YourData fromConsole={fromConsole} onConsole={onConsole} />
      <Updates version={state.version} update={state.update} hasNotes={!!state.versionNotes} onCheck={onUpdateCheck} onNotes={onNotes} />
    </div>
  )
}

/** Obsidian's own data: the log, the folder, and the copies to go back to. */
function YourData({ fromConsole, onConsole }: { fromConsole: boolean; onConsole: () => void }): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const [copies, setCopies] = useState<{ id: string; at: number }[] | null>(null)
  const [chosen, setChosen] = useState<{ id: string; at: number } | null>(null)
  const [summary, setSummary] = useState<LibrarySummary | null>(null)
  const [busy, setBusy] = useState(false)
  const load = (): Promise<unknown> => attempt(async () => setCopies(await window.obsidian.listDataCopies()))
  useEffect(() => void load(), [])
  const restore = async (id: string): Promise<void> => {
    // When it works Obsidian restarts. When it doesn't, the copy may be gone.
    if (!(await attempt(() => window.obsidian.restoreDataCopy(id)))) setCopies(await window.obsidian.listDataCopies().catch(() => []))
  }
  /** Large files take a moment, and one at a time is enough. */
  const transfer = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    await attempt(action)
    setBusy(false)
  }
  const exportLibrary = (): Promise<void> => transfer(async () => {
    const saved = await window.obsidian.exportLibrary()
    if (!saved) return
    const { skippedImages: count } = saved
    notice(count ? `${t('transfer.exported')}. ${t('transfer.skippedImages', { count })}` : t('transfer.exported'))
  })
  return (
    <section className="card">
      <h2>{t('settings.diagnostics')}</h2>
      <p>{t('settings.diagnosticsHint')}</p>
      <div className="row wrap">
        <button className="btn" autoFocus={fromConsole} onClick={onConsole}>{t('console.open')} <kbd>{CONSOLE_KEY}</kbd></button>
        <button className="btn" onClick={() => void attempt(() => window.obsidian.openLogs())}>{t('settings.openLogs')}</button>
        <button className="btn" onClick={() => void attempt(() => window.obsidian.openDataFolder())}>{t('settings.openDataFolder')}</button>
        <button className="btn" onClick={() => void attempt(async () => { await window.obsidian.copyDiagnostics(); notice(t('settings.copied')) })}>{t('settings.copyDiagnostics')}</button>
      </div>
      <p>{t('transfer.notIncluded')}</p>
      <div className="row wrap">
        <button className="btn" aria-disabled={busy} onClick={() => { if (!busy) void exportLibrary() }}>{t('transfer.export')}</button>
        <button className="btn" aria-disabled={busy} onClick={() => { if (!busy) void transfer(async () => setSummary(await window.obsidian.readLibraryFile())) }}>{t('transfer.import')}</button>
      </div>
      {summary && <ImportLibrary summary={summary} onClose={() => setSummary(null)} />}
      <h3>{t('settings.copies')}</h3>
      <p>{t('settings.copiesHint')}</p>
      {copies?.length === 0 && <p className="hint">{t('settings.copiesNone')}</p>}
      {!!copies?.length && (
        <ul className="copies">
          {copies.map((copy) => (
            <li key={copy.id}>
              <span>{formatDateTime(copy.at)}</span>
              <button className="btn small" aria-label={t('settings.copyRestoreFrom', { when: formatDateTime(copy.at) })} onClick={() => setChosen(copy)}>{t('settings.copyRestore')}</button>
            </li>
          ))}
        </ul>
      )}
      {chosen && (
        <Confirm
          title={t('settings.copyConfirmTitle')}
          body={t('settings.copyConfirmBody', { when: formatDateTime(chosen.at) })}
          action={t('settings.copyRestore')}
          onConfirm={() => void restore(chosen.id)}
          onClose={() => setChosen(null)}
        />
      )}
    </section>
  )
}

function updateText(u: UpdateStatus): string {
  switch (u.state) {
    case 'unavailable': return t('update.unavailable')
    case 'idle': return ''
    case 'checking': return t('update.checking')
    case 'current': return t('update.current')
    case 'downloading': return t('update.downloading', { version: u.version })
    case 'ready': return t('update.ready', { version: u.version })
    case 'failed': return t('update.failed', { error: u.error })
  }
}

interface UpdatesProps {
  version: string
  update: UpdateStatus
  /** This version has notes to read. */
  hasNotes: boolean
  onCheck: () => void
  onNotes: (of: 'update' | 'version') => void
}

function Updates({ version, update, hasNotes, onCheck, onNotes }: UpdatesProps): ReactNode {
  const attempt = useAttempt()
  const checking = update.state === 'checking'
  const check = (): void => {
    onCheck()
    void attempt(() => window.obsidian.checkForUpdate())
  }
  return (
    <section className="card">
      <h2>{t('update.title')}</h2>
      <p>{t('update.version', { version })}</p>
      {hasNotes && <button className="btn" onClick={() => onNotes('version')}>{t('banner.thisVersion')}</button>}
      <p role="status" className={update.state === 'failed' ? 'bad' : ''}>{updateText(update)}</p>
      {update.state === 'downloading' && <progress max={100} value={update.percent} aria-label={t('update.progress')} />}
      {update.state === 'ready' && (
        <div className="row wrap">
          <button className="btn primary" onClick={() => void attempt(() => window.obsidian.installUpdate())}>{t('update.restart')}</button>
          {update.notes && <button className="btn" onClick={() => onNotes('update')}>{t('banner.notes')}</button>}
        </div>
      )}
      {(checking || update.state === 'idle' || update.state === 'current' || update.state === 'failed') && (
        <button className="btn" disabled={checking} onClick={check}>
          {update.state === 'failed' ? t('common.tryAgain') : t('update.check')}
        </button>
      )}
    </section>
  )
}
