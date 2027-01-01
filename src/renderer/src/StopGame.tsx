import { useState, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { t } from './i18n'
import { Confirm, useAttempt } from './ui'

export interface Stopper {
  /** Asks first, as progress may be lost. */
  ask: (g: Game) => void
  /** The game that is being given a moment to close. */
  stopping: string | null
  /** The questions. Put this anywhere on the page. */
  dialogs: ReactNode
}

/** Closing an open game: first kindly, and when it stays open, by force after a second question. */
export function useStopGame(running: AppState['running']): Stopper {
  const attempt = useAttempt()
  const [asking, setAsking] = useState<{ game: Game; force: boolean } | null>(null)
  const [stopping, setStopping] = useState<string | null>(null)
  const stop = async (game: Game, force: boolean): Promise<void> => {
    setStopping(game.id)
    let gone = true
    await attempt(async () => { gone = await window.obsidian.stopGame(game.id, force) })
    setStopping(null)
    if (!gone) setAsking({ game, force: true })
  }
  // The game may have closed while the question was open.
  const open = asking && running[asking.game.id] ? asking : null
  return {
    ask: (game) => setAsking({ game, force: false }),
    stopping,
    dialogs: open && (
      <Confirm
        key={String(open.force)}
        title={t(open.force ? 'stop.forceTitle' : 'stop.title', { title: open.game.title })}
        body={t(open.force ? 'stop.forceBody' : 'stop.body')}
        action={t(open.force ? 'stop.force' : 'stop.confirm')}
        onConfirm={() => void stop(open.game, open.force)}
        onClose={() => setAsking(null)}
      />
    )
  }
}

/** Stays where it is while the game closes, so that the focus isn't lost. */
export function StopButton({ game, stopper }: { game: Game; stopper: Stopper }): ReactNode {
  const busy = stopper.stopping === game.id
  return (
    <button className="btn tall" aria-disabled={busy} onClick={() => !busy && stopper.ask(game)}>
      {busy ? t('stop.stopping') : t('stop.action')}
    </button>
  )
}
