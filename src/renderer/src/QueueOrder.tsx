import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Task } from '../../shared/types'
import { t } from './i18n'
import { useAttempt } from './ui'

const MOVES = [['first', 'downloads.next'], ['up', 'downloads.up'], ['down', 'downloads.down']] as const

/** Buttons that change the place of a waiting job. The one pressed keeps the focus as its row moves. */
export function QueueOrder({ task, waiting }: { task: Task; waiting: Task[] }): ReactNode {
  const attempt = useAttempt()
  const row = useRef<HTMLSpanElement>(null)
  const [moved, setMoved] = useState<{ to: string } | null>(null)
  const at = waiting.indexOf(task)
  useEffect(() => {
    // Moving the row can take the focus away, and so can the button being off at the end of the list.
    const now = document.activeElement
    if (!moved || (now && now !== document.body && !row.current?.contains(now))) return
    const buttons = [...(row.current?.querySelectorAll('button') ?? [])]
    ;(buttons.find((b) => b.dataset['to'] === moved.to && !b.disabled) ?? buttons.find((b) => !b.disabled))?.focus()
  }, [moved])
  if (waiting.length < 2) return null
  return (
    <span ref={row} className="row">
      {MOVES.map(([to, label]) => (
        <button
          key={to}
          data-to={to}
          className="btn small"
          disabled={to === 'down' ? at === waiting.length - 1 : at === 0}
          onClick={() => void attempt(() => window.obsidian.moveTask(task.id, to)).then(() => setMoved({ to }))}
        >
          {t(label)}
        </button>
      ))}
    </span>
  )
}
