/** Every key shortcut, for the code that answers them and for the list the user can open. */
import { t, type Key, type NamesIn } from './i18n'

/** Texts with nothing to fill in. */
export type PlainKey = { [K in Key]: [NamesIn<K>] extends [never] ? K : never }[Key]

/** Every page. Ctrl and a digit open them in this order, 0 the tenth. Those that had a digit first keep it, wherever the sidebar has them. */
export const PAGES = ['library', 'shops', 'downloads', 'storage', 'stats', 'trophies', 'mods', 'checkup', 'accounts', 'settings'] as const
export type PageId = (typeof PAGES)[number]
/** The same as they stand in the sidebar, which the gamepad goes through. */
export const SIDEBAR: readonly PageId[] = ['library', 'trophies', 'mods', 'stats', 'shops', 'downloads', 'storage', 'checkup', 'accounts', 'settings']

export type ShortcutId =
  | `page-${PageId}` | 'search' | 'palette' | 'preferences' | 'refresh' | 'play' | 'favorite' | 'fullscreen' | 'help' | 'console' | 'undo'

export interface Shortcut {
  id: ShortcutId
  /** Any of these, written the way keyName writes them. */
  keys: string[]
  textKey: PlainKey
}

/** The key browsers open their own console with. Obsidian has no other use for it. */
export const CONSOLE_KEY = 'F12'

const UNDO_KEYS = 'Ctrl+Z'

export const SHORTCUTS: Shortcut[] = [
  ...PAGES.map((page, i): Shortcut => ({ id: `page-${page}`, keys: [`Ctrl+${(i + 1) % 10}`], textKey: `nav.${page}` })),
  { id: 'search', keys: ['Ctrl+F'], textKey: 'keys.search' },
  { id: 'palette', keys: ['Ctrl+K'], textKey: 'keys.palette' },
  { id: 'preferences', keys: ['Ctrl+,'], textKey: 'keys.settings' },
  { id: 'refresh', keys: ['F5'], textKey: 'keys.refresh' },
  { id: 'play', keys: ['Ctrl+Enter'], textKey: 'keys.play' },
  { id: 'favorite', keys: ['F'], textKey: 'keys.favorite' },
  { id: 'fullscreen', keys: ['F11'], textKey: 'keys.fullscreen' },
  { id: 'help', keys: ['F1', '?'], textKey: 'keys.help' },
  { id: 'console', keys: [CONSOLE_KEY], textKey: 'keys.console' },
  { id: 'undo', keys: [UNDO_KEYS], textKey: 'undo.keys' }
]

type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

function keyName({ key, code, ctrlKey, altKey, shiftKey, metaKey }: KeyPress): string {
  // By place on the keyboard, as French ones need Shift to type a digit.
  const digit = ctrlKey && /^Digit(\d)$/.exec(code)?.[1]
  const name = digit || (key.length === 1 ? key.toUpperCase() : key)
  // Shift is part of typing a sign such as ?, so there it isn't a key of its own.
  const shift = shiftKey && (name.length > 1 || /[\p{L}\d]/u.test(name))
  return `${ctrlKey ? 'Ctrl+' : ''}${altKey ? 'Alt+' : ''}${metaKey ? 'Win+' : ''}${shift ? 'Shift+' : ''}${name}`
}

/** The shortcut for a key press, if any. While typing, a single letter or sign is just text, and the text box has an undo of its own. */
export function matchShortcut(e: KeyPress, typing: boolean): ShortcutId | null {
  const name = keyName(e)
  if (typing && (name.length === 1 || name === UNDO_KEYS)) return null
  return SHORTCUTS.find((s) => s.keys.includes(name))?.id ?? null
}

/** What is open over the page. 'other' may hold something half filled in, so it has to be closed first. */
export type Covering = 'palette' | 'help' | 'other' | null

export function mayRun(id: ShortcutId, e: Pick<KeyboardEvent, 'key' | 'repeat'>, open: Covering): boolean {
  if (e.repeat) return false
  if (open === null) return true
  return (id === 'palette' && open === 'palette') || (id === 'help' && open === 'help' && e.key === 'F1')
}

/** Whether a key pressed here belongs to the control itself. A list jumps to the choice with that letter. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.matches('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select, option, [contenteditable="true"]')

/** Keys as they are printed on the keyboard of the chosen language. */
export function showKeys(keys: string): string {
  const names: Partial<Record<string, PlainKey>> = { Ctrl: 'keys.ctrl', Shift: 'keys.shift', Enter: 'keys.enter', Space: 'keys.space' }
  return keys.split('+').map((part) => (names[part] ? t(names[part]) : part)).join(' ')
}

/**
 * The name of a system-wide shortcut, in the form the main process accepts, or null when these keys can't be one.
 * Goes by the key code, as that is what Windows goes by too.
 */
export function globalKeys(e: Pick<KeyboardEvent, 'keyCode' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string | null {
  const { keyCode: code } = e
  const key =
    (code >= 65 && code <= 90) || (code >= 48 && code <= 57) ? String.fromCharCode(code)
    : code >= 112 && code <= 135 ? `F${code - 111}`
    : code === 32 ? 'Space'
    : null
  if (!key || e.metaKey || !(e.ctrlKey || e.altKey)) return null
  return `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${key}`
}
