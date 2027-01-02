import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { checkSettings } from '../src/main/data'
import { accents, applyAppearance, coloursOf } from '../src/renderer/src/appearance'
import { CustomTheme } from '../src/renderer/src/CustomTheme'
import { AccentChoice, ThemeChoice } from '../src/renderer/src/Look'
import {
  COLOUR_KEYS, contrast, deriveTheme, FIRST_COLOURS, fromHsl, readThemeCode, themeCode, toHsl, type CustomColours
} from '../src/shared/custom-theme'
import { ACCENTS, THEMES, type Settings } from '../src/shared/types'

const css = readFileSync(new URL('../src/renderer/src/style.css', import.meta.url), 'utf8')
const blend = (a: string, b: string, part: number): string =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - part) + parseInt(b.slice(i, i + 2), 16) * part).toString(16).padStart(2, '0')).join('')}`

/** The corners, the greys where neither black nor white is clearly better, and a spread of everything else. */
const samples: CustomColours[] = []
const odd = ['#000000', '#ffffff', '#757575', '#767676', '#777777', '#808080', '#888888', '#ff0000', '#00ff00', '#0000ff', '#ffff00']
for (const background of odd) for (const surface of odd) samples.push({ background, surface, text: '#808080', accent: '#ff0000' }, { background, surface, text: background, accent: surface })
let seed = 7
const next = (): string => {
  seed = (seed * 48271) % 2147483647
  return `#${(seed % 0x1000000).toString(16).padStart(6, '0')}`
}
for (let i = 0; i < 400; i++) samples.push({ background: next(), surface: next(), text: next(), accent: next() })

describe('the colours worked out from the four', () => {
  it('are the same ones every theme in the stylesheet sets', () => {
    const block = css.split("[data-theme='obsidian'] {")[1]!.split('}')[0]!
    const names = [...block.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]!)
    // The standard positive-status ink is shared by the built-ins in kit.css.
    expect(Object.keys(deriveTheme(FIRST_COLOURS).tokens)).toEqual([...names, '--good'])
  })

  it('can always be read, whatever was chosen', () => {
    for (const colours of samples) {
      const { tokens, light, glow } = deriveTheme(colours)
      const said = JSON.stringify(colours)
      for (const [key, value] of Object.entries(tokens)) expect(value, said).toMatch(key === '--icon-cut' ? /^\d+%$/ : /^#[\da-f]{6}$/)
      for (const ground of ['--bg', '--side', '--raised']) {
        for (const ink of ['--text', '--soft', '--bad', '--good', '--accent']) expect(contrast(tokens[ground]!, tokens[ink]!), `${said} ${ground} ${ink}`).toBeGreaterThanOrEqual(4.5)
      }
      expect(contrast(tokens['--accent']!, tokens['--on-accent']!), said).toBeGreaterThanOrEqual(4.5)
      // The picture behind a game and the glow are only there when text can be read over them too.
      if (!glow) continue
      const washed = blend(tokens['--bg']!, light ? '#000000' : '#ffffff', light ? 0.08 : 0.12)
      const glowing = blend(tokens['--bg']!, tokens['--accent']!, 0.14)
      for (const ink of ['--text', '--soft', '--bad', '--good']) for (const ground of [washed, glowing]) expect(contrast(ground, tokens[ink]!), said).toBeGreaterThanOrEqual(4.49)
      expect(contrast(washed, tokens['--accent']!), said).toBeGreaterThanOrEqual(4.49)
    }
  })

  it('keep positive status text readable on a mid-grey custom card', () => {
    for (const background of ['#888888', '#404040']) {
      const { tokens, glow } = deriveTheme({ ...FIRST_COLOURS, background, surface: background })
      const card = blend(tokens['--raised']!, tokens['--accent']!, 0.09)
      for (const ground of [card, blend(card, tokens['--side']!, 0.78)]) {
        expect(contrast(ground, tokens['--good']!)).toBeGreaterThanOrEqual(4.5)
      }
      // Brighten status ink instead of removing a glow that the rest of the theme can handle.
      if (background === '#404040') expect(glow).toBe(true)
    }
  })

  it('reckon with the picture and the glow as strong as the stylesheet makes them', () => {
    expect([...css.matchAll(/--wash: ([\d.]+);/g)].map((m) => m[1])).toEqual(['0.12', '0.08'])
    // In the lower corners, where the light is strongest of all places that may hold small text.
    const kit = readFileSync(new URL('../src/renderer/src/kit.css', import.meta.url), 'utf8')
    expect(kit).toContain('radial-gradient(ellipse 60% 55% at 0% 105%, color-mix(in srgb, var(--accent) 17%, transparent), transparent)')
    expect(Number(kit.match(/at 102% 104%, color-mix\(in srgb, var\(--accent-2\) (\d+)%/)![1])).toBeLessThanOrEqual(17)
  })

  it('leave good colours alone, and say which ones they had to change', () => {
    expect(deriveTheme(FIRST_COLOURS)).toMatchObject({
      light: false, glow: true, changed: [], tokens: { '--bg': '#0d0817', '--raised': '#1c132c', '--text': '#f1edfb', '--accent': '#ad77ff', '--icon-cut': '28%' }
    })
    expect(deriveTheme({ background: '#f7f2e7', surface: '#fffcf5', text: '#302318', accent: '#924019' })).toMatchObject({ light: true, glow: true, changed: [] })
    expect(deriveTheme({ ...FIRST_COLOURS, text: '#332244' }).changed).toEqual(['text'])
    expect(deriveTheme({ ...FIRST_COLOURS, surface: '#ffffff', accent: '#000000' }).changed).toEqual(['surface', 'accent'])
    // The background is always the one that was chosen, as the window opens in it.
    for (const colours of samples) expect(deriveTheme(colours).tokens['--bg']).toBe(colours.background)
  })
})

describe('the code to share', () => {
  it('comes back as the same colours', () => {
    expect(themeCode(FIRST_COLOURS)).toBe('OBS1-0D0817-1C132C-F1EDFB-AD77FF')
    for (const colours of samples) expect(readThemeCode(themeCode(colours))).toEqual(colours)
    expect(readThemeCode('  obs1-0d0817-1c132c-f1edfb-ad77ff\n')).toEqual(FIRST_COLOURS)
  })

  it('is refused when it is anything else', () => {
    for (const bad of [
      '', 'OBS1', 'OBS2-0D0817-1C132C-F1EDFB-AD77FF', 'OBS1-0D0817-1C132C-F1EDFB', 'OBS1-0D0817-1C132C-F1EDFB-AD77FF-000000', 'OBS1-0D0817-1C132C-F1EDFB-AD77FG',
      'OBS1-0D0817-1C132C-F1EDFB-AD77F', 'x OBS1-0D0817-1C132C-F1EDFB-AD77FF', 'OBS1-0D0817-1C132C-F1EDFB-AD77FF;}', '{"background":"#000000"}', ' '.repeat(500), null, 5, {}
    ]) expect(readThemeCode(bad), String(bad)).toBeNull()
  })
})

it('takes only the four colours, each as #rrggbb', () => {
  expect(checkSettings({ theme: 'custom', customTheme: FIRST_COLOURS })).toEqual({ theme: 'custom', customTheme: FIRST_COLOURS })
  const { accent: _, ...three } = FIRST_COLOURS
  for (const bad of ['red', '#fff', '#0d08170', '#0d081', 'url(x)', '#0d081g', '0d0817', '#0d0817;', '#0d0817\n', ' #0d0817', 5, null]) {
    expect(() => checkSettings({ customTheme: { ...FIRST_COLOURS, accent: bad } as CustomColours }), String(bad)).toThrow(/can't use that setting/)
  }
  for (const bad of [three, { ...FIRST_COLOURS, extra: '#000000' }, [], null, 'x', undefined]) expect(() => checkSettings({ customTheme: bad })).toThrow()
})

it('turns colours into hue, saturation and lightness and back', () => {
  expect(toHsl('#ad77ff')).toEqual({ h: 264, s: 100, l: 73 })
  expect(fromHsl({ h: 0, s: 100, l: 50 })).toBe('#ff0000')
  expect(fromHsl({ h: 240, s: 100, l: 50 })).toBe('#0000ff')
  for (let h = 0; h < 360; h += 7) for (const s of [0, 40, 100]) for (const l of [0, 30, 80, 100]) expect(fromHsl({ h, s, l })).toMatch(/^#[\da-f]{6}$/)
  expect(toHsl('#808080')).toEqual({ h: 0, s: 0, l: 50 })
})

describe('on the page', () => {
  const page = () => {
    const style = new Map<string, string>()
    const root = { dataset: {} as Record<string, string>, style: { setProperty: (k: string, v: string) => void style.set(k, v), removeProperty: (k: string) => void style.delete(k) } }
    return { root: root as unknown as HTMLElement, data: root.dataset, style }
  }

  it('sets every colour itself, and leaves none behind for another theme', () => {
    const { root, data, style } = page()
    applyAppearance(root, { theme: 'custom', customTheme: { ...FIRST_COLOURS, background: '#ffffff' } })
    expect(data).toEqual({ theme: 'custom', accent: 'auto', ambient: 'true', scheme: 'light' })
    expect(style.get('--bg')).toBe('#ffffff')
    expect(style.get('--good')).toMatch(/^#[\da-f]{6}$/)
    expect(style.get('color-scheme')).toBe('light')
    applyAppearance(root, { theme: 'midnight' })
    expect(data).toEqual({ theme: 'midnight', accent: 'auto', ambient: 'true' })
    expect(style.size).toBe(0)
    applyAppearance(root, { theme: 'midnight', accent: 'mint' })
    expect([...style.keys()]).toEqual(['--accent', '--on-accent'])
  })

  it('leaves the glow out where text could not be read in it', () => {
    const { root, data } = page()
    applyAppearance(root, { theme: 'custom', customTheme: { ...FIRST_COLOURS, background: '#757575' } })
    expect(data['ambient']).toBe('false')
  })

  it('uses an accent chosen apart from the theme, and keeps it readable too', () => {
    for (const accent of ACCENTS) {
      for (const background of ['#0d0817', '#ffffff', '#707070']) {
        const { root, style } = page()
        const look = { theme: 'custom', accent, customTheme: { ...FIRST_COLOURS, background } } as const
        applyAppearance(root, look)
        expect(contrast(style.get('--bg')!, style.get('--accent')!)).toBeGreaterThanOrEqual(4.5)
        expect(coloursOf(look).accent).toBe(accent === 'auto' ? FIRST_COLOURS.accent : accents[accent][background === '#ffffff' ? 1 : 0])
      }
    }
  })

  const settings = (extra: Partial<Settings> = {}): Settings => ({ theme: 'custom', ...extra }) as Settings
  const nothing = (): void => {}

  it('stands next to the other themes, except in the welcome', () => {
    const tiles = (theme: Settings['theme'], builtIn?: boolean): number =>
      renderToStaticMarkup(createElement(ThemeChoice, { theme, set: nothing, builtIn })).match(/class="theme"/g)!.length
    expect([tiles('ember'), tiles('ember', true), tiles('custom', true)]).toEqual([THEMES.length + 1, THEMES.length, THEMES.length + 1])
  })

  it('has a picker and a box for each colour, and only while it is in use', () => {
    const html = renderToStaticMarkup(createElement(CustomTheme, { settings: settings(), set: nothing }))
    expect(html.match(/type="color"/g)).toHaveLength(COLOUR_KEYS.length)
    for (const name of ['Background', 'Cards', 'Text', 'Accent']) expect(html).toContain(`type="color" aria-label="${name}"`)
    expect(html).toContain('<code>OBS1-0D0817-1C132C-F1EDFB-AD77FF</code>')
    const look = (s: Settings): string => renderToStaticMarkup(createElement(AccentChoice, { settings: s, set: nothing }))
    expect(look(settings())).toContain('type="color"')
    expect(look(settings({ theme: 'ember' }))).not.toContain('type="color"')
  })
})
