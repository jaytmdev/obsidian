import { useEffect, useState, type ReactNode } from 'react'
import type { Achievement, AppState, Game, GameAchievements } from '../../shared/types'
import { FIRST_ROWS, isSecret, orderAchievements, pictureOf, rowsToShow } from './achievement-list'
import { formatDateTime, formatPercent, t } from './i18n'
import { Art } from './ui'

/** What a row says about when, or whether, it was unlocked. */
export function unlockText(a: Achievement): string {
  if (!a.unlocked) return t('achievements.locked')
  return a.unlockedAt ? t('achievements.unlockedOn', { when: formatDateTime(a.unlockedAt) }) : t('achievements.unlocked')
}

export function AchievementRow({ achievement: a }: { achievement: Achievement }): ReactNode {
  const secret = isSecret(a)
  const description = secret ? t('achievements.hiddenHint') : a.description
  return (
    <li className={a.unlocked ? undefined : 'locked'}>
      {/* The name beside it says what it is, so the picture says nothing to a screen reader. */}
      <Art className="achievement-icon" src={pictureOf(a)} title="" fallback={<span className="achievement-icon" aria-hidden="true" />} />
      <b>{secret ? t('achievements.hidden') : a.name}</b>
      {description && <span>{description}</span>}
      <small>
        {unlockText(a)}
        {!secret && a.rarity !== undefined && ` · ${t('achievements.rarity', { percent: formatPercent(a.rarity) })}`}
      </small>
    </li>
  )
}

/** The list itself, apart from how it is fetched. */
export function AchievementList({ found }: { found: GameAchievements }): ReactNode {
  const [all, setAll] = useState(false)
  const ordered = orderAchievements(found.achievements)
  return (
    <section className="achievements">
      <h2>{t('achievements.title')}</h2>
      <div className="achievements-progress">
        <span>{t('achievements.progress', { unlocked: found.unlocked, total: found.total })}</span>
        <progress max={found.total} value={found.unlocked} aria-label={t('achievements.title')} />
      </div>
      <ul>
        {rowsToShow(ordered, all).map((a) => <AchievementRow key={a.id} achievement={a} />)}
      </ul>
      {ordered.length > FIRST_ROWS && (
        <button className="btn small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('achievements.showFewer') : t('achievements.showAll', { count: ordered.length })}
        </button>
      )}
    </section>
  )
}

/** A game's achievements, for its own page. Nothing at all for a game that has none. */
export function Achievements({ game, state }: { game: Game; state: AppState }): ReactNode {
  const [found, setFound] = useState<GameAchievements | null>(null)
  /** Counts up to read them again. */
  const [round, setRound] = useState(0)
  const running = state.running[game.id]
  useEffect(() => {
    let current = true
    // Not through useAttempt: nobody asked for anything, so a failure only leaves the section out.
    window.obsidian.getAchievements(game.id).then(
      (next) => current && setFound(next),
      (error: unknown) => {
        if (!current) return
        console.error('Could not load achievements', error)
        setFound(null)
      }
    )
    return () => { current = false }
  }, [game.id, running, round])
  useEffect(() => window.obsidian.onAchievements((change) => {
    if (change.gameId === game.id) setRound((n) => n + 1)
  }), [game.id])
  return found?.total ? <AchievementList found={found} /> : null
}
