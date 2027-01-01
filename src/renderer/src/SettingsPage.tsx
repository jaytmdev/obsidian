import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { UI_SCALES, type AppState, type LibrarySummary, type Settings, type UpdateStatus } from '../../shared/types'
import { CoverSize } from './CoverSize'
import { DiscordSettings } from './DiscordSettings'
import { GlobalKeys } from './GlobalKeys'
import { formatDateTime, formatPercent, rich, t } from './i18n'
import { ImportLibrary } from './ImportLibrary'
import { AccentChoice, LanguageRow, ThemeChoice } from './Look'
import { OverlaySettings } from './OverlaySettings'
import { controlId, SavedContext, SettingRow, Switch } from './SettingRow'
import './settings.css'
import { groupAt, GROUP_IDS, GROUPS, settingOf, type GroupId, type SettingId } from './settings-list'
import { SettingsSearch } from './SettingsSearch'
import { CONSOLE_KEY } from './shortcuts'
import { PageHeader } from './kit'
import { Confirm, useAttempt, useNotice } from './ui'

/** How long a setting that was looked for stands out, and how long a change says that it was saved. */
const FOUND_MS = 2000
const SAVED_MS = 2000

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
  /** The setting that quick launch was asked for, until it has been shown. */
  goal: SettingId | null
  onGoal: () => void
}

/** Scrolls to a setting, gives it the focus and makes it stand out for a moment. */
function showSetting(id: SettingId): void {
  const el = document.querySelector<HTMLElement>(`[data-setting="${id}"]`)
  if (!el) return
  const controls = 'button:not(:disabled), input:not(:disabled), select:not(:disabled)'
  const control = el.matches('button') ? el : el.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el.querySelector<HTMLElement>(controls)
  control?.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'center' })
  document.querySelector('[data-found]')?.removeAttribute('data-found')
  el.dataset.found = ''
  setTimeout(() => el.removeAttribute('data-found'), FOUND_MS)
}

/** The groups beside the page, with the one being read marked. */
function GroupBar(): ReactNode {
  const [current, setCurrent] = useState<GroupId>('appearance')
  const bar = useRef<HTMLElement>(null)
  /** Where the page went for the group that was chosen. The last ones are too short to get to the top. */
  const chosenAt = useRef<number | null>(null)
  const section = (id: GroupId): HTMLElement | null => document.getElementById(`settings-${id}`)
  useEffect(() => {
    const page = bar.current?.closest('main')
    if (!page) return
    const look = (): void => {
      if (page.scrollTop === chosenAt.current) return
      chosenAt.current = null
      const top = page.getBoundingClientRect().top
      const atEnd = page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 2
      const tops = GROUP_IDS.map((id) => (section(id)?.getBoundingClientRect().top ?? Infinity) - top)
      setCurrent(GROUP_IDS[groupAt(tops, page.clientHeight / 3, atEnd)]!)
    }
    page.addEventListener('scroll', look, { passive: true })
    return () => page.removeEventListener('scroll', look)
  }, [])
  const go = (id: GroupId): void => {
    section(id)?.scrollIntoView({ block: 'start' })
    chosenAt.current = bar.current?.closest('main')?.scrollTop ?? null
    setCurrent(id)
  }
  return (
    <nav ref={bar} className="settings-groups" aria-label={t('settings.categories')}>
      {GROUP_IDS.map((id) => (
        <button key={id} className="nav" aria-current={current === id ? 'true' : undefined} onClick={() => go(id)}><span>{t(GROUPS[id])}</span></button>
      ))}
    </nav>
  )
}

function Group({ id, children }: { id: GroupId; children: ReactNode }): ReactNode {
  return (
    <section id={`settings-${id}`} className="settings-group" aria-labelledby={`settings-${id}-name`}>
      <h2 id={`settings-${id}-name`}>{t(GROUPS[id])}</h2>
      {children}
    </section>
  )
}

export function SettingsPage({ state, big, onBig, onKeys, onWelcome, fromConsole, onConsole, onUpdateCheck, onNotes, goal, onGoal }: SettingsProps): ReactNode {
  const { settings } = state
  const attempt = useAttempt()
  /** A new one each time, so that it has its full time even when the same setting changes again. */
  const [saved, setSaved] = useState<{ id: SettingId } | null>(null)
  const set = useCallback((patch: Partial<Settings>): void => {
    const id = settingOf(patch)
    void attempt(() => window.obsidian.updateSettings(patch)).then((ok) => setSaved(ok && id ? { id } : null))
  }, [attempt])
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(null), SAVED_MS)
    return () => clearTimeout(timer)
  }, [saved])
  useEffect(() => {
    if (!goal) return
    showSetting(goal)
    onGoal()
  }, [goal, onGoal])
  const pick = (key: 'installDir' | 'saveBackupDir'): void => void window.obsidian.pick('folder').then((folder) => folder && set({ [key]: folder }))
  return (
    <SavedContext value={saved?.id ?? null}>
      <div className="page settings">
        <PageHeader title={t('settings.title')} about={t('settings.lede')} />
        <div className="settings-side">
          <SettingsSearch state={state} onChoose={showSetting} />
          <GroupBar />
        </div>
        <p role="status" className="settings-said">{saved && t('notes.saved')}</p>
        <div className="settings-list" data-rows>
          <Group id="appearance">
            <section className="card">
              <SettingRow id="theme" wide><ThemeChoice theme={settings.theme} set={set} /></SettingRow>
              <AccentChoice settings={settings} set={set} />
            </section>
            <section className="card">
              <SettingRow id="textSize" labels>
                <select id={controlId('textSize')} value={settings.uiScale} onChange={(e) => set({ uiScale: Number(e.target.value) })}>
                  {UI_SCALES.map((scale) => (
                    <option key={scale} value={scale}>{scale === 1 ? t('settings.textSizeValue', { percent: formatPercent(100) }) : formatPercent(scale * 100)}</option>
                  ))}
                </select>
              </SettingRow>
              <LanguageRow state={state} set={set} />
              <Switch id="startFullScreen" on={settings.startFullScreen} onChange={(startFullScreen) => set({ startFullScreen })} />
              <div className="setting-buttons">
                <button className="btn" data-setting="fullScreen" onClick={onBig}>{big ? t('big.exit') : t('big.enter')}</button>
              </div>
            </section>
            <section className="card">
              <h3>{t('settings.windows')}</h3>
              <Switch id="startWithWindows" on={settings.startWithWindows} onChange={(startWithWindows) => set({ startWithWindows })} />
              <Switch id="tray" on={settings.closeToTray} onChange={(closeToTray) => set({ closeToTray })} />
              <Switch id="notifications" on={settings.notifications} onChange={(notifications) => set({ notifications })} />
            </section>
          </Group>
          <Group id="library">
            <section className="card">
              <CoverSize size={settings.coverSize} onChange={(coverSize) => set({ coverSize })} />
              <Switch id="oneCopy" on={settings.showOneCopy} hint={t('settings.oneCopyHint')} onChange={(showOneCopy) => set({ showOneCopy })} />
            </section>
          </Group>
          <Group id="playing">
            <section className="card">
              <Switch id="minimise" on={settings.minimizeOnLaunch} onChange={(minimizeOnLaunch) => set({ minimizeOnLaunch })} />
              <Switch id="achievementPopups" on={settings.achievementPopups !== false} hint={t('settings.achievementPopupsHint')} onChange={(achievementPopups) => set({ achievementPopups })} />
            </section>
            <OverlaySettings state={state} set={set} />
            <DiscordSettings settings={settings} set={set} />
          </Group>
          <Group id="downloads">
            <section className="card">
              <SettingRow id="installFolder" hint={rich('settings.installFolderHint', { folder: <code>{settings.installDir}</code> })}>
                <button className="btn" onClick={() => pick('installDir')}>{t('settings.changeFolder')}</button>
              </SettingRow>
              <Switch id="autoUpdate" on={settings.autoUpdate} hint={t('settings.autoUpdateHint')} onChange={(autoUpdate) => set({ autoUpdate })} />
              <Switch id="pauseWhilePlaying" on={settings.pauseWhilePlaying} onChange={(pauseWhilePlaying) => set({ pauseWhilePlaying })} />
              <Switch id="keepAwake" on={settings.keepAwake} onChange={(keepAwake) => set({ keepAwake })} />
            </section>
          </Group>
          <Group id="data">
            <section className="card">
              <SettingRow id="saveBackup" hint={settings.saveBackupDir
                ? rich('settings.saveBackupHint', { folder: <code>{settings.saveBackupDir}</code> })
                : t('settings.noBackupFolder')}>
                <button className="btn" onClick={() => pick('saveBackupDir')}>{t('settings.changeBackupFolder')}</button>
                {settings.saveBackupDir && <button className="btn" onClick={() => set({ saveBackupDir: '' })}>{t('settings.disableBackup')}</button>}
              </SettingRow>
            </section>
            <YourData fromConsole={fromConsole} onConsole={onConsole} />
          </Group>
          <Group id="controls">
            <section className="card">
              <p>{rich('settings.controlsHint', { keys: <kbd>{t('common.quickLaunchKeys')}</kbd> })}</p>
              <button className="btn" data-setting="keys" onClick={onKeys}>{t('keys.title')}</button>
              <GlobalKeys id="globalKey" hint={t('settings.globalKeyHint')} keys={settings.globalShortcut} onChange={(globalShortcut) => set({ globalShortcut })} />
            </section>
          </Group>
          <Group id="about">
            <Updates version={state.version} update={state.update} hasNotes={!!state.versionNotes} onCheck={onUpdateCheck} onNotes={onNotes} onWelcome={onWelcome} />
          </Group>
        </div>
      </div>
    </SavedContext>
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
      <h3>{t('settings.diagnostics')}</h3>
      <p>{t('settings.diagnosticsHint')}</p>
      <div className="row wrap">
        <button className="btn" data-setting="console" autoFocus={fromConsole} onClick={onConsole}>{t('console.open')} <kbd>{CONSOLE_KEY}</kbd></button>
        <button className="btn" data-setting="openLogs" onClick={() => void attempt(() => window.obsidian.openLogs())}>{t('settings.openLogs')}</button>
        <button className="btn" data-setting="openDataFolder" onClick={() => void attempt(() => window.obsidian.openDataFolder())}>{t('settings.openDataFolder')}</button>
        <button className="btn" data-setting="copyDiagnostics" onClick={() => void attempt(async () => { await window.obsidian.copyDiagnostics(); notice(t('settings.copied')) })}>{t('settings.copyDiagnostics')}</button>
      </div>
      <p>{t('transfer.notIncluded')}</p>
      <div className="row wrap">
        <button className="btn" data-setting="exportLibrary" aria-disabled={busy} onClick={() => { if (!busy) void exportLibrary() }}>{t('transfer.export')}</button>
        <button className="btn" data-setting="importLibrary" aria-disabled={busy} onClick={() => { if (!busy) void transfer(async () => setSummary(await window.obsidian.readLibraryFile())) }}>{t('transfer.import')}</button>
      </div>
      {summary && <ImportLibrary summary={summary} onClose={() => setSummary(null)} />}
      <div className="setting-part" data-setting="copies">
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
      </div>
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
  onWelcome: () => void
}

function Updates({ version, update, hasNotes, onCheck, onNotes, onWelcome }: UpdatesProps): ReactNode {
  const attempt = useAttempt()
  const checking = update.state === 'checking'
  const check = (): void => {
    onCheck()
    void attempt(() => window.obsidian.checkForUpdate())
  }
  return (
    <section className="card">
      <SettingRow id="updates" hint={t('update.version', { version })}>
        {update.state === 'ready' && (
          <>
            <button className="btn primary" onClick={() => void attempt(() => window.obsidian.installUpdate())}>{t('update.restart')}</button>
            {update.notes && <button className="btn" onClick={() => onNotes('update')}>{t('banner.notes')}</button>}
          </>
        )}
        {(checking || update.state === 'idle' || update.state === 'current' || update.state === 'failed') && (
          <button className="btn" disabled={checking} onClick={check}>
            {update.state === 'failed' ? t('common.tryAgain') : t('update.check')}
          </button>
        )}
      </SettingRow>
      <p role="status" className={update.state === 'failed' ? 'bad' : ''}>{updateText(update)}</p>
      {update.state === 'downloading' && <progress max={100} value={update.percent} aria-label={t('update.progress')} />}
      <div className="setting-buttons">
        {hasNotes && <button className="btn" data-setting="notes" onClick={() => onNotes('version')}>{t('banner.thisVersion')}</button>}
        <button className="btn" data-setting="welcome" onClick={onWelcome}>{t('welcome.again')}</button>
      </div>
    </section>
  )
}
