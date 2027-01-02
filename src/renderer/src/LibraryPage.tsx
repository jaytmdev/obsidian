import { useRelativeSearchDay } from './use-relative-search-day'
import { Check } from 'lucide-react'
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import { PLAY_STATUSES, SORTS, STORE_NAMES, type AppState, type Game, type LibraryView, type SortId, type StoreId, type Task } from '../../shared/types'
import { openMenu, topDialog } from './nav'
import { isTyping } from './shortcuts'
import { chooseGames, selectionKey } from './selection'
import { Carousel } from './Carousel'
import { ContextMenu } from './ContextMenu'
import { confirmsUninstall, ConfirmUninstall, uninstall } from './Detail'
import { Icon } from './Icon'
import { formatNumber, formatTag, storeName, t, type Key } from './i18n'
import { CollectionsDialog, NameShelf, StatusDialog } from './LibraryDialogs'
import { menuSpot } from './Menu'
import { SearchTools } from './SearchTools'
import { PlayClock } from './Playtime'
import { SelectBar } from './SelectBar'
import { useStopGame } from './StopGame'
import { Art, useAttempt } from './ui'
import {
  filterGamesInOrder, formatAgo, formatPlaytime, formatSize, genresOf, gridWindow, isFiltered, NO_FILTERS, oneOfEach, pruneSelection,
  selectRange, sortGames, WINDOW_FROM, type Copies, type Filter, type GridMetrics
} from './view'

/** Where the library was when a game was opened from it. */
export interface Place {
  /** Which link was used when a hub lists the same game in more than one place. */
  occurrence?: number
  /** Left out when only the game counts, as after changing how the games are drawn. */
  scrollTop?: number
  gameId: string
}

interface Props {
  state: AppState
  tasks: Task[]
  filter: Filter
  setFilter: (update: (f: Filter) => Filter) => void
  /** Set when coming back from a game. Only read when the page first appears. */
  returnTo: Place | null
  collections: string[]
  copies: Copies
  /** Ids of the selected games, or null while games aren't being selected. */
  selection: Set<string> | null
  setSelection: (update: (s: Set<string> | null) => Set<string> | null) => void
  onOpen: (g: Game) => void
  onSearch: () => void
  onAdd: () => void
  onAccounts: () => void
  onImport: () => void
  onSurprise: (shown: Game[]) => void
  /** Makes a shelf from the filters that are on. */
  onSaveShelf: (name: string) => Promise<void>
}

export function LibraryPage({
  state, tasks, filter, setFilter, returnTo, collections, copies, selection, setSelection, onOpen, onSearch, onAdd, onAccounts, onImport,
  onSurprise, onSaveShelf
}: Props): ReactNode {
  const attempt = useAttempt()
  const stopper = useStopGame(state)
  const search = useRef<HTMLInputElement>(null)
  const set = (patch: Partial<Filter>): void => setFilter((f) => ({ ...f, ...patch }))
  const clear = (): void => {
    set(NO_FILTERS)
    search.current?.focus() // The button that was pressed is about to go.
  }

  // Typing stays quick in a large library: the grid may lag a keystroke behind.
  const query = useDeferredValue(filter.query)
  const { shelf, sort, reversed, store, installed, genre, status, duplicates } = filter
  const smart = state.settings.savedFilters.find((s) => shelf === `s:${s.id}`)
  const shelfDay = useRelativeSearchDay(query, smart?.query)
  const { showOneCopy } = state.settings
  const locale = formatTag()
  // The sort belongs to the library, not the filter. Keep it, and only scan the rows for each query.
  const ordered = useMemo(() => sortGames(state.games, sort, reversed), [state.games, sort, reversed, locale])
  const games = useMemo(() => {
    const found = filterGamesInOrder(ordered, { shelf, store, installed, genre, status, duplicates, query }, smart, copies)
    return showOneCopy && !query.trim() ? oneOfEach(found, copies) : found // A search still finds every copy.
  }, [ordered, shelf, store, installed, genre, status, duplicates, query, smart, copies, showOneCopy, shelfDay])
  const { stores, genres } = useMemo(() => ({
    stores: (Object.keys(STORE_NAMES) as StoreId[]).filter((s) => state.games.some((g) => g.store === s)),
    genres: genresOf(state.games)
  }), [state.games, locale])

  const filtered = isFiltered(filter)
  const heading =
    filter.shelf === 'all' ? t('nav.allGames')
    : filter.shelf === 'favorites' ? t('nav.favorites')
    : filter.shelf === 'hidden' ? t('nav.hidden')
    : smart ? smart.name
    : filter.shelf.slice(2)

  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [dialog, setDialog] = useState<{ id: string; what: 'uninstall' | 'collections' | 'status' } | null>(null)
  const [tools, setTools] = useState(false)
  const [naming, setNaming] = useState(false)
  // Looked up each time, so that both go when the game does.
  const menuGame = menu && state.games.find((g) => g.id === menu.id)
  const dialogGame = dialog && state.games.find((g) => g.id === dialog.id)
  const closeMenu = useCallback(() => setMenu(null), [])
  const remove = (g: Game): void => void attempt(() => uninstall(g))
  const busy = (id: string): boolean => tasks.some((task) => task.gameId === id && task.status !== 'done' && task.status !== 'failed')

  const shown = useMemo(() => games.map((g) => g.id), [games])
  /** The last game that was switched on or off, where a range starts. */
  const anchor = useRef<string | null>(null)
  useEffect(() => {
    if (!selection) anchor.current = null
  }, [selection])
  useEffect(() => setSelection((s) => s && pruneSelection(s, shown)), [shown, setSelection])
  const selecting = selection !== null
  const press = useCallback((g: Game, e: MouseEvent): void => {
    if (!selecting && !e.ctrlKey && !e.shiftKey) return onOpen(g)
    const from = anchor.current
    if (e.shiftKey && from) return setSelection((s) => new Set([...(s ?? []), ...selectRange(shown, from, g.id)]))
    anchor.current = g.id
    setSelection((s) => {
      const next = new Set(s)
      if (!next.delete(g.id)) next.add(g.id)
      return next
    })
  }, [selecting, onOpen, shown, setSelection])
  const showMenu = useCallback<GridProps['onMenu']>((g, spot) => setMenu({ id: g.id, ...spot }), [])

  useEffect(() => {
    const select = (e: KeyboardEvent): void => {
      const action = selectionKey(e)
      if (!action || !shown.length || isTyping(e.target) || topDialog() || openMenu()) return
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return
      e.preventDefault()
      anchor.current = null
      setSelection(current => chooseGames(action, shown, current))
    }
    window.addEventListener('keydown', select)
    return () => window.removeEventListener('keydown', select)
  }, [shown, setSelection])

  /** Where the grid goes when it first appears. Only then, or a grid that comes back would take the focus. */
  const goTo = useRef(returnTo)
  const lastFocused = useRef(returnTo?.gameId)
  useEffect(() => {
    goTo.current = null
  })
  const show = (view: LibraryView['view']): void => {
    if (view === filter.view) return
    if (lastFocused.current) goTo.current = { gameId: lastFocused.current }
    set({ view })
  }
  const sortBy = (sort: SortId): void => setFilter((f) => (f.sort === sort ? { ...f, reversed: !f.reversed } : { ...f, sort }))
  const order = filter.reversed ? t('library.sortReverse') : t('library.sortNormal')
  const grid = (
    <Grid
      key={filter.view}
      view={filter.view}
      games={games}
      state={state}
      returnTo={goTo.current}
      selection={selection}
      onPress={press}
      onMenu={showMenu}
      onFocus={(id) => { lastFocused.current = id }}
    />
  )

  return (
    <>
      {filter.shelf === 'all' && !filtered && <Carousel state={state} onOpen={onOpen} />}

      <header className="bar">
        <h1>{heading} <small role="status">{formatNumber(games.length)}</small></h1>
        <label className="search">
          <Icon name="search" />
          <input ref={search} type="search" placeholder={t('library.searchHint')} aria-label={t('library.search')} maxLength={FILTER_TEXT_MAX} value={filter.query} onChange={(e) => set({ query: e.target.value })} />
        </label>
        <button className="btn" onClick={onSearch}>{t('library.quickLaunch')} <kbd>{t('common.quickLaunchKeys')}</kbd></button>
        <button className="btn icon" aria-label={t('library.surprise')} title={t('library.surprise')} disabled={!games.length} onClick={() => onSurprise(games)}><Icon name="dice" /></button>
      </header>
      <div className="bar controls">
        {stores.length > 1 && (
          <div className="chips" role="group" aria-label={t('library.store')}>
            {(['all', ...stores] as const).map((s) => (
              <button key={s} className="chip" aria-pressed={filter.store === s} onClick={() => set({ store: s })}>
                {s === 'all' ? t('library.allStores') : storeName(s)}
              </button>
            ))}
          </div>
        )}
        <div className="filters" role="group" aria-label={t('library.moreFilters')}>
          <select aria-label={t('library.installed')} data-on={filter.installed !== 'any'} value={filter.installed} onChange={(e) => set({ installed: e.target.value as Filter['installed'] })}>
            <option value="any">{t('library.installedAny')}</option>
            <option value="yes">{t('library.installedYes')}</option>
            <option value="no">{t('library.installedNo')}</option>
          </select>
          {(genres.length > 0 || filter.genre) && (
            <select aria-label={t('library.genre')} data-on={!!filter.genre} value={filter.genre} onChange={(e) => set({ genre: e.target.value })}>
              <option value="">{t('library.genreAny')}</option>
              <Choices list={genres} chosen={filter.genre} />
            </select>
          )}
          <select aria-label={t('status.label')} data-on={!!filter.status} value={filter.status} onChange={(e) => set({ status: e.target.value as Filter['status'] })}>
            <option value="">{t('status.any')}</option>
            {PLAY_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
            <option value="unplayed">{t('status.unplayed')}</option>
          </select>
          {(copies.size > 0 || filter.duplicates) && (
            <label className="check">
              <input type="checkbox" checked={filter.duplicates} onChange={(e) => set({ duplicates: e.target.checked })} /> {t('copies.filter')}
            </label>
          )}
          <button className="btn" aria-haspopup="dialog" onClick={() => setTools(true)}>{t('library.moreFilters')}</button>
          {tools && <SearchTools query={filter.query} close={() => setTools(false)} apply={(value, start, end) => {
            flushSync(() => {
              set({ query: value })
              setTools(false)
            })
            search.current?.focus()
            search.current?.setSelectionRange(start, end)
          }} />}
          {filtered && <button className="btn" onClick={clear}>{t('library.clearFilters')}</button>}
          {/* Not on Hidden, whose games a shelf doesn't show, nor on a shelf that already has filters of its own. */}
          {filtered && filter.shelf !== 'hidden' && !smart && <button className="btn" onClick={() => setNaming(true)}>{t('smart.save')}</button>}
        </div>
        <div className="tools">
          <div className="row">
            <label className="check">
              {t('library.sortBy')}
              <select value={filter.sort} onChange={(e) => set({ sort: e.target.value as SortId })}>
                {SORTS.map((id) => <option key={id} value={id}>{t(`sort.${id}`)}</option>)}
              </select>
            </label>
            <button className="btn icon" aria-pressed={filter.reversed} aria-label={order} title={order} onClick={() => set({ reversed: !filter.reversed })}>
              {filter.reversed ? <Icon name="sort-up" /> : <Icon name="sort-down" />}
            </button>
          </div>
          <div className="segmented" role="group" aria-label={t('library.view')}>
            <button aria-pressed={filter.view === 'grid'} aria-label={t('library.viewGrid')} title={t('library.viewGrid')} onClick={() => show('grid')}><Icon name="grid" /></button>
            <button aria-pressed={filter.view === 'list'} aria-label={t('library.viewList')} title={t('library.viewList')} onClick={() => show('list')}><Icon name="list" /></button>
          </div>
          <button className="btn" aria-pressed={!!selection} onClick={() => setSelection((s) => (s ? null : new Set()))}>{t('select.start')}</button>
        </div>
      </div>
      {selection && (
        <SelectBar
          chosen={games.filter((g) => selection.has(g.id))}
          shown={games.length}
          collections={collections}
          hidden={filter.shelf === 'hidden'}
          onAll={() => setSelection(() => new Set(shown))}
          onInvert={() => setSelection(current => chooseGames('invert', shown, current))}
          onNone={() => setSelection(() => new Set())}
          onDone={() => setSelection(() => null)}
        />
      )}

      {Object.entries(state.scanErrors).map(([id, message]) => (
        <p key={id} className="notice">{t('library.scanFailed', { store: storeName(id as StoreId), error: message })}</p>
      ))}

      {games.length > 0 ? (
        filter.view === 'list' ? <div className="list-view"><ListHead filter={filter} onSort={sortBy} />{grid}</div> : grid
      ) : (
        <Empty state={state} filter={filter} onAdd={onAdd} onAccounts={onAccounts} onImport={onImport} onClear={clear} />
      )}
      {stopper.dialogs}

      {menu && menuGame && (
        <ContextMenu
          game={menuGame}
          running={!!state.running[menuGame.id]}
          locked={!!state.running[menuGame.id] || busy(menuGame.id)}
          x={menu.x}
          y={menu.y}
          onOpen={onOpen}
          onStop={stopper.ask}
          onUninstall={(g) => (confirmsUninstall(g) ? setDialog({ id: g.id, what: 'uninstall' }) : remove(g))}
          onCollections={(g) => setDialog({ id: g.id, what: 'collections' })}
          onStatus={(g) => setDialog({ id: g.id, what: 'status' })}
          onClose={closeMenu}
        />
      )}
      {dialogGame && dialog.what === 'uninstall' && (
        <ConfirmUninstall game={dialogGame} onConfirm={() => remove(dialogGame)} onClose={() => setDialog(null)} />
      )}
      {dialogGame && dialog.what === 'collections' && <CollectionsDialog game={dialogGame} all={collections} onClose={() => setDialog(null)} />}
      {dialogGame && dialog.what === 'status' && (
        <StatusDialog
          title={`${t('status.label')}: ${dialogGame.title}`}
          value={dialogGame.status ?? ''}
          onSave={(status) => window.obsidian.patchGame(dialogGame.id, { status })}
          onClose={() => setDialog(null)}
        />
      )}
      {naming && <NameShelf title={t('smart.save')} name="" action={t('details.save')} onSave={onSaveShelf} onClose={() => setNaming(false)} />}
    </>
  )
}

/** Options for a filter. The chosen one stays listed even if the last game that had it has gone. */
function Choices({ list, chosen }: { list: string[]; chosen: string }): ReactNode {
  const all = chosen && !list.includes(chosen) ? [chosen, ...list] : list
  return all.map((x) => <option key={x} value={x}>{x}</option>)
}

const sameMetrics = (a: GridMetrics | null, b: GridMetrics): boolean =>
  !!a && a.columns === b.columns && a.rowHeight === b.rowHeight && a.viewHeight === b.viewHeight && a.scrolled === b.scrolled

/** The columns of the list. Stores have no order to sort by, so theirs is only a heading. */
const COLUMNS: { name: string; label: Extract<Key, `column.${string}`>; sort?: SortId }[] = [
  { name: 'game', label: 'column.game', sort: 'title' },
  { name: 'store', label: 'column.store' },
  { name: 'recent', label: 'column.lastPlayed', sort: 'recent' },
  { name: 'playtime', label: 'column.playtime', sort: 'playtime' },
  { name: 'size', label: 'column.size', sort: 'size' },
  { name: 'rating', label: 'column.rating', sort: 'rating' }
]

export function ListHead({ filter, onSort }: { filter: Pick<Filter, 'sort' | 'reversed'>; onSort: (sort: SortId) => void }): ReactNode {
  return (
    <div className="list-head" role="group" aria-label={t('library.sortBy')}>
      {COLUMNS.map(({ name, label, sort }) => {
        const text = t(label)
        if (!sort) return <span key={name} className={`col-${name}`}>{text}</span>
        const active = filter.sort === sort
        return (
          <button
            key={name}
            className={`col-${name}`}
            aria-pressed={active}
            aria-label={active ? `${text}, ${filter.reversed ? t('library.sortReverse') : t('library.sortNormal')}` : undefined}
            onClick={() => onSort(sort)}
          >
            <span>{text}</span>{active && (filter.reversed ? <Icon name="sort-up" /> : <Icon name="sort-down" />)}
          </button>
        )
      })}
    </div>
  )
}

const storeText = (g: Game): string => (g.installed ? storeName(g.store) : t('library.storeNotInstalled', { store: storeName(g.store) }))
const flagText = (g: Game, running: boolean): string =>
  running ? t('common.playing') : g.missing ? t('library.missingFlag') : g.updateAvailable ? t('library.updateFlag') : ''

/** What a screen reader says for a game: the title, the store and its state, and in the list what the columns say. */
function gameName(g: Game, running: boolean, view: LibraryView['view']): string {
  const parts = [g.title, storeText(g), flagText(g, running), g.favorite && t('library.favorite')]
  if (view === 'list') {
    parts.push(`${t('column.lastPlayed')}: ${formatAgo(g.lastPlayed)}`, `${t('column.playtime')}: ${formatPlaytime(g.playtimeMin)}`)
    if (g.sizeBytes) parts.push(`${t('column.size')}: ${formatSize(g.sizeBytes)}`)
    if (g.rating) parts.push(`${t('column.rating')}: ${t('rating.stars', { count: g.rating })}`)
  }
  return parts.filter(Boolean).join(', ')
}

interface GridProps {
  view: LibraryView['view']
  games: Game[]
  state: AppState
  /** Only read when the grid first appears. */
  returnTo: Place | null
  selection: Set<string> | null
  onPress: (g: Game, e: MouseEvent) => void
  onMenu: (g: Game, spot: { x: number; y: number }) => void
  onFocus: (id: string) => void
}

/** The covers, or the rows of the list. In a large library only those near the visible part of the page exist. */
export function Grid({ view, games, state, returnTo: place, selection, onPress, onMenu, onFocus }: GridProps): ReactNode {
  const grid = useRef<HTMLUListElement>(null)
  const [metrics, setMetrics] = useState<GridMetrics | null>(null)
  const [returnTo] = useState(place)
  const restore = useRef<'scroll' | 'focus' | 'done'>(returnTo ? 'scroll' : 'done')
  const long = games.length >= WINDOW_FROM

  const measure = useCallback(() => {
    const ul = grid.current
    const page = ul?.closest('main')
    const item = ul?.querySelector('li')
    if (!ul || !page || !item) return
    const style = getComputedStyle(ul)
    const rowHeight = item.getBoundingClientRect().height + parseFloat(style.rowGap)
    // Rounded to half rows, so most scroll events change nothing and draw nothing.
    const step = rowHeight / 2
    const gap = page.getBoundingClientRect().top - ul.getBoundingClientRect().top
    const next: GridMetrics = {
      columns: style.gridTemplateColumns.split(' ').length,
      rowHeight,
      scrolled: Math.floor(gap / step) * step,
      viewHeight: page.clientHeight + step
    }
    setMetrics((old) => (sameMetrics(old, next) ? old : next))
  }, [])

  // Measured again after every draw: a notice or the banner above can move the grid without resizing it.
  useLayoutEffect(() => {
    if (long) measure()
  })
  useLayoutEffect(() => {
    const page = grid.current?.closest('main')
    if (!long || !page) return
    const observer = new ResizeObserver(measure)
    observer.observe(page)
    observer.observe(grid.current!)
    // Drawn at once, so a held arrow key never runs past the last row that exists.
    const onScroll = (): void => {
      const top = page.scrollTop
      flushSync(measure)
      // Dropping a focused cover makes the browser lay out half-swapped rows, which can cut the page short.
      if (page.scrollTop !== top) page.scrollTop = top
    }
    page.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer.disconnect()
      page.removeEventListener('scroll', onScroll)
    }
  }, [long, measure])

  /** How far to scroll to have the row of a game in the middle, whether it is drawn or not. */
  const scrollFor = (index: number): number => {
    const ul = grid.current!
    const page = ul.closest('main')!
    if (!long || !metrics || index < 0) return page.scrollTop
    const top = ul.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop
    return top + Math.floor(index / metrics.columns) * metrics.rowHeight - (page.clientHeight - metrics.rowHeight) / 2
  }

  // Back from a game: the same spot, with that game focused.
  useLayoutEffect(() => {
    const page = grid.current?.closest('main')
    if (restore.current === 'done' || !returnTo || !page || (long && !metrics)) return
    const scrolling = restore.current === 'scroll'
    if (scrolling) {
      page.scrollTop = returnTo.scrollTop ?? scrollFor(games.findIndex((g) => g.id === returnTo.gameId))
      if (long) measure() // Draws the covers at that spot, which brings us back here to focus one.
    }
    const button = grid.current?.querySelector<HTMLElement>(`[data-game="${CSS.escape(returnTo.gameId)}"]`)
    button?.focus({ preventScroll: true })
    if (returnTo.scrollTop === undefined) button?.scrollIntoView({ block: 'nearest' })
    restore.current = button || !scrolling ? 'done' : 'focus'
  })

  /** It has a button for that on its cover. */
  const { first, end, before, after } = gridWindow(games.length, metrics)
  const locale = formatTag()
  return (
    <ul
      ref={grid}
      className={view === 'list' ? 'grid list' : 'grid'}
      onFocus={(e) => {
        const id = (e.target as HTMLElement).dataset['game']
        if (id) onFocus(id)
      }}
      style={{ '--cover': `${state.settings.coverSize}px`, '--before': `${before}px`, '--after': `${after}px` } as CSSProperties}
    >
      {games.slice(first, end).map((g, i) => (
        <GameTile
          key={g.id} g={g} position={first + i + 1} total={games.length} running={!!state.running[g.id]} view={view}
          picked={selection?.has(g.id)} locale={locale} onMenu={onMenu} onPress={onPress}
        />
      ))}
    </ul>
  )
}

/** Scrolling or selecting one game should not render the other covers again. */
type TileProps = Pick<GridProps, 'view' | 'onPress' | 'onMenu'> & {
  g: Game
  position: number
  total: number
  running: boolean
  /** Undefined until selection mode is on. */
  picked: boolean | undefined
  /** Invalidates a memoized tile when its labels or number formats change. */
  locale: string
}
const GameTile = memo(function GameTile({ g, position, total, running, view, picked, onPress, onMenu }: TileProps): ReactNode {
  const attempt = useAttempt()
  const selecting = picked !== undefined
  const canPlay = !selecting && g.installed && !g.setupPending && !running
  return (
    <li className={`game ${running ? 'playing' : canPlay ? 'ready' : ''}`} aria-setsize={total} aria-posinset={position} onContextMenu={(e) => { e.preventDefault(); onMenu(g, menuSpot(e)) }}>
      <button
        className={`cover-button ${g.installed ? '' : 'away'}`}
        data-game={g.id}
        aria-label={gameName(g, running, view)}
        aria-pressed={picked}
        onClick={(e) => onPress(g, e)}
      >
        <Art className="cover" src={g.cover} title={view === 'list' ? '' : g.title} />
        {(running || g.missing || g.updateAvailable) && (
          <span className={`flag ${g.missing && !running ? 'gone' : ''}`}>
            {flagText(g, running)}{running && view !== 'list' && <PlayClock id={g.id} before=" " />}
          </span>
        )}
        <span className="cover-title">{g.title}</span>
        <span className="cover-sub">{storeText(g)}</span>
        {view === 'list' && (
          <>
            <span className="col-recent">{formatAgo(g.lastPlayed)}</span>
            <span className="col-playtime">{formatPlaytime(g.playtimeMin)}</span>
            <span className="col-size">{g.sizeBytes ? formatSize(g.sizeBytes) : '–'}</span>
            <span className="col-rating">{g.rating ? t('rating.stars', { count: g.rating }) : '–'}</span>
          </>
        )}
        {picked && <span className="picked"><Check /></span>}
      </button>
      {/* Beside the cover, as a button can't hold others. Left out of the Tab order because the menu has both.
          While games are being selected they would be in the way of a click. */}
      {!selecting && (
        <button
          tabIndex={-1}
          className={`star-btn ${g.favorite ? 'starred' : ''}`}
          aria-label={g.favorite ? t('game.unfavorite') : t('game.favorite')}
          onClick={() => void attempt(() => window.obsidian.patchGame(g.id, { favorite: !g.favorite }))}
        >
          <Icon name="favorite" />
        </button>
      )}
      {canPlay && (
        <button tabIndex={-1} className="play-btn" aria-label={t('game.play')} onClick={() => void attempt(() => window.obsidian.launch(g.id))}>
          <Icon name="play" /><span>{t('game.play')}</span>
        </button>
      )}
    </li>
  )
})

/** How many covers stand in for a library that isn't known yet: two rows in a window of the usual size. */
const GHOSTS = 12

/** The shapes of covers, where the real ones are about to be, while the first scan is still looking. */
export function Ghosts({ coverSize }: { coverSize: number }): ReactNode {
  return (
    <div className="grid ghosts" style={{ '--cover': `${coverSize}px` } as CSSProperties}>
      {/* The shapes say nothing to a screen reader, so the sentence stays for it. */}
      <p className="unseen">{t('library.looking')}</p>
      {Array.from({ length: GHOSTS }, (_, i) => <span key={i} className="ghost" aria-hidden="true" />)}
    </div>
  )
}

function Empty({ state, filter, onAdd, onAccounts, onImport, onClear }: Pick<Props, 'state' | 'filter' | 'onAdd' | 'onAccounts' | 'onImport'> & { onClear: () => void }): ReactNode {
  if (state.scanning && !state.games.length) return <Ghosts coverSize={state.settings.coverSize} />
  if (!state.games.length) {
    return (
      <div className="empty">
        <p>{t('library.noGames')}</p>
        <div className="row wrap">
          <button className="btn primary" onClick={onAdd}>{t('nav.addGame')}</button>
          <button className="btn" onClick={onImport}>{t('import.title')}</button>
          <button className="btn" onClick={onAccounts}>{t('welcome.accounts')}</button>
        </div>
      </div>
    )
  }
  if (isFiltered(filter)) {
    return (
      <div className="empty">
        <p>{t('library.noMatches')}</p>
        <button className="btn" onClick={onClear}>{t('library.clearFilters')}</button>
      </div>
    )
  }
  if (filter.shelf.startsWith('s:')) return <div className="empty"><p>{t('smart.empty')}</p></div>
  if (filter.shelf === 'favorites') return <div className="empty"><p>{t('library.noFavorites')}</p></div>
  if (filter.shelf === 'hidden') return <div className="empty"><p>{t('library.noHidden')}</p></div>
  if (filter.shelf === 'all') return <div className="empty"><p>{t('library.allHidden')}</p></div>
  return <div className="empty"><p>{t('library.emptyCollection')}</p></div>
}
