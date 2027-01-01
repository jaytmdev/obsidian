/** What is measured while a game is open, and how the overlay that shows it can be set. */
import type { Settings } from './types'

/** In the order they are shown in. */
export const READINGS = ['fps', 'low', 'frame', 'graph', 'gpu', 'vram', 'temperature', 'cpu', 'gameCpu', 'ram'] as const
export type ReadingId = (typeof READINGS)[number]
/** These come from the frame tool, and need the rights for it. */
export const FRAME_READINGS: readonly ReadingId[] = ['fps', 'low', 'frame', 'graph']

export const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const
export type Corner = (typeof CORNERS)[number]
export const OVERLAY_SIZES = ['line', 'card'] as const
export type OverlaySize = (typeof OVERLAY_SIZES)[number]
/** How solid the plate behind the text is. Below half, the text can't be read over a bright game. */
export const OVERLAY_OPACITIES = [0.5, 0.6, 0.7, 0.8, 0.9, 1] as const

/** The last second of an open game. Only what was really measured is there: whatever isn't known is missing. */
export interface Readings {
  /** Frames per second, as the game handed them to Windows. */
  fps?: number
  /** The frame rate that 99 of 100 frames of the last half minute kept up with. */
  low?: number
  /** Milliseconds for one frame. */
  frameMs?: number
  /** The longest frame of each tenth of a second, oldest first. */
  graph?: number[]
  /** Parts of a whole are from 0 to 100, and sizes are in bytes. */
  gpu?: number
  vramUsed?: number
  vramTotal?: number
  /** Degrees Celsius. */
  gpuTemp?: number
  cpu?: number
  gameCpu?: number
  ram?: number
  ramTotal?: number
}

/** What is kept with a session, when enough of it was measured to mean something. */
export interface SessionPerformance {
  /** How long it was measured for, which can be less than the session. */
  seconds: number
  fps?: number
  low?: number
  /** The most memory the game had at any one look, in bytes. */
  memory?: number
}

/**
 * How measuring frames is going. 'refused' means that Windows didn't allow it, and 'missing' that the tool
 * isn't there.
 */
export type FrameState = 'missing' | 'ready' | 'measuring' | 'refused' | 'failed'

export interface Measuring {
  frames: FrameState
  /** Windows gave no figures at all, as this PC doesn't let PowerShell do that. */
  blocked: boolean
}

export interface OverlayLook {
  corner: Corner
  size: OverlaySize
  opacity: number
  readings: ReadingId[]
}

export const overlayLook = (s: Pick<Settings, 'overlayCorner' | 'overlaySize' | 'overlayOpacity' | 'overlayReadings'>): OverlayLook => ({
  corner: s.overlayCorner ?? 'top-left',
  size: s.overlaySize ?? 'card',
  opacity: s.overlayOpacity ?? 0.8,
  readings: s.overlayReadings ?? [...READINGS]
})

/** What the overlay's own page is given, about once a second. */
export interface OverlayPicture extends OverlayLook {
  title: string
  /** Seconds the game has been open. */
  played: number
  values: Readings
  look: Pick<Settings, 'theme' | 'accent' | 'customTheme'>
  language: string
  systemLanguage: string
}

/** All that the overlay's page can do is listen. */
export interface OverlayApi {
  onPicture(cb: (picture: OverlayPicture) => void): () => void
}
