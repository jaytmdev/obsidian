/** The page that lies over a game. It draws what it is given and can do nothing else. */
import type { OverlayApi } from '../../shared/performance'
import { setLanguage } from '../../shared/i18n'
import { applyAppearance } from './appearance'
import { drawOverlay } from './draw-overlay'
import './style.css'
import './kit.css'
import './overlay.css'

declare global {
  interface Window {
    overlay: OverlayApi
  }
}

const root = document.getElementById('overlay')!
let look = ''

window.overlay.onPicture((picture) => {
  document.documentElement.lang = setLanguage(picture.language, picture.systemLanguage)
  const next = JSON.stringify(picture.look)
  if (next !== look) applyAppearance(document.documentElement, { ...picture.look, ambient: false })
  look = next
  drawOverlay(root, picture)
})
