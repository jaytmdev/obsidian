import { ThemeArt } from './ThemeArt'
import { Download, EyeOff, ExternalLink, Play } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { PLAY_STATUSES, type AppState, type Game, type MetaPatch, type PlayStatus, type Task, type TaskKind } from '../../shared/types'
import { canSyncSaves } from '../../shared/launch-support'
import { Achievements } from './Achievements'
import { ArtworkDialog } from './ArtworkDialog'
import { Collections } from './Collections'
import './detail.css'
import { EditDetails } from './EditDetails'
import { Icon } from './Icon'
import { GameOptions } from './GameOptions'
import { perLanguage, storeName, t } from './i18n'
import { InstallDialog } from './InstallDialog'
import { Mods } from './Mods'
import { Notes, Rating } from './Notes'
import { TaskProgress } from './pages'
import { canBackUp, Saves } from './Saves'
import { SetupDialog } from './SetupDialog'
import { GameSessions } from './StatsPage'
import { StopButton, useStopGame } from './StopGame'
import { Art, Confirm, playLabel, useAttempt, useNotice } from './ui'
import { LivePlaytime, PlayClock } from './Playtime'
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
  const [brokenLogo, setBrokenLogo] = useState<string>()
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
  const start = (): void => {
    if (primary === 'install') setInstalling(true)
    else if (primary === 'setup') setSettingUp(true)
    else if (primary === 'store-install') void attempt(() => window.obsidian.installViaStore(game.id))
    else play()
  }

  const others = copies.get(game.id) ?? []
  const remove = (): void =>
    void attempt(() => uninstall(game)).then((ok) => ok && game.store === 'manual' && onBack())

  return (
    <article className="detail">
      {/* Only drawn where the stylesheet asks for it: with the ambient glow, and not while a game is open. */}
      <div className="backdrop" aria-hidden="true"><Art className="backdrop-art" src={game.hero} title="" fallback={<ThemeArt theme={state.settings.theme} />} /></div>
      <div className="hero">
        <Art className="hero-art" src={game.hero} title="" fallback={<ThemeArt theme={state.settings.theme} />} />
        <button className="btn back" onClick={onBack}><Icon name="back" /> {t('shop.back')}</button>
        <div className="hero-name">
          <h1 className={logo ? 'has-logo' : ''}>
            {logo ? <img src={logo} alt={game.title} onError={() => setBrokenLogo(logo)} /> : game.title}
          </h1>
        </div>
      </div>

      <div className="actions">
        {primary !== 'none' && (
          <button className="btn primary big" autoFocus disabled={primaryLocked(primary, !!running, task)} onClick={start}>
            {game.installed ? <Play fill="currentColor" /> : <Download />}{' '}
            {primary === 'store-install' && !running ? t('game.installInStore', { store: storeName(game.store) }) : playLabel(game, running)}
          </button>
        )}
        {running && <StopButton game={game} stopper={stopper} />}
        <button className="btn" aria-pressed={game.favorite} onClick={() => patch({ favorite: !game.favorite })}>
          <Icon name="favorite" /> {t('game.favorite')}
        </button>
        <button className="btn" aria-pressed={game.hidden} onClick={() => patch({ hidden: !game.hidden })}>
          <EyeOff /> {game.hidden ? t('game.unhide') : t('game.hide')}
        </button>
        <select aria-label={t('status.label')} value={game.status ?? ''} onChange={(e) => patch({ status: e.target.value as PlayStatus | '' })}>
          <option value="">{t('status.none')}</option>
          {PLAY_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
        </select>
        {game.installPath && <button className="btn" onClick={() => void attempt(() => window.obsidian.openFolder(game.id))}><Icon name="folder" /> {t('game.openFolder')}</button>}
        {game.store !== 'amazon' && game.store !== 'manual' && (
          <button className="btn" onClick={() => void attempt(() => window.obsidian.openStorePage(game.id))}><ExternalLink /> {t('game.storePage')}</button>
        )}
        {game.installed && (
          <button className="btn" onClick={() => void attempt(() => window.obsidian.createShortcut(game.id)).then((ok) => ok && notice(t('shortcut.done', { title: game.title })))}>{t('shortcut.create')}</button>
        )}
      </div>
      {game.missing && (
        <div className="notice row wrap" role="status">
          <span className="grow">{t('manual.missing', { path: game.exe ?? '' })}</span>
          <button className="btn small" disabled={locked} onClick={chooseProgram}>{t('manual.locate')}</button>
        </div>
      )}
      {primary === 'none' && (
        <p className="hint">{t('game.cannotInstall', { store: storeName(game.store) })}</p>
      )}
      {task && task.status !== 'done' && <TaskProgress task={task} />}
      {savesConflict(task) && (
        <div className="row wrap">
          <button className="btn" disabled={locked} onClick={() => queue('sync', 'local')}>{t('game.keepLocalSaves')}</button>
          <button className="btn" disabled={locked} onClick={() => queue('sync', 'cloud')}>{t('game.keepCloudSaves')}</button>
        </div>
      )}

      <dl className="facts">
        <div><dt>{t('game.playtime')}</dt><dd><LivePlaytime game={game} /></dd></div>
        {running === 'running' && <div><dt>{t('game.thisSession')}</dt><dd><PlayClock id={game.id} /></dd></div>}
        <div><dt>{t('game.lastPlayed')}</dt><dd>{formatAgo(game.lastPlayed)}</dd></div>
        <div><dt>{t('game.size')}</dt><dd>{game.installed ? formatSize(game.sizeBytes || undefined) : t('common.notInstalled')}</dd></div>
        <div><dt>{t('game.store')}</dt><dd>{storeName(game.store)}</dd></div>
        {game.developer && <div><dt>{t('game.developer')}</dt><dd>{game.developer}</dd></div>}
        {released && <div><dt>{t('game.released')}</dt><dd>{released}</dd></div>}
        {!!game.genres?.length && <div><dt>{t('game.genres')}</dt><dd>{game.genres.join(', ')}</dd></div>}
      </dl>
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
      {game.description && <p className="about">{game.description}</p>}

      <div className="panels">
        <section>
          <h2>{t('rating.label')}</h2>
          <Rating value={game.rating ?? 0} onChange={(rating) => patch({ rating })} />
        </section>
        <Notes key={game.id} game={game} />
        <GameSessions game={game} state={state} />
        <Achievements key={game.id} game={game} state={state} />
        <section>
          <h2>{t('game.collections')}</h2>
          <Collections game={game} all={collections} onChange={(c) => patch({ collections: c })} />
        </section>
        <section>
          <h2>{t('game.customise')}</h2>
          <SavedField label={t('game.name')} value={game.title} onSave={(title) => patch({ title })} />
          <div className="row wrap">
            <button className="btn" onClick={() => setEditingOptions(true)}>{t('game.launchOptions')}</button>
            <button className="btn" onClick={() => setChoosingArt(true)}>{t('art.title')}</button>
            <button className="btn" onClick={() => setEditingDetails(true)}>{t('details.edit')}</button>
          </div>
        </section>
        {game.installed && (
          <Saves key={game.id} game={game} state={state} locked={locked || state.tidying.includes(game.id)} onSettings={onSettings} />
        )}
        {game.installed && game.installPath && (
          <Mods key={`mods:${game.id}`} game={game} locked={locked || state.tidying.includes(game.id)} />
        )}
        {game.installed && <section>
          <h2>{t('game.manage')}</h2>
          <div className="row wrap">
            {game.adoptBy && game.installPath && (
              <button className="btn" disabled={locked} onClick={() => setAdopting(true)}>{t('game.adopt')}</button>
            )}
            {game.helper && (
              <>
                {game.updateAvailable && <button className="btn" disabled={locked} onClick={() => queue('update')}>{t('game.update')}</button>}
                <button className="btn" disabled={locked} onClick={() => queue('repair')}>{t('game.repair')}</button>
                {!!game.setupSteps?.length && !game.setupPending && (
                  <button className="btn" disabled={locked} onClick={() => setSettingUp(true)}>{t('game.setUpAgain')}</button>
                )}
                {/* Amazon doesn't sell DLC apart from its game. */}
                {game.helper !== 'nile' && <button className="btn" disabled={locked} onClick={() => setInstalling(true)}>{t('game.addDlc')}</button>}
                <button className="btn" disabled={locked} onClick={move}>{t('game.move')}</button>
                {canSyncSaves(game) && <button className="btn" disabled={locked} onClick={() => queue('sync')}>{t('game.sync')}</button>}
              </>
            )}
            {game.store === 'manual' && <button className="btn" disabled={locked} onClick={chooseProgram}>{t('manual.change')}</button>}
            <button className="btn danger" disabled={locked} onClick={() => (confirmsUninstall(game) ? setConfirming(true) : remove())}>
              {uninstallLabel(game)}
            </button>
          </div>
        </section>}
      </div>

      {stopper.dialogs}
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
