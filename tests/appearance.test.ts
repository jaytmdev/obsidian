import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { checkSettings } from '../src/main/data'
import { accents } from '../src/renderer/src/appearance'
import { ACCENTS, THEMES } from '../src/shared/types'

const css = readFileSync(new URL('../src/renderer/src/style.css', import.meta.url), 'utf8')

function luminance(hex: string): number {
  const full = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1)
  const [r, g, b] = full.match(/../g)!.map(pair => {
    const c = parseInt(pair, 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(first: string, second: string): number {
  const a = luminance(first)
  const b = luminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

for (const theme of THEMES) {
  it(`keeps ${theme} text and accent choices readable`, () => {
    const rules = css.split(`[data-theme='${theme}'] {`)[1]!.split('}')[0]!
    const token = (name: string): string => rules.split('--' + name + ': ')[1]!.split(';')[0]!
    const light = rules.includes('color-scheme: light')
    for (const surface of ['bg', 'side', 'raised']) {
      for (const label of ['text', 'soft', 'bad']) {
        expect(contrast(token(surface), token(label)), surface + '/' + label).toBeGreaterThanOrEqual(4.5)
      }
      for (const id of ACCENTS) {
        const fill = id === 'auto' ? token('accent') : accents[id][light ? 1 : 0]
        const ink = id === 'auto' ? token('on-accent') : light ? '#ffffff' : '#10121a'
        expect(contrast(fill, ink), id + ' button').toBeGreaterThanOrEqual(4.5)
        expect(contrast(fill, token(surface)), id + '/' + surface).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
}

it('validates appearance overrides without accepting arbitrary CSS', () => {
  for (const accent of ACCENTS) expect(checkSettings({ accent, ambient: false })).toEqual({ accent, ambient: false })
  for (const patch of [{ accent: 'unknown' }, { accent: 0 }, { ambient: 'false' }]) expect(() => checkSettings(patch)).toThrow()
})
