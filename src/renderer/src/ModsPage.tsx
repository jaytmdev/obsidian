import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import type { GameModList, InstalledMod, ModdableGame, ModPreview, ModReport } from '../../shared/mods'
import type { AppState, Game, Task } from '../../shared/types'
import { BrowseMods, type ModSite } from './BrowseMods'
import './hubs.css'
import { formatNumber, t } from './i18n'
import { Icon } from './Icon'
import { EmptyState, PageHeader, Panel, Segmented, StatusPill } from './kit'
import type { Place } from './LibraryPage'
import {
  browsable, droppedArchive, findMods, gamesForFile, hasSource, isLocked, modCounts, toUpdate, updateMods, type GameMods, type ModShow, type ModUpdates
} from './mod-hub'
import { isReady, modrinthSite, thunderstoreSite } from './mod-sites'
import { ModInstallDialog } from './ModInstallDialog'
import { ModRow } from './Mods'
import { needsReading, reportText } from './mods-view'
import { useReturnTo } from './return-to'
import { Art, Confirm, Dialog, errorText, useAttempt, useNotice } from './ui'

const SHOW_TEXTS = {
  all: 'mods.browse.installed', updates: 'modHub.updates', off: 'modHub.off', attention: 'modHub.attention'
} as const satisfies Record<ModShow, string>

/** Which game a mod's file is for, asked before its contents are looked at. */
export function ChooseGame({ file, games, onChosen, onClose }: {
  file: string
  games: Game[]
  onChosen: (game: Game, preview: ModPreview) => void
  onClose: () => void
}): ReactNode {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  // Shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const shown = gamesForFile(games, query)
  const pending = useRef<symbol | null>(null)
  useEffect(() => () => { pending.current = null }, [])
  const close = (): void => {
    pending.current = null
    onClose()
  }
  const choose = async (game: Game): Promise<void> => {
    if (pending.current) return
    const request = Symbol()
    pending.current = request
    setBusy(true)
    setError('')
    try {
      const preview = await window.obsidian.previewMod(game.id, file)
      // Closing this chooser does not stop the archive read, but it must stop the next dialog.
      if (pending.current === request) onChosen(game, preview)
    } catch (err) {
      if (pending.current === request) setError(errorText(err))
    } finally {
      if (pending.current === request) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  return (
    <Dialog title={t('modHub.whichGame')} onClose={close}>
      <h2>{t('modHub.whichGame')}</h2>
      <p className="hint save-path">{file.split(/[\\/]/).at(-1)}</p>
      <input
        type="search" autoFocus aria-label={t('library.search')} placeholder={t('library.searchHint')} maxLength={FILTER_TEXT_MAX}
        value={query} onChange={(e) => setQuery(e.target.value)}
      />
      {shown.length
        ? (
          <ul className="choose-game">
            {shown.map((g) => (
              <li key={g.id}>
                <button className="nav" disabled={busy} onClick={() => void choose(g)}><Art className="thumb" src={g.cover} title="" /><span>{g.title}</span></button>
              </li>
            ))}
          </ul>
        )
        : <p className="hint" role="status">{t('library.noMatches')}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row end"><button className="btn" onClick={close}>{t('common.cancel')}</button></div>
    </Dialog>
  )
}

/** One game with its mods. */
export function GameModsPanel(props: {
  list: GameMods
  /** All mods of the game, as a search may show only some. */
  all: InstalledMod[]
  updates: Record<string, string>
  busy: boolean
  locked: boolean
  onOpen: () => void
  onBrowse?: () => void
  onUpdate: (mods: InstalledMod[]) => void
  onToggle: (mod: InstalledMod, enabled: boolean) => void
  onRemove: (mod: InstalledMod) => void
}): ReactNode {
  const { list: { game, mods, problem }, all, updates, busy, locked, onOpen, onBrowse, onUpdate, onToggle, onRemove } = props
  const ready = toUpdate(all, updates)
  return (
    <Panel
      title={<button className="link" data-game={game.id} onClick={onOpen}>{game.title}</button>}
      status={all.length > 0 && <StatusPill>{t('modHub.onOf', { on: all.filter((m) => m.enabled).length, total: all.length })}</StatusPill>}
      actions={
        <>
          {ready.length > 0 && (
            <button className="btn small primary" disabled={busy || locked} aria-label={`${t('modHub.updateAll', { count: ready.length })}: ${game.title}`} onClick={() => onUpdate(ready)}>
              {t('modHub.updateAll', { count: ready.length })}
            </button>
          )}
          {onBrowse && <button className="btn small" disabled={busy} aria-label={`${t('modHub.browse')}: ${game.title}`} onClick={onBrowse}>{t('modHub.browse')}</button>}
        </>
      }
    >
      {problem && <p className="warn">{problem}</p>}
      {mods.length > 0 && (
        <ul className="mods" data-rows="">
          {mods.map((mod) => (
            <ModRow
              key={mod.id} mod={mod} disabled={busy || locked} update={updates[mod.id]}
              onUpdate={() => onUpdate([mod])} onToggle={(enabled) => onToggle(mod, enabled)} onRemove={() => onRemove(mod)}
            />
          ))}
        </ul>
      )}
      {busy && <p className="hint" role="status">{t('modHub.working')}</p>}
      {locked && !busy && <p className="hint">{t('mods.locked')}</p>}
    </Panel>
  )
}

/** Installed games a mod site has something for. */
export function ModdableGames({ found, disabled, onBrowse, onOpen }: {
  found: ReturnType<typeof browsable>
  disabled: boolean
  onBrowse: (entry: ReturnType<typeof browsable>[number]) => void
  onOpen: (game: Game) => void
}): ReactNode {
  return (
    <ul className="moddable">
      {found.map((entry) => (
        <li key={entry.gameId}>
          <Art className="thumb" src={entry.game.cover} title="" />
          <span className="grow">
            <button className="link" onClick={() => onOpen(entry.game)}>{entry.game.title}</button>
            <small>{entry.unsupported ? t('modHub.otherManager') : t(`mods.source.${entry.site}`)}</small>
          </span>
          {!entry.unsupported && (
            <button className="btn small" disabled={disabled} aria-label={`${t('modHub.browse')}: ${entry.game.title}`} onClick={() => onBrowse(entry)}>{t('modHub.browse')}</button>
          )}
        </li>
      ))}
    </ul>
  )
}

interface Props {
  state: AppState
  tasks: Task[]
  returnTo: Place | null
  onOpen: (g: Game) => void
}

/** The mods of all games. Everything done here goes through the same calls as on a game's own page, and waits for the same locks. */
export function ModsPage({ state, tasks, returnTo, onOpen }: Props): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const [lists, setLists] = useState<GameModList[] | null>(null)
  const [problem, setProblem] = useState('')
  const [updates, setUpdates] = useState<ModUpdates>({})
  const [checking, setChecking] = useState(false)
  /** Why some game's updates aren't known. */
  const [unasked, setUnasked] = useState('')
  const [moddable, setModdable] = useState<ModdableGame[] | null>(null)
  const [noSites, setNoSites] = useState('')
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<ModShow | 'browse'>('all')
  /** The game whose files are being changed. One at a time, so that what is told afterwards is about one thing. */
  const [busy, setBusy] = useState<string | null>(null)
  /** What the last change left for the user to know. It stays until the next one. */
  const [told, setTold] = useState('')
  const [file, setFile] = useState<string | null>(null)
  const [adding, setAdding] = useState<{ game: Game; preview: ModPreview } | null>(null)
  const [removing, setRemoving] = useState<{ game: Game; mod: InstalledMod } | null>(null)
  const [browsing, setBrowsing] = useState<{ game: Game; site: ModSite } | null>(null)
  const [dragging, setDragging] = useState(false)
  const gone = useRef(false)
  useReturnTo(returnTo, !!lists)

  const library = useMemo(() => new Map(state.games.map((g) => [g.id, g])), [state.games])
  const installedKey = useMemo(() => state.games.filter((g) => g.installed).map((g) => g.id).sort().join('\n'), [state.games])

  /** Asks the sites about one game after the other. Each keeps what it was told for a while, so this is mostly quick. */
  const check = useCallback(async (of: GameModList[]): Promise<void> => {
    setChecking(true)
    setUnasked('')
    for (const { gameId, mods } of of) {
      const ask = hasSource(mods, 'modrinth') ? window.obsidian.modrinthUpdates : hasSource(mods, 'thunderstore') ? window.obsidian.thunderstoreUpdates : null
      try {
        const newer = ask ? await ask(gameId) : {}
        if (gone.current) return
        setUpdates((all) => ({ ...all, [gameId]: newer }))
      } catch (err) {
        if (gone.current) return
        setUnasked(errorText(err))
      }
    }
    setChecking(false)
  }, [])
  const load = useCallback(async (only?: string): Promise<void> => {
    // Not through useAttempt, which would take away what the change before this said went wrong.
    try {
      const found = await window.obsidian.allMods()
      if (gone.current) return
      setLists(found)
      setProblem('')
      void check(only === undefined ? found : found.filter((l) => l.gameId === only))
    } catch (err) {
      if (!gone.current) setProblem(errorText(err))
    }
  }, [check])
  const askSites = useCallback((): void => {
    setNoSites('')
    window.obsidian.moddableGames().then(
      (found) => !gone.current && setModdable(found),
      (err: unknown) => !gone.current && setNoSites(errorText(err))
    )
  }, [])
  // The games come in after Obsidian has started, and go or come while the page is open.
  useEffect(() => {
    gone.current = false
    void load()
    askSites()
    return () => { gone.current = true }
  }, [installedKey, load, askSites])

  const done = (text: string, report: ModReport): void => {
    const more = reportText(report)
    if (needsReading(report)) setTold(`${text} ${more}`.trim())
    else if (text) notice(more ? `${text} ${more}` : text)
  }
  const work = async (gameId: string, action: () => Promise<unknown>): Promise<void> => {
    setBusy(gameId)
    setTold('')
    await attempt(action)
    setBusy(null)
    await load(gameId)
  }
  const toggle = (game: Game, mod: InstalledMod, enabled: boolean): Promise<void> =>
    work(game.id, async () => done(t(enabled ? 'mods.turnedOn' : 'mods.turnedOff', { name: mod.name }), await window.obsidian.enableMod(game.id, mod.id, enabled)))
  const remove = (game: Game, mod: InstalledMod): Promise<void> =>
    work(game.id, async () => done(t('mods.removed', { name: mod.name }), await window.obsidian.removeMod(game.id, mod.id)))
  const update = (game: Game, mods: InstalledMod[]): Promise<void> =>
    work(game.id, async () => {
      const result = await updateMods(mods, (mod) =>
        (mod.source === 'modrinth' ? window.obsidian.modrinthInstall : window.obsidian.thunderstoreInstall)(game.id, mod.ref ?? ''), errorText)
      done(result.installed.length ? t('modHub.updated', { names: result.installed.join(', ') }) : '', result)
      if (result.failed.length) throw new Error(result.failed.map(({ name, error }) => `${name}: ${error}`).join('\n'))
    })
  const browse = ({ gameId, site }: ModdableGame): Promise<boolean> =>
    attempt(async () => {
      const game = library.get(gameId)
      if (!game) return
      if (site === 'modrinth') {
        const setup = await window.obsidian.minecraftSetup(gameId)
        // The folder, loader and version are chosen on Minecraft's own page.
        if (!setup || !isReady(setup)) return onOpen(game)
        return setBrowsing({ game, site: modrinthSite(gameId, setup) })
      }
      const found = await window.obsidian.thunderstoreGame(gameId)
      if (found) setBrowsing({ game, site: thunderstoreSite(gameId, found) })
    })
  const pick = (): Promise<boolean> => attempt(async () => setFile(await window.obsidian.pickModFile()))

  /** Files only, as text and pictures can be dragged too. */
  const hasFiles = (e: DragEvent): boolean => e.dataTransfer.types.includes('Files')
  const drop = (e: DragEvent): void => {
    setDragging(false)
    if (!hasFiles(e)) return
    e.preventDefault()
    const archive = droppedArchive(e.dataTransfer.files)
    void attempt(async () => {
      if (!archive) throw new Error(t('modHub.onlyZip'))
      setFile(await window.obsidian.dropModFile(archive))
    })
  }

  const counts = modCounts(lists ?? [], updates)
  const shown = show === 'browse' ? [] : findMods(lists ?? [], library, updates, query, show)
  const sites = browsable(moddable ?? [], library)
  const canBrowse = (id: string): ModdableGame | undefined => moddable?.find((m) => m.gameId === id && !m.unsupported)
  const locked = (id: string): boolean => isLocked(id, state, tasks)
  return (
    <div
      className="page hub mod-library" data-dragging={dragging || undefined}
      onDragOver={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={drop}
    >
      <PageHeader title={t('nav.mods')} about={t('modHub.about')}>
        <button className="btn" disabled={checking || !lists?.length} onClick={() => void check(lists ?? [])}>{checking ? t('modHub.checking') : t('modHub.check')}</button>
        <button className="btn primary" onClick={() => void pick()}><Icon name="add" />{t('modHub.add')}</button>
      </PageHeader>
      {problem && <p className="warn" role="alert">{problem}</p>}
      {told && <p className="warn" role="status">{told}</p>}
      {unasked && <p className="hint" role="status">{t('modHub.unasked', { error: unasked })}</p>}
      <div className="hub-bar">
        <Segmented<ModShow | 'browse'>
          label={t('modHub.show')}
          choices={[
            { id: 'all', name: <><Icon name="mods" />{t(SHOW_TEXTS.all)}</>, count: formatNumber(counts.all) },
            { id: 'browse', name: <><Icon name="search" />{t('add.browse')}</> },
            { id: 'updates', name: <><Icon name="update" />{t(SHOW_TEXTS.updates)}</>, count: formatNumber(counts.updates) },
            { id: 'off', name: t(SHOW_TEXTS.off), count: formatNumber(counts.off) },
            ...(counts.attention || show === 'attention' ? [{ id: 'attention' as const, name: t(SHOW_TEXTS.attention), count: formatNumber(counts.attention) }] : [])
          ]}
          current={show}
          onChoose={setShow}
        />
        {show !== 'browse' && !!lists?.length && (
          <input
            type="search" aria-label={t('modHub.search')} placeholder={t('modHub.search')} maxLength={FILTER_TEXT_MAX} value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>
      <p className="hint mod-guidance"><strong>{t('modHub.drop')}</strong> {t('mods.risk')}</p>
      {show === 'all' && lists && !lists.length && <EmptyState icon={<Icon name="mods" />}>{t('modHub.none')}</EmptyState>}
      {show !== 'browse' && lists && (lists.length > 0 || show !== 'all') && !shown.length && <p className="hint" role="status">{t('modHub.noMatch')}</p>}
      {shown.map((list) => (
        <GameModsPanel
          key={list.gameId} list={list} all={lists!.find((l) => l.gameId === list.gameId)!.mods} updates={updates[list.gameId] ?? {}}
          busy={busy !== null} locked={locked(list.gameId)} onOpen={() => onOpen(list.game)}
          onBrowse={canBrowse(list.gameId) && (() => void browse(canBrowse(list.gameId)!))}
          onUpdate={(mods) => void update(list.game, mods)} onToggle={(mod, enabled) => void toggle(list.game, mod, enabled)}
          onRemove={(mod) => setRemoving({ game: list.game, mod })}
        />
      ))}
      {(show === 'browse' || (show === 'all' && lists?.length === 0)) && (
        <section className="hub-part">
          <h2>{t('modHub.games')}</h2>
          {noSites ? (
            <div className="row wrap">
              <span className="hint" role="status">{t('modHub.noSites', { error: noSites })}</span>
              <button className="btn small" onClick={askSites}>{t('common.tryAgain')}</button>
            </div>
          ) : !moddable ? <p className="hint" role="status">{t('modHub.asking')}</p>
            : sites.length ? <ModdableGames found={sites} disabled={busy !== null} onBrowse={(entry) => void browse(entry)} onOpen={onOpen} />
            : <p className="hint">{t('modHub.noGames')}</p>}
        </section>
      )}
      {file && (
        <ChooseGame
          key={file} file={file} games={state.games} onClose={() => setFile(null)}
          onChosen={(game, preview) => {
            setFile(null)
            setAdding({ game, preview })
          }}
        />
      )}
      {adding && (
        <ModInstallDialog
          game={adding.game} preview={adding.preview} locked={locked(adding.game.id)}
          onInstalled={(name, report) => {
            done(t('mods.installed', { name }), report)
            void load(adding.game.id)
          }}
          onClose={() => setAdding(null)}
        />
      )}
      {browsing && (
        <BrowseMods
          site={browsing.site} locked={locked(browsing.game.id)}
          onInstalled={(names, report) => {
            done(t('mods.installed', { name: names.join(', ') }), report)
            void load(browsing.game.id)
          }}
          onClose={() => setBrowsing(null)}
        />
      )}
      {removing && (
        <Confirm
          title={t('mods.removeTitle', { name: removing.mod.name })}
          body={t('mods.removeBody', { title: removing.game.title })}
          action={t('mods.remove')}
          onConfirm={() => void remove(removing.game, removing.mod)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  )
}
