import { useEffect, useRef, type ReactNode } from 'react'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { useAttempt } from './ui'

interface Props {
  game: Game
  running: boolean
  x: number
  y: number
  onOpen: (g: Game) => void
  onClose: () => void
}

export function ContextMenu({ game, running, x, y, onOpen, onClose }: Props): ReactNode {
  const attempt = useAttempt()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.right > globalThis.innerWidth) el.style.left = `${x - rect.width}px`
    if (rect.bottom > globalThis.innerHeight) el.style.top = `${y - rect.height}px`
  }, [x, y])

  useEffect(() => {
    const close = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [onClose])

  const act = (fn: () => void) => () => { fn(); onClose() }
  const toggle = (key: 'favorite' | 'hidden') =>
    act(() => void attempt(() => window.obsidian.patchGame(game.id, { [key]: !game[key] })))

  return (
    <div ref={ref} className="context-menu" style={{ left: x, top: y }} role="menu">
      {game.installed && !game.setupPending && (
        <button role="menuitem" disabled={running} onClick={act(() => void attempt(() => window.obsidian.launch(game.id)))}>
          {running ? t('common.playing') : t('game.play')}
        </button>
      )}
      <button role="menuitem" onClick={act(() => onOpen(game))}>{t('library.details')}</button>
      <div className="context-sep" />
      <button role="menuitem" onClick={toggle('favorite')}>
        {game.favorite ? t('game.unfavorite') : t('game.favorite')}
      </button>
      <button role="menuitem" onClick={toggle('hidden')}>
        {game.hidden ? t('game.unhide') : t('game.hide')}
      </button>
      {game.installPath && (
        <>
          <div className="context-sep" />
          <button role="menuitem" onClick={act(() => void attempt(() => window.obsidian.openFolder(game.id)))}>{t('game.openFolder')}</button>
        </>
      )}
      {game.store !== 'amazon' && game.store !== 'manual' && (
        <button role="menuitem" onClick={act(() => void attempt(() => window.obsidian.openStorePage(game.id)))}>{t('game.storePage')}</button>
      )}
    </div>
  )
}
