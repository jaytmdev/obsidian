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

export function applyAppearance(root: HTMLElement, { theme, accent = 'auto', ambient = true }: Settings): void {
  root.dataset['theme'] = theme
  root.dataset['accent'] = accent
  root.dataset['ambient'] = String(ambient)
  if (accent === 'auto') {
    for (const key of ['--accent', '--on-accent', '--icon-hue']) root.style.removeProperty(key)
    return
  }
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
