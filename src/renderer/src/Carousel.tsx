import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { isNear, pickSlides, stepTo, swipe, type Reason, type Slide } from './carousel-picks'
import './carousel.css'
import { Icon, type IconName } from './Icon'
import { t } from './i18n'
import { focusWhenLost, PlayingStatus } from './PlayingStatus'
import { seenCounts } from './seen-counts'
import type { PlainKey } from './shortcuts'
import { ThemeArt } from './ThemeArt'
import { Art, FavoriteButton, useAttempt } from './ui'
import { agoPhrase, formatPlaytime } from './view'

const STAY_MS = 8000

const WHY: Record<Reason, { text: PlainKey; icon: IconName }> = {
  playing: { text: 'common.playing', icon: 'game' },
  continue: { text: 'library.continue', icon: 'play' },
  update: { text: 'carousel.update', icon: 'update' },
  back: { text: 'carousel.back', icon: 'reset' },
  almost: { text: 'carousel.almost', icon: 'trophy' },
  favorite: { text: 'carousel.favorite', icon: 'favorite' },
  unplayed: { text: 'carousel.unplayed', icon: 'sparkle' },
  added: { text: 'carousel.added', icon: 'sparkle' },
  top: { text: 'carousel.top', icon: 'clock' }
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

const REDUCED = '(prefers-reduced-motion: reduce)'

interface Props {
  state: AppState
  onOpen: (g: Game) => void
}

export function Carousel({ state, onOpen }: Props): ReactNode {
  const attempt = useAttempt()
  const { games, running } = state
  const slides = useMemo(() => {
    shown = pickSlides(games, { running, achievements: seenCounts, now: opened, seed }, shown)
    return shown
  }, [games, running])
  const [current, setCurrent] = useState(last)
  const [paused, setPaused] = useState(stopped)
  const [reduced, setReduced] = useState(() => window.matchMedia(REDUCED).matches)
  const id = useId()
  /** The pointer or the focus is on it. */
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hidden, setHidden] = useState(document.hidden)
  const strip = useRef<HTMLDivElement>(null)
  const from = useRef<{ x: number; y: number } | null>(null)
  const playing = Object.keys(running).length > 0
  const at = Math.max(0, slides.findIndex((s) => s.id === current))
  const moving = !paused && !reduced && !playing && !hidden && slides.length > 1
  const byId = useMemo(() => new Map(games.map((g) => [g.id, g])), [games])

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
    const media = window.matchMedia(REDUCED)
    const motion = (): void => setReduced(media.matches)
    motion()
    media.addEventListener('change', motion)
    const look = (): void => setHidden(document.hidden)
    document.addEventListener('visibilitychange', look)
    return () => {
      media.removeEventListener('change', motion)
      document.removeEventListener('visibilitychange', look)
    }
  }, [])
  // A game that is opened comes to the front.
  /** The game that was open until now. Its button takes the place of Stop, and the focus that was on that. */
  const closed = useRef('')
  const openId = slides[0]?.reason === 'playing' ? slides[0].id : ''
  useEffect(() => {
    if (!openId) return
    closed.current = openId
    last = openId
    setCurrent(openId)
  }, [openId])
  const slide = slides[at]
  const nextId = slides[stepTo(at, 1, slides.length)]?.id
  // Unrelated renderer updates shouldn't restart the countdown for the same slide.
  useEffect(() => {
    if (!moving || hovered || focused || !nextId) return
    const timer = setTimeout(() => { last = nextId; setCurrent(nextId) }, STAY_MS)
    return () => clearTimeout(timer)
  }, [moving, hovered, focused, slide?.id, nextId])
  // Keep the active thumbnail in its rail on a small window; never scroll the page.
  useEffect(() => {
    const rail = strip.current
    const active = rail?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!rail || !active) return
    const a = active.getBoundingClientRect()
    const r = rail.getBoundingClientRect()
    if (a.left < r.left + 4) rail.scrollLeft += a.left - r.left - 4
    else if (a.right > r.right - 4) rail.scrollLeft += a.right - r.right + 4
  }, [at, slide?.id])
  const game = slide && byId.get(slide.id)
  if (!game) return null
  const why = WHY[slide.reason]
  const ready = game.installed && !game.setupPending
  const open = !!running[game.id]
  const held = reduced || playing
  const rotationKey = paused || held ? 'carousel.start' : 'carousel.pause'
  const others = (
    <>
      <FavoriteButton on={game.favorite} onToggle={() => void attempt(() => window.obsidian.patchGame(game.id, { favorite: !game.favorite }))} />
      <button className="btn tall" onClick={() => onOpen(game)}>{t('library.details')}</button>
    </>
  )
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
      <div className="resume-text" id={id + '-slide'} role={slides.length > 1 ? 'tabpanel' : undefined}
        aria-labelledby={slides.length > 1 ? id + '-tab-' + at : undefined} aria-live={moving ? 'off' : 'polite'}>
        <div role="group" aria-roledescription="slide" aria-label={t('carousel.slide', { title: game.title, n: at + 1, total: slides.length })}>
          {!open && <p className="why" data-reason={slide.reason}><Icon name={why.icon} />{t(why.text)}</p>}
          <h2 key={game.id}>{game.title}</h2>
          {open ? <PlayingStatus game={game} state={state} variant="banner">{others}</PlayingStatus> : (
            <>
              {game.lastPlayed > 0 && <p>{lastPlayedText(game)}</p>}
              <div className="row">
                {ready && (
                  <button ref={closed.current === game.id ? focusWhenLost : undefined} className="btn primary play" onClick={() => void attempt(() => window.obsidian.launch(game.id))}>
                    <Icon name="play" />{slide.reason === 'continue' ? t('library.resume') : t('game.play')}
                  </button>
                )}
                {others}
              </div>
            </>
          )}
        </div>
      </div>
      {slides.length > 1 && (
        <div className="resume-nav">
          <div ref={strip} className="resume-strip" role="tablist" aria-label={t('carousel.label')}>
            {slides.map((s, i) => {
              const g = byId.get(s.id)
              return g && (
                <button
                  key={s.id} id={id + '-tab-' + i} role="tab" aria-selected={i === at} aria-controls={id + '-slide'} aria-label={g.title} title={g.title}
                  tabIndex={i === at ? 0 : -1} onClick={(e) => { choose(i); e.currentTarget.focus() }}
                ><Art className="strip-cover" src={g.cover} title="" /></button>
              )
            })}
          </div>
          <div className="resume-steps">
            <span className="resume-position" aria-hidden="true"><b>{at + 1}</b> / {slides.length}</span>
            <button className="btn icon small" aria-label={t('carousel.previous')} title={t('carousel.previous')} onClick={() => choose(stepTo(at, -1, slides.length))}><ChevronLeft /></button>
            <button className="btn icon small" disabled={held} aria-label={t(rotationKey)} title={t(rotationKey)} onClick={() => pause(!paused)}><Icon name={paused || held ? 'play' : 'pause'} /></button>
            <button className="btn icon small" aria-label={t('carousel.next')} title={t('carousel.next')} onClick={() => choose(stepTo(at, 1, slides.length))}><ChevronRight /></button>
          </div>
        </div>
      )}
    </section>
  )
}
