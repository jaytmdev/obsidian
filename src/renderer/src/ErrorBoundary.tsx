import { Minus, X } from 'lucide-react'
import { Component, type ReactNode } from 'react'
import { t } from './i18n'

/** Here even the texts may be what is broken, so there is English to fall back on. */
function say(key: 'crash.title' | 'crash.body' | 'crash.reload' | 'crash.copy', english: string): string {
  try {
    return t(key) || english
  } catch {
    return english
  }
}

export const crashDetails = (error: unknown): string =>
  error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error)

/** The page has no permission to use the clipboard by itself, but a copy that follows a click is always allowed. */
export function copy(text: string): void {
  const from = document.activeElement
  const box = document.createElement('textarea')
  box.value = text
  document.body.append(box)
  box.select()
  document.execCommand('copy')
  box.remove()
  // Selecting took the focus along, and it would be lost with the box.
  if (from instanceof HTMLElement) from.focus()
}

/** Shown in place of everything. It uses as little of the rest as it can, and the window has no frame of its own. */
export function CrashScreen({ error }: { error: unknown }): ReactNode {
  return (
    <div className="crash">
      <header className="title-bar">
        <div className="title-bar-drag" />
        <div className="title-bar-controls">
          <button className="title-btn" aria-label="Minimize" onClick={() => void window.obsidian?.windowControl('minimize')}><Minus size={16} /></button>
          <button className="title-btn title-btn-close" aria-label="Close" onClick={() => (window.obsidian ? void window.obsidian.windowControl('close') : window.close())}><X size={16} /></button>
        </div>
      </header>
      <main role="alert">
        <h1>{say('crash.title', 'Obsidian ran into a problem')}</h1>
        <p>{say('crash.body', 'This page stopped working. Your library is safe, and open games and downloads carry on. Reload to continue.')}</p>
        <div className="row wrap">
          <button className="btn primary" autoFocus onClick={() => location.reload()}>{say('crash.reload', 'Reload')}</button>
          <button className="btn" onClick={() => copy(crashDetails(error))}>{say('crash.copy', 'Copy details')}</button>
        </div>
      </main>
    </div>
  )
}

/** Without this, one mistake while drawing would leave an empty window that can't even be closed. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean; error?: unknown }> {
  override state: { failed: boolean; error?: unknown } = { failed: false }

  static getDerivedStateFromError(error: unknown): { failed: boolean; error: unknown } {
    return { failed: true, error }
  }

  override render(): ReactNode {
    return this.state.failed ? <CrashScreen error={this.state.error} /> : this.props.children
  }
}
