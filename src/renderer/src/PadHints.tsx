import type { ReactNode } from 'react'
import { t } from './i18n'
import type { PlainKey } from './shortcuts'

const HINTS: [button: string, textKey: PlainKey][] = [
  ['A', 'pad.select'], ['B', 'pad.back'], ['X', 'pad.play'], ['Y', 'pad.favorite'],
  ['Start', 'pad.menu'], ['View', 'pad.search'], ['LB RB', 'pad.pages']
]

/** What the gamepad's buttons do. Only drawn while a gamepad is what was used last. */
export function PadHints({ selecting, undo = false }: {
  selecting: boolean
  /** X takes back what was just done. */
  undo?: boolean
}): ReactNode {
  return (
    <footer className="pad-hints">
      {/* While games are being selected, these two do nothing, unless there is something to take back. */}
      {HINTS.filter(([button]) => !selecting || (button === 'X' && undo) || (button !== 'X' && button !== 'Y'))
        .map(([button, textKey]) => <span key={button}><kbd>{button}</kbd> {t(button === 'X' && undo ? 'undo.button' : textKey)}</span>)}
    </footer>
  )
}
