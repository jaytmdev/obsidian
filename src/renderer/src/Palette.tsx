import { useMemo, useState, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { storeName, t } from './i18n'
import { Art, Dialog, useAttempt } from './ui'
import { matches, sortGames } from './view'

/** Type a few letters, press Enter, play. */
export function Palette({ state, onOpen, onClose }: { state: AppState; onOpen: (g: Game) => void; onClose: () => void }): ReactNode {
  const attempt = useAttempt()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const found = useMemo(
    () => sortGames(state.games.filter((g) => !g.hidden && matches(g.title, query)), 'recent')
      .sort((a, b) => Number(b.installed) - Number(a.installed))
      .slice(0, 8),
    [state.games, query]
  )

  const choose = (g: Game | undefined, details: boolean): void => {
    if (!g) return
    if (details || !g.installed) return onOpen(g)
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
        aria-activedescendant={found[index] && `palette-${index}`}
        aria-label={t('palette.find')}
        placeholder={t('palette.find')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setIndex(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const step = e.key === 'ArrowDown' ? 1 : -1
            if (found.length) setIndex((index + step + found.length) % found.length)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            choose(found[index], e.shiftKey)
          }
        }}
      />
      <ul id="palette-list" role="listbox" aria-label={t('palette.games')}>
        {found.map((g, i) => (
          <li key={g.id} id={`palette-${i}`} role="option" aria-selected={i === index} onMouseMove={() => setIndex(i)} onClick={(e) => choose(g, e.shiftKey)}>
            <Art className="thumb" src={g.cover} title="" />
            <span>{g.title}</span>
            <small>{g.installed ? storeName(g.store) : t('common.notInstalled')}</small>
          </li>
        ))}
      </ul>
      <p className="hint">{found.length ? t('palette.keys') : t('palette.noMatches')}</p>
    </Dialog>
  )
}
