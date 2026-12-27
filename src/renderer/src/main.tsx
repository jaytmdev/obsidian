import { createRoot } from 'react-dom/client'
import type { ObsidianApi } from '../../shared/types'
import { App } from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { setLanguage } from './i18n'
import './style.css'

declare global {
  interface Window {
    obsidian: ObsidianApi
  }
}

setLanguage('system', navigator.language) // Until the settings arrive, in case they never do.
createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>)
