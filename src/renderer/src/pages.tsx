import { useState, type ReactNode } from 'react'
import type { AppState, Game, HelperId, Settings, StoreAccount, Task, TaskKind, ThemeId, UpdateStatus } from '../../shared/types'
import { formatNumber, formatPercent, matchLanguage, rich, storeName, t } from './i18n'
import { LANGUAGES } from './languages'
import { Art, useAttempt } from './ui'
import { formatAgo, formatPlaytime, formatSize, sortGames } from './view'

/**
 * Stopping these halfway could leave things in a mess. Obsidian moves games and syncs saves itself,
 * whatever the store, and the queue refuses to pause that.
 */
const UNPAUSABLE: TaskKind[] = ['setup', 'uninstall', 'import', 'sync']

export const canPause = ({ status, kind }: Pick<Task, 'status' | 'kind'>): boolean =>
  status === 'queued' || (status === 'running' && !UNPAUSABLE.includes(kind))

function taskText({ kind, status, percent, speedMiB, eta, error }: Task): string {
  if (status === 'queued') return t(`task.${kind}.waiting`)
  if (status === 'paused') return percent ? t(`task.${kind}.pausedAt`, { percent: formatPercent(percent) }) : t(`task.${kind}.paused`)
  if (status === 'failed') return t('task.failed', { error: String(error) })
  if (status === 'done') return t(`task.${kind}.done`)
  // Separate facts in a row rather than a sentence, so each is a text of its own.
  return [
    t(`task.${kind}.running`),
    percent !== undefined && formatPercent(percent),
    speedMiB !== undefined && t('task.speed', { n: formatNumber(speedMiB, 1) }),
    eta && t('task.left', { time: eta })
  ].filter(Boolean).join(', ')
}

export function TaskProgress({ task }: { task: Task }): ReactNode {
  const attempt = useAttempt()
  const { id, status } = task
  return (
    <div className="task">
      <p className={status === 'failed' ? 'bad' : ''}>{taskText(task)}</p>
      {(status === 'running' || (status === 'paused' && !!task.percent)) && (
        <progress max={100} value={task.percent} aria-label={t('task.progress', { title: task.title })} />
      )}
      <div className="row">
        {canPause(task) && <button className="btn small" onClick={() => void attempt(() => window.obsidian.pauseTask(id))}>{t('task.pause')}</button>}
        {status === 'paused' && <button className="btn small" onClick={() => void attempt(() => window.obsidian.resumeTask(id))}>{t('task.resume')}</button>}
        {status === 'failed' && <button className="btn small" onClick={() => void attempt(() => window.obsidian.resumeTask(id))}>{t('common.tryAgain')}</button>}
        {status !== 'running' && <button className="btn small" onClick={() => void attempt(() => window.obsidian.dismissTask(id))}>{status === 'done' ? t('task.clear') : t('task.remove')}</button>}
      </div>
    </div>
  )
}

export function DownloadsPage({ tasks, games }: { tasks: Task[]; games: Game[] }): ReactNode {
  const attempt = useAttempt()
  const all = (list: Task[], act: (id: string) => Promise<void>): void =>
    void attempt(async () => {
      for (const task of list) await act(task.id)
    })
  const group = (heading: string, list: Task[], extra?: ReactNode): ReactNode => list.length > 0 && (
    <section className="queue">
      <header><h2>{heading}</h2>{extra}</header>
      <ul className="list">
        {list.map((task) => (
          <li key={task.id} className="task-row">
            <Art className="thumb" src={games.find((g) => g.id === task.gameId)?.cover} title="" />
            <div className="grow"><h3>{task.title}</h3><TaskProgress task={task} /></div>
          </li>
        ))}
      </ul>
    </section>
  )
  const paused = tasks.filter((x) => x.status === 'paused')
  const done = tasks.filter((x) => x.status === 'done')
  return (
    <div className="page">
      <h1>{t('downloads.title')}</h1>
      {tasks.length === 0 && (
        <p className="empty">{t('downloads.empty')}</p>
      )}
      {group(t('downloads.active'), tasks.filter((x) => x.status === 'running' || x.status === 'queued'))}
      {group(t('downloads.failed'), tasks.filter((x) => x.status === 'failed'))}
      {group(t('downloads.paused'), paused, <>
        <p className="hint grow">{t('downloads.pausedHint')}</p>
        {paused.length > 1 && <button className="btn small" onClick={() => all(paused, window.obsidian.resumeTask)}>{t('downloads.resumeAll')}</button>}
      </>)}
      {group(t('downloads.finished'), done, done.length > 1 && <button className="btn small" onClick={() => all(done, window.obsidian.dismissTask)}>{t('downloads.clearAll')}</button>)}
    </div>
  )
}

const LONG_AGO = 180 * 86_400_000

export function StoragePage({ state, onOpen }: { state: AppState; onOpen: (g: Game) => void }): ReactNode {
  const installed = sortGames(state.games.filter((g) => g.installed && g.sizeBytes), 'size')
  const isStale = (g: Game): boolean => Date.now() - g.lastPlayed > LONG_AGO
  const total = (list: Game[]): number => list.reduce((sum, g) => sum + (g.sizeBytes ?? 0), 0)
  return (
    <div className="page">
      <h1>{t('storage.title')}</h1>
      {state.drives.map((d) => {
        const here = installed.filter((g) => g.installPath?.toUpperCase().startsWith(d.root))
        const used = d.totalBytes - d.freeBytes
        const other = Math.max(0, used - total(here))
        const nameOf = (g: Game): string => t('storage.game', { title: g.title, size: formatSize(g.sizeBytes) })
        const pct = (n: number): string => `${(n / d.totalBytes) * 100}%`
        return (
          <section key={d.root} className="drive">
            <header><h2>{d.root.replace('\\', '')}</h2><span>{t('storage.free', { free: formatSize(d.freeBytes), total: formatSize(d.totalBytes) })}</span></header>
            <div className="drive-bar">
              {here.map((g) => (
                <button key={g.id} className={isStale(g) ? 'stale' : ''} style={{ width: pct(g.sizeBytes!) }} title={nameOf(g)} aria-label={nameOf(g)} onClick={() => onOpen(g)} />
              ))}
              <i style={{ width: pct(other) }} title={t('storage.other')} />
            </div>
            <p className="legend">
              <span className="key" /> {t('storage.legendGames', { size: formatSize(total(here)) })}
              <span className="key stale" /> {t('storage.legendStale', { size: formatSize(total(here.filter(isStale))) })}
              <span className="key other" /> {t('storage.legendOther', { size: formatSize(other) })}
            </p>
          </section>
        )
      })}
      {installed.length === 0 ? <p className="empty">{t('storage.empty')}</p> : (
        <table>
          <thead><tr><th>{t('storage.columnGame')}</th><th>{t('storage.columnLastPlayed')}</th><th>{t('storage.columnPlaytime')}</th><th className="num">{t('storage.columnSize')}</th></tr></thead>
          <tbody>
            {installed.map((g) => (
              <tr key={g.id}>
                <td><button className="link" onClick={() => onOpen(g)}>{g.title}</button></td>
                <td className={isStale(g) ? 'warn' : ''}>{formatAgo(g.lastPlayed)}</td>
                <td>{formatPlaytime(g.playtimeMin)}</td>
                <td className="num">{formatSize(g.sizeBytes)}</td>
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

const THEMES: ThemeId[] = ['obsidian', 'daylight', 'blackout']

export function SettingsPage({ state }: { state: AppState }): ReactNode {
  const { settings } = state
  const attempt = useAttempt()
  // Kept here too, as the saved size comes back too late for quick key presses.
  const [coverSize, setCoverSize] = useState(settings.coverSize)
  const set = (patch: Partial<Settings>): void => void attempt(() => window.obsidian.updateSettings(patch))
  const windowsLanguage = LANGUAGES.find((l) => l.code === matchLanguage(state.systemLanguage))?.name
  return (
    <div className="page">
      <h1>{t('settings.title')}</h1>
      <section className="card">
        <h2>{t('settings.appearance')}</h2>
        <div className="chips" role="group" aria-label={t('settings.theme')}>
          {THEMES.map((theme) => (
            <button key={theme} className="chip" aria-pressed={settings.theme === theme} onClick={() => set({ theme })}>{t(`settings.theme.${theme}`)}</button>
          ))}
        </div>
        <label className="field">
          {t('settings.coverSize')}
          <input type="range" min={120} max={260} step={4} value={coverSize} onChange={(e) => { setCoverSize(Number(e.target.value)); set({ coverSize: Number(e.target.value) }) }} />
        </label>
        <label className="field">
          {t('settings.language')}
          <select value={settings.language} onChange={(e) => set({ language: e.target.value })}>
            <option value="system">{windowsLanguage ? t('settings.sameAsWindowsNamed', { language: windowsLanguage }) : t('settings.sameAsWindows')}</option>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}
          </select>
        </label>
      </section>
      <section className="card">
        <h2>{t('settings.playing')}</h2>
        <label className="check">
          <input type="checkbox" checked={settings.minimizeOnLaunch} onChange={(e) => set({ minimizeOnLaunch: e.target.checked })} />
          {t('settings.minimise')}
        </label>
      </section>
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
      </section>
      <section className="card">
        <h2>{t('settings.installFolder')}</h2>
        <p>{rich('settings.installFolderHint', { folder: <code>{settings.installDir}</code> })}</p>
        <button className="btn" onClick={() => void window.obsidian.pick('folder').then((f) => f && set({ installDir: f }))}>{t('settings.changeFolder')}</button>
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
      </section>
      <Updates version={state.version} update={state.update} />
    </div>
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

function Updates({ version, update }: { version: string; update: UpdateStatus }): ReactNode {
  const attempt = useAttempt()
  const checking = update.state === 'checking'
  return (
    <section className="card">
      <h2>{t('update.title')}</h2>
      <p>{t('update.version', { version })}</p>
      <p role="status" className={update.state === 'failed' ? 'bad' : ''}>{updateText(update)}</p>
      {update.state === 'downloading' && <progress max={100} value={update.percent} aria-label={t('update.progress')} />}
      {update.state === 'ready' && (
        <button className="btn primary" onClick={() => void attempt(() => window.obsidian.installUpdate())}>{t('update.restart')}</button>
      )}
      {(checking || update.state === 'idle' || update.state === 'current' || update.state === 'failed') && (
        <button className="btn" disabled={checking} onClick={() => void attempt(() => window.obsidian.checkForUpdate())}>
          {update.state === 'failed' ? t('common.tryAgain') : t('update.check')}
        </button>
      )}
    </section>
  )
}
