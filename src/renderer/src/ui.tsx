import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Game } from '../../shared/types'
import { Icon } from './Icon'
import { t } from './i18n'
import { artClass, seenArt } from './seen'
import { showKeys } from './shortcuts'

/** Runs an action and shows its error, if any, to the user. */
export type Attempt = (action: () => Promise<unknown>) => Promise<boolean>
export const AttemptContext = createContext<Attempt>(async () => false)
export const useAttempt = (): Attempt => useContext(AttemptContext)

/** Says that something worked. Only for actions that leave nothing to see on the page. */
export const NoticeContext = createContext<(text: string) => void>(() => {})
export const useNotice = (): ((text: string) => void) => useContext(NoticeContext)

/** Says what was done and offers to take it back. `undo` does that, and returns what to say then. */
export type UndoOffer = (text: string, undo: () => Promise<string>) => void
export const UndoContext = createContext<UndoOffer>(() => {})
export const useUndoOffer = (): UndoOffer => useContext(UndoContext)

const NOTICE_MS = 5000
/** Long enough to read it, think again and get there. */
const UNDO_MS = 10_000

/** Goes away by itself, but not while someone is pointing at it or has moved to it. */
export function Notice({ text, onDone, onUndo }: { text: string; onDone: () => void; onUndo?: () => void }): ReactNode {
  const undoable = !!onUndo
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const held = hovered || focused
  /** Where the focus came from. It would be lost with the button that is pressed. */
  const from = useRef<EventTarget | null>(null)
  const leave = (then: () => void) => () => {
    if (from.current instanceof HTMLElement && from.current.isConnected) from.current.focus()
    then()
  }
  useEffect(() => {
    if (held) return
    const timer = setTimeout(onDone, undoable ? UNDO_MS : NOTICE_MS)
    return () => clearTimeout(timer)
  }, [held, undoable, onDone])
  return (
    <div
      className="toast quiet"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => {
        setFocused(true)
        if (!e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget
      }}
      onBlur={() => setFocused(false)}
    >
      <span>{text}</span>
      {onUndo && (
        <button className="btn small" aria-keyshortcuts="Control+Z" onClick={leave(onUndo)}>
          {t('undo.button')}<kbd aria-hidden="true">{showKeys('Ctrl+Z')}</kbd>
        </button>
      )}
      <button className="btn small" onClick={leave(onDone)}>{t('app.dismiss')}</button>
    </div>
  )
}

/** Electron wraps errors from the main process; show only the part we wrote. */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')
}

/** Art that falls back to the game's name when missing or broken. A picture that wasn't shown before comes in softly. */
export function Art({ src, title, className, fallback }: { fallback?: ReactNode; src?: string; title: string; className: string }): ReactNode {
  const [failed, setFailed] = useState<string | null>(null)
  /** The picture that arrived while this was waiting for it. */
  const [arrived, setArrived] = useState<string | null>(null)
  if (src && failed !== src) {
    const look = artClass(src, arrived)
    const returning = look === '' && ['cover', 'resume-art', 'strip-cover', 'hero-art', 'hero-cover'].includes(className)
    const onLoad = (): void => {
      seenArt.add(src)
      if (look === 'art-wait') setArrived(src)
    }
    return <img className={look ? `${className} ${look}` : className} src={src} alt="" loading={returning ? 'eager' : 'lazy'} decoding={returning ? 'sync' : 'async'} draggable={false} onLoad={onLoad} onError={() => setFailed(src)} />
  }
  return fallback ?? <span className={`${className} art-blank`}>{title}</span>
}

/** A star that is only a line while it is off and filled once it is on. */
export function FavoriteButton({ on, onToggle }: { on: boolean; onToggle: () => void }): ReactNode {
  return (
    <button className="btn icon fav" aria-label={t('game.favorite')} title={t(on ? 'game.unfavorite' : 'game.favorite')} aria-pressed={on} onClick={onToggle}>
      <Icon name="favorite" />
    </button>
  )
}

export function Dialog(props: { title: string; onClose: () => void; children: ReactNode; className?: string }): ReactNode {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const opener = document.activeElement
    ref.current?.showModal()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={props.className}
      aria-label={props.title}
      onCancel={(e) => {
        e.preventDefault()
        // React also hands this on from a dialog opened over this one, and only that one was meant.
        if (e.target === ref.current) props.onClose()
      }}
      onMouseDown={(e) => {
        // The dialog's own scrollbar also counts as the dialog itself, so go by where the press was.
        const box = e.currentTarget.getBoundingClientRect()
        const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom
        if (e.target === ref.current && !inside) props.onClose()
      }}
    >
      <div className="dialog-body">{props.children}</div>
    </dialog>
  )
}

export function Confirm(props: {
  title: string
  body: string
  action: string
  /** Nothing is lost by saying yes. */
  safe?: boolean
  onConfirm: () => void
  onClose: () => void
}): ReactNode {
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <h2>{props.title}</h2>
      <p>{props.body}</p>
      <div className="row end">
        <button className="btn" autoFocus onClick={props.onClose}>{t('common.cancel')}</button>
        <button className={`btn ${props.safe ? 'primary' : 'danger'}`} onClick={() => { props.onConfirm(); props.onClose() }}>{props.action}</button>
      </div>
    </Dialog>
  )
}

export function playLabel(game: Game, running: 'starting' | 'running' | undefined): string {
  if (running) return running === 'running' ? t('common.playing') : t('game.starting')
  if (game.installed && game.setupPending) return t('game.setUp')
  return game.installed ? t('game.play') : t('game.install')
}
