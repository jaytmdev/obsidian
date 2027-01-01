import { useState, type ReactNode } from 'react'
import type { AppState, Game, HelperId, Settings, StoreAccount, Task, TaskKind } from '../../shared/types'
import { driveOf, inactive, storageRows, storageSummary } from './storage'
import { formatNumber, formatPercent, rich, storeName, t } from './i18n'
import type { Place } from './LibraryPage'
import { retryableDownloads, runBatch, transferText } from './queue-tools'
import { QueueOrder } from './QueueOrder'
import { useReturnTo } from './return-to'
import { Icon } from './Icon'
import { EmptyState, PageHeader, StatusPill } from './kit'
import { Art, useAttempt } from './ui'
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
    <section className="card queue">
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
      <PageHeader title={t('downloads.title')} about={t('downloads.about')} />
      <GameUpdates tasks={tasks} games={games} running={running} />
      {tasks.length === 0 && (
        <div className="card"><EmptyState icon={<Icon name="downloads" />}>{t('downloads.empty')}</EmptyState></div>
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
      <PageHeader title={t('storage.title')} about={t('storage.about')} />
      <div className="drives">{state.drives.map((d) => {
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
          <section key={d.root} className="card drive">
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
      })}</div>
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
      {installed.length === 0 ? <div className="card"><EmptyState icon={<Icon name="storage" />}>{t('storage.empty')}</EmptyState></div> : !rows.length ? (
        <div role="status" className="card"><EmptyState icon={<Icon name="storage" />}>{t('storage.noMatches')}</EmptyState></div>
      ) : (
        <div className="card table"><table>
          <thead><tr><th>{t('storage.columnGame')}</th><th>{t('storage.columnLastPlayed')}</th><th>{t('storage.columnPlaytime')}</th><th className="num">{t('storage.columnSize')}</th></tr></thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.id} className={pointed?.id === g.id ? 'pointed' : ''} onMouseEnter={() => setPointed({ id: g.id })} onMouseLeave={leave}>
                <td><span className="named"><Art className="thumb" src={g.cover} title="" /><button className="link" data-game={g.id} onClick={() => onOpen(g)}>{g.title}</button></span></td>
                <td className={isStale(g) ? 'warn' : ''}>{formatAgo(g.lastPlayed)}</td>
                <td>{formatPlaytime(g.playtimeMin)}</td>
                <td className="num">{formatSize(g.sizeBytes || undefined)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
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
      <PageHeader title={t('accounts.title')} about={t('accounts.intro')} />
      <div className="accounts">
      {state.helpers.map((h) => (
        <Account key={h.id} id={h.id} path={h.path} account={h.account} settings={state.settings} progress={state.helperInstalls[h.id]} newer={state.helperUpdates[h.id]} />
      ))}
      {state.storeAccounts.map((a) => <OwnedAccount key={a.id} account={a} />)}
      </div>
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
      <header className="card-head"><h2>{store}</h2>{status === 'in' && <StatusPill tone="good">{t('accounts.gameCount', { count })}</StatusPill>}</header>
      {status === 'in' ? <p>{t('accounts.signedIn')}</p>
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
