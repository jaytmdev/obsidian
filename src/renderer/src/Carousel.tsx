import { ChevronLeft, ChevronRight, Clock, Gamepad2, History, Pause, Play, RefreshCw, Sparkles, Star, Trophy, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { isNear, pickSlides, stepTo, swipe, type Reason, type Slide } from './carousel'
import './carousel.css'
import { t } from './i18n'
import { PlayClock } from './Playtime'
import { seenCounts } from './seen-counts'
import type { PlainKey } from './shortcuts'
import { StopButton, type Stopper } from './StopGame'
import { ThemeArt } from './ThemeArt'
import { Art, FavoriteButton, useAttempt } from './ui'
import { agoPhrase, formatPlaytime } from './view'

const STAY_MS = 8000

const WHY: Record<Reason, { text: PlainKey; icon: LucideIcon }> = {
  playing: { text: 'common.playing', icon: Gamepad2 },
  continue: { text: 'library.continue', icon: Play },
  update: { text: 'carousel.update', icon: RefreshCw },
  back: { text: 'carousel.back', icon: History },
  almost: { text: 'carousel.almost', icon: Trophy },
  favorite: { text: 'carousel.favorite', icon: Star },
  unplayed: { text: 'carousel.unplayed', icon: Sparkles },
  added: { text: 'carousel.added', icon: Sparkles },
  top: { text: 'carousel.top', icon: Clock }
}

/** One day's choice for as long as Obsidian is open, wherever the user has been meanwhile. */
const opened = Date.now()
const seed = new Date(opened).toDateString()
let shown: Slide[] = []
let last = ''
/** Once it was moved by hand or stopped, it stays still until it is told otherwise. */
let stopped = false

function lastPlayedText(g: Game): string {
  if (!g.lastPlayed) return ''
  const when = agoPhrase(g.lastPlayed)
  return g.playtimeMin > 0
    ? t('library.lastPlayedTotal', { when, playtime: formatPlaytime(g.playtimeMin) })
    : t('library.lastPlayed', { when })
}

const calm = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface Props {
  state: AppState
  stopper: Stopper
  onOpen: (g: Game) => void
}

export function Carousel({ state, stopper, onOpen }: Props): ReactNode {
  const attempt = useAttempt()
  const { games, running } = state
  const slides = useMemo(() => {
    shown = pickSlides(games, { running, achievements: seenCounts, now: opened, seed }, shown)
    return shown
  }, [games, running])
  const [current, setCurrent] = useState(last)
  const [paused, setPaused] = useState(() => stopped || calm())
  /** The pointer or the focus is on it. */
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hidden, setHidden] = useState(document.hidden)
  const strip = useRef<HTMLDivElement>(null)
  const from = useRef<{ x: number; y: number } | null>(null)
  const playing = Object.keys(running).length > 0
  const at = Math.max(0, slides.findIndex((s) => s.id === current))
  const moving = !paused && !playing && !hidden && slides.length > 1
  const byId = new Map(games.map((g) => [g.id, g]))

  const show = (i: number): void => {
    last = slides[i]?.id ?? ''
    setCurrent(last)
  }
  const pause = (on: boolean): void => {
    stopped = on
    setPaused(on)
  }
  /** By hand, after which it no longer moves by itself. */
  const choose = (i: number): void => {
    pause(true)
    show(i)
  }

  useEffect(() => {
    const look = (): void => setHidden(document.hidden)
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [])
  // A game that is opened comes to the front.
  const open = slides[0]?.reason === 'playing' ? slides[0].id : ''
  useEffect(() => {
    if (!open) return
    last = open
    setCurrent(open)
  }, [open])
  useEffect(() => {
    if (!moving || hovered || focused) return
    const timer = setTimeout(() => show(stepTo(at, 1, slides.length)), STAY_MS)
    return () => clearTimeout(timer)
  })

  const slide = slides[at]
  const game = slide && byId.get(slide.id)
  if (!game) return null
  const why = WHY[slide.reason]
  const WhyIcon = why.icon
  const ready = game.installed && !game.setupPending
  const release = (e: PointerEvent): void => {
    const start = from.current
    from.current = null
    const by = start && slides.length > 1 ? swipe(e.clientX - start.x, e.clientY - start.y) : 0
    if (by) choose(stepTo(at, by, slides.length))
  }

  return (
    <section
      className="resume" aria-roledescription="carousel" aria-label={t('carousel.label')}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false) }}
      onPointerDown={(e) => { if (e.button === 0 && !(e.target as Element).closest('button')) from.current = { x: e.clientX, y: e.clientY } }}
      onPointerUp={release} onPointerCancel={() => { from.current = null }}
    >
      <div className="resume-pictures" aria-hidden="true">
        {slides.map((s, i) => {
          const g = byId.get(s.id)
          return g && isNear(i, at, slides.length) && (
            <div key={s.id} className={`resume-picture ${i === at ? 'on' : ''} ${g.hero ? '' : 'of-cover'}`}>
              <Art className="resume-art" src={g.hero ?? g.cover} title="" fallback={<ThemeArt theme={state.settings.theme} />} />
            </div>
          )
        })}
      </div>
      {/* Read out when the user changes it, and not when it changes by itself. */}
      <div className="resume-text" id="slide" aria-live={moving ? 'off' : 'polite'}>
        <div role="group" aria-roledescription="slide" aria-label={t('carousel.slide', { title: game.title, n: at + 1, total: slides.length })}>
          <p className="why" data-reason={slide.reason}><WhyIcon aria-hidden="true" />{t(why.text)}<PlayClock id={game.id} before=" " /></p>
          <h2>{game.title}</h2>
          <p>{lastPlayedText(game)}</p>
          <div className="row">
            {ready && (
              <button className={`btn primary play ${running[game.id] ? 'on' : ''}`} disabled={!!running[game.id]} onClick={() => void attempt(() => window.obsidian.launch(game.id))}>
                {running[game.id] ? <Gamepad2 /> : <Play fill="currentColor" />} {running[game.id] ? t('common.playing') : slide.reason === 'continue' ? t('library.resume') : t('game.play')}
              </button>
            )}
            {running[game.id] && <StopButton game={game} stopper={stopper} />}
            <FavoriteButton on={game.favorite} onToggle={() => void attempt(() => window.obsidian.patchGame(game.id, { favorite: !game.favorite }))} />
            <button className="btn tall" onClick={() => onOpen(game)}>{t('library.details')}</button>
          </div>
        </div>
      </div>
      {slides.length > 1 && (
        <div className="resume-nav">
          <div ref={strip} className="resume-strip" role="tablist" aria-label={t('carousel.label')}>
            {slides.map((s, i) => {
              const g = byId.get(s.id)
              return g && (
                <button
                  key={s.id} role="tab" aria-selected={i === at} aria-controls="slide" aria-label={g.title} title={g.title}
                  tabIndex={i === at ? 0 : -1} onClick={(e) => { choose(i); e.currentTarget.focus() }}
                ><Art className="strip-cover" src={g.cover} title="" /></button>
              )
            })}
          </div>
          <div className="resume-steps">
            <button className="btn icon small" aria-label={t('carousel.previous')} title={t('carousel.previous')} onClick={() => choose(stepTo(at, -1, slides.length))}><ChevronLeft /></button>
            <button className="btn icon small" aria-label={t(paused ? 'carousel.start' : 'carousel.pause')} title={t(paused ? 'carousel.start' : 'carousel.pause')} onClick={() => pause(!paused)}>{paused ? <Play /> : <Pause />}</button>
            <button className="btn icon small" aria-label={t('carousel.next')} title={t('carousel.next')} onClick={() => choose(stepTo(at, 1, slides.length))}><ChevronRight /></button>
          </div>
        </div>
      )}
    </section>
  )
}
