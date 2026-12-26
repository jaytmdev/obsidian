import { Notification } from 'electron'
import type { Task, TaskKind } from '../shared/types'

export interface Message {
  title: string
  body: string
}

/** Quick jobs aren't here: the person who started one is still watching it. */
const WORDS: Partial<Record<TaskKind, { done: string; failed: string }>> = {
  install: { done: 'is installed', failed: "didn't install" },
  update: { done: 'is up to date', failed: "didn't update" },
  move: { done: 'has moved', failed: "didn't move" },
  import: { done: 'is in your library', failed: "couldn't be added" }
}

/** What to say about a job that has ended, or null when it isn't worth interrupting for. */
export function messageFor(task: Pick<Task, 'title' | 'kind' | 'status' | 'error'>): Message | null {
  const words = WORDS[task.kind]
  if (!words) return null
  if (task.status === 'done') return { title: `${task.title} ${words.done}`, body: 'Open Obsidian to play.' }
  if (task.status !== 'failed') return null
  return { title: `${task.title} ${words.failed}`, body: task.error ?? 'Open Obsidian to see what went wrong.' }
}

export interface NotifierOptions {
  enabled(): boolean
  /** Whether Obsidian's window has the focus, so the user can already see the result. */
  focused(): boolean
  onOpen(): void
}

/** Returns the function to give the job queue as `onSettled`. */
export function createNotifier(opts: NotifierOptions): (task: Task) => void {
  // Without a reference the object can be collected while it is on screen, and its click is lost.
  const open = new Set<Notification>()
  return (task) => {
    const message = messageFor(task)
    if (!message || !opts.enabled() || opts.focused() || !Notification.isSupported()) return
    const note = new Notification(message)
    const forget = (): void => void open.delete(note)
    note.on('click', () => {
      forget()
      opts.onOpen()
    })
    note.on('close', forget)
    note.on('failed', forget)
    open.add(note)
    note.show()
  }
}
