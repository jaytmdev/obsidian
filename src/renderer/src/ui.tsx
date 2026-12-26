import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Game } from '../../shared/types'
import { t } from './i18n'

/** Runs an action and shows its error, if any, to the user. */
export type Attempt = (action: () => Promise<unknown>) => Promise<boolean>
export const AttemptContext = createContext<Attempt>(async () => false)
export const useAttempt = (): Attempt => useContext(AttemptContext)

/** Electron wraps errors from the main process; show only the part we wrote. */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')
}

/** Art that falls back to the game's name when missing or broken. */
export function Art({ src, title, className }: { src?: string; title: string; className: string }): ReactNode {
  const [failed, setFailed] = useState<string | null>(null)
  if (src && failed !== src) {
    return <img className={className} src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(src)} />
  }
  return <span className={`${className} art-blank`}>{title}</span>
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
        props.onClose()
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
