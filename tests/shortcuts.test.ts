import { describe, expect, it } from 'vitest'
import { en } from '../src/shared/locales/en'
import { setLanguage } from '../src/shared/i18n'
import { checkSettings } from '../src/main/data'
import { globalKeys, matchShortcut, mayRun, PAGES, SHORTCUTS, showKeys } from '../src/renderer/src/shortcuts'

const press = (key: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ key, code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...extra })
const ctrl = (key: string, extra: Partial<KeyboardEvent> = {}) => press(key, { ctrlKey: true, ...extra })

describe('the table', () => {
  it('uses no key twice, and every text exists', () => {
    const keys = SHORTCUTS.flatMap((s) => s.keys)
    expect(new Set(keys).size).toBe(keys.length)
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length)
    expect(SHORTCUTS.filter((s) => !(s.textKey in en))).toEqual([])
  })

  it('gives every page a digit', () => {
    expect(PAGES.length).toBeLessThan(10)
    PAGES.forEach((page, i) => expect(matchShortcut(ctrl(`${i + 1}`, { code: `Digit${i + 1}` }), false)).toBe(`page-${page}`))
  })
})

describe('a key press', () => {
  it('finds its shortcut', () => {
    expect(matchShortcut(ctrl('f'), false)).toBe('search')
    expect(matchShortcut(ctrl('K'), false)).toBe('palette') // With Caps Lock.
    expect(matchShortcut(ctrl(','), false)).toBe('preferences')
    expect(matchShortcut(ctrl('Enter'), false)).toBe('play')
    expect(matchShortcut(press('F5'), false)).toBe('refresh')
    expect(matchShortcut(press('F11'), false)).toBe('fullscreen')
    expect(matchShortcut(press('f'), false)).toBe('favorite')
    expect(matchShortcut(press('F1'), false)).toBe('help')
    expect(matchShortcut(press('?', { shiftKey: true }), false)).toBe('help')
    expect(matchShortcut(press('F12'), false)).toBe('console')
    expect(matchShortcut(ctrl('&', { code: 'Digit1' }), false)).toBe('page-library') // A French keyboard.
  })

  it('needs exactly the right keys', () => {
    for (const e of [
      press('k'), press('Enter'), press('1', { code: 'Digit1' }), ctrl('0', { code: 'Digit0' }), ctrl('f', { altKey: true }), ctrl('f', { shiftKey: true }),
      press('F', { shiftKey: true }), press('f', { metaKey: true }), press('F5', { shiftKey: true }), ctrl('F5'), press('Control')
    ]) expect(matchShortcut(e, false), JSON.stringify(e)).toBeNull()
  })

  it('is only text while typing when it is a single letter or sign', () => {
    expect(matchShortcut(press('f'), true)).toBeNull()
    expect(matchShortcut(press('?', { shiftKey: true }), true)).toBeNull()
    expect(matchShortcut(ctrl('f'), true)).toBe('search')
    // A text box takes back what was typed in it.
    expect([matchShortcut(ctrl('z'), true), matchShortcut(ctrl('z'), false)]).toEqual([null, 'undo'])
    expect(matchShortcut(press('F1'), true)).toBe('help')
    expect(matchShortcut(press('F12'), true)).toBe('console')
  })
})

describe('whether it may run', () => {
  it('only closes its own dialog while one is open', () => {
    for (const { id, keys } of SHORTCUTS) {
      const key = keys[0]!
      expect(mayRun(id, press(key), null)).toBe(true)
      expect(mayRun(id, press(key), 'other')).toBe(false)
      expect(mayRun(id, press(key), 'palette')).toBe(id === 'palette')
      expect(mayRun(id, press(key), 'help')).toBe(id === 'help')
    }
    expect(mayRun('help', press('?'), 'help')).toBe(false)
  })

  it('ignores a key that is held down', () => {
    for (const { id } of SHORTCUTS) expect(mayRun(id, press('x', { repeat: true }), null)).toBe(false)
  })
})

it('writes keys as they are on the keyboard', () => {
  expect(showKeys('Ctrl+Shift+Space')).toBe('Ctrl Shift Space')
  setLanguage('de', 'de')
  expect(showKeys('Ctrl+Enter')).toBe('Strg Eingabe')
  setLanguage('en', 'en')
})

it('records a system-wide shortcut the main process accepts', () => {
  const down = (keyCode: number, extra: Partial<KeyboardEvent> = {}) => ({ ...ctrl('x', extra), keyCode })
  expect(globalKeys(down(79, { altKey: true }))).toBe('Ctrl+Alt+O')
  expect(globalKeys(down(32, { ctrlKey: false, altKey: true, shiftKey: true }))).toBe('Alt+Shift+Space')
  for (const code of [48, 57, 65, 90, 112, 135, 32]) {
    const globalShortcut = globalKeys(down(code))!
    expect(checkSettings({ globalShortcut })).toEqual({ globalShortcut })
  }
  // Only Shift, none at all, the Windows key, the keys themselves and those that aren't offered.
  for (const e of [
    down(79, { ctrlKey: false, shiftKey: true }), down(79, { ctrlKey: false }), down(79, { metaKey: true }), down(17), down(18), down(13), down(136), down(188)
  ]) expect(globalKeys(e)).toBeNull()
})
