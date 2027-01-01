import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppState, Game, History, StoreId } from '../../shared/types'
import { activity } from './activity'
import { formatNumber, formatDateTime, formatPercent, perLanguage, storeName, t } from './i18n'
import { Icon } from './Icon'
import { EmptyState, PageHeader, Segmented, Waiting } from './kit'
import type { Place } from './LibraryPage'
import { useReturnTo } from './return-to'
import { Pager } from './Pager'
import { SessionFacts } from './PlayingStatus'
import { formatSession } from './Playtime'
import { sessionList } from './session-list'
import './stats.css'
import { Art, Confirm, useAttempt } from './ui'
import {
  formatPlaytime, lastDays, lastMonths, minutesPerDay, neverPlayed, playedIn, playtimeByGenre, playtimeByStore, topGames, type PlayBar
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
        if (!gameId) kept = next
        if (current) setHistory(next)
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

export function StatsPage({ state, returnTo, onOpen }: { state: AppState; returnTo: Place | null; onOpen: (g: Game) => void }): ReactNode {
  const attempt = useAttempt()
  const [history, reload, failed] = useHistory(state)
  const [query, setQuery] = useState('')
  const [longest, setLongest] = useState(false)
  const [offset, setOffset] = useState(0)
  const [clearing, setClearing] = useState(false)
  useReturnTo(returnTo, !!history)
  const perDay = useMemo(() => history && minutesPerDay(history), [history])
  if (!history || !perDay) return <div className="page"><h1>{t('stats.title')}</h1>{failed ? <RetryHistory retry={reload} /> : <Waiting className="stats-lists" count={3} />}</div>

  const { games } = state
  const byId = new Map(games.map((g) => [g.id, g]))
  const unplayed = neverPlayed(games)
  const top = topGames(games)
  const { list, minutes } = sessionList(history, byId, query, longest)
  const start = offset < list.length ? offset : 0
  const recent = list.slice(start, start + RECENT)
  const nothing = !perDay.size
  const name = (g: Game | undefined): ReactNode =>
    g ? <button className="link" data-game={g.id} onClick={() => onOpen(g)}>{g.title}</button> : t('stats.removedGame')
  const tile = (label: string, value: string): ReactNode => <div><dt>{label}</dt><dd>{value}</dd></div>
  return (
    <div className="page">
      <PageHeader title={t('stats.title')} about={`${t('stats.since', { date: fullDate().format(history.since) })} ${t('stats.sources')}`} />
      <dl className="stat-strip">
        {tile(t('stats.week'), formatPlaytime(playedIn('week', perDay)))}
        {tile(t('stats.month'), formatPlaytime(playedIn('month', perDay)))}
        {tile(t('stats.year'), formatPlaytime(playedIn('year', perDay)))}
        {tile(t('stats.allTime'), formatPlaytime(games.reduce((sum, g) => sum + g.playtimeMin, 0)))}
        {unplayed.total > 0 && tile(t('stats.unplayed'), formatPercent((unplayed.count / unplayed.total) * 100))}
      </dl>
      {nothing ? <div className="card"><EmptyState icon={<Icon name="stats" />}>{t('stats.none')}</EmptyState></div> : <PlayChart perDay={perDay} />}
      <div className="stats-lists">
        <Ranking heading={t('stats.top')} rows={top.map((g) => ({ key: g.id, label: <span className="named"><Art className="thumb" src={g.cover} title="" />{name(g)}</span>, minutes: g.playtimeMin }))} />
        <Ranking heading={t('stats.byStore')} rows={playtimeByStore(games).map((s) => ({ key: s.name, label: storeName(s.name as StoreId), minutes: s.minutes }))} />
        <Ranking heading={t('stats.byGenre')} rows={playtimeByGenre(games).map((s) => ({ key: s.name, label: s.name, minutes: s.minutes }))} />
      </div>
      {(list.length > 0 || query) && (
        <section className="card stats-part">
          <div className="row wrap">
            <h2 className="grow">{t('stats.recent')}</h2>
            <input type="search" aria-label={t('library.search')} placeholder={t('library.searchHint')} value={query}
              onChange={e => { setQuery(e.target.value); setOffset(0) }} />
            <label className="check">
              <input type="checkbox" checked={longest} onChange={e => { setLongest(e.target.checked); setOffset(0) }} />
              {t('stats.longestFirst')}
            </label>
          </div>
          <div className="row wrap">
            <span className="grow" role="status">{list.length ? t('stats.matched', { count: list.length, time: formatPlaytime(minutes) }) : t('library.noMatches')}</span>
            <Pager start={start} size={RECENT} count={list.length} jump={setOffset} />
          </div>
          <table>
            <tbody>
              {recent.map((s) => (
                <tr key={`${s.gameId} ${s.start}`}>
                  <td>{name(byId.get(s.gameId))}</td>
                  <td>{formatDateTime(s.start)}<SessionFacts session={s} /></td>
                  <td className="num">{formatSession(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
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

function PlayChart({ perDay }: { perDay: Map<string, number> }): ReactNode {
  const [by, setBy] = useState<'days' | 'months'>('days')
  const [pointed, setPointed] = useState<{ time: number; x: number } | null>(null)
  const now = Date.now()
  const bars: PlayBar[] = by === 'days' ? lastDays(perDay, now) : lastMonths(perDay, now)
  const summary = activity(perDay, bars[0]!.time, now)
  const label = (time: number): string => (by === 'days' ? dayLabel() : monthLabel()).format(time)
  const most = Math.max(...bars.map((b) => b.minutes))
  const under = pointed && bars.find((b) => b.time === pointed.time)
  return (
    <section className="card stats-part">
      <Segmented label={t('stats.title')} current={by} onChoose={setBy} choices={[{ id: 'days', name: t('stats.days') }, { id: 'months', name: t('stats.months') }]} />
      <dl className="facts" aria-live="polite">
        <div><dt>{t('column.playtime')}</dt><dd>{formatPlaytime(summary.total)}</dd></div>
        <div><dt>{t('stats.active')}</dt><dd>{formatNumber(summary.active)}</dd></div>
        <div><dt>{t('stats.average')}</dt><dd>{summary.active ? formatPlaytime(summary.average) : '–'}</dd></div>
        <div><dt>{t('stats.longest')}</dt><dd>{formatNumber(summary.longest)}</dd></div>
      </dl>
      {/* For the eye only. The table after it says the same. */}
      <div className="play-chart" aria-hidden="true">
        <small>{most > 0 ? formatPlaytime(most) : ''}</small>
        <div className="play-bars" onMouseLeave={() => setPointed(null)}>
          {bars.map((b) => (
            <span key={b.time} onMouseEnter={({ currentTarget: el }) => setPointed({ time: b.time, x: el.offsetLeft + el.offsetWidth / 2 })}>
              <i style={{ height: b.minutes ? `max(3px, ${(b.minutes / most) * 100}%)` : 0 }} />
            </span>
          ))}
        </div>
        <div className="play-ends"><small>{label(bars[0]!.time)}</small><small>{label(bars.at(-1)!.time)}</small></div>
        {under && (
          <div className="drive-tip" style={{ left: `clamp(70px, ${pointed.x}px, calc(100% - 70px))` }}>
            <b>{formatPlaytime(under.minutes)}</b>
            <small>{label(under.time)}</small>
          </div>
        )}
      </div>
      <table className="unseen">
        <caption>{t(by === 'days' ? 'stats.days' : 'stats.months')}</caption>
        <tbody>
          {bars.map((b) => <tr key={b.time}><th scope="row">{label(b.time)}</th><td>{formatPlaytime(b.minutes)}</td></tr>)}
        </tbody>
      </table>
    </section>
  )
}

function Ranking({ heading, rows }: { heading: string; rows: { key: string; label: ReactNode; minutes: number }[] }): ReactNode {
  if (!rows.length) return null
  return (
    <section className="card stats-part">
      <h2>{heading}</h2>
      <ol className="ranking">
        {rows.map((r) => (
          <li key={r.key}>
            <span className="clip">{r.label}</span>
            <span>{formatPlaytime(r.minutes)}</span>
            <i aria-hidden="true" style={{ width: `${(r.minutes / rows[0]!.minutes) * 100}%` }} />
          </li>
        ))}
      </ol>
    </section>
  )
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
