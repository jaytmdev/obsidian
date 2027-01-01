/**
 * A small stand-in for the shared pieces every page is put together from. The names and what they take are those of
 * the redesign's own kit.tsx, which takes the place of this file and of kit.css.
 */
import { CircleHelp, Lock, Trophy } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import type { Achievement } from '../../shared/types'
import { unlockText } from './Achievements'
import { isSecret, pictureOf } from './achievement-list'
import { formatPercent, t } from './i18n'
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

/** One achievement, as an item of a <ul className="trophies">. `brief` leaves out what a short list has no room for. */
export function TrophyCard({ achievement: a, brief, children }: { achievement: Achievement; brief?: boolean; children?: ReactNode }): ReactNode {
  const secret = isSecret(a)
  const description = secret ? t('achievements.hiddenHint') : a.description
  return (
    <li className={a.unlocked ? 'trophy unlocked' : 'trophy locked'}>
      {/* The name beside it says what it is, so the picture says nothing to a screen reader. */}
      <span className="trophy-picture" aria-hidden="true">
        <Art className="trophy-icon" src={pictureOf(a)} title="" fallback={<span className="trophy-icon">{secret ? <CircleHelp /> : <Trophy />}</span>} />
        {!a.unlocked && <i><Lock /></i>}
      </span>
      <b>{secret ? t('achievements.hidden') : a.name}</b>
      {description && <span>{description}</span>}
      {(!brief || a.unlocked) && <small className="when">{unlockText(a)}</small>}
      {!brief && !secret && a.rarity !== undefined && <small>{t('achievements.rarity', { percent: formatPercent(a.rarity) })}</small>}
      {children}
    </li>
  )
}
