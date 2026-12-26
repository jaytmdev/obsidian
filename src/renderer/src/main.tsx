import { createRoot } from 'react-dom/client'
import type { ObsidianApi } from '../../shared/types'
import { App } from './App'
import './style.css'

declare global {
  interface Window {
    obsidian: ObsidianApi
  }
}

createRoot(document.getElementById('root')!).render(<App />)
