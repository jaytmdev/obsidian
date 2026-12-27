import { Notification } from 'electron'
import { t } from '../shared/i18n'
import type { Task } from '../shared/types'

export interface Message {
  title: string
  body: string
}

/** Quick jobs aren't here: the person who started one is still watching it. */
const LONG = ['install', 'update', 'move', 'import'] as const

/** What to say about a job that has ended, or null when it isn't worth interrupting for. */
export function messageFor(task: Pick<Task, 'title' | 'kind' | 'status' | 'error'>): Message | null {
  const kind = LONG.find((k) => k === task.kind)
  if (!kind) return null
  const { title } = task
  if (task.status === 'done') return { title: t(`notify.${kind}.done`, { title }), body: t('notify.openToPlay') }
  if (task.status !== 'failed') return null
  return { title: t(`notify.${kind}.failed`, { title }), body: task.error ?? t('notify.openToSee') }
}

export interface NotifierOptions {
  enabled(): boolean
  /** Whether Obsidian's window has the focus, so the user can already see the result. */
  focused(): boolean
  onOpen(): void
}

/** Longest list of names in a notification. Windows shows about three lines. */
const NAMES_MAX = 150

/** What to say about games that have an update, all in one. */
export function updatesMessage(titles: string[]): Message {
  const names = [...titles.join(', ')]
  return {
    title: t('notify.updates', { count: titles.length }),
    body: names.length > NAMES_MAX ? `${names.slice(0, NAMES_MAX - 1).join('')}…` : names.join('')
  }
}

/** Returns the function to give the job queue as `onSettled`. */
export function createNotifier(opts: NotifierOptions): (task: Task) => void {
  const show = createMessenger(opts)
  return (task) => show(messageFor(task))
}

/** Shows a message, if notifications are wanted and Obsidian isn't what the user is looking at. */
export function createMessenger(opts: NotifierOptions): (message: Message | null) => void {
  // Without a reference the object can be collected while it is on screen, and its click is lost.
  const open = new Set<Notification>()
  return (message) => {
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
