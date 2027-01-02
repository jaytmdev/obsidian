/** The look: what the stylesheets promise each other, and the small rules behind how things appear. */
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { applyPlaying, isPlaying } from '../src/renderer/src/appearance'
import { Detail } from '../src/renderer/src/Detail'
import { Ghosts } from '../src/renderer/src/LibraryPage'
import { TaskProgress } from '../src/renderer/src/pages'
import { artClass, recent, seenArt } from '../src/renderer/src/seen'
import { Art } from '../src/renderer/src/ui'
import { THEMES, type AppState, type Task } from '../src/shared/types'

const sheet = (name: string): string => readFileSync(new URL(`../src/renderer/src/${name}.css`, import.meta.url), 'utf8')
const css = sheet('style')
const sheets = [css, sheet('detail'), sheet('stats'), sheet('kit'), sheet('carousel'), sheet('settings')]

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

it('counts a game as open once it runs, not while it starts', () => {
  expect(isPlaying({})).toBe(false)
  expect(isPlaying({ a: 'starting' })).toBe(false)
  expect(isPlaying({ a: 'starting', b: 'running' })).toBe(true)
})

it('marks the page while a game is open and takes the mark away after', () => {
  const root = { dataset: {} as Record<string, string> } as unknown as HTMLElement
  applyPlaying(root, true)
  expect(root.dataset).toEqual({ playing: 'true' })
  applyPlaying(root, true)
  applyPlaying(root, false)
  expect(root.dataset).toEqual({})
})

it('stops what moves by itself and what blurs while a game is open, and never the pointer', () => {
  const rules = [...css.matchAll(/^:root\[data-playing\][^{]*\{[^}]*\}/gm)].map((m) => m[0]).join('\n')
  for (const part of ['.spin', 'progress::-webkit-progress-value', 'progress::-webkit-progress-bar', 'dialog::backdrop']) expect(rules, part).toContain(part)
  expect(rules).not.toContain('pointer-events')
  // Every blur and every endless animation in the sheets has an answer under the mark.
  for (const text of sheets) {
    for (const [rule] of text.matchAll(/^[^\n{}]*\{[^}]*(backdrop-filter: blur|animation: [^;]*infinite)[^}]*\}/gm)) {
      if (rule.startsWith(':root[data-playing]')) continue
      const selector = rule.split('{')[0]!.trim()
      const named = selector.split(',').every((one) => {
        const last = one.trim().split(/\s+/).at(-1)!.replace(/^progress:indeterminate/, 'progress')
        return rules.includes(last) || rules.includes(last.replace(/^\./, ''))
      })
      expect(named, selector).toBe(true)
    }
  }
})

const rgb = (hex: string): number[] => (hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1)).match(/../g)!.map((pair) => parseInt(pair, 16))
const luminance = (colour: number[]): number => {
  const [r, g, b] = colour.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: number[], b: number[]): number => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05)

it('keeps text readable over the faint picture behind a game, whatever the picture', () => {
  const strength = Number(css.match(/^\.backdrop \{ --wash: ([\d.]+);/m)![1])
  const onLight = Number(css.match(/^:root:is\(\[data-theme='daylight'\], \[data-theme='frost'\], \[data-theme='parchment'\], \[data-scheme='light'\]\) \.backdrop \{ --wash: ([\d.]+);/m)![1])
  // Nothing else decides how strong it is.
  expect(css.match(/^\.backdrop > \* \{[^}]*\}/m)![0]).toContain('opacity: var(--wash);')
  expect(css.split('--wash:').length).toBe(3)
  expect(strength).toBeGreaterThan(0)
  expect(onLight).toBeGreaterThan(0)
  for (const theme of THEMES) {
    const rules = css.split(`[data-theme='${theme}'] {`)[1]!.split('}')[0]!
    const token = (name: string): number[] => rgb(rules.split('--' + name + ': ')[1]!.split(';')[0]!)
    const light = rules.includes('color-scheme: light')
    // The worst a picture can do: all white under light text, all black under dark text. Blur and colour can't go past either.
    const worst = light ? 0 : 255
    const alpha = light ? onLight : strength
    const ground = token('bg').map((c) => alpha * worst + (1 - alpha) * c)
    for (const ink of ['text', 'soft', 'bad', 'accent']) expect(contrast(token(ink), ground), `${theme} ${ink}`).toBeGreaterThanOrEqual(4.5)
  }
})

it('only shows that picture with the glow, and not in Blackout, high contrast or while a game is open', () => {
  expect(css.match(/^\.backdrop \{[^}]*\}/m)![0]).toMatch(/display: none;.*pointer-events: none/)
  const shown = [...css.matchAll(/^.*\.backdrop \{ display: block; \}$/gm)]
  expect(shown).toHaveLength(1)
  expect(shown[0]![0].trim()).toBe(":root[data-ambient='true']:not([data-theme='blackout'], [data-playing]) .backdrop { display: block; }")
  // Inside the block that high contrast leaves out.
  const block = css.lastIndexOf('@media', shown[0]!.index)
  expect(css.slice(block, css.indexOf('{', block)).trim()).toBe('@media (forced-colors: none)')
})

it('keeps the filmstrip on its own opaque surface and fits it without clipping controls', () => {
  const text = sheet('carousel')
  expect(text).toMatch(/\.resume-nav \{[^}]*grid-row: 2;[^}]*background: var\(--side\)/)
  expect(text).toMatch(/\.resume-strip \{[^}]*overflow-x: auto/)
  expect(text).toMatch(/\.resume-steps \{[^}]*flex: none/)
})

it('keeps cover-only spotlight posters intact without a full-scene blur', () => {
  const text = sheet('carousel')
  expect(text).toMatch(/\.resume-picture\.of-cover \.resume-art \{[^}]*object-fit: contain/)
  expect(text).not.toContain('blur(')
})

it('blurs no detail picture while a game is open', () => {
  const text = sheet('detail')
  const blurred = [...text.matchAll(/^(\S.*?) \{[^}]*filter: blur\(/gm)].map((m) => m[1]!)
  expect(blurred.length).toBeGreaterThan(0)
  for (const selector of blurred) expect(text).toContain(`:root[data-playing] ${selector} { scale: 1; filter: none; }`)
})

it('draws the light behind the pages in the theme\'s colours only, and not in high contrast', () => {
  const kit = sheet('kit')
  expect(kit).toMatch(/^\.atmosphere svg \{ display: none;/m)
  const shown = kit.indexOf(":root[data-ambient='true'] .atmosphere svg { display: block; }")
  expect(kit.slice(kit.lastIndexOf('@media', shown), shown)).toMatch(/^@media \(forced-colors: none\)/)
  // No theme needs anything here but its own accent.
  expect(kit).toMatch(/--accent-2: oklch\(from var\(--accent\)/)
  expect(kit.match(/^\.atmosphere[^{]*\{[^}]*\}/gm)!.join()).not.toMatch(/animation|blur/)
})

it('draws the picture behind a game for nobody to read, with the theme standing in for a missing one', () => {
  const state = { running: {}, tidying: [], games: [], helpers: [], drives: [], settings: { theme: 'ember', savedFilters: [], saveBackupDir: '' } } as unknown as AppState
  const page = (hero?: string): string => renderToStaticMarkup(createElement(Detail, {
    game: { id: 'x', store: 'steam', appId: 'x', title: 'X', installed: false, favorite: false, hidden: false, collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, hero },
    state, collections: [], copies: new Map(), onOpen: () => {}, onBack: () => {}, onSettings: () => {}
  }))
  const behind = (html: string): string => html.match(/<div class="backdrop"[^>]*>.*?<\/div>/)![0]
  expect(behind(page('obsidian-art://x/hero'))).toMatch(/^<div class="backdrop" aria-hidden="true"><img[^>]*src="obsidian-art:\/\/x\/hero"[^>]*alt=""/)
  expect(behind(page())).toMatch(/^<div class="backdrop" aria-hidden="true"><svg class="theme-art" data-theme="ember"/)
})

it('remembers only the newest of what it was shown, and forgets the oldest first', () => {
  const kept = recent<string>(3)
  for (const x of ['a', 'b', 'c']) kept.add(x)
  kept.add('a') // Shown again, so the newest once more.
  kept.add('d')
  expect(['a', 'b', 'c', 'd'].filter((x) => kept.has(x))).toEqual(['a', 'c', 'd'])
  for (let i = 0; i < 50; i++) kept.add(`n${i}`)
  expect(['a', 'c', 'd', 'n46'].map((x) => kept.has(x))).toEqual([false, false, false, false])
  expect(['n47', 'n48', 'n49'].every((x) => kept.has(x))).toBe(true)
})

it('brings a picture in softly once, and not again when its cover is made anew', () => {
  const seen = recent<string>(10)
  expect(artClass('a.jpg', null, seen)).toBe('art-wait')
  // It arrived while this cover was waiting for it.
  seen.add('a.jpg')
  expect(artClass('a.jpg', 'a.jpg', seen)).toBe('art-in')
  // The same picture in a cover that is new, as after scrolling away and back.
  expect(artClass('a.jpg', null, seen)).toBe('')
  // The cover got another picture.
  expect(artClass('b.jpg', 'a.jpg', seen)).toBe('art-wait')
})

it('asks for pictures late and off the main thread, and hides one only until it is there', () => {
  const drawn = (src: string): string => renderToStaticMarkup(createElement(Art, { src, title: 'X', className: 'cover' }))
  expect(drawn('obsidian-art://new/cover')).toBe('<img class="cover art-wait" src="obsidian-art://new/cover" alt="" loading="lazy" decoding="async" draggable="false"/>')
  seenArt.add('obsidian-art://old/cover')
  expect(drawn('obsidian-art://old/cover')).toContain('class="cover"')
  for (const className of ['cover', 'resume-art', 'strip-cover']) {
    const html = renderToStaticMarkup(createElement(Art, { src: 'obsidian-art://old/cover', title: 'X', className }))
    expect(html).toContain('loading="eager" decoding="sync"')
    expect(html).not.toContain('art-wait')
  }
  expect(renderToStaticMarkup(createElement(Art, { title: 'X', className: 'cover' }))).toBe('<span class="cover art-blank">X</span>')
  expect(css).toMatch(/^img\.art-wait \{ opacity: 0; \}$/m)
})

it('stands twelve cover shapes in for a library that is still being looked for', () => {
  const html = renderToStaticMarkup(createElement(Ghosts, { coverSize: 168 }))
  expect(html).toMatch(/^<div class="grid ghosts" style="--cover:168px">/)
  expect(html.match(/<span class="ghost" aria-hidden="true"><\/span>/g)).toHaveLength(12)
  // The sentence is still there for a screen reader, which the shapes tell nothing.
  expect(html).toContain('<p class="unseen">Looking for games on this PC…</p>')
})
