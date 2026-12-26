import { Download, EyeOff, ExternalLink, Play } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { AppState, Game, MetaPatch, Task, TaskKind } from '../../shared/types'
import { canSyncSaves } from '../../shared/launch-support'
import './detail.css'
import { Icon } from './Icon'
import { GameOptions } from './GameOptions'
import { perLanguage, storeName, t } from './i18n'
import { InstallDialog } from './InstallDialog'
import { TaskProgress } from './pages'
import { SetupDialog } from './SetupDialog'
import { Art, Confirm, playLabel, useAttempt } from './ui'
import { formatAgo, formatPlaytime, formatSize } from './view'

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

/** Release dates are whole days, so the PC's time zone must not shift them. */
const releaseDate = perLanguage((tag) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }))

export function formatReleased(time: number | undefined): string | null {
  if (!time || !Number.isFinite(time)) return null
  return releaseDate().format(time)
}

interface Props {
  game: Game
  state: AppState
  task?: Task
  collections: string[]
  onBack: () => void
}

export function Detail({ game, state, task, collections, onBack }: Props): ReactNode {
  const attempt = useAttempt()
  const [confirming, setConfirming] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [settingUp, setSettingUp] = useState(false)
  const [adopting, setAdopting] = useState(false)
  const [editingOptions, setEditingOptions] = useState(false)
  const [brokenLogo, setBrokenLogo] = useState<string>()
  const logo = game.logo === brokenLogo ? undefined : game.logo
  const play = (skipSetup = false): void => void attempt(() => window.obsidian.launch(game.id, skipSetup))
  const running = state.running[game.id]
  const busy = task && task.status !== 'done' && task.status !== 'failed'
  // The queue refuses jobs on a game that is open.
  const locked = !!running || !!busy
  const primary = primaryAction(game)
  const released = formatReleased(game.releasedAt)
  const patch = (p: MetaPatch): void => void attempt(() => window.obsidian.patchGame(game.id, p))
  const queue = (kind: TaskKind, target?: string): void => void attempt(() => window.obsidian.enqueue(game.id, kind, target))
  const move = (): void =>
    void attempt(async () => {
      const folder = await window.obsidian.pick('folder')
      if (folder) await window.obsidian.enqueue(game.id, 'move', folder)
    })
  const chooseCover = (): void =>
    void attempt(async () => {
      const cover = await window.obsidian.pick('image')
      if (cover) await window.obsidian.patchGame(game.id, { cover })
    })
  const start = (): void => {
    if (primary === 'install') setInstalling(true)
    else if (primary === 'setup') setSettingUp(true)
    else if (primary === 'store-install') void attempt(() => window.obsidian.installViaStore(game.id))
    else play()
  }

  const remove = (): void => {
    if (game.store === 'manual') {
      void attempt(() => window.obsidian.removeManual(game.id)).then((ok) => ok && onBack())
    } else if (game.helper) queue('uninstall')
    else void attempt(() => window.obsidian.uninstallViaStore(game.id))
  }

  return (
    <article className="detail">
      <div className="hero">
        <Art className="hero-art" src={game.hero} title="" />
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
        <button className="btn" aria-pressed={game.favorite} onClick={() => patch({ favorite: !game.favorite })}>
          <Icon name="favorite" /> {t('game.favorite')}
        </button>
        <button className="btn" aria-pressed={game.hidden} onClick={() => patch({ hidden: !game.hidden })}>
          <EyeOff /> {game.hidden ? t('game.unhide') : t('game.hide')}
        </button>
        {game.installPath && <button className="btn" onClick={() => void attempt(() => window.obsidian.openFolder(game.id))}><Icon name="folder" /> {t('game.openFolder')}</button>}
        {game.store !== 'amazon' && game.store !== 'manual' && (
          <button className="btn" onClick={() => void attempt(() => window.obsidian.openStorePage(game.id))}><ExternalLink /> {t('game.storePage')}</button>
        )}
      </div>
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
        <div><dt>{t('game.playtime')}</dt><dd>{formatPlaytime(game.playtimeMin)}</dd></div>
        <div><dt>{t('game.lastPlayed')}</dt><dd>{formatAgo(game.lastPlayed)}</dd></div>
        <div><dt>{t('game.size')}</dt><dd>{game.installed ? formatSize(game.sizeBytes || undefined) : t('common.notInstalled')}</dd></div>
        <div><dt>{t('game.store')}</dt><dd>{storeName(game.store)}</dd></div>
        {game.developer && <div><dt>{t('game.developer')}</dt><dd>{game.developer}</dd></div>}
        {released && <div><dt>{t('game.released')}</dt><dd>{released}</dd></div>}
        {!!game.genres?.length && <div><dt>{t('game.genres')}</dt><dd>{game.genres.join(', ')}</dd></div>}
      </dl>
      {game.description && <p className="about">{game.description}</p>}

      <div className="panels">
        <section>
          <h2>{t('game.collections')}</h2>
          <Collections game={game} all={collections} onChange={(c) => patch({ collections: c })} />
        </section>
        <section>
          <h2>{t('game.customise')}</h2>
          <SavedField label={t('game.name')} value={game.title} onSave={(title) => patch({ title })} />
          <div className="row wrap">
            <button className="btn" onClick={() => setEditingOptions(true)}>{t('game.launchOptions')}</button>
            <button className="btn" onClick={chooseCover}>{t('game.chooseCover')}</button>
          </div>
        </section>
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
            <button className="btn" disabled={locked} onClick={() => void attempt(() => window.obsidian.backupSaves(game.id))}>{t('game.backupSaves')}</button>
            <button className="btn" disabled={locked} onClick={() => void attempt(() => window.obsidian.restoreSaves(game.id))}>{t('game.restoreSaves')}</button>
            <button className="btn danger" disabled={locked} onClick={() => (game.helper || game.store === 'manual' ? setConfirming(true) : remove())}>
              {uninstallLabel(game)}
            </button>
          </div>
        </section>}
      </div>

      {installing && <InstallDialog game={game} state={state} onClose={() => setInstalling(false)} />}
      {editingOptions && <GameOptions game={game} onClose={() => setEditingOptions(false)} />}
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
      {confirming && (
        <Confirm
          title={t(game.store === 'manual' ? 'game.removeTitle' : 'game.uninstallTitle', { title: game.title })}
          body={game.store === 'manual' ? t('game.removeBody') : t('game.uninstallBody', { folder: game.installPath ?? '' })}
          action={game.store === 'manual' ? t('game.remove') : t('game.uninstall')}
          onConfirm={remove}
          onClose={() => setConfirming(false)}
        />
      )}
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
  return (
    <label className="field">
      {props.label}
      <input value={draft} placeholder={props.placeholder} spellCheck={false} onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
    </label>
  )
}

function Collections({ game, all, onChange }: { game: Game; all: string[]; onChange: (c: string[]) => void }): ReactNode {
  const [name, setName] = useState('')
  const toggle = (c: string): void =>
    onChange(game.collections.includes(c) ? game.collections.filter((x) => x !== c) : [...game.collections, c])
  return (
    <>
      <div className="chips">
        {all.map((c) => (
          <button key={c} className="chip" aria-pressed={game.collections.includes(c)} onClick={() => toggle(c)}>{c}</button>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          const clean = name.trim()
          if (clean && !game.collections.includes(clean)) onChange([...game.collections, clean])
          setName('')
        }}
      >
        <input aria-label={t('game.newCollection')} placeholder={t('game.newCollection')} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn" disabled={!name.trim()}>{t('game.addCollection')}</button>
      </form>
    </>
  )
}
