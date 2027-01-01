import type { CSSProperties } from 'react'
import { deriveTheme, FIRST_COLOURS, type CustomColours } from '../../shared/custom-theme'
import type { AccentId, AppState, Settings } from '../../shared/types'

// Dark and light surfaces need different ink. Hue offsets tint the shipped violet icons.
export const accents: Record<Exclude<AccentId, 'auto'>, [string, string, number]> = {
  violet: ['#bf98ff', '#6120bb', 0],
  blue: ['#78baff', '#114fad', -50],
  cyan: ['#5ce4ef', '#00606f', -82],
  mint: ['#62dca8', '#006342', -110],
  gold: ['#ffce66', '#805000', 136],
  orange: ['#ffa162', '#983b08', 120],
  pink: ['#ff91c7', '#a31761', 58],
  silver: ['#dde2ec', '#394654', 0]
}

type Look = Pick<Settings, 'theme' | 'accent' | 'ambient' | 'customTheme'>

/** What 'Reset appearance' goes back to. */
export const PLAIN_LOOK = { theme: 'obsidian', accent: 'auto', ambient: true } as const satisfies Look
export const LOOK_KEYS = ['theme', 'accent', 'ambient'] as const
/** The same fields as they are now, with what is meant by one that was never set. */
export const lookOf = ({ theme, accent = 'auto', ambient = true }: Look): Required<Pick<Look, (typeof LOOK_KEYS)[number]>> => ({ theme, accent, ambient })

/** The custom theme's colours as they are in use: with the accent that was chosen apart from the theme, if any. */
export function coloursOf({ customTheme = FIRST_COLOURS, accent = 'auto' }: Pick<Look, 'customTheme' | 'accent'>): CustomColours {
  if (accent === 'auto') return customTheme
  return { ...customTheme, accent: accents[accent][deriveTheme(customTheme).light ? 1 : 0] }
}

/** For a picture of the custom theme while another one is in use. */
export function customStyle(colours: CustomColours): CSSProperties {
  const { tokens, light } = deriveTheme(colours)
  return { ...tokens, colorScheme: light ? 'light' : 'dark' } as CSSProperties
}

/** Everything the stylesheet sets for a theme of Obsidian's own, here for one that has no place in there. */
const OWN_STYLE = Object.keys(deriveTheme(FIRST_COLOURS).tokens)

export function applyAppearance(root: HTMLElement, look: Look): void {
  const { theme, accent, ambient } = lookOf(look)
  root.dataset['theme'] = theme
  root.dataset['accent'] = accent
  root.dataset['ambient'] = String(ambient)
  for (const key of [...OWN_STYLE, 'color-scheme']) root.style.removeProperty(key)
  for (const key of ['scheme', 'icons']) delete root.dataset[key]
  if (theme === 'custom') {
    const made = deriveTheme(coloursOf(look))
    for (const [key, value] of Object.entries(made.tokens)) root.style.setProperty(key, value)
    root.style.setProperty('color-scheme', made.light ? 'light' : 'dark')
    root.dataset['scheme'] = made.light ? 'light' : 'dark'
    if (made.greyIcons) root.dataset['icons'] = 'grey'
    if (!made.glow) root.dataset['ambient'] = 'false'
    return
  }
  if (accent === 'auto') return
  const [dark, light, hue] = accents[accent]
  root.style.setProperty('--accent', `light-dark(${light}, ${dark})`)
  root.style.setProperty('--on-accent', 'light-dark(#ffffff, #10121a)')
  root.style.setProperty('--icon-hue', `${hue}deg`)
}

/** Whether a game is open, and not only being started. */
export const isPlaying = (running: AppState['running']): boolean => Object.values(running).includes('running')

/** Marks the page while a game is open. The stylesheet then stops whatever moves by itself, so the frames are the game's. */
export function applyPlaying(root: HTMLElement, playing: boolean): void {
  if (playing) root.dataset['playing'] = 'true'
  else delete root.dataset['playing']
}
