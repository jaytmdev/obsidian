import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import type { AppState, Game, StoreId, TrophyOverview } from '../../shared/types'
import './hubs.css'
import { formatDateTime, formatNumber, formatPercent, storeName, t } from './i18n'
import { Icon } from './Icon'
import { EmptyState, PageHeader, Panel, Ring, Segmented, TrophyCard, Waiting } from './kit'
import type { Place } from './LibraryPage'
import { Pager } from './Pager'
import { useReturnTo } from './return-to'
import {
  closest, findRows, latest, rowsOf, showCounts, TROPHY_SORTS, trophyShare, trophyTotals, type TrophyRow, type TrophyShow, type TrophySort
} from './trophies'
import { Art } from './ui'

const PAGE = 30
const LATEST = 6
/** While Obsidian fills in games one after the other, the page is drawn again this often at most. */
const RELOAD_MS = 1500

const SHOW_TEXTS = {
  all: 'trophies.all', started: 'trophies.inProgress', completed: 'trophies.completed', untouched: 'trophies.untouched'
} as const satisfies Record<TrophyShow, string>
const SORT_TEXTS = {
  closest: 'trophies.closest', remaining: 'trophies.sortRemaining', recent: 'trophies.sortRecent', unlocked: 'trophies.sortUnlocked', title: 'sort.title'
} as const satisfies Record<TrophySort, string>

/** One game's share, with its cover. The whole of it opens the game. */
function GameTrophies({ row, onOpen }: { row: TrophyRow & { game: Game }; onOpen: (g: Game) => void }): ReactNode {
  const { game, unlocked, total, lastAt } = row
  const percent = trophyShare(row)
  return (
    <button className="trophy-game" data-game={game.id} onClick={() => onOpen(game)}>
      <Art className="thumb" src={game.cover} title="" />
      <span className="trophy-game-text">
        <b className="clip">{game.title}</b>
        <small className="clip">{storeName(game.store)}{lastAt !== undefined && ` · ${t('achievements.unlockedOn', { when: formatDateTime(lastAt) })}`}</small>
      </span>
      <span className="trophy-count">{t('achievements.progress', { unlocked, total })}</span>
      <Ring percent={percent}>{formatPercent(percent)}</Ring>
      <progress max={total} value={unlocked} aria-label={t('achievements.title')} />
    </button>
  )
}

/** The page once its figures are there, apart from how they are fetched. */
export function Trophies({ found, games, onOpen }: { found: TrophyOverview; games: Game[]; onOpen: (g: Game) => void }): ReactNode {
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<TrophyShow>('all')
  const [store, setStore] = useState<StoreId | ''>('')
  const [sort, setSort] = useState<TrophySort>('recent')
  const [offset, setOffset] = useState(0)
  const library = useMemo(() => new Map(games.map((g) => [g.id, g])), [games])
  const rows = useMemo(() => rowsOf(found.games, library), [found, library])
  const listed = useMemo(() => rows.filter((r): r is TrophyRow & { game: Game } => !!r.game && !r.game.hidden), [rows])
  const stores = useMemo(() => [...new Set(listed.map((r) => r.game.store))].sort((a, b) => storeName(a).localeCompare(storeName(b))), [listed])
  const scoped = useMemo(() => store ? listed.filter((r) => r.game.store === store) : listed, [listed, store])
  const matching = useMemo(() => findRows(scoped, query, show, sort) as (TrophyRow & { game: Game })[], [scoped, query, show, sort])
  if (!rows.length) return <EmptyState icon={<Icon name="trophy" />}>{t('trophies.none')}</EmptyState>

  const totals = trophyTotals(rows)
  const near = closest(listed) as (TrophyRow & { game: Game })[]
  const recent = latest(found.recent, library, LATEST)
  const counts = showCounts(scoped)
  const start = offset < matching.length ? offset : 0
  const tile = (label: string, value: string): ReactNode => <div><dt>{label}</dt><dd>{value}</dd></div>
  return (
    <>
      <Panel className="trophy-totals">
        <span className="trophy-cup"><Icon name="trophy" /></span>
        <dl className="facts">
          {tile(t('achievements.unlocked'), t('achievements.progress', { unlocked: totals.unlocked, total: totals.total }))}
          {tile(t('trophies.gamesCompleted'), formatNumber(totals.completed))}
          {tile(t('trophies.gamesStarted'), formatNumber(totals.started))}
        </dl>
        <progress max={totals.total} value={totals.unlocked} aria-label={t('achievements.title')} />
        {rows.some((r) => !r.game) && <p className="hint">{t('trophies.alsoGone')}</p>}
      </Panel>
      {recent.length > 0 && (
        <section className="hub-part">
          <h2>{t('trophies.latest')}</h2>
          <ul className="trophies">
            {recent.map(({ game, achievement }) => (
              <TrophyCard key={`${game.id} ${achievement.id}`} achievement={achievement}>
                <button className="link inline clip" onClick={() => onOpen(game)}>{game.title}</button>
              </TrophyCard>
            ))}
          </ul>
        </section>
      )}
      {near.length > 0 && (
        <section className="hub-part">
          <h2>{t('trophies.closest')}</h2>
          <ul className="trophy-near">
            {near.map((r) => (
              <li key={r.gameId} className="card">
                <button className="link clip" onClick={() => onOpen(r.game)}>{r.game.title}</button>
                <progress max={r.total} value={r.unlocked} aria-label={t('achievements.title')} />
                <small>{t('trophies.left', { count: r.total - r.unlocked })}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="hub-part">
        <h2>{t('trophies.games')}</h2>
        <div className="hub-bar">
          <input
            type="search" aria-label={t('library.search')} placeholder={t('library.searchHint')} maxLength={FILTER_TEXT_MAX} value={query}
            onChange={(e) => { setQuery(e.target.value); setOffset(0) }}
          />
          <Segmented
            label={t('trophies.show')}
            choices={(Object.keys(SHOW_TEXTS) as TrophyShow[]).map((id) => ({ id, name: t(SHOW_TEXTS[id]), count: formatNumber(counts[id]) }))}
            current={show}
            onChoose={(id) => { setShow(id); setOffset(0) }}
          />
          {(stores.length > 1 || store) && (
            <select aria-label={t('library.store')} value={store} onChange={(e) => { setStore(e.target.value as StoreId | ''); setOffset(0) }}>
              <option value="">{t('library.allStores')}</option>
              {(store && !stores.includes(store) ? [...stores, store] : stores).map((id) => <option key={id} value={id}>{storeName(id)}</option>)}
            </select>
          )}
          <select aria-label={t('library.sortBy')} value={sort} onChange={(e) => { setSort(e.target.value as TrophySort); setOffset(0) }}>
            {TROPHY_SORTS.map((id) => <option key={id} value={id}>{t(SORT_TEXTS[id])}</option>)}
          </select>
        </div>
        {matching.length
          ? <ul className="trophy-games">{matching.slice(start, start + PAGE).map((r) => <li key={r.gameId}><GameTrophies row={r} onOpen={onOpen} /></li>)}</ul>
          : <p className="hint" role="status">{t('library.noMatches')}</p>}
        <Pager start={start} size={PAGE} count={matching.length} jump={setOffset} />
      </section>
    </>
  )
}

/** What the page showed last, so that it is there at once next time, while the newest is read. */
let kept: TrophyOverview | null = null

export function TrophiesPage({ state, returnTo, onOpen }: { state: AppState; returnTo: Place | null; onOpen: (g: Game) => void }): ReactNode {
  const [found, setFound] = useState<TrophyOverview | null>(kept)
  const [failed, setFailed] = useState(false)
  /** Counts up to read it again. */
  const [round, setRound] = useState(0)
  useReturnTo(returnTo, !!found)
  useEffect(() => {
    let current = true
    // Not through useAttempt: nobody asked for anything yet, so a failure is told here.
    window.obsidian.getTrophies().then(
      (next) => {
        if (!current) return
        kept = next
        setFound(next)
        setFailed(false)
      },
      (error: unknown) => {
        console.error('Could not load the trophies', error)
        if (current) setFailed(true)
      }
    )
    return () => { current = false }
  }, [round])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = window.obsidian.onAchievements(() => {
      timer ??= setTimeout(() => {
        timer = undefined
        setRound((n) => n + 1)
      }, RELOAD_MS)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [])
  return (
    <div className="page hub">
      <PageHeader title={t('nav.trophies')} about={t('trophies.about')} />
      {failed && (
        <div className="row">
          <span role="alert">{t('trophies.readFailed')}</span>
          <button className="btn" onClick={() => setRound((n) => n + 1)}>{t('common.tryAgain')}</button>
        </div>
      )}
      {!found && !failed && <Waiting className="trophy-games" count={9} />}
      {found && <Trophies found={found} games={state.games} onOpen={onOpen} />}
    </div>
  )
}
