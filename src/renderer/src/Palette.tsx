import { AppWindow, SlidersHorizontal, Zap } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AppState, Game } from '../../shared/types'
import { commandName, commandsNow, paletteResults, type Command, type Found } from './commands'
import { storeName, t } from './i18n'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import { Pager } from './Pager'
import { showKeys } from './shortcuts'
import { Art, Dialog, useAttempt } from './ui'
import { canQuickLaunch } from './view'

const SIZE = 8

const ICONS = { page: AppWindow, action: Zap, setting: SlidersHorizontal }

interface Props {
  state: AppState
  /** Whether Obsidian is in full screen now. */
  big: boolean
  onOpen: (g: Game) => void
  /** Carries out anything that isn't a game, and closes this. */
  onCommand: (command: Command) => void
  onClose: () => void
}

/** Type a few letters, press Enter, play. Pages, actions and settings are found here too. */
export function Palette({ state, big, onOpen, onCommand, onClose }: Props): ReactNode {
  const input = useRef<HTMLInputElement>(null)
  const attempt = useAttempt()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const found = useMemo(
    () => paletteResults(state.games, state.running, commandsNow(state, big), query),
    [state, big, query]
  )
  const active = found[index] ? index : 0

  const start = Math.floor(active / SIZE) * SIZE
  useLayoutEffect(() => {
    document.getElementById(`palette-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  const status = (g: Game): string => {
    if (state.running[g.id] === 'starting') return t('game.starting')
    if (state.running[g.id]) return t('common.playing')
    if (g.missing) return t('library.missingFlag')
    if (!g.installed) return t('common.notInstalled')
    return g.setupPending ? t('game.setUp') : storeName(g.store)
  }

  const choose = (item: Found | undefined, details: boolean): void => {
    if (!item) return
    if (item.kind !== 'game') return onCommand(item)
    const g = item.game
    if (details || !canQuickLaunch(g, state.running)) return onOpen(g)
    onClose()
    void attempt(() => window.obsidian.launch(g.id))
  }
  const chosen = found[active]
  const hint = !chosen ? t('palette.noMatches')
    : chosen.kind === 'action' ? t('palette.enterRuns')
    : chosen.kind !== 'game' ? t('palette.enter')
    : canQuickLaunch(chosen.game, state.running) ? t('palette.keys') : `Enter · ${t('library.details')}`

  return (
    <Dialog title={t('palette.title')} className="palette" onClose={onClose}>
      <input
        ref={input}
        maxLength={FILTER_TEXT_MAX}
        type="text"
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={chosen && `palette-${active}`}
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
          } else if (e.key === 'PageDown' || e.key === 'PageUp') {
            e.preventDefault()
            if (found.length) setIndex(Math.max(0, Math.min(found.length - 1, active + (e.key === 'PageDown' ? SIZE : -SIZE))))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            choose(chosen, e.shiftKey)
          }
        }}
      />
      <ul id="palette-list" role="listbox" aria-label={t('palette.results')}>
        {found.slice(start, start + SIZE).map((item, offset) => {
          const i = start + offset
          const Mark = item.kind === 'game' ? null : ICONS[item.kind]
          const name = item.kind === 'game' ? item.game.title : commandName(item)
          return (
          <li key={item.kind === 'game' ? item.game.id : `${item.kind} ${item.name}`} id={`palette-${i}`} role="option" aria-posinset={i + 1} aria-setsize={found.length} aria-selected={i === active} onMouseMove={() => setIndex(i)} onClick={(e) => choose(item, e.shiftKey)}>
            {item.kind === 'game' ? <Art className="thumb" src={item.game.cover} title="" /> : <i className="palette-mark" aria-hidden="true">{Mark && <Mark />}</i>}
            <span className="clip" title={name}>{name}</span>
            {item.kind !== 'game' && item.keys && <kbd>{showKeys(item.keys)}</kbd>}
            <small>{item.kind === 'game' ? status(item.game) : t(item.kindKey)}</small>
          </li>
          )
        })}
      </ul>
      <Pager start={start} size={SIZE} count={found.length} jump={next => {
        setIndex(next)
        input.current?.focus()
      }} />
      <p className="hint palette-hint"><span>{hint}</span><span>{t('palette.only')}</span></p>
    </Dialog>
  )
}
