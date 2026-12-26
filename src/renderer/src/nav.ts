/** Arrow-key and gamepad movement: focus goes to the nearest control in that direction. */
import { useEffect, useRef } from 'react'

type Direction = 'up' | 'down' | 'left' | 'right'

const KEYS: Record<string, Direction> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right'
}
/** Standard gamepad layout. */
const PAD: Record<number, Direction> = { 12: 'up', 13: 'down', 14: 'left', 15: 'right' }
const PAD_A = 0
const PAD_B = 1
const REPEAT_DELAY = 380
const REPEAT_EVERY = 110

export function moveFocus(dir: Direction): void {
  // An open dialog keeps focus inside itself.
  const scope = document.querySelector('dialog[open]') ?? document.body
  const targets = [
    ...scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea, summary')
  ].filter((el) => el.checkVisibility()) // Also leaves out what a closed <details> hides.
  const from = document.activeElement
  if (!(from instanceof HTMLElement) || !targets.includes(from)) {
    // A long grid drops covers that scroll out of view, focused or not, so carry on from what is on screen.
    const covers = targets.filter((el) => el.matches('.cover-button'))
    const first = covers.find((el) => el.getBoundingClientRect().top >= 0) ?? covers[0] ?? targets[0]
    first?.focus()
    return
  }
  const a = from.getBoundingClientRect()
  const horizontal = dir === 'left' || dir === 'right'
  const sign = dir === 'left' || dir === 'up' ? -1 : 1
  let best: HTMLElement | null = null
  let bestScore = Infinity
  for (const el of targets) {
    if (el === from) continue
    const b = el.getBoundingClientRect()
    const dx = b.x + b.width / 2 - (a.x + a.width / 2)
    const dy = b.y + b.height / 2 - (a.y + a.height / 2)
    const along = (horizontal ? dx : dy) * sign
    if (along <= 4) continue
    // Sideways drift costs more, so rows and columns hold together.
    const score = along + Math.abs(horizontal ? dy : dx) * 2.5
    if (score < bestScore) {
      best = el
      bestScore = score
    }
  }
  best?.focus()
  best?.scrollIntoView({ block: 'nearest' })
  // The browser reports scrolling a frame later. A long grid has to draw its next rows before the next press.
  best?.closest('main')?.dispatchEvent(new Event('scroll'))
}

/** Quick launch is steered by keys while its text box keeps the focus, so give it the keys a gamepad lacks. */
function sendKey(key: string): boolean {
  const box = document.activeElement
  if (!box?.matches('[role="combobox"]')) return false
  box.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  return true
}

/** Gamepad A. Pages can't open a list without a real click or key, so on a list it picks the next choice. */
function pressFocused(): void {
  const el = document.activeElement
  if (sendKey('Enter')) return
  if (el instanceof HTMLSelectElement) {
    el.selectedIndex = (el.selectedIndex + 1) % el.options.length
    el.dispatchEvent(new Event('change', { bubbles: true }))
  } else if (el instanceof HTMLElement) el.click()
}

export function useDirectionalInput(onBack: () => void): void {
  // Read when B is pressed. Setting everything up again for each new callback would lose the gamepad,
  // as the browser announces one only once.
  const latest = useRef(onBack)
  useEffect(() => {
    latest.current = onBack
  }, [onBack])

  useEffect(() => {
    // Like Escape, B closes an open dialog before it leaves the page behind it.
    const goBack = (): void => {
      const dialog = document.querySelector('dialog[open]')
      if (dialog) dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
      else latest.current()
    }
    const onKey = (e: KeyboardEvent): void => {
      const dir = KEYS[e.key]
      if (!dir || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
      const el = e.target
      // Leave arrows alone where the control itself uses them. A closed list would change its choice.
      if (el instanceof HTMLTextAreaElement || (el instanceof HTMLSelectElement && el.matches(':open'))) return
      if (el instanceof HTMLInputElement && el.type !== 'checkbox' && (dir === 'left' || dir === 'right')) return
      e.preventDefault()
      moveFocus(dir)
    }
    window.addEventListener('keydown', onKey)

    let frame = 0
    const keyOf = (dir: Direction): string => Object.keys(KEYS).find((key) => KEYS[key] === dir)!
    const steer = (dir: Direction): void => void (sendKey(keyOf(dir)) || moveFocus(dir))
    const held = new Map<string, number>()
    const press = (id: string, down: boolean, now: number, act: () => void, repeats: boolean): void => {
      if (!down) {
        held.delete(id)
        return
      }
      const next = held.get(id)
      if (next === undefined) {
        held.set(id, now + REPEAT_DELAY)
        act()
      } else if (repeats && now >= next) {
        held.set(id, now + REPEAT_EVERY)
        act()
      }
    }
    const poll = (now: number): void => {
      const pad = document.hasFocus() ? navigator.getGamepads().find((p) => p?.connected) : null
      if (pad) {
        const [x = 0, y = 0] = pad.axes
        const stick: Record<Direction, boolean> = { left: x < -0.6, right: x > 0.6, up: y < -0.6, down: y > 0.6 }
        for (const [index, dir] of Object.entries(PAD)) {
          press(dir, stick[dir] || !!pad.buttons[Number(index)]?.pressed, now, () => steer(dir), true)
        }
        press('a', !!pad.buttons[PAD_A]?.pressed, now, pressFocused, false)
        press('b', !!pad.buttons[PAD_B]?.pressed, now, goBack, false)
      }
      frame = navigator.getGamepads().some(Boolean) ? requestAnimationFrame(poll) : 0
    }
    const connect = (): void => {
      if (!frame) frame = requestAnimationFrame(poll)
    }
    window.addEventListener('gamepadconnected', connect)
    connect() // For one that is connected already. Without any, this stops after one look.
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('gamepadconnected', connect)
      cancelAnimationFrame(frame)
    }
  }, [])
}
