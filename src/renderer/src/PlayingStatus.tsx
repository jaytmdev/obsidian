/** Everything that says a game is open now: on the library's banner, on the game's page and in the sidebar. */
import type { ReactNode } from 'react'
import { FRAME_READINGS, type ReadingId } from '../../shared/performance'
import type { AppState, Game, PlaySession } from '../../shared/types'
import { perLanguage, t } from './i18n'
import { Icon } from './Icon'
import './playing.css'
import { LivePlaytime, PlayClock } from './Playtime'
import { useReadings } from './readings'
import { readingName, readingPart, readingValue, sessionFacts, shortValue } from './readings-view'
import { StopButton, useStopGame } from './StopGame'

const clockTime = perLanguage((tag) => new Intl.DateTimeFormat(tag, { timeStyle: 'short' }))

/** The running games, the one opened last first. That is the one that is measured. */
export const openGames = ({ games, running, opened = {} }: Pick<AppState, 'games' | 'running' | 'opened'>): Game[] =>
  games.filter((g) => running[g.id] === 'running').sort((a, b) => (opened[b.id] ?? 0) - (opened[a.id] ?? 0))

/**
 * For the button that takes another one's place when a game opens or closes: the focus goes along, and isn't
 * taken from whatever else has it.
 */
export const focusWhenLost = (el: HTMLElement | null): void => {
  if (el && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true })
}

interface Props {
  game: Game
  state: AppState
  variant: 'banner' | 'page' | 'sidebar'
  stopInHero?: boolean
  onOpen?: (g: Game) => void
  /** More buttons for beside Stop, on the banner. */
  children?: ReactNode
}

const ON_BANNER: ReadingId[] = ['fps', 'gpu', 'cpu', 'ram']
const ON_PAGE: ReadingId[] = ['fps', 'low', 'frame', 'gpu', 'vram', 'temperature', 'cpu', 'gameCpu', 'ram']

export function PlayingStatus({ game, state, variant, stopInHero, onOpen, children }: Props): ReactNode {
  const stopper = useStopGame(state.running)
  const running = state.running[game.id] === 'running'
  const since = state.opened?.[game.id]
  const measured = variant !== 'sidebar' && running && state.settings.liveReadings !== false && openGames(state)[0]?.id === game.id
  const readings = useReadings(game.id, measured)
  const label = running ? t('common.playing') : t('game.starting')
  const dot = <i className="playing-dot" data-on={running || undefined} aria-hidden="true" />
  if (variant === 'sidebar') {
    const busy = stopper.stopping === game.id
    return (
      <div className="playing in-side" role="group" aria-label={`${label}: ${game.title}`}>
        <button className="playing-game" title={game.title} onClick={() => onOpen?.(game)}>
          <small>{dot}{label}<PlayClock id={game.id} before="· " /></small>
          <span>{game.title}</span>
        </button>
        <button className="playing-stop" aria-disabled={busy} aria-label={t('stop.title', { title: game.title })} title={t('stop.action')} onClick={() => !busy && stopper.ask(game)}>
          <Icon name="stop" />
        </button>
        {stopper.dialogs}
      </div>
    )
  }
  const { frames, blocked } = state.measuring ?? {}
  // Without the tool there is nothing to wait for, and Settings is where it is offered.
  const ids = (variant === 'page' ? ON_PAGE : ON_BANNER).filter((id) => !FRAME_READINGS.includes(id) || (frames !== 'missing' && frames !== undefined))
  const figure = (name: string, value: ReactNode): ReactNode => <div><dt>{name}</dt><dd>{value}</dd></div>
  return (
    <section className={`playing on-${variant}`} role="group" aria-label={label}>
      <div className="playing-head">
        <p className="playing-now">{dot}<b>{label}</b>{running && since !== undefined && <span>{t('playing.since', { time: clockTime().format(since) })}</span>}</p>
        {running && (
          <dl className="playing-times">
            {figure(t('game.thisSession'), <PlayClock id={game.id} />)}
            {figure(t('game.playtime'), <LivePlaytime game={game} />)}
          </dl>
        )}
        {variant === 'page' && !stopInHero && <StopButton game={game} stopper={stopper} main takesFocus />}
      </div>
      {/* The first figures take a moment, and nothing should jump when they come. */}
      {measured && (readings || !blocked) && (
        <dl className="playing-readings">
          {ids.map((id) => {
            const shown = readings ?? {}
            const part = readingPart(id, shown)
            return (
              <div key={id} title={id === 'vram' ? readingValue(id, shown) : undefined}>
                <dt>{readingName(id)}</dt>
                <dd>{shortValue(id, shown)}</dd>
                {variant === 'page' && part !== undefined && <i aria-hidden="true"><i style={{ width: `${part}%` }} /></i>}
              </div>
            )
          })}
        </dl>
      )}
      {variant === 'banner' && (
        <div className="row">
          {/* One that was only just started took the place of the button that did it. */}
          <StopButton game={game} stopper={stopper} main takesFocus={!running} />
          {children}
        </div>
      )}
      {variant === 'page' && measured && blocked && <p className="hint">{t('playing.blocked')}</p>}
      {variant === 'page' && measured && frames === 'refused' && <p className="hint">{t('overlay.refused')}</p>}
      {stopper.dialogs}
    </section>
  )
}

/** The open games, low in the sidebar. */
export function PlayingNow({ state, onOpen }: { state: AppState; onOpen: (g: Game) => void }): ReactNode {
  return openGames(state).slice(0, 2).map((g) => <PlayingStatus key={g.id} game={g} state={state} variant="sidebar" onOpen={onOpen} />)
}

/** What was measured in a session, under its date. */
export function SessionFacts({ session: s }: { session: PlaySession }): ReactNode {
  if (!s.performance) return null
  return <small className="session-facts">{sessionFacts(s.performance, s.seconds ?? s.minutes * 60).join(' · ')}</small>
}
