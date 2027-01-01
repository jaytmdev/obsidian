/** The look: what the stylesheets promise each other, and the small rules behind how things appear. */
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { TaskProgress } from '../src/renderer/src/pages'
import { THEMES, type Task } from '../src/shared/types'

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

const job = (extra: Partial<Task>): Task => ({ id: 'j', gameId: 'x', title: 'X', kind: 'install', status: 'running', ...extra })
const bar = (task: Task): string | undefined => renderToStaticMarkup(createElement(TaskProgress, { task })).match(/<progress[^>]*>/)?.[0]

it('only marks the bar of a paused job, so only a running one shimmers', () => {
  expect(bar(job({ percent: 40 }))).not.toContain('paused')
  expect(bar(job({ status: 'paused', percent: 40 }))).toContain('class="paused"')
  // Nothing to show: a paused job that never got anywhere, and one that waits.
  expect(bar(job({ status: 'paused' }))).toBeUndefined()
  expect(bar(job({ status: 'queued' }))).toBeUndefined()
  expect(css).toMatch(/progress\.paused::-webkit-progress-value \{[^}]*animation: none/)
})

it('leaves the value off a bar whose length is unknown, which the page then draws as stripes', () => {
  expect(bar(job({ kind: 'sync' }))).not.toContain('value=')
  expect(bar(job({ percent: 0 }))).toContain('value="0"')
  expect(css).toContain('progress:indeterminate::-webkit-progress-bar')
})

it('keeps the side bar free of work that shows nothing', () => {
  const side = css.match(/^\.side \{[^}]*\}/m)![0]
  expect(side).not.toContain('backdrop-filter')
  expect(css.match(/^\.badge \{[^}]*\}/m)![0]).not.toContain('animation')
  expect(css.match(/^main \{[^}]*\}/m)![0]).toContain('scrollbar-gutter: stable')
})
