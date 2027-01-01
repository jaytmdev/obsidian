import { createRoot } from 'react-dom/client'
import './style.css' // First, so that what belongs to one part only comes after it.
import type { ObsidianApi } from '../../shared/types'
import { App } from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { setLanguage } from './i18n'

declare global {
  interface Window {
    obsidian: ObsidianApi
  }
}

setLanguage('system', navigator.language) // Until the settings arrive, in case they never do.
createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>)
