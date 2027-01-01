import { expect, it } from 'vitest'
import { chooseGames, selectionKey } from '../src/renderer/src/selection'

it('selects and inverts only the current results, including offscreen games', () => {
  const ids = Array.from({ length: 3000 }, (_, n) => String(n))
  const previous = new Set(['hidden', '0', '2999'])
  expect(chooseGames('all', ids, null)?.size).toBe(3000)
  const inverted = chooseGames('invert', ids, previous)
  expect(inverted?.size).toBe(2998)
  expect(inverted?.has('hidden')).toBe(false)
  expect(chooseGames('invert', ids, inverted)).toEqual(new Set(['0', '2999']))
  expect(previous.size).toBe(3)
  expect(chooseGames('clear', ids, previous)?.size).toBe(0)
  expect(chooseGames('clear', ids, null)).toBeNull()
  expect(chooseGames('all', [], null)).toBeNull()
})

it('accepts only plain Ctrl shortcuts and ignores composition and repeats', () => {
  const press = { key: 'A', ctrlKey: true, shiftKey: false, metaKey: false, altKey: false, isComposing: false, repeat: false, defaultPrevented: false }
  expect(selectionKey(press)).toBe('all')
  expect(selectionKey({ ...press, key: 'i' })).toBe('invert')
  expect(selectionKey({ ...press, key: 'd' })).toBe('clear')
  for (const field of ['shiftKey', 'metaKey', 'altKey', 'isComposing', 'repeat', 'defaultPrevented']) {
    expect(selectionKey({ ...press, [field]: true })).toBeUndefined()
  }
})
