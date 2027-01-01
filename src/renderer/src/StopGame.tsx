import { Square } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { t } from './i18n'
import { focusWhenLost } from './PlayingStatus'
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

/** Stays where it is while the game closes, so that the focus isn't lost. `main` is for where it takes the place of Play, and with `takesFocus` the focus that was on that too. */
export function StopButton({ game, stopper, main, takesFocus }: { game: Game; stopper: Stopper; main?: boolean; takesFocus?: boolean }): ReactNode {
  const busy = stopper.stopping === game.id
  return (
    <button ref={takesFocus ? focusWhenLost : undefined} className={main ? 'btn primary' : 'btn'} aria-disabled={busy} onClick={() => !busy && stopper.ask(game)}>
      {main && <Square fill="currentColor" />}{busy ? t('stop.stopping') : t('stop.action')}
    </button>
  )
}
