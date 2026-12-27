import type { ReactNode } from 'react'
import type { Game } from '../../shared/types'
import { uninstallLabel } from './Detail'
import { t } from './i18n'
import { Menu } from './Menu'
import { useAttempt, useNotice } from './ui'

interface Props {
  game: Game
  running: boolean
  /** The game is open or has a job in the queue, which refuses another. */
  locked: boolean
  x: number
  y: number
  onOpen: (g: Game) => void
  onUninstall: (g: Game) => void
  onStop: (g: Game) => void
  onCollections: (g: Game) => void
  onStatus: (g: Game) => void
  onClose: () => void
}

export function ContextMenu({ game, running, locked, x, y, onOpen, onUninstall, onStop, onCollections, onStatus, onClose }: Props): ReactNode {
  const attempt = useAttempt()
  const notice = useNotice()
  const act = (fn: () => void) => () => { fn(); onClose() }
  const toggle = (key: 'favorite' | 'hidden') =>
    act(() => void attempt(() => window.obsidian.patchGame(game.id, { [key]: !game[key] })))

  return (
    <Menu x={x} y={y} label={t('menu.for', { title: game.title })} onClose={onClose}>
      {game.installed && !game.setupPending && (
        <button role="menuitem" disabled={running} onClick={act(() => void attempt(() => window.obsidian.launch(game.id)))}>
          {running ? t('common.playing') : t('game.play')}
        </button>
      )}
      {running && <button role="menuitem" onClick={act(() => onStop(game))}>{t('stop.action')}</button>}
      <button role="menuitem" onClick={act(() => onOpen(game))}>{t('library.details')}</button>
      <div className="context-sep" />
      <button role="menuitem" onClick={toggle('favorite')}>
        {game.favorite ? t('game.unfavorite') : t('game.favorite')}
      </button>
      <button role="menuitem" onClick={toggle('hidden')}>
        {game.hidden ? t('game.unhide') : t('game.hide')}
      </button>
      <button role="menuitem" onClick={act(() => onCollections(game))}>{t('menu.collections')}</button>
      <button role="menuitem" onClick={act(() => onStatus(game))}>{t('menu.status')}</button>
      {game.installPath && (
        <>
          <div className="context-sep" />
          <button role="menuitem" onClick={act(() => void attempt(() => window.obsidian.openFolder(game.id)))}>{t('game.openFolder')}</button>
        </>
      )}
      {game.store !== 'amazon' && game.store !== 'manual' && (
        <button role="menuitem" onClick={act(() => void attempt(() => window.obsidian.openStorePage(game.id)))}>{t('game.storePage')}</button>
      )}
      {game.installed && (
        <button role="menuitem" onClick={act(() => void attempt(() => window.obsidian.createShortcut(game.id)).then((ok) => ok && notice(t('shortcut.done', { title: game.title }))))}>{t('shortcut.create')}</button>
      )}
      {game.installed && game.helper && game.updateAvailable && (
        <button role="menuitem" disabled={locked} onClick={act(() => void attempt(() => window.obsidian.enqueue(game.id, 'update')))}>{t('updates.update')}</button>
      )}
      {game.installed && (
        <>
          <div className="context-sep" />
          <button role="menuitem" disabled={locked} onClick={act(() => onUninstall(game))}>{uninstallLabel(game)}</button>
        </>
      )}
    </Menu>
  )
}
