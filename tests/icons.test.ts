/** The icons: that each is drawn, takes its colours from the theme and stands out from what it lies on. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { accents } from '../src/renderer/src/appearance'
import { Icon, type IconName } from '../src/renderer/src/Icon'
import { SHAPES } from '../src/renderer/src/icon-shapes'
import { Logo } from '../src/renderer/src/Logo'
import { contrast, deriveTheme, FIRST_COLOURS } from '../src/shared/custom-theme'
import { THEMES } from '../src/shared/types'

const folder = new URL('../src/renderer/src/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, folder), 'utf8')
const names = Object.keys(SHAPES) as IconName[]
const draw = (props: Parameters<typeof Icon>[0]): string => renderToStaticMarkup(createElement(Icon, props))

it('draws every icon inside its grid', () => {
  for (const name of names) {
    const html = draw({ name })
    expect(html.match(/<path /g)?.length, name).toBe(SHAPES[name].length)
    expect(SHAPES[name][0][0], `${name} starts with its outline`).toBe('mid')
    expect(SHAPES[name].length, `${name} has facets`).toBeGreaterThan(1)
    for (const [, path] of SHAPES[name]) {
      expect(path, name).toMatch(/^(M[\d.]+ [\d.]+(L[\d.]+ [\d.]+){2,}Z)+$/)
      for (const [at] of path.matchAll(/[\d.]+/g)) {
        expect(Number(at), name).toBeGreaterThanOrEqual(0)
        expect(Number(at), name).toBeLessThanOrEqual(24)
      }
    }
  }
})

it('hides an icon from screen readers unless it has a label', () => {
  for (const name of names) expect(draw({ name })).toMatch(/^<svg [^>]*aria-hidden="true"/)
  const named = draw({ name: 'search', label: 'Search' })
  expect(named).toContain('role="img" aria-label="Search"')
  expect(named).not.toContain('aria-hidden')
  expect(renderToStaticMarkup(createElement(Logo, { label: 'Obsidian' }))).toContain('role="img" aria-label="Obsidian"')
})

it('can be drawn twice on a page, as nothing in it has an id', () => {
  for (const name of names) expect(draw({ name })).not.toMatch(/\sid=|url\(/)
  expect(renderToStaticMarkup(createElement(Logo, { label: 'Obsidian' }))).not.toMatch(/\sid=|url\(/)
})

it('has no colour of its own: all of them come from the theme', () => {
  const plain = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const file of ['icons.css', 'Icon.tsx', 'icon-shapes.ts', 'Logo.tsx']) {
    const text = plain(read(file))
    expect(text, file).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(|oklch\(/i)
    for (const [start] of text.matchAll(/hsl\([^,)]{0,24}/g)) expect(start, file).toMatch(/^hsl\(from var\(--/)
  }
})

/** The least colours a theme in the stylesheet needs here. */
function themeOf(theme: string): { value: (name: string) => string; light: boolean } {
  const rules = read('style.css').split(`[data-theme='${theme}'] {`)[1]!.split('}')[0]!
  const value = (name: string): string => {
    const found = rules.match(new RegExp(`--${name}: ([^;]+);`))![1]!
    return /^#...$/.test(found) ? found.replace(/[^#]/g, '$&$&') : found
  }
  return { value, light: rules.includes('color-scheme: light') }
}
const mix = (a: string, b: string, part: number): string =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - part) + parseInt(b.slice(i, i + 2), 16) * part).toString(16).padStart(2, '0')).join('')}`

it('stands out by 3 to 1 in every theme and every accent, down to its faintest facet', () => {
  for (const theme of THEMES) {
    const { value, light } = themeOf(theme)
    const cut = parseInt(value('icon-cut')) / 100
    const inks = [value('accent'), value('soft'), ...Object.values(accents).map(([dark, pale]) => (light ? pale : dark))]
    for (const ink of inks) {
      const faint = mix(ink, light ? '#ffffff' : '#000000', cut)
      const grounds = ['bg', 'side', 'raised'].map(value)
      // The row of the page you are on. What is off is never there.
      if (ink !== value('soft')) grounds.push(mix(value('side'), ink, 0.15))
      for (const ground of grounds) expect(contrast(faint, ground), `${theme} ${ink} on ${ground}`).toBeGreaterThanOrEqual(3)
    }
  }
})

it('does so in a theme of your own too', () => {
  for (const background of ['#0d0817', '#ffffff', '#757575', '#3a3a00', '#c0d8ff']) {
    for (const accent of ['#ad77ff', '#777777', '#ffff00', '#0000ff']) {
      const { tokens, light } = deriveTheme({ ...FIRST_COLOURS, background, accent })
      const faint = mix(tokens['--accent']!, light ? '#ffffff' : '#000000', parseInt(tokens['--icon-cut']!) / 100)
      for (const ground of ['--bg', '--side', '--raised']) expect(contrast(faint, tokens[ground]!), `${background} ${accent}`).toBeGreaterThanOrEqual(3)
    }
  }
})

it('shows high contrast in the colour of the words beside it', () => {
  // A colour set on the drawing itself would stay as it is there.
  expect(read('style.css')).not.toMatch(/(\.nav\S*|\.update-banner) >? ?svg \{[^}]*color:/)
  expect(read('icons.css').split('@media (forced-colors: active)')[1]).toContain('fill: currentColor !important')
})

it('leaves the old pictures and the outlines beside them behind', () => {
  expect(existsSync(new URL('brand/dark', folder)) || existsSync(new URL('brand/light', folder))).toBe(false)
  // Only the small signs inside controls are still someone else's.
  const small = ['Check', 'ChevronLeft', 'ChevronRight', 'Copy', 'Ellipsis', 'Minus', 'Square', 'X']
  for (const file of readdirSync(folder).filter((f) => f.endsWith('.tsx'))) {
    const taken = read(file).match(/import \{ ([^}]+) \} from 'lucide-react'/)?.[1]?.split(', ') ?? []
    for (const name of taken) expect(small, `${name} in ${file}`).toContain(name)
  }
})
