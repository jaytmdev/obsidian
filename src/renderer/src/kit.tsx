/**
 * What every page of Obsidian is put together from, so that they all look like parts of one program.
 * Each of these is only its looks and what makes it usable by keyboard, gamepad and screen reader.
 */
import { useId, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type { Achievement } from '../../shared/types'
import { isSecret, pictureOf } from './achievement-list'
import { formatDateTime, formatPercent, t } from './i18n'
import { Icon } from './Icon'
import './kit.css'
import { Art } from './ui'

/** The name of a page with one line on what it is for, and what can be done on all of it at the right. */
export function PageHeader({ title, about, children }: { title: ReactNode; about?: ReactNode; children?: ReactNode }): ReactNode {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {about && <p className="lede">{about}</p>}
      </div>
      {children && <div className="row wrap">{children}</div>}
    </header>
  )
}

/** A surface that holds one subject. With `rows` whatever is in it runs from edge to edge, set apart by its tone. */
export function Panel({ title, status, about, actions, rows, className = '', children }: {
  title?: ReactNode
  /** Beside the title, such as a StatusPill. */
  status?: ReactNode
  about?: ReactNode
  actions?: ReactNode
  rows?: boolean
  className?: string
  children?: ReactNode
}): ReactNode {
  return (
    <section className={`card${rows ? ' rows' : ''} ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          <div className="grow">
            <div className="row wrap">{title && <h2>{title}</h2>}{status}</div>
            {about && <p className="hint">{about}</p>}
          </div>
          {actions && <div className="row wrap">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

/** A name and what it does on the left, and what to press on the right. The same look as a row in Settings. */
export function Row({ name, hint, wide, children }: { name: ReactNode; hint?: ReactNode; wide?: boolean; children?: ReactNode }): ReactNode {
  return (
    <div className={wide ? 'setting wide' : 'setting'}>
      <div className="setting-text">
        <strong>{name}</strong>
        {hint && <p className="hint">{hint}</p>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

/** On or off: a checkbox that looks like a switch, as in Settings. */
export function SwitchRow({ name, hint, on, disabled, onChange }: {
  name: string
  hint?: ReactNode
  on: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}): ReactNode {
  const id = useId()
  return (
    <div className="setting">
      <div className="setting-text">
        <label htmlFor={id}>{name}</label>
        {hint && <p id={`${id}-hint`} className="hint">{hint}</p>}
      </div>
      <div className="setting-control">
        <input
          type="checkbox" className="switch" id={id} checked={on} disabled={disabled}
          aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.target.checked)}
        />
      </div>
    </div>
  )
}

/** A word or two on how something is. The dot is only colour, so the words have to say it all. */
export function StatusPill({ tone = 'plain', children }: { tone?: 'plain' | 'good' | 'accent' | 'bad'; children: ReactNode }): ReactNode {
  return <span className="pill" data-tone={tone}>{children}</span>
}

export interface Choice<T extends string> { id: T; name: ReactNode; count?: ReactNode }

/** One of a few, side by side. */
export function Segmented<T extends string>({ label, choices, current, onChoose }: {
  label: string
  choices: Choice<T>[]
  current: T
  onChoose: (id: T) => void
}): ReactNode {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {choices.map(({ id, name, count }) => (
        <button key={id} aria-pressed={id === current} onClick={() => onChoose(id)}>{name}{count !== undefined && <span className="count">{count}</span>}</button>
      ))}
    </div>
  )
}

/**
 * The parts of a page, with a line under the one that is open. They stay in sight, and another part starts right
 * below them. Give each part a TabPart with the same `of`. The arrows are nav.ts's, as everywhere.
 */
export function Tabs<T extends string>({ of, label, tabs, current, onChoose }: {
  of: string
  label: string
  tabs: Choice<T>[]
  current: T
  onChoose: (id: T) => void
}): ReactNode {
  const bar = useRef<HTMLDivElement>(null)
  const start = useRef<HTMLSpanElement>(null)
  const shown = useRef(current)
  useLayoutEffect(() => {
    if (shown.current === current) return
    shown.current = current
    // Scrolled past the picture, the new part would otherwise begin somewhere in its middle.
    const page = bar.current?.closest('main')
    if (!page || !start.current) return
    const over = page.getBoundingClientRect().top - start.current.getBoundingClientRect().top
    if (over > 0) page.scrollTop -= over
  }, [current])
  const choose = (id: T): void => {
    onChoose(id)
    bar.current?.querySelector<HTMLElement>(`[id="${of}-tab-${id}"]`)?.focus({ preventScroll: true })
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    const end = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1) : undefined
    if (!end) return
    e.preventDefault()
    choose(end.id)
  }
  return (
    <>
      <span ref={start} aria-hidden="true" />
      <div ref={bar} className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {tabs.map(({ id, name, count }) => (
          <button
            key={id} id={`${of}-tab-${id}`} className="tab" role="tab" aria-selected={id === current} aria-controls={`${of}-part-${id}`}
            tabIndex={id === current ? 0 : -1} onClick={() => choose(id)}
          >
            {name}{count !== undefined && <span className="count">{count}</span>}
          </button>
        ))}
      </div>
    </>
  )
}

/**
 * One part of a page with tabs. All of them stay, and the ones out of sight are only hidden, so that nothing
 * that was typed or is under way in one is lost by looking at another.
 */
export function TabPart<T extends string>({ of, id, current, className = '', children }: {
  of: string
  id: T
  current: T
  className?: string
  children: ReactNode
}): ReactNode {
  return <div id={`${of}-part-${id}`} className={`part ${className}`} role="tabpanel" aria-labelledby={`${of}-tab-${id}`} hidden={id !== current}>{children}</div>
}

/** Nothing to show here, why, and what to do about it. */
export function EmptyState({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }): ReactNode {
  return (
    <div className="empty-state">
      <span aria-hidden="true">{icon}</span>
      <p>{children}</p>
      {action && <div className="row wrap">{action}</div>}
    </div>
  )
}

/** How far along something is, as a ring. What it says stands beside it. */
export function Ring({ percent, children }: { percent: number; children?: ReactNode }): ReactNode {
  return <span className={percent === 100 ? 'ring full' : 'ring'} style={{ '--part': `${percent}%` } as CSSProperties} aria-hidden="true">{children && <b>{children}</b>}</span>
}

/** What a card says about when, or whether, it was unlocked. */
export function unlockText(a: Achievement): string {
  if (!a.unlocked) return t('achievements.locked')
  return a.unlockedAt ? t('achievements.unlockedOn', { when: formatDateTime(a.unlockedAt) }) : t('achievements.unlocked')
}

/** One achievement, as an item of a <ul className="trophies">. `brief` leaves out what a short list has no room for. */
export function TrophyCard({ achievement: a, brief, children }: { achievement: Achievement; brief?: boolean; children?: ReactNode }): ReactNode {
  const secret = isSecret(a)
  const description = secret ? t('achievements.hiddenHint') : a.description
  return (
    <li className={a.unlocked ? 'trophy unlocked' : 'trophy locked'}>
      {/* The name beside it says what it is, so the picture says nothing to a screen reader. */}
      <span className="trophy-picture" aria-hidden="true">
        <Art className="trophy-icon" src={pictureOf(a)} title="" fallback={<span className="trophy-icon">{secret ? <Icon name="secret" /> : <Icon name="trophy" />}</span>} />
        {!a.unlocked && <i><Icon name="lock" /></i>}
      </span>
      <b>{secret ? t('achievements.hidden') : a.name}</b>
      {description && <span>{description}</span>}
      {(!brief || a.unlocked) && <small className="when">{unlockText(a)}</small>}
      {!brief && !secret && a.rarity !== undefined && <small>{t('achievements.rarity', { percent: formatPercent(a.rarity) })}</small>}
      {children}
    </li>
  )
}

/** Empty shapes where something is about to be. For the eye only: what is being waited for is said elsewhere, or comes at once. */
export function Waiting({ className, count }: { className: string; count: number }): ReactNode {
  return <div className={`waiting ${className}`} aria-hidden="true">{Array.from({ length: count }, (_, i) => <span key={i} />)}</div>
}
