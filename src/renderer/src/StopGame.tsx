import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { t } from './i18n'
import { Icon } from './Icon'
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

type Sessions = Pick<AppState, 'running' | 'opened'>
interface Question {
  game: Game
  force: boolean
  phase: 'starting' | 'running'
  opened: number | undefined
}

/** A stop question belongs to the game session that was open when the question was asked. */
const stillOpen = ({ game, phase, opened }: Question, state: Sessions): boolean =>
  state.running[game.id] === phase && state.opened?.[game.id] === opened

/** Closing an open game: first kindly, and when it stays open, by force after a second question. */
export function useStopGame({ running, opened }: Sessions): Stopper {
  const attempt = useAttempt()
  const [asking, setAsking] = useState<Question | null>(null)
  const [stopping, setStopping] = useState<string | null>(null)
  const current = useRef<Sessions>({ running, opened })
  const open = asking && stillOpen(asking, { running, opened }) ? asking : null
  useLayoutEffect(() => {
    current.current = { running, opened }
    // A later start must not bring back a question for the earlier session.
    if (asking && !open) setAsking(null)
  }, [running, opened, asking, open])

  const stop = async (question: Question): Promise<void> => {
    if (!stillOpen(question, current.current)) return
    const { game, force } = question
    setStopping(game.id)
    let gone = true
    await attempt(async () => { gone = await window.obsidian.stopGame(game.id, force) })
    setStopping(null)
    if (!gone && stillOpen(question, current.current)) setAsking({ ...question, force: true })
  }
  return {
    ask: (game) => {
      const phase = running[game.id]
      if (phase) setAsking({ game, phase, opened: opened?.[game.id], force: false })
    },
    stopping,
    dialogs: open && (
      <Confirm
        key={String(open.force)}
        title={t(open.force ? 'stop.forceTitle' : 'stop.title', { title: open.game.title })}
        body={t(open.force ? 'stop.forceBody' : 'stop.body')}
        action={t(open.force ? 'stop.force' : 'stop.confirm')}
        onConfirm={() => void stop(open)}
        onClose={() => setAsking(null)}
      />
    )
  }
}

/** Stays where it is while the game closes, so that the focus isn't lost. `main` is for where it takes the place of Play, and with `takesFocus` the focus that was on that too. */
export function StopButton({ game, stopper, main, takesFocus }: { game: Game; stopper: Stopper; main?: boolean; takesFocus?: boolean }): ReactNode {
  const busy = stopper.stopping === game.id
  return (
    <button ref={takesFocus ? focusWhenLost : undefined} className={main ? 'btn tall stop' : 'btn'} aria-disabled={busy} onClick={() => !busy && stopper.ask(game)}>
      {main && <Icon name="stop" />}{busy ? t('stop.stopping') : t('stop.action')}
    </button>
  )
}
