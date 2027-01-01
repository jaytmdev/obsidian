import { useEffect, useRef, useState, type ReactNode } from 'react'
import { controlId, SettingRow } from './SettingRow'
import { whenStill } from './still'

export function CoverSize({ size, onChange }: { size: number; onChange: (size: number) => void }): ReactNode {
  // Kept here too, as the saved size comes back too late for quick key presses.
  const [shown, setShown] = useState(size)
  const latest = useRef(onChange)
  useEffect(() => {
    latest.current = onChange
  })
  // Each save writes the data file and sends the whole library, which is too much for every step of a drag.
  const [still] = useState(() => whenStill((value: number) => latest.current(value)))
  useEffect(() => still.flush, [still]) // Also when the page is left right after a change.
  return (
    <SettingRow id="coverSize" labels>
      <input
        id={controlId('coverSize')} type="range" min={120} max={260} step={4} value={shown}
        onChange={(e) => { setShown(Number(e.target.value)); still.set(Number(e.target.value)) }}
        onPointerUp={still.flush} onBlur={still.flush}
      />
    </SettingRow>
  )
}
