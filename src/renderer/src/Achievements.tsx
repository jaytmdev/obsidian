import { useEffect, useState, type ReactNode } from 'react'
import type { Achievement, AppState, Game, GameAchievements } from '../../shared/types'
import { cardsToShow, filterAchievements, highlights, orderAchievements, share, type AchievementFilter } from './achievement-list'
import { formatNumber, formatPercent, t } from './i18n'
import { Icon } from './Icon'
import { EmptyState, Segmented, TrophyCard } from './kit'
import { keepCounts } from './seen-counts'

/** Every achievement of the game, as the part of its page that is only about them. */
export function AchievementList({ found }: { found: GameAchievements }): ReactNode {
  const [all, setAll] = useState(false)
  const [filter, setFilter] = useState<AchievementFilter>('all')
  const list = filterAchievements(orderAchievements(found.achievements), filter)
  const counts: Record<AchievementFilter, number> = { all: found.total, unlocked: found.unlocked, locked: found.total - found.unlocked }
  return (
    <section className="achievements">
      <header className="card trophy-sum">
        <span className="trophy-cup" aria-hidden="true"><Icon name="trophy" /></span>
        <div className="trophy-progress">
          <h2>{t('achievements.title')}</h2>
          <p><span>{t('achievements.progress', { unlocked: found.unlocked, total: found.total })}</span> <b aria-hidden="true">{formatPercent(share(found.unlocked, found.total))}</b></p>
          <progress max={found.total} value={found.unlocked} aria-label={t('achievements.title')} />
        </div>
      </header>
      <Segmented
        label={t('achievements.show')} current={filter} onChoose={setFilter}
        choices={(['all', 'unlocked', 'locked'] as const).map((id) => ({ id, name: t(`achievements.${id}`), count: formatNumber(counts[id]) }))}
      />
      {list.length
        ? <ul className="trophies">{cardsToShow(list, all).map((a) => <TrophyCard key={a.id} achievement={a} />)}</ul>
        : <div className="card"><EmptyState icon={<Icon name="trophy" />}>{t(filter === 'locked' ? 'achievements.noneLocked' : 'achievements.noneUnlocked')}</EmptyState></div>}
      {cardsToShow(list, false).length < list.length && (
        <button className="btn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('achievements.showFewer') : t('achievements.showAll', { count: list.length })}
        </button>
      )}
    </section>
  )
}

/** The newest and the next ones, for the overview. */
export function AchievementHighlights({ found, onAll }: { found: GameAchievements; onAll: () => void }): ReactNode {
  const { latest, next } = highlights(found.achievements, 3)
  const group = (heading: string, list: Achievement[]): ReactNode => list.length > 0 && (
    <div>
      <h3>{heading}</h3>
      <ul className="trophies brief">{list.map((a) => <TrophyCard key={a.id} achievement={a} brief />)}</ul>
    </div>
  )
  return (
    <section className="card">
      <header className="card-head">
        <h2 className="grow">{t('achievements.title')}</h2>
        <button className="btn small" onClick={onAll}>{t('achievements.showAll', { count: found.total })}</button>
      </header>
      <div className="trophy-groups">
        {group(t('achievements.latest'), latest)}
        {group(t('achievements.next'), next)}
      </div>
    </section>
  )
}

/** A game's achievements, read again when the game opens or closes and when one is unlocked. Null while there are none. */
export function useAchievements(game: Game, state: AppState): GameAchievements | null {
  const [found, setFound] = useState<GameAchievements | null>(null)
  /** Counts up to read them again. */
  const [round, setRound] = useState(0)
  const running = state.running[game.id]
  useEffect(() => {
    let current = true
    // Not through useAttempt: nobody asked for anything, so a failure only leaves this part out.
    window.obsidian.getAchievements(game.id).then(
      (next) => {
        if (next) keepCounts(next)
        if (current) setFound(next)
      },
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
  return found?.total ? found : null
}
