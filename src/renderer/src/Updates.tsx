import type { ReactNode } from 'react'
import type { AppState, Game, Task } from '../../shared/types'
import { storeName, t } from './i18n'
import { Art, useAttempt, useNotice } from './ui'

const isUnfinished = (task: Task): boolean => task.status !== 'done' && task.status !== 'failed'

/** Installed games with an update that isn't in the queue yet. */
export const withUpdate = (games: Game[], tasks: Task[]): Game[] =>
  games.filter((g) => g.installed && g.updateAvailable && !tasks.some((x) => x.gameId === g.id && x.kind === 'update' && isUnfinished(x)))

/** Obsidian updates the games it manages. The rest have to be updated by their store. */
export function GameUpdates({ tasks, games, running }: { tasks: Task[]; games: Game[]; running: AppState['running'] }): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const list = withUpdate(games, tasks)
  if (!list.length) return null
  const updateAll = (): void =>
    void attempt(async () => {
      const { skipped } = await window.obsidian.updateAll()
      if (skipped.length) notice(t('updates.skipped', { titles: skipped.join(', ') }))
    })
  const locked = (g: Game): boolean => !!running[g.id] || tasks.some((x) => x.gameId === g.id && isUnfinished(x))
  return (
    <section className="queue">
      <header>
        <h2>{t('updates.title')}</h2>
        {list.filter((g) => g.helper).length > 1 && <button className="btn small" onClick={updateAll}>{t('updates.all')}</button>}
      </header>
      <ul className="list">
        {list.map((g) => (
          <li key={g.id} className="task-row">
            <Art className="thumb" src={g.cover} title="" />
            <div className="grow task" role="group" aria-label={g.title}>
              <h3>{g.title}</h3>
              {!g.helper && <p className="hint">{t('updates.byStore', { store: storeName(g.store) })}</p>}
              <div className="row">
                {g.helper
                  ? <button className="btn small" disabled={locked(g)} onClick={() => void attempt(() => window.obsidian.enqueue(g.id, 'update'))}>{t('updates.update')}</button>
                  : <button className="btn small" onClick={() => void attempt(() => window.obsidian.openStorePage(g.id))}>{t('updates.openStore')}</button>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
