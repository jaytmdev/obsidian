import { useMemo, useState, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { storeName, t } from './i18n'
import { Art, Dialog, useAttempt } from './ui'
import { canQuickLaunch, quickResults } from './view'

/** Type a few letters, press Enter, play. */
export function Palette({ state, onOpen, onClose }: { state: AppState; onOpen: (g: Game) => void; onClose: () => void }): ReactNode {
  const attempt = useAttempt()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const found = useMemo(
    () => quickResults(state.games, query, state.running),
    [state.games, query, state.running]
  )
  const active = found[index] ? index : 0

  const status = (g: Game): string => {
    if (state.running[g.id] === 'starting') return t('game.starting')
    if (state.running[g.id]) return t('common.playing')
    if (g.missing) return t('library.missingFlag')
    if (!g.installed) return t('common.notInstalled')
    return g.setupPending ? t('game.setUp') : storeName(g.store)
  }

  const choose = (g: Game | undefined, details: boolean): void => {
    if (!g) return
    if (details || !canQuickLaunch(g, state.running)) return onOpen(g)
    onClose()
    void attempt(() => window.obsidian.launch(g.id))
  }

  return (
    <Dialog title={t('palette.title')} className="palette" onClose={onClose}>
      <input
        type="text"
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={found[active] && `palette-${active}`}
        aria-label={t('palette.find')}
        placeholder={t('palette.find')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setIndex(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const step = e.key === 'ArrowDown' ? 1 : -1
            if (found.length) setIndex((active + step + found.length) % found.length)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            choose(found[active], e.shiftKey)
          }
        }}
      />
      <ul id="palette-list" role="listbox" aria-label={t('palette.games')}>
        {found.map((g, i) => (
          <li key={g.id} id={`palette-${i}`} role="option" aria-selected={i === active} onMouseMove={() => setIndex(i)} onClick={(e) => choose(g, e.shiftKey)}>
            <Art className="thumb" src={g.cover} title="" />
            <span>{g.title}</span>
            <small>{status(g)}</small>
          </li>
        ))}
      </ul>
      <p className="hint">{!found[active] ? t('palette.noMatches') : canQuickLaunch(found[active], state.running)
        ? t('palette.keys') : `Enter · ${t('library.details')}`}</p>
    </Dialog>
  )
}
