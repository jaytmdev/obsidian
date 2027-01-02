/**
 * The theme the user makes: four colours, and every other one worked out from them. Text that would be hard to read is
 * moved towards white or black until it isn't, and so is a surface that no text could be read on.
 */

export const COLOUR_KEYS = ['background', 'surface', 'text', 'accent'] as const
export type ColourKey = (typeof COLOUR_KEYS)[number]
/** Each as #rrggbb. */
export type CustomColours = Record<ColourKey, string>

/** Where someone starts who has made none yet: the colours of Obsidian's own theme. */
export const FIRST_COLOURS: CustomColours = { background: '#0d0817', surface: '#1c132c', text: '#f1edfb', accent: '#ad77ff' }

const HEX = /^#[\da-f]{6}$/i
export const isHex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value)

/** Has the four colours and nothing else. They end up in the page's styles, so nothing but #rrggbb will do. */
export const isCustomColours = (value: unknown): value is CustomColours =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === COLOUR_KEYS.length &&
  COLOUR_KEYS.every((key) => Object.hasOwn(value, key) && isHex((value as Record<string, unknown>)[key]))

export const sameColours = (a: CustomColours, b: CustomColours): boolean =>
  COLOUR_KEYS.every((key) => a[key].toLowerCase() === b[key].toLowerCase())

/* The code to share. It holds the colours in the order of COLOUR_KEYS, and a number for the day that changes. */
const CODE = /^obs1((?:-[\da-f]{6}){4})$/

export const themeCode = (colours: CustomColours): string =>
  `OBS1${COLOUR_KEYS.map((key) => `-${colours[key].slice(1).toUpperCase()}`).join('')}`

/** The colours in a code, or null when it isn't one. Spaces around it and small letters are fine. */
export function readThemeCode(text: unknown): CustomColours | null {
  if (typeof text !== 'string' || text.length > 200) return null
  const found = CODE.exec(text.trim().toLowerCase())
  if (!found) return null
  const [background, surface, ink, accent] = found[1]!.slice(1).split('-').map((part) => `#${part}`)
  return { background: background!, surface: surface!, text: ink!, accent: accent! }
}

type Rgb = [number, number, number]
const toRgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb
const toHex = (rgb: readonly number[]): string => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`

/** So much of `b` in `a`, the way color-mix(in srgb) does it. */
function mix(a: string, b: string, part: number): string {
  const [from, to] = [toRgb(a), toRgb(b)]
  return toHex(from.map((c, i) => c + (to[i]! - c) * part))
}

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** From 1 to 21, as in WCAG. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** What WCAG asks of ordinary text. */
export const READABLE = 4.5
/** Enough for text to still have colours of its own. */
const ROOMY = 7
const readable = (ink: string, grounds: readonly string[]): boolean => grounds.every((ground) => contrast(ink, ground) >= READABLE)

const STEPS = 64
/** The colour itself, or the first on the way to `end` that will do. */
function towards(colour: string, end: string, fine: (colour: string) => boolean): string {
  for (let step = 0; step < STEPS; step++) {
    const tried = step ? mix(colour, end, step / STEPS) : colour
    if (fine(tried)) return tried
  }
  return end
}

const WHITE = '#ffffff'
const BLACK = '#000000'

/** Hue in degrees, and saturation and lightness from 0 to 100. */
export interface Hsl { h: number; s: number; l: number }

export function toHsl(hex: string): Hsl {
  const [r, g, b] = toRgb(hex).map((c) => c / 255) as Rgb
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)]
  const [l, range] = [(max + min) / 2, max - min]
  if (!range) return { h: 0, s: 0, l: Math.round(l * 100) }
  const h = max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4
  return {
    h: Math.round((h * 60 + 360) % 360) % 360, s: Math.round(range / (1 - Math.abs(2 * l - 1)) * 100), l: Math.round(l * 100)
  }
}

export function fromHsl({ h, s, l }: Hsl): string {
  const reach = s / 100 * Math.min(l / 100, 1 - l / 100)
  const part = (n: number): number => {
    const k = (n + h / 30) % 12
    return (l / 100 - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255
  }
  return toHex([part(0), part(8), part(4)])
}

export interface CustomTheme {
  /** Every colour a theme in style.css sets, by the same names. */
  tokens: Record<string, string>
  light: boolean
  /** Text stays readable in the accent's glow and over the picture behind a game. Otherwise both are left out. */
  glow: boolean
  /** The chosen colours that are shown a little differently, so that text can be read. */
  changed: ColourKey[]
}

/** What an icon needs to stand out, and how far one of its facets goes towards the ground at most, in percent. */
const SEEN = 3
const ICON_CUT = { dark: 30, light: 14 }

/** How strong .backdrop in style.css is, and the glow behind the page, each where it is strongest. */
const WASH = { dark: 0.12, light: 0.08 }
const GLOW = 0.17
/** The most accent there is behind text anywhere else: on a selected row, and where you are in the side bar. */
const TINT = 0.18

export function deriveTheme(colours: CustomColours): CustomTheme {
  const bg = colours.background.toLowerCase()
  const light = contrast(bg, BLACK) > contrast(bg, WHITE)
  /** The furthest text can go, and the other way. One of the two can always be read on the background. */
  const [end, away] = light ? [BLACK, WHITE] : [WHITE, BLACK]
  // One that has to change goes further than it must, or every text on it would end up plain black or white.
  const roomy = (ground: string): string =>
    contrast(ground, end) >= READABLE ? ground : towards(ground, away, (c) => contrast(c, end) >= ROOMY)

  const side = roomy(mix(bg, BLACK, light ? 0.055 : 0.5))
  // A light surface on a dark page would need dark text there, and there is only one colour for text.
  const raised = roomy(colours.surface.toLowerCase())
  const grounds = [bg, side, raised]
  const washed = mix(bg, away === BLACK ? WHITE : BLACK, light ? WASH.light : WASH.dark)
  /** Readable everywhere if that can be, and otherwise on the page's own grounds. */
  const ink = (colour: string, more: string[]): string => {
    const wanted = readable(end, [...grounds, ...more]) ? [...grounds, ...more] : grounds
    return towards(colour.toLowerCase(), end, (c) => readable(c, wanted))
  }

  const accent = ink(colours.accent, [washed])
  const glowing = mix(bg, accent, GLOW)
  const tinted = [washed, glowing, mix(bg, accent, TINT), mix(side, accent, TINT)]
  const text = ink(colours.text, tinted)
  const soft = ink(mix(text, bg, 0.28), tinted)
  const bad = ink(light ? '#a92a17' : '#ff8f7d', tinted)
  // Status pills use the well on top of a card; contrast needs to hold over that tint too.
  const card = mix(raised, accent, 0.09)
  const goodGrounds = [...tinted, card, mix(card, side, 0.78)].filter((ground) => readable(end, [ground]))
  const good = ink(light ? '#0b6b4d' : '#5fe0b4', goodGrounds)
  const onAccent = [light ? WHITE : '#10121a', light ? '#10121a' : WHITE, BLACK].find((c) => readable(c, [accent])) ?? WHITE

  let cut: number = light ? ICON_CUT.light : ICON_CUT.dark
  while (cut > 0 && ![...grounds, mix(side, accent, TINT)].every((ground) => contrast(mix(accent, away, cut / 100), ground) >= SEEN)) cut--

  const shown: CustomColours = { background: bg, surface: raised, text, accent }
  return {
    tokens: {
      '--bg': bg, '--side': side, '--raised': raised, '--line': mix(raised, text, 0.18), '--text': text, '--soft': soft,
      '--accent': accent, '--on-accent': onAccent, '--bad': bad, '--icon-cut': `${cut}%`, '--good': good
    },
    light,
    glow: [text, soft, bad, good].every((c) => readable(c, [washed, glowing])) && readable(accent, [washed]),
    changed: COLOUR_KEYS.filter((key) => shown[key] !== colours[key].toLowerCase())
  }
}
