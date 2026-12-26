import { Play } from 'lucide-react'
import { useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { STORE_NAMES, type AppState, type Game, type StoreId } from '../../shared/types'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { formatNumber, storeName, t } from './i18n'
import { Art, useAttempt } from './ui'
import {
  agoPhrase, filterGames, formatPlaytime, genresOf, gridWindow, isFiltered, NO_FILTERS, releasesOf, SORTS, sortGames,
  WINDOW_FROM, type Filter, type GridMetrics, type SortId
} from './view'

/** Where the library was when a game was opened from it. */
export interface Place {
  scrollTop: number
  gameId: string
}

interface Props {
  state: AppState
  filter: Filter
  setFilter: (update: (f: Filter) => Filter) => void
  /** Set when coming back from a game. Only read when the page first appears. */
  returnTo: Place | null
  onOpen: (g: Game) => void
  onSearch: () => void
  onAdd: () => void
}

export function LibraryPage({ state, filter, setFilter, returnTo, onOpen, onSearch, onAdd }: Props): ReactNode {
  const attempt = useAttempt()
  const search = useRef<HTMLInputElement>(null)
  const set = (patch: Partial<Filter>): void => setFilter((f) => ({ ...f, ...patch }))
  const clear = (): void => {
    set(NO_FILTERS)
    search.current?.focus() // The button that was pressed is about to go.
  }

  // Typing stays quick in a large library: the grid may lag a keystroke behind.
  const query = useDeferredValue(filter.query)
  const games = useMemo(() => filterGames(state.games, { ...filter, query }), [state.games, filter, query])
  const { stores, genres, releases } = useMemo(() => ({
    stores: (Object.keys(STORE_NAMES) as StoreId[]).filter((s) => state.games.some((g) => g.store === s)),
    genres: genresOf(state.games),
    releases: releasesOf(state.games)
  }), [state.games])

  const filtered = isFiltered(filter)
  const resume = filter.shelf === 'all' && !filtered
    ? sortGames(state.games.filter((g) => g.installed && !g.hidden && g.lastPlayed > 0), 'recent')[0]
    : undefined
  const heading =
    filter.shelf === 'all' ? t('nav.allGames')
    : filter.shelf === 'favorites' ? t('nav.favorites')
    : filter.shelf === 'hidden' ? t('nav.hidden')
    : filter.shelf.slice(2)

  return (
    <>
      {resume && (
        <section className="resume" aria-label={t('library.continue')}>
          <Art className="resume-art" src={resume.hero} title="" />
          <div className="resume-text">
            <h2>{resume.title}</h2>
            <p>{lastPlayedText(resume)}</p>
            <div className="row">
              <button className="btn primary" disabled={!!state.running[resume.id]} onClick={() => void attempt(() => window.obsidian.launch(resume.id))}>
                <Play fill="currentColor" /> {state.running[resume.id] ? t('common.playing') : t('library.resume')}
              </button>
              <button className="btn" onClick={() => onOpen(resume)}>{t('library.details')}</button>
            </div>
          </div>
        </section>
      )}

      <header className="bar">
        <h1>{heading} <small role="status">{formatNumber(games.length)}</small></h1>
        <label className="search">
          <Icon name="search" />
          <input ref={search} type="search" placeholder={t('library.searchHint')} aria-label={t('library.search')} value={filter.query} onChange={(e) => set({ query: e.target.value })} />
        </label>
        <button className="btn" onClick={onSearch}>{t('library.quickLaunch')} <kbd>{t('common.quickLaunchKeys')}</kbd></button>
      </header>
      {stores.length > 1 && (
        <div className="bar stores">
          <div className="chips" role="group" aria-label={t('library.store')}>
            {(['all', ...stores] as const).map((s) => (
              <button key={s} className="chip" aria-pressed={filter.store === s} onClick={() => set({ store: s })}>
                {s === 'all' ? t('library.allStores') : storeName(s)}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="bar controls">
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
          {(releases.years.length > 0 || filter.released) && (
            <select aria-label={t('library.released')} data-on={!!filter.released} value={filter.released} onChange={(e) => set({ released: e.target.value })}>
              <option value="">{t('library.yearAny')}</option>
              <optgroup label={t('library.decades')}><Choices list={releases.decades} chosen={filter.released.endsWith('s') ? filter.released : ''} label={(d) => t('library.decade', { year: d.slice(0, -1) })} /></optgroup>
              <optgroup label={t('library.years')}><Choices list={releases.years} chosen={filter.released.endsWith('s') ? '' : filter.released} /></optgroup>
            </select>
          )}
          {filtered && <button className="btn" onClick={clear}>{t('library.clearFilters')}</button>}
        </div>
        <label className="check">
          {t('library.sortBy')}
          <select value={filter.sort} onChange={(e) => set({ sort: e.target.value as SortId })}>
            {SORTS.map((id) => <option key={id} value={id}>{t(`sort.${id}`)}</option>)}
          </select>
        </label>
      </div>

      {Object.entries(state.scanErrors).map(([id, message]) => (
        <p key={id} className="notice">{t('library.scanFailed', { store: storeName(id as StoreId), error: message })}</p>
      ))}

      {games.length > 0 ? (
        <Grid games={games} state={state} returnTo={returnTo} onOpen={onOpen} />
      ) : (
        <Empty state={state} filter={filter} onAdd={onAdd} onClear={clear} />
      )}
    </>
  )
}

function lastPlayedText(g: Game): string {
  const when = agoPhrase(g.lastPlayed)
  return g.playtimeMin > 0
    ? t('library.lastPlayedTotal', { when, playtime: formatPlaytime(g.playtimeMin) })
    : t('library.lastPlayed', { when })
}

/** Options for a filter. The chosen one stays listed even if the last game that had it has gone. */
function Choices({ list, chosen, label }: { list: string[]; chosen: string; label?: (x: string) => string }): ReactNode {
  const all = chosen && !list.includes(chosen) ? [chosen, ...list] : list
  return all.map((x) => <option key={x} value={x}>{label ? label(x) : x}</option>)
}

const sameMetrics = (a: GridMetrics | null, b: GridMetrics): boolean =>
  !!a && a.columns === b.columns && a.rowHeight === b.rowHeight && a.viewHeight === b.viewHeight && a.scrolled === b.scrolled

/** The covers. In a large library only those near the visible part of the page exist. */
function Grid({ games, state, returnTo, onOpen }: Pick<Props, 'state' | 'returnTo' | 'onOpen'> & { games: Game[] }): ReactNode {
  const grid = useRef<HTMLUListElement>(null)
  const [metrics, setMetrics] = useState<GridMetrics | null>(null)
  const [menu, setMenu] = useState<{ game: Game; x: number; y: number } | null>(null)
  const restore = useRef<'scroll' | 'focus' | 'done'>(returnTo ? 'scroll' : 'done')
  const attempt = useAttempt()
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

  // Back from a game: the same spot, with that game focused.
  useLayoutEffect(() => {
    const page = grid.current?.closest('main')
    if (restore.current === 'done' || !returnTo || !page || (long && !metrics)) return
    const scrolling = restore.current === 'scroll'
    if (scrolling) {
      page.scrollTop = returnTo.scrollTop
      if (long) measure() // Draws the covers at that spot, which brings us back here to focus one.
    }
    const button = grid.current?.querySelector<HTMLElement>(`[data-game="${CSS.escape(returnTo.gameId)}"]`)
    button?.focus({ preventScroll: true })
    restore.current = button || !scrolling ? 'done' : 'focus'
  })

  const { first, end, before, after } = gridWindow(games.length, metrics)
  return (
    <ul
      ref={grid}
      className="grid"
      style={{ '--cover': `${state.settings.coverSize}px`, '--before': `${before}px`, '--after': `${after}px` } as CSSProperties}
    >
      {games.slice(first, end).map((g, i) => (
        <li key={g.id} aria-setsize={games.length} aria-posinset={first + i + 1}>
          <button
            className={`cover-button ${g.installed ? '' : 'away'}`}
            data-game={g.id}
            onClick={() => onOpen(g)}
            onContextMenu={(e: MouseEvent) => { e.preventDefault(); setMenu({ game: g, x: e.clientX, y: e.clientY }) }}
          >
            <Art className="cover" src={g.cover} title={g.title} />
            <span
              role="button"
              tabIndex={-1}
              className={`star-btn ${g.favorite ? 'starred' : ''}`}
              aria-label={g.favorite ? t('game.unfavorite') : t('game.favorite')}
              onClick={(e: MouseEvent) => { e.stopPropagation(); void attempt(() => window.obsidian.patchGame(g.id, { favorite: !g.favorite })) }}
            >
              <Icon name="favorite" />
            </span>
            {(state.running[g.id] || g.updateAvailable) && (
              <span className="flag">{state.running[g.id] ? t('common.playing') : t('library.updateFlag')}</span>
            )}
            <span className="cover-title">{g.title}</span>
            <span className="cover-sub">{g.installed ? storeName(g.store) : t('library.storeNotInstalled', { store: storeName(g.store) })}</span>
          </button>
        </li>
      ))}
      {menu && (
        <ContextMenu
          game={menu.game}
          running={!!state.running[menu.game.id]}
          x={menu.x}
          y={menu.y}
          onOpen={onOpen}
          onClose={() => setMenu(null)}
        />
      )}
    </ul>
  )
}

function Empty({ state, filter, onAdd, onClear }: { state: AppState; filter: Filter; onAdd: () => void; onClear: () => void }): ReactNode {
  if (state.scanning && !state.games.length) return <div className="empty"><p>{t('library.looking')}</p></div>
  if (!state.games.length) {
    return (
      <div className="empty">
        <p>{t('library.noGames')}</p>
        <button className="btn primary" onClick={onAdd}>{t('nav.addGame')}</button>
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
  if (filter.shelf === 'favorites') return <div className="empty"><p>{t('library.noFavorites')}</p></div>
  if (filter.shelf === 'hidden') return <div className="empty"><p>{t('library.noHidden')}</p></div>
  if (filter.shelf === 'all') return <div className="empty"><p>{t('library.allHidden')}</p></div>
  return <div className="empty"><p>{t('library.emptyCollection')}</p></div>
}
