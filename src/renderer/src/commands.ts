/** What quick launch offers besides games, and how all of it is found. Pure functions only. */
import type { AppState, Game } from '../../shared/types'
import { findBest, type Findable } from './find'
import { t } from './i18n'
import { GROUPS, settingName, settingsNow, type SettingId } from './settings-list'
import { PAGES, SHORTCUTS, type PageId, type PlainKey, type ShortcutId } from './shortcuts'
import { quickResults } from './view'

export type ActionId = 'addGame' | 'importGames' | 'refresh' | 'random' | 'updates' | 'fullscreen' | 'console' | 'help'

export type Target = { kind: 'page'; page: PageId } | { kind: 'action'; action: ActionId } | { kind: 'setting'; setting: SettingId }
export type Command = Findable & Target & {
  name: PlainKey
  /** Shown beside it. */
  kindKey: PlainKey
  keys?: string
}
export type Found = { kind: 'game'; game: Game } | Command

/** What the commands depend on. */
type Now = Pick<AppState, 'versionNotes'> & { games: Pick<Game, 'hidden'>[] }

/** These are actions too, and once is enough. */
const TWICE: SettingId[] = ['fullScreen', 'console', 'keys']

/** Other words for a page whose name doesn't say all that is on it. */
const PAGE_WORDS: Partial<Record<PageId, PlainKey>> = { trophies: 'words.trophies', mods: 'words.mods', checkup: 'words.checkup' }

const keysOf = (id: ShortcutId): string | undefined => SHORTCUTS.find((s) => s.id === id)?.keys[0]

export function commandsNow(state: Now, big: boolean): Command[] {
  const action = (id: ActionId, name: PlainKey, words: PlainKey[], shortcut?: ShortcutId): Command =>
    ({ kind: 'action', action: id, name, words, kindKey: 'palette.action', keys: shortcut && keysOf(shortcut) })
  return [
    action('addGame', 'nav.addGame', ['words.addGame']),
    action('importGames', 'import.title', ['words.importGames']),
    action('refresh', 'nav.refresh', ['words.refresh', 'keys.refresh'], 'refresh'),
    // There has to be one to open.
    ...(state.games.some((g) => !g.hidden) ? [action('random', 'palette.random', ['words.random'])] : []),
    action('updates', 'update.check', ['words.updates']),
    action('fullscreen', big ? 'big.exit' : 'big.enter', ['words.fullScreen', 'big.enter'], 'fullscreen'),
    action('console', 'console.open', ['words.console'], 'console'),
    action('help', 'keys.title', ['words.keys'], 'help'),
    ...PAGES.map((page): Command => ({ kind: 'page', page, name: `nav.${page}`, words: PAGE_WORDS[page] ? [PAGE_WORDS[page]] : [], kindKey: 'palette.page', keys: keysOf(`page-${page}`) })),
    ...settingsNow(state).filter(({ id }) => !TWICE.includes(id)).map(({ id, name, words, hint, group }): Command =>
      ({ kind: 'setting', setting: id, name, words, hint, place: [GROUPS[group], 'nav.settings'], kindKey: GROUPS[group] }))
  ]
}

/** What to search for, and whether only commands are wanted. */
export function readQuery(query: string): { only: boolean; text: string } {
  const [, mark, text = ''] = /^\s*(>?)(.*)$/s.exec(query) ?? []
  return { only: !!mark, text: mark ? text : query }
}

/** Games come first, so that Enter starts the best of them. With nothing typed there are only games, if there are any. */
export function paletteResults(games: Game[], running: AppState['running'], commands: Command[], query: string): Found[] {
  const { only, text } = readQuery(query)
  const found: Found[] = only ? [] : quickResults(games, text, running).map((game) => ({ kind: 'game', game }))
  if (text.trim()) return [...found, ...findBest(commands, text)]
  return found.length ? found : commands
}

export const commandName = (command: Command): string => (command.kind === 'setting' ? settingName(command.setting) : t(command.name))
