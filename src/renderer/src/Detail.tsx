import { ThemeArt } from './ThemeArt'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { PLAY_STATUSES, type AppState, type Game, type MetaPatch, type PlayStatus, type Task, type TaskKind } from '../../shared/types'
import { canSyncSaves } from '../../shared/launch-support'
import { share } from './achievement-list'
import { AchievementHighlights, AchievementList, useAchievements } from './Achievements'
import { ArtworkDialog } from './ArtworkDialog'
import { Collections } from './Collections'
import { StopButton, useStopGame } from './StopGame'
import './detail.css'
import { EditDetails } from './EditDetails'
import { Icon, type IconName } from './Icon'
import { GameOptions } from './GameOptions'
import { formatNumber, perLanguage, storeName, t, type Key } from './i18n'
import { InstallDialog } from './InstallDialog'
import { Ring, Row, SwitchRow, TabPart, Tabs } from './kit'
import { Menu } from './Menu'
import { Mods } from './Mods'
import { Notes, Rating } from './Notes'
import { TaskProgress } from './pages'
import { canBackUp, Saves } from './Saves'
import { SetupDialog } from './SetupDialog'
import { GameSessions } from './StatsPage'
import { focusWhenLost, PlayingStatus } from './PlayingStatus'
import { keepTab, lastTab, tabsFor, type GameTab } from './tabs'
import { Art, Confirm, FavoriteButton, playLabel, useAttempt, useNotice } from './ui'
import { LivePlaytime } from './Playtime'
import { formatAgo, formatSize, type Copies } from './view'

export type PrimaryAction = 'play' | 'setup' | 'install' | 'store-install' | 'none'

/** What the big button does. */
export function primaryAction(game: Game): PrimaryAction {
  if (game.installed) return game.setupPending ? 'setup' : 'play'
  if (game.helper) return 'install'
  return game.installUri ? 'store-install' : 'none'
}

/** Whether the big button has to wait. A queued or paused job leaves the files alone, so the game can be played. */
export function primaryLocked(action: PrimaryAction, open: boolean, task: Task | undefined): boolean {
  if (open || task?.status === 'running') return true
  return action !== 'play' && (task?.status === 'queued' || task?.status === 'paused')
}

/** GOG saves that changed on both sides wait for the user to pick one. */
export function savesConflict(task: Task | undefined): boolean {
  return task?.kind === 'sync' && task.status === 'failed' && !!task.error?.includes('are both new')
}

/** Where removal happens. When that is another app, the button has to say which. */
export function uninstallLabel(game: Game): string {
  if (game.store === 'manual') return t('game.removeFromObsidian')
  if (game.helper) return t('game.uninstall')
  // The other stores have no link for removal, so Obsidian opens the list of installed apps.
  return ['steam', 'epic', 'ubisoft'].includes(game.store) ? t('game.uninstallInStore') : t('game.uninstallInWindows')
}

/** Obsidian removes these itself, so it asks first. For the others, the store's app or Windows does. */
export const confirmsUninstall = (game: Game): boolean => !!game.helper || game.store === 'manual'

export function uninstall(game: Game): Promise<unknown> {
  if (game.store === 'manual') return window.obsidian.removeManual(game.id)
  if (game.helper) return window.obsidian.enqueue(game.id, 'uninstall')
  return window.obsidian.uninstallViaStore(game.id)
}

export function ConfirmUninstall({ game, onConfirm, onClose }: { game: Game; onConfirm: () => void; onClose: () => void }): ReactNode {
  const manual = game.store === 'manual'
  return (
    <Confirm
      title={t(manual ? 'game.removeTitle' : 'game.uninstallTitle', { title: game.title })}
      body={manual ? t('game.removeBody') : t('game.uninstallBody', { folder: game.installPath ?? '' })}
      action={manual ? t('game.remove') : t('game.uninstall')}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}

/** Release dates are whole days, so the PC's time zone must not shift them. */
const releaseDate = perLanguage((tag) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }))

/** Stores write 0 when they don't know. From the user it means the first day of 1970. */
export function formatReleased(time: number | undefined, byUser = false): string | null {
  if (time === undefined || !Number.isFinite(time) || (time === 0 && !byUser)) return null
  return releaseDate().format(time)
}

const TAB_ICONS = {
  overview: 'home', achievements: 'trophy', mods: 'mods', saves: 'folder', manage: 'settings'
} as const satisfies Record<GameTab, IconName>

const TAB_NAMES = {
  overview: 'game.overview', achievements: 'achievements.title', mods: 'mods.title', saves: 'saves.title', manage: 'game.manage'
} as const satisfies Record<GameTab, Key>

/** The year alone, for the line under the name. */
export function releaseYear(game: Pick<Game, 'releasedAt' | 'custom'>): string | null {
  const shown = formatReleased(game.releasedAt, game.custom.includes('releasedAt'))
  return shown && String(new Date(game.releasedAt!).getUTCFullYear())
}

interface Props {
  game: Game
  state: AppState
  task?: Task
  collections: string[]
  copies: Copies
  onOpen: (g: Game) => void
  onBack: () => void
  onSettings: () => void
}

export function Detail({ game, state, task, collections, copies, onOpen, onBack, onSettings }: Props): ReactNode {
  const attempt = useAttempt()
  const [confirming, setConfirming] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [settingUp, setSettingUp] = useState(false)
  const [adopting, setAdopting] = useState(false)
  const [editingOptions, setEditingOptions] = useState(false)
  const [editingDetails, setEditingDetails] = useState(false)
  const [choosingArt, setChoosingArt] = useState(false)
  const [more, setMore] = useState<{ x: number; y: number } | null>(null)
  const [brokenLogo, setBrokenLogo] = useState<string>()
  const [wanted, setWanted] = useState<GameTab>(() => lastTab(game.id))
  const [mods, setMods] = useState<number>()
  const achievements = useAchievements(game, state)
  const closeMore = useCallback(() => setMore(null), [])
  const logo = game.logo === brokenLogo ? undefined : game.logo
  const play = (skipSetup = false): void => void attempt(() => window.obsidian.launch(game.id, skipSetup))
  const notice = useNotice()
  const stopper = useStopGame(state.running)
  const running = state.running[game.id]
  const busy = task && task.status !== 'done' && task.status !== 'failed'
  // The queue refuses jobs on a game that is open.
  const locked = !!running || !!busy
  const primary = primaryAction(game)
  const released = formatReleased(game.releasedAt, game.custom.includes('releasedAt'))
  const patch = (p: MetaPatch): void => void attempt(() => window.obsidian.patchGame(game.id, p))
  const queue = (kind: TaskKind, target?: string): void => void attempt(() => window.obsidian.enqueue(game.id, kind, target))
  const move = (): void =>
    void attempt(async () => {
      const folder = await window.obsidian.pick('folder')
      if (folder) await window.obsidian.enqueue(game.id, 'move', folder)
    })
  const chooseProgram = (): void =>
    void attempt(async () => {
      const exe = await window.obsidian.pick('exe')
      if (exe) await window.obsidian.setManualExe(game.id, exe)
    })
  const chooseCounted = (): void =>
    void attempt(async () => {
      const gameExe = await window.obsidian.pick('exe')
      if (gameExe) await window.obsidian.patchGame(game.id, { options: { ...game.options, gameExe } })
    })
  const start = (): void => {
    if (primary === 'install') setInstalling(true)
    else if (primary === 'setup') setSettingUp(true)
    else if (primary === 'store-install') void attempt(() => window.obsidian.installViaStore(game.id))
    else play()
  }
  const openFolder = (): void => void attempt(() => window.obsidian.openFolder(game.id))
  const shortcut = (): void =>
    void attempt(() => window.obsidian.createShortcut(game.id)).then((ok) => ok && notice(t('shortcut.done', { title: game.title })))

  const others = copies.get(game.id) ?? []
  const remove = (): void =>
    void attempt(() => uninstall(game)).then((ok) => ok && game.store === 'manual' && onBack())
  const askRemove = (): void => (confirmsUninstall(game) ? setConfirming(true) : remove())

  const tabs = tabsFor(game, achievements?.total ?? 0)
  // Achievements come a moment later than the page, so what was wanted is kept until its tab is there.
  const tab = tabs.includes(wanted) ? wanted : 'overview'
  const show = (next: GameTab): void => {
    keepTab(game.id, next)
    setWanted(next)
  }
  const meta = [storeName(game.store), game.developer, releaseYear(game), game.genres?.slice(0, 3).join(', ')].filter(Boolean)
  const facts: [string, ReactNode][] = [
    [t('game.store'), storeName(game.store)],
    [t('game.developer'), game.developer],
    [t('game.released'), released],
    [t('game.genres'), game.genres?.join(', ')],
    [t('game.folder'), game.installed && game.installPath && <span className="save-path">{game.installPath}</span>]
  ]
  const item = (icon: ReactNode, label: string, act: () => void, off = false, danger = false): ReactNode => (
    <button role="menuitem" className={danger ? 'danger' : undefined} disabled={off} onClick={() => { closeMore(); act() }}>{icon}{label}</button>
  )
  /** A game that came without a banner shows its cover instead, blurred behind and as it is beside the name. */
  const coverOnly = !game.hero && !!game.cover

  return (
    <article className="detail">
      {/* Only drawn where the stylesheet asks for it: with the ambient glow, and not while a game is open. */}
      <div className="backdrop" aria-hidden="true"><Art className="backdrop-art" src={game.hero ?? game.cover} title="" fallback={<ThemeArt theme={state.settings.theme} />} /></div>
      <header className={game.hero || game.cover ? 'hero' : 'hero no-picture'}>
        <div className={coverOnly ? 'hero-picture of-cover' : 'hero-picture'}>
          <Art className="hero-art" src={game.hero ?? game.cover} title="" fallback={<ThemeArt theme={state.settings.theme} />} />
        </div>
        <button className="btn back" onClick={onBack}><Icon name="back" /> {t('shop.back')}</button>
        {!game.hero && <button className="btn small hero-artwork" onClick={() => setChoosingArt(true)}><Icon name="image" />{t('art.short')}</button>}
        <div className="hero-body">
          {coverOnly && <Art className="hero-cover" src={game.cover} title="" fallback={null} />}
          <div className="hero-text">
            <h1 className={logo ? 'has-logo' : ''}>
              {logo ? <img src={logo} alt={game.title} onError={() => setBrokenLogo(logo)} /> : game.title}
            </h1>
            <p className="hero-meta">{logo && <strong>{game.title}</strong>}{meta.map((part) => <span key={String(part)}>{part}</span>)}</p>
            <div className="actions">
              {running && <StopButton game={game} stopper={stopper} main takesFocus />}
              {primary !== 'none' && !running && (
                <button ref={focusWhenLost} className="btn primary play" disabled={primaryLocked(primary, false, task)} onClick={start}>
                  <Icon name={game.installed ? 'play' : 'downloads'} />
                  {primary === 'store-install' ? t('game.installInStore', { store: storeName(game.store) }) : playLabel(game, undefined)}
                </button>
              )}
              {game.installed && game.helper && game.updateAvailable && <button className="btn tall" disabled={locked} onClick={() => queue('update')}><Icon name="update" />{t('game.update')}</button>}
              <FavoriteButton on={game.favorite} onToggle={() => patch({ favorite: !game.favorite })} />
              <button
                className="btn icon tall" aria-haspopup="menu" aria-expanded={!!more} aria-label={t('game.more')} title={t('game.more')}
                onClick={(e) => { const box = e.currentTarget.getBoundingClientRect(); setMore({ x: box.left, y: box.bottom + 6 }) }}
              ><Icon name="more" /></button>
            </div>
          </div>
        </div>
      </header>

      {stopper.dialogs}
      {running && <PlayingStatus game={game} state={state} variant="page" stopInHero />}
      {running === 'running' && game.store === 'manual' && !game.options.gameExe && /launcher/i.test((game.exe ?? '').split(/[\\/]/).at(-1)!) && (
        <div className="row wrap tracking-hint">
          <p className="hint grow">{t('manage.launcherCounts')}</p>
          <button className="btn small" onClick={chooseCounted}>{t('manage.chooseCounted')}</button>
        </div>
      )}
      <dl className="stat-strip">
        {running !== 'running' && <div><dt><Icon name="clock" />{t('game.playtime')}</dt><dd><LivePlaytime game={game} /></dd></div>}
        <div><dt><Icon name="stats" />{t('game.lastPlayed')}</dt><dd>{formatAgo(game.lastPlayed)}</dd></div>
        {achievements && (
          <div className="with-ring">
            <dt>{t('achievements.title')}</dt>
            <dd>{t('achievements.progress', { unlocked: achievements.unlocked, total: achievements.total })}</dd>
            <dd><Ring percent={share(achievements.unlocked, achievements.total)} /></dd>
          </div>
        )}
        <div><dt><Icon name="storage" />{t('game.size')}</dt><dd>{game.installed ? formatSize(game.sizeBytes || undefined) : t('common.notInstalled')}</dd></div>
      </dl>

      {game.missing && (
        <div className="notice row wrap" role="status">
          <span className="grow">{t('manual.missing', { path: game.exe ?? '' })}</span>
          <button className="btn small" disabled={locked} onClick={chooseProgram}>{t('manual.locate')}</button>
        </div>
      )}
      {primary === 'none' && (
        <p className="hint">{t('game.cannotInstall', { store: storeName(game.store) })}</p>
      )}
      {task && task.status !== 'done' && <div className="card detail-task"><TaskProgress task={task} /></div>}
      {savesConflict(task) && (
        <div className="row wrap detail-task">
          <button className="btn" disabled={locked} onClick={() => queue('sync', 'local')}>{t('game.keepLocalSaves')}</button>
          <button className="btn" disabled={locked} onClick={() => queue('sync', 'cloud')}>{t('game.keepCloudSaves')}</button>
        </div>
      )}

      <Tabs
        of="game" label={t('game.parts')} current={tab} onChoose={show}
        tabs={tabs.map((id) => ({
          id, name: <><Icon name={TAB_ICONS[id]} />{t(TAB_NAMES[id])}</>,
          count: id === 'achievements' && achievements ? `${formatNumber(achievements.unlocked)}/${formatNumber(achievements.total)}`
            : id === 'mods' && mods ? formatNumber(mods) : undefined
        }))}
      />

      <TabPart of="game" id="overview" current={tab} className="overview">
        <div className="stack">
          <section className="card about">
            <h2>{t('game.about')}</h2>
            {game.description
              ? <p>{game.description}</p>
              : (
                <>
                  <dl className="fact-list">
                    {facts.map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
                  </dl>
                  <div className="row wrap">
                    <button className="btn small" onClick={() => setEditingDetails(true)}><Icon name="edit" />{t('details.edit')}</button>
                    {game.installed && game.installPath && <button className="btn small" onClick={openFolder}>{t('game.openFolder')}</button>}
                  </div>
                </>
              )}
            {others.length > 0 && (
              <div className="row wrap also" role="group" aria-label={t('copies.also')}>
                <span>{t('copies.also')}</span>
                {others.map((g) => (
                  <button key={g.id} className="btn small" title={g.title} onClick={() => onOpen(g)}>
                    {g.installed ? storeName(g.store) : t('library.storeNotInstalled', { store: storeName(g.store) })}
                  </button>
                ))}
              </div>
            )}
          </section>
          {achievements && <AchievementHighlights found={achievements} onAll={() => show('achievements')} />}
        </div>
        <div className="stack">
          <GameSessions game={game} state={state} />
          <Notes key={game.id} game={game} />
        </div>
        <div className="stack">
          <section className="card">
            <h2>{t('rating.label')}</h2>
            <Rating value={game.rating ?? 0} onChange={(rating) => patch({ rating })} />
            <label className="field">
              {t('status.label')}
              <select value={game.status ?? ''} onChange={(e) => patch({ status: e.target.value as PlayStatus | '' })}>
                <option value="">{t('status.none')}</option>
                {PLAY_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
              </select>
            </label>
          </section>
          <section className="card">
            <h2>{t('game.collections')}</h2>
            <Collections game={game} all={collections} onChange={(c) => patch({ collections: c })} />
          </section>
          {game.description && (
            <section className="card">
              <h2>{t('library.details')}</h2>
              <dl className="fact-list">
                {facts.map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
              </dl>
            </section>
          )}
        </div>
      </TabPart>

      {achievements && (
        <TabPart of="game" id="achievements" current={tab}><AchievementList key={game.id} found={achievements} /></TabPart>
      )}
      {game.installed && game.installPath && (
        <TabPart of="game" id="mods" current={tab} className="mods-part">
          <Mods key={`mods:${game.id}`} game={game} locked={locked || state.tidying.includes(game.id)} onCount={setMods} />
        </TabPart>
      )}
      {game.installed && (
        <TabPart of="game" id="saves" current={tab}>
          <Saves key={game.id} game={game} state={state} locked={locked || state.tidying.includes(game.id)} onSettings={onSettings} />
        </TabPart>
      )}
      <TabPart of="game" id="manage" current={tab} className="columns">
        <section className="card rows">
          <h2>{t('game.customise')}</h2>
          <SavedField label={t('game.name')} value={game.title} onSave={(title) => patch({ title })} />
          <Row name={t('art.short')} hint={t('art.hint')}><button className="btn" onClick={() => setChoosingArt(true)}>{t('art.title')}</button></Row>
          <Row name={t('library.details')} hint={t('details.hint')}><button className="btn" onClick={() => setEditingDetails(true)}>{t('details.edit')}</button></Row>
          <Row name={t('options.short')} hint={t('options.hint')}><button className="btn" onClick={() => setEditingOptions(true)}>{t('game.launchOptions')}</button></Row>
          <SwitchRow name={t('manage.hide')} hint={t('manage.hideHint')} on={game.hidden} onChange={(hidden) => patch({ hidden })} />
        </section>
        {game.installed && <section className="card rows">
          <h2>{t('manage.files')}</h2>
          {game.installPath && <Row name={t('game.folder')} hint={<span className="save-path">{game.installPath}</span>}><button className="btn" onClick={openFolder}>{t('game.openFolder')}</button></Row>}
          {game.adoptBy && game.installPath && (
            <Row name={t('manage.adopt')} hint={t('manage.adoptHint')}><button className="btn" disabled={locked} onClick={() => setAdopting(true)}>{t('game.adopt')}</button></Row>
          )}
          {game.helper && (
            <>
              <Row name={t('manage.repair')} hint={t('manage.repairHint')}><button className="btn" disabled={locked} onClick={() => queue('repair')}>{t('game.repair')}</button></Row>
              {!!game.setupSteps?.length && !game.setupPending && (
                <Row name={t('manage.setup')} hint={t('manage.setupHint')}><button className="btn" disabled={locked} onClick={() => setSettingUp(true)}>{t('game.setUpAgain')}</button></Row>
              )}
              {/* Amazon doesn't sell DLC apart from its game. */}
              {game.helper !== 'nile' && <Row name={t('manage.dlc')} hint={t('manage.dlcHint')}><button className="btn" disabled={locked} onClick={() => setInstalling(true)}>{t('game.addDlc')}</button></Row>}
              <Row name={t('manage.move')} hint={t('manage.moveHint')}><button className="btn" disabled={locked} onClick={move}>{t('game.move')}</button></Row>
              {canSyncSaves(game) && <Row name={t('manage.sync')} hint={t('manage.syncHint')}><button className="btn" disabled={locked} onClick={() => queue('sync')}>{t('game.sync')}</button></Row>}
            </>
          )}
          {game.store === 'manual' && <Row name={t('manage.program')} hint={game.exe && <span className="save-path">{game.exe}</span>}><button className="btn" disabled={locked} onClick={chooseProgram}>{t('manual.change')}</button></Row>}
          {game.store === 'manual' && (
            <Row name={t('manage.counted')} hint={game.options.gameExe ? <span className="save-path">{game.options.gameExe}</span> : t('manage.countedHint')}>
              <button className="btn" onClick={chooseCounted}>{t('manage.chooseCounted')}</button>
              {game.options.gameExe && <button className="btn" onClick={() => patch({ options: { ...game.options, gameExe: undefined } })}>{t('options.clear')}</button>}
            </Row>
          )}
          <Row name={t(game.store === 'manual' ? 'game.remove' : 'game.uninstall')} hint={t(game.store === 'manual' ? 'manage.removeHint' : game.helper ? 'manage.uninstallHint' : 'manage.uninstallElsewhere')}>
            <button className="btn danger" disabled={locked} onClick={askRemove}>{uninstallLabel(game)}</button>
          </Row>
        </section>}
      </TabPart>

      {more && (
        <Menu x={more.x} y={more.y} label={t('menu.for', { title: game.title })} onClose={closeMore}>
          {game.installPath && item(<Icon name="folder" />, t('game.openFolder'), openFolder)}
          {game.store !== 'amazon' && game.store !== 'manual' && item(<Icon name="external" />, t('game.storePage'), () => void attempt(() => window.obsidian.openStorePage(game.id)))}
          {game.installed && item(<Icon name="shortcut" />, t('shortcut.create'), shortcut)}
          {item(game.hidden ? <Icon name="visible" /> : <Icon name="hidden" />, game.hidden ? t('game.unhide') : t('game.hide'), () => patch({ hidden: !game.hidden }))}
          <div className="context-sep" />
          {item(<Icon name="setting" />, t('game.launchOptions'), () => setEditingOptions(true))}
          {item(<Icon name="image" />, t('art.title'), () => setChoosingArt(true))}
          {item(<Icon name="edit" />, t('details.edit'), () => setEditingDetails(true))}
          {game.installed && (
            <>
              <div className="context-sep" />
              {game.helper && item(<Icon name="checkup" />, t('game.repair'), () => queue('repair'), locked)}
              {item(<Icon name="trash" />, uninstallLabel(game), askRemove, locked, true)}
            </>
          )}
        </Menu>
      )}
      {installing && <InstallDialog game={game} state={state} copies={others} onClose={() => setInstalling(false)} />}
      {editingOptions && <GameOptions game={game} canBackUp={canBackUp(game, state)} onClose={() => setEditingOptions(false)} />}
      {choosingArt && <ArtworkDialog game={game} onClose={() => setChoosingArt(false)} />}
      {editingDetails && <EditDetails game={game} games={state.games} onClose={() => setEditingDetails(false)} />}
      {settingUp && (
        <SetupDialog game={game} onRun={() => queue('setup')} onPlay={() => play(true)} onClose={() => setSettingUp(false)} />
      )}
      {adopting && (
        <Confirm
          title={t('game.adoptTitle', { title: game.title })}
          body={t('game.adoptBody', { folder: game.installPath ?? '', store: storeName(game.store) })}
          action={t('game.adopt')}
          safe
          onConfirm={() => queue('import', game.installPath)}
          onClose={() => setAdopting(false)}
        />
      )}
      {confirming && <ConfirmUninstall game={game} onConfirm={remove} onClose={() => setConfirming(false)} />}
    </article>
  )
}

function SavedField(props: { label: string; value: string; placeholder?: string; onSave: (v: string) => void }): ReactNode {
  const [draft, setDraft] = useState(props.value)
  const [saved, setSaved] = useState(props.value)
  // Clearing the box brings the store's name back, which then has to show here.
  if (saved !== props.value) {
    setSaved(props.value)
    if (draft === saved) setDraft(props.value)
  }
  const save = (): void => {
    if (draft.trim() !== props.value) props.onSave(draft.trim())
    if (!draft.trim()) setDraft(props.value)
  }
  // A page left by key takes the box away without it losing the focus first. Null when there is nothing to save.
  const leaving = useRef<(() => void) | null>(null)
  useEffect(() => {
    leaving.current = draft.trim() === props.value ? null : () => props.onSave(draft.trim())
  })
  useEffect(() => () => leaving.current?.(), [])
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Enter') save()
    if (e.key === 'Escape') leaving.current = null // Which also leaves the page, and means the text isn't wanted.
  }
  return (
    <label className="field">
      {props.label}
      <input value={draft} placeholder={props.placeholder} spellCheck={false} onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={onKey} />
    </label>
  )
}
