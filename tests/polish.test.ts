/** The look: what the stylesheets promise each other, and the small rules behind how things appear. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { THEMES } from '../src/shared/types'

const sheet = (name: string): string => readFileSync(new URL(`../src/renderer/src/${name}.css`, import.meta.url), 'utf8')
const css = sheet('style')
const sheets = [css, sheet('detail'), sheet('stats')]

const TOKENS = ['r-s', 'r-m', 'r-l', 't-fast', 't-slow', 'ease']

it('sets the shape and motion tokens once, outside the themes', () => {
  for (const token of TOKENS) expect(css.split(`--${token}:`).length, token).toBe(2)
  for (const theme of THEMES) {
    const rules = css.split(`[data-theme='${theme}'] {`)[1]!.split('}')[0]!
    for (const token of TOKENS) expect(rules, `${theme} --${token}`).not.toContain(`--${token}:`)
  }
})

it('only uses shape and motion tokens that exist', () => {
  for (const text of sheets) {
    for (const [, name] of text.matchAll(/var\(--((?:r|t)-[\w-]+|ease[\w-]*)/g)) expect(TOKENS, name).toContain(name)
  }
})

it('times every transition with the tokens', () => {
  for (const text of sheets) {
    for (const [rule] of text.matchAll(/transition: [^;}]+/g)) {
      if (rule.includes('none')) continue
      expect(rule, rule).not.toMatch(/\d(ms|s)\b/)
      expect(rule, rule).toMatch(/var\(--t-(fast|slow)\) var\(--ease\)/)
    }
  }
})

it('keeps the press from moving anything for those who asked for less motion', () => {
  const start = css.indexOf('/* Pressing answers at once')
  const moving = css.indexOf('@media (prefers-reduced-motion: no-preference) {', start)
  expect(start).toBeGreaterThan(0)
  expect(moving).toBeGreaterThan(start)
  // Up to the block that only applies when motion is fine, a press darkens and settles but never scales.
  expect(css.slice(start, moving)).not.toMatch(/(?<!gray)scale/)
})
