import { Minus, Square, X, Copy } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { t } from './i18n'

export function TitleBar(): ReactNode {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    void window.obsidian.isMaximized().then(setMaximized)
    return window.obsidian.onMaximizedChange(setMaximized)
  }, [])

  const control = (action: 'minimize' | 'maximize' | 'close'): void => {
    void window.obsidian.windowControl(action)
  }

  return (
    <header className="title-bar">
      <div className="title-bar-drag" />
      <div className="title-bar-controls">
        <button className="title-btn" aria-label={t('window.minimize')} onClick={() => control('minimize')}><Minus size={16} /></button>
        <button className="title-btn" aria-label={t(maximized ? 'window.restore' : 'window.maximize')} onClick={() => control('maximize')}>
          {maximized ? <Copy size={14} /> : <Square size={14} />}
        </button>
        <button className="title-btn title-btn-close" aria-label={t('common.close')} onClick={() => control('close')}><X size={16} /></button>
      </div>
    </header>
  )
}
