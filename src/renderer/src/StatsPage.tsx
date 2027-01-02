import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import type { AppState, Game, History, StoreId } from '../../shared/types'
import { formatNumber, formatDateTime, formatPercent, perLanguage, storeName, t } from './i18n'
import { Icon } from './Icon'
import { EmptyState, PageHeader, Panel, Segmented, Waiting } from './kit'
import type { Place } from './LibraryPage'
import { useReturnTo } from './return-to'
import { Pager } from './Pager'
import { SessionFacts } from './PlayingStatus'
import { formatSession } from './Playtime'
import { sessionList, sessionStores } from './session-list'
import { ACTIVITY_RANGES, activityFor, activityStart, indexActivity, localDay, type ActivityRange } from './stats-activity'
import './stats.css'
import { Art, Confirm, useAttempt } from './ui'
import {
  formatPlaytime, neverPlayed, playedIn, playtimeByGenre, playtimeByStore, topGames
} from './view'

const RECENT = 20
const RECENT_OF_GAME = 5

const dayLabel = perLanguage((tag) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short' }))
const monthLabel = perLanguage((tag) => new Intl.DateTimeFormat(tag, { month: 'short', year: 'numeric' }))
const fullDate = perLanguage((tag) => new Intl.DateTimeFormat(tag, { dateStyle: 'long' }))

/** The whole history as it was read last, so that the page is there at once while the newest is read. */
let kept: History | null = null

/** The play history, read again each time a game opens or closes. */
function useHistory(state: AppState, gameId?: string): [History | null, () => void, boolean] {
  const [failed, setFailed] = useState(false)
  const [history, setHistory] = useState<History | null>(gameId ? null : kept)
  const [round, setRound] = useState(0)
  const open = Object.keys(state.running).sort().join('\n')
  useEffect(() => {
    let current = true
    setFailed(false)
    // Not through useAttempt, which would take away the message of a start that has just failed.
    window.obsidian.getHistory(gameId).then(
      (next) => {
        if (!current) return
        if (!gameId) kept = next
        setHistory(next)
      },
      (error: unknown) => {
        if (!current) return
        console.error("Could not load play history", error)
        setHistory(null)
        setFailed(true)
      }
    )
    return () => { current = false }
  }, [open, gameId, round])
  return [history, () => setRound((n) => n + 1), failed]
}

function RetryHistory({ retry }: { retry: () => void }): ReactNode {
  return (
    <div className="row">
      <span role="alert">{t('stats.readFailed')}</span>
      <button className="btn" onClick={retry}>{t('common.tryAgain')}</button>
    </div>
  )
}

const RANGES = { '7d': 'stats.sevenDays', '30d': 'stats.days', '90d': 'stats.ninetyDays', '12m': 'stats.months' } as const

interface JournalView {
  query: string
  longest: boolean
  store: StoreId | ''
  date: ActivityRange | ''
  offset: number
}

const JOURNAL_DEFAULT: JournalView = { query: '', longest: false, store: '', date: '', offset: 0 }
const DEFAULT_VIEW = { activity: '30d' as ActivityRange, journal: JOURNAL_DEFAULT }
let keptView = DEFAULT_VIEW

export function StatsPage({ state, returnTo, onOpen }: { state: AppState; returnTo: Place | null; onOpen: (g: Game) => void }): ReactNode {
  const attempt = useAttempt()
  const [history, reload, failed] = useHistory(state)
  const [view, setView] = useState(() => returnTo ? keptView : DEFAULT_VIEW)
  const [clearing, setClearing] = useState(false)
  useReturnTo(returnTo, !!history)
  useEffect(() => { keptView = view }, [view])
  const index = useMemo(() => history && indexActivity(history), [history])
  const { games } = state
  const byId = useMemo(() => new Map(games.map((g) => [g.id, g])), [games])
  const lifetime = useMemo(() => ({
    unplayed: neverPlayed(games), top: topGames(games), time: games.reduce((sum, g) => sum + g.playtimeMin, 0),
    stores: playtimeByStore(games), genres: playtimeByGenre(games)
  }), [games])
  const today = localDay(Date.now())
  if (!history || !index) return <div className="page"><h1>{t('stats.title')}</h1>{failed ? <RetryHistory retry={reload} /> : <Waiting className="stats-lists" count={3} />}</div>

  const { perDay } = index
  const nothing = !perDay.size
  const name = (g: Game | undefined): ReactNode =>
    g ? <button className="link" data-game={g.id} onClick={() => onOpen(g)}>{g.title}</button> : t('stats.removedGame')
  const gameLabel = (g: Game): ReactNode => <span className="named"><Art className="thumb" src={g.cover} title="" />{name(g)}</span>
  const tile = (label: string, value: string): ReactNode => <div><dt>{label}</dt><dd>{value}</dd></div>
  return (
    <div className="page">
      <PageHeader title={t('stats.title')} about={`${t('stats.since', { date: fullDate().format(history.since) })} ${t('stats.sources')}`} />
      <dl className="stat-strip">
        {tile(t('stats.week'), formatPlaytime(playedIn('week', perDay, today)))}
        {tile(t('stats.month'), formatPlaytime(playedIn('month', perDay, today)))}
        {tile(t('stats.year'), formatPlaytime(playedIn('year', perDay, today)))}
        {tile(t('stats.allTime'), formatPlaytime(lifetime.time))}
        {lifetime.unplayed.total > 0 && tile(t('stats.unplayed'), formatPercent((lifetime.unplayed.count / lifetime.unplayed.total) * 100))}
      </dl>
      {nothing ? <div className="card"><EmptyState icon={<Icon name="stats" />}>{t('stats.none')}</EmptyState></div> : (
        <PlayActivity index={index} games={byId} today={today} since={history.since} range={view.activity} gameLabel={gameLabel}
          onRange={(activity) => setView((v) => ({ ...v, activity }))} />
      )}
      <div className="stats-lists">
        <Ranking heading={t('stats.top')} rows={lifetime.top.map((g) => ({ key: g.id, label: gameLabel(g), minutes: g.playtimeMin }))} />
        <Ranking heading={t('stats.byStore')} rows={lifetime.stores.map((s) => ({ key: s.name, label: storeName(s.name as StoreId), minutes: s.minutes }))} />
        <Ranking heading={t('stats.byGenre')} rows={lifetime.genres.map((s) => ({ key: s.name, label: s.name, minutes: s.minutes }))} />
      </div>
      <SessionJournal history={history} games={byId} today={today} view={view.journal} name={name}
        onChange={(journal) => setView((v) => ({ ...v, journal }))} />
      {!nothing && <div className="row"><button className="btn danger" onClick={() => setClearing(true)}>{t('stats.clear')}</button></div>}
      {clearing && (
        <Confirm
          title={t('stats.clearTitle')}
          body={t('stats.clearBody')}
          action={t('stats.clear')}
          onConfirm={() => void attempt(() => window.obsidian.clearHistory()).then(reload)}
          onClose={() => setClearing(false)}
        />
      )}
    </div>
  )
}

export function SessionJournal({ history, games, today, view, name, onChange }: {
  history: History; games: ReadonlyMap<string, Game>; today: number; view: JournalView
  name: (game: Game | undefined) => ReactNode; onChange: (view: JournalView) => void
}): ReactNode {
  const { query, longest, store, date, offset } = view
  const stores = useMemo(() => sessionStores(history, games).sort((a, b) => storeName(a).localeCompare(storeName(b))), [history, games])
  const hasSessions = useMemo(() => history.sessions.some((s) => !games.get(s.gameId)?.hidden), [history, games])
  const { list, minutes } = useMemo(() => sessionList(history, games, query, longest, {
    ...(store && { store }),
    ...(date && { from: activityStart(date, today), before: localDay(today, 1) })
  }), [history, games, query, longest, store, date, today])
  const start = Math.min(offset, Math.max(0, Math.floor((list.length - 1) / RECENT) * RECENT))
  const filtered = !!(query.trim() || store || date || longest)
  const change = (next: Partial<JournalView>): void => onChange({ ...view, offset: 0, ...next })
  if (!hasSessions) {
    if (!history.days.length) return null
    return <Panel title={t('stats.recent')} className="stats-part"><p className="hint">{t('stats.noDetailedSessions')}</p></Panel>
  }
  return (
    <Panel title={t('stats.recent')} about={t('stats.sessionSources')} className="stats-part">
      <div className="stats-filters">
        <input type="search" aria-label={t('library.search')} placeholder={t('library.searchHint')} maxLength={FILTER_TEXT_MAX}
          value={query} onChange={(e) => change({ query: e.target.value })} />
        <select aria-label={t('stats.sessionRange')} value={date} onChange={(e) => change({ date: e.target.value as ActivityRange | '' })}>
          <option value="">{t('stats.allSessions')}</option>
          {ACTIVITY_RANGES.map((id) => <option key={id} value={id}>{t(RANGES[id])}</option>)}
        </select>
        <select aria-label={t('library.store')} value={store} onChange={(e) => change({ store: e.target.value as StoreId | '' })}>
          <option value="">{t('library.allStores')}</option>
          {(store && !stores.includes(store) ? [...stores, store] : stores).map((id) => <option key={id} value={id}>{storeName(id)}</option>)}
        </select>
        <label className="check">
          <input type="checkbox" checked={longest} onChange={(e) => change({ longest: e.target.checked })} />
          {t('stats.longestFirst')}
        </label>
        {filtered && <button className="btn small" onClick={() => onChange(JOURNAL_DEFAULT)}>{t('library.clearFilters')}</button>}
      </div>
      <div className="row wrap">
        <span className="grow" role="status">{list.length ? t('stats.matched', { count: list.length, time: formatPlaytime(minutes) }) : t('stats.noMatchingSessions')}</span>
        <Pager start={start} size={RECENT} count={list.length} jump={(offset) => change({ offset })} />
      </div>
      {list.length > 0 && (
        <table className="session-table" aria-label={t('stats.recent')}>
          <thead><tr><th scope="col">{t('column.game')}</th><th scope="col">{t('stats.sessionStarted')}</th><th scope="col" className="num">{t('column.playtime')}</th></tr></thead>
          <tbody>
            {list.slice(start, start + RECENT).map((s) => {
              const game = games.get(s.gameId)
              return (
                <tr key={`${s.gameId} ${s.start} ${s.end}`}>
                  <td>{name(game)}{game && <small className="session-store">{storeName(game.store)}</small>}</td>
                  <td>{formatDateTime(s.start)}<SessionFacts session={s} /></td>
                  <td className="num">{formatSession(s)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

export function PlayActivity({ index, games, today, since, range, gameLabel, onRange }: {
  index: ReturnType<typeof indexActivity>; games: ReadonlyMap<string, Game>; today: number; since: number; range: ActivityRange
  gameLabel: (game: Game) => ReactNode; onRange: (range: ActivityRange) => void
}): ReactNode {
  const [pointed, setPointed] = useState<{ time: number; x: number } | null>(null)
  const data = useMemo(() => activityFor(index, range, today, since, games), [index, games, today, since, range])
  const { bars, summary, previous, top } = data
  const label = (time: number): string => (range === '12m' ? monthLabel() : dayLabel()).format(time)
  const bucketLabel = ({ time, through }: (typeof bars)[number]): string =>
    range === '90d' && through > time ? dayLabel().formatRange(time, through) : label(time)
  const most = Math.max(...bars.map((b) => b.minutes))
  const under = pointed && bars.find((b) => b.time === pointed.time)
  return (
    <Panel title={t('stats.activity')} about={t('stats.activitySources')} className="stats-part stats-activity">
      <Segmented label={t('stats.activityRange')} current={range} choices={ACTIVITY_RANGES.map((id) => ({ id, name: t(RANGES[id]) }))}
        onChoose={(id) => { setPointed(null); onRange(id) }} />
      {summary.active ? (
        <div className="stats-activity-layout">
          <div className="stats-activity-chart">
            <dl className="facts" aria-live="polite">
              <div><dt>{t('column.playtime')}</dt><dd>{formatPlaytime(summary.total)}</dd></div>
              <div><dt>{t('stats.active')}</dt><dd>{formatNumber(summary.active)}</dd></div>
              <div><dt>{t('stats.average')}</dt><dd>{formatPlaytime(summary.average)}</dd></div>
              <div><dt>{t('stats.longest')}</dt><dd>{formatNumber(summary.longest)}</dd></div>
              <div><dt>{t('stats.gamesPlayed')}</dt><dd>{formatNumber(data.games)}</dd></div>
            </dl>
            <p className="hint" role="status">{previous
              ? t('stats.precedingTime', { days: previous.days, time: formatPlaytime(previous.minutes) })
              : t('stats.noComparison')}</p>
            {/* For the eye only. The table after it says the same. */}
            <div className="play-chart" aria-hidden="true">
              <small>{formatPlaytime(most)}</small>
              <div className="play-bars" onMouseLeave={() => setPointed(null)}>
                {bars.map((b) => (
                  <span key={b.time} onMouseEnter={({ currentTarget: el }) => setPointed({ time: b.time, x: el.offsetLeft + el.offsetWidth / 2 })}>
                    <i style={{ height: b.minutes ? `max(3px, ${(b.minutes / most) * 100}%)` : 0 }} />
                  </span>
                ))}
              </div>
              <div className="play-ends"><small>{label(bars[0]!.time)}</small><small>{label(bars.at(-1)!.through)}</small></div>
              {under && (
                <div className="drive-tip" style={{ left: `clamp(70px, ${pointed.x}px, calc(100% - 70px))` }}>
                  <b>{formatPlaytime(under.minutes)}</b>
                  <small>{bucketLabel(under)}</small>
                </div>
              )}
            </div>
            <table className="unseen">
              <caption>{t(RANGES[range])}</caption>
              <tbody>
                {bars.map((b) => <tr key={b.time}><th scope="row">{bucketLabel(b)}</th><td>{formatPlaytime(b.minutes)}</td></tr>)}
              </tbody>
            </table>
          </div>
          <section className="stats-leaders">
            <h3>{t('stats.periodLeaders')}</h3>
            {top.length
              ? <RankingList rows={top.map(({ game, minutes }) => ({ key: game.id, label: gameLabel(game), minutes }))} />
              : <p className="hint">{t('stats.noPeriodGames')}</p>}
          </section>
        </div>
      ) : (
        <div role="status"><EmptyState icon={<Icon name="stats" />}>{t('stats.emptyPeriod')}</EmptyState></div>
      )}
    </Panel>
  )
}

interface RankingRow { key: string; label: ReactNode; minutes: number }

function RankingList({ rows }: { rows: RankingRow[] }): ReactNode {
  return (
    <ol className="ranking">
      {rows.map((r) => (
        <li key={r.key}>
          <span className="clip">{r.label}</span>
          <span>{formatPlaytime(r.minutes)}</span>
          <i aria-hidden="true" style={{ width: `${(r.minutes / rows[0]!.minutes) * 100}%` }} />
        </li>
      ))}
    </ol>
  )
}

function Ranking({ heading, rows }: { heading: string; rows: RankingRow[] }): ReactNode {
  if (!rows.length) return null
  return <Panel title={heading} className="stats-part"><RankingList rows={rows} /></Panel>
}

/** The last few times a game was open, for its own page. */
export function GameSessions({ game, state }: { game: Game; state: AppState }): ReactNode {
  const [history, reload, failed] = useHistory(state, game.id)
  const list = history?.sessions.slice(-RECENT_OF_GAME).reverse() ?? []
  const most = Math.max(...list.map((s) => s.minutes), 1)
  return (
    <section className="card">
      <h2>{t('game.sessions')}</h2>
      {failed ? <RetryHistory retry={reload} /> : list.length ? (
        <ul className="game-sessions">
          {list.map((s) => (
            <li key={s.start}>
              <span>{formatDateTime(s.start)}<SessionFacts session={s} /></span><b>{formatSession(s)}</b>
              <i aria-hidden="true" style={{ width: `${(s.minutes / most) * 100}%` }} />
            </li>
          ))}
        </ul>
      ) : history && <EmptyState icon={<Icon name="clock" />}>{t('game.noSessions')}</EmptyState>}
    </section>
  )
}
