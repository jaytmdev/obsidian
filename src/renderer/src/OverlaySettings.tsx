import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CORNERS, OVERLAY_OPACITIES, OVERLAY_SIZES, overlayLook, READINGS, type Corner, type OverlaySize, type ReadingId, type Readings } from '../../shared/performance'
import type { AppState, Settings } from '../../shared/types'
import { drawOverlay } from './draw-overlay'
import { GlobalKeys } from './GlobalKeys'
import { formatPercent, t, type Key } from './i18n'
import './overlay.css'
import { readingName } from './readings-view'
import { controlId, SettingRow, Switch } from './SettingRow'
import { useAttempt } from './ui'

const CORNER_NAMES = {
  'top-left': 'overlay.topLeft', 'top-right': 'overlay.topRight', 'bottom-left': 'overlay.bottomLeft', 'bottom-right': 'overlay.bottomRight'
} as const satisfies Record<Corner, Key>
const SIZE_NAMES = { line: 'overlay.line', card: 'overlay.card' } as const satisfies Record<OverlaySize, Key>

const GB = 1024 ** 3
/** Made up, and called an example where it is shown. */
const EXAMPLE: Readings = {
  fps: 118, low: 84, frameMs: 8.5, gpu: 91, vramUsed: 6.4 * GB, vramTotal: 16 * GB, gpuTemp: 64, cpu: 38, gameCpu: 29, ram: 5.8 * GB, ramTotal: 32 * GB,
  graph: Array.from({ length: 120 }, (_, i) => 8.5 + Math.sin(i / 5) * 0.8 + Math.sin(i * 1.9) * 0.6 + (i === 74 ? 9 : 0))
}

function Example({ settings }: { settings: Settings }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (box.current) drawOverlay(box.current, { ...overlayLook(settings), title: t('overlay.exampleGame'), played: 1432, values: EXAMPLE })
  })
  return (
    <figure className="overlay-example">
      <figcaption className="hint">{t('overlay.example')}</figcaption>
      <div ref={box} className="ov-example" aria-hidden="true" />
    </figure>
  )
}

/** What is shown about a game while it is open, and where. */
export function OverlaySettings({ state, set }: { state: AppState; set: (patch: Partial<Settings>) => void }): ReactNode {
  const attempt = useAttempt()
  const [busy, setBusy] = useState(false)
  const { settings, frameToolInstall: progress } = state
  const look = overlayLook(settings)
  const frames = state.measuring?.frames ?? 'missing'
  const toggle = (id: ReadingId): void => set({ overlayReadings: READINGS.filter((r) => (r === id) !== look.readings.includes(r)) })
  const change = (action: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    void attempt(action).then(() => setBusy(false))
  }
  const loading = progress !== undefined
  return (
    <section className="card">
      <h3>{t('overlay.heading')}</h3>
      <Switch id="overlay" on={!!settings.overlay} hint={t('overlay.hint')} onChange={(overlay) => set({ overlay })} />
      <SettingRow id="overlaySize" labels>
        <select id={controlId('overlaySize')} value={look.size} onChange={(e) => set({ overlaySize: e.target.value as OverlaySize })}>
          {OVERLAY_SIZES.map((size) => <option key={size} value={size}>{t(SIZE_NAMES[size])}</option>)}
        </select>
      </SettingRow>
      <SettingRow id="overlayCorner" labels>
        <select id={controlId('overlayCorner')} value={look.corner} onChange={(e) => set({ overlayCorner: e.target.value as Corner })}>
          {CORNERS.map((corner) => <option key={corner} value={corner}>{t(CORNER_NAMES[corner])}</option>)}
        </select>
      </SettingRow>
      <SettingRow id="overlayOpacity" labels>
        <select id={controlId('overlayOpacity')} value={look.opacity} onChange={(e) => set({ overlayOpacity: Number(e.target.value) })}>
          {OVERLAY_OPACITIES.map((opacity) => <option key={opacity} value={opacity}>{formatPercent(opacity * 100)}</option>)}
        </select>
      </SettingRow>
      <SettingRow id="overlayReadings" hint={t('overlay.readingsHint')} wide>
        <div className="chips" role="group" aria-labelledby={`${controlId('overlayReadings')}-name`}>
          {READINGS.map((id) => <button key={id} className="chip" aria-pressed={look.readings.includes(id)} onClick={() => toggle(id)}>{readingName(id)}</button>)}
        </div>
      </SettingRow>
      <GlobalKeys id="overlayKey" keys={settings.overlayShortcut ?? ''} hint={t('overlay.keyHint')} onChange={(overlayShortcut) => set({ overlayShortcut })} />
      <Example settings={settings} />
      <Switch id="liveReadings" on={settings.liveReadings !== false} hint={t('overlay.liveHint')} onChange={(liveReadings) => set({ liveReadings })} />
      <SettingRow id="frameTool" hint={t('overlay.toolHint')}>
        {frames === 'missing' || loading ? (
          <button className="btn" aria-disabled={busy || loading} onClick={() => { if (!loading) change(() => window.obsidian.installFrameTool()) }}>
            {loading ? t('overlay.toolLoading', { percent: formatPercent(progress) }) : t('overlay.toolInstall')}
          </button>
        ) : (
          <button className="btn" aria-disabled={busy} onClick={() => change(() => window.obsidian.removeFrameTool())}>{t('overlay.toolRemove')}</button>
        )}
      </SettingRow>
      {frames === 'refused' && <p role="status" className="warn">{t('overlay.refused')}</p>}
      {frames === 'failed' && <p role="status" className="warn">{t('overlay.toolFailed')}</p>}
      {state.measuring?.blocked && <p role="status" className="warn">{t('playing.blocked')}</p>}
    </section>
  )
}
