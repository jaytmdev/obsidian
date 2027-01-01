/** Arrow-key and gamepad movement: focus goes to the nearest control in that direction. */
import { useEffect, useRef } from 'react'
import { askForMenu } from './focused'
import { PadReader, type Direction, type PadButton } from './pad'

/** What the gamepad's other buttons ask of the page. */
export type PageAction = Exclude<PadButton, 'select' | 'back' | 'menu'>

const KEYS: Record<string, Direction> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right'
}

/** The dialog in front. One that asks for confirmation comes after the one it was opened from. */
export const topDialog = (): Element | undefined => [...document.querySelectorAll('dialog[open]')].at(-1)

/** An open menu is in front of everything. */
export const openMenu = (): Element | null => document.querySelector('[role="menu"]')

export function moveFocus(dir: Direction): void {
  // An open menu or dialog keeps focus inside itself.
  const scope = openMenu() ?? topDialog() ?? document.body
  const from = document.activeElement
  // Of a row of tabs only the chosen one is in the Tab order. Sideways the arrows go through all of them.
  const tabs = dir === 'left' || dir === 'right' ? from?.closest('[role="tablist"]') : null
  const targets = [
    ...scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea, summary')
  ].filter((el) => (el.tabIndex >= 0 || tabs?.contains(el)) && el.checkVisibility()) // Also leaves out what a closed <details> hides.
  if (!(from instanceof HTMLElement) || !targets.includes(from)) {
    // A long grid drops covers that scroll out of view, focused or not, so carry on from what is on screen.
    const covers = targets.filter((el) => el.matches('.cover-button'))
    const first = covers.find((el) => el.getBoundingClientRect().top >= 0) ?? covers[0] ??
      targets.find((el) => el.closest('main')) ?? targets[0] // Not the window's own buttons, which come first.
    first?.focus()
    return
  }
  const a = from.getBoundingClientRect()
  const horizontal = dir === 'left' || dir === 'right'
  const sign = dir === 'left' || dir === 'up' ? -1 : 1
  const side = from.closest('.side')
  // In a list of rows, the control at the right end of the next row is next, however far to the side it is.
  const rows = horizontal ? null : from.closest('[data-rows]')
  let best: HTMLElement | null = null
  let bestScore = Infinity
  for (const el of targets) {
    if (el === from) continue
    // Up and down stay in the side bar or out of it, and nothing leads to the window's own buttons by accident.
    if (!horizontal && el.closest('.side') !== side) continue
    if (el.closest('.title-bar') && !from.closest('.title-bar')) continue
    const b = el.getBoundingClientRect()
    const dx = b.x + b.width / 2 - (a.x + a.width / 2)
    const dy = b.y + b.height / 2 - (a.y + a.height / 2)
    const along = (horizontal ? dx : dy) * sign
    if (along <= 4) continue
    const within = !!rows?.contains(el)
    // Sideways drift costs more, so rows and columns hold together. A list of rows is only left at its ends.
    const score = along + Math.abs(horizontal ? dy : dx) * (within ? 0.02 : 2.5) + (rows && !within ? 1e6 : 0)
    if (score < bestScore) {
      best = el
      bestScore = score
    }
  }
  best?.focus()
  // Within a list of choices the arrows choose, as they do in every other program.
  if (from.matches('[type="radio"]') && best?.matches('[type="radio"]')) best.click()
  // Tabs that are out of the Tab order are of that kind too. The stores' aren't: each would load a whole page.
  if (best && best.tabIndex < 0 && tabs?.contains(best)) best.click()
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

/** Left and right change a slider, as those keys do on a keyboard. */
function slide(dir: Direction): boolean {
  const el = document.activeElement
  if (!(el instanceof HTMLInputElement) || el.type !== 'range' || dir === 'up' || dir === 'down') return false
  if (dir === 'right') el.stepUp()
  else el.stepDown()
  el.dispatchEvent(new Event('input', { bubbles: true }))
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

/** Scrolls the list around the focus, or else the open dialog or the page. */
function scrollFocused(by: number): void {
  const scope = openMenu() ?? topDialog() ?? document.querySelector('main')
  let el = scope?.contains(document.activeElement) ? document.activeElement : scope
  while (el && el !== scope && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement
  el?.scrollBy({ top: by, behavior: 'instant' })
}

export function useDirectionalInput(
  onBack: () => void,
  onAction: (action: PageAction) => void,
  /** Says whether a gamepad is what was used last. */
  onPad: (used: boolean) => void
): void {
  // Read when B is pressed. Setting everything up again for each new callback would lose the gamepad,
  // as the browser announces one only once.
  const latest = useRef({ onBack, onAction, onPad })
  useEffect(() => {
    latest.current = { onBack, onAction, onPad }
  }, [onBack, onAction, onPad])

  useEffect(() => {
    // Like Escape, B closes an open menu or dialog before it leaves the page behind it.
    const goBack = (): void => {
      const menu = openMenu()
      if (menu) return void menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      const dialog = topDialog()
      if (dialog) dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
      else latest.current.onBack()
    }
    const onKey = (e: KeyboardEvent): void => {
      const dir = KEYS[e.key]
      if (!dir || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
      const el = e.target
      // Leave arrows alone where the control itself uses them. A closed list would change its choice.
      if (el instanceof HTMLOptionElement) return // An open list, which has the focus on its choices.
      if (el instanceof HTMLTextAreaElement || (el instanceof HTMLSelectElement && el.matches(':open'))) return
      if (el instanceof HTMLInputElement && el.type === 'date') return // Up and down change the day, month or year.
      if (el instanceof HTMLInputElement && el.type !== 'checkbox' && el.type !== 'color' && (dir === 'left' || dir === 'right')) return
      e.preventDefault()
      moveFocus(dir)
    }
    window.addEventListener('keydown', onKey)

    let frame = 0
    const keyOf = (dir: Direction): string => Object.keys(KEYS).find((key) => KEYS[key] === dir)!
    const steer = (dir: Direction): void => void (sendKey(keyOf(dir)) || slide(dir) || moveFocus(dir))
    const reader = new PadReader()
    /** The window has just come to the front, perhaps because a game closed with a button still held. */
    let returned = false
    const poll = (now: number): void => {
      const pad = navigator.getGamepads().find((p) => p?.connected) ?? null
      if (pad && returned) reader.ignoreHeld(pad, now)
      returned = false
      const actions = reader.read(pad, now, !!(openMenu() ?? topDialog()))
      if (actions.length) latest.current.onPad(true)
      for (const action of actions) {
        if (action.do === 'move') steer(action.dir)
        else if (action.do === 'scroll') scrollFocused(action.by)
        else if (action.do === 'select') pressFocused()
        else if (action.do === 'back') goBack()
        else if (action.do === 'menu') askForMenu()
        else latest.current.onAction(action.do)
      }
      frame = pad && document.hasFocus() ? requestAnimationFrame(poll) : 0
    }
    const start = (): void => {
      if (!frame && document.hasFocus()) frame = requestAnimationFrame(poll)
    }
    const onFocus = (): void => {
      returned = true
      start()
    }
    const onBlur = (): void => {
      cancelAnimationFrame(frame)
      frame = 0
    }
    // Obsidian sends some keys itself, and Chromium reports the mouse again when the page moves under it.
    let mouse = ''
    const onOther = (e: Event): void => {
      if (!e.isTrusted) return
      if (e.type === 'mousemove') {
        const { screenX, screenY } = e as MouseEvent
        const before = mouse
        mouse = `${screenX} ${screenY}`
        if (!before || before === mouse) return
      }
      latest.current.onPad(false)
    }
    const others = ['keydown', 'mousedown', 'mousemove', 'wheel']
    for (const type of others) window.addEventListener(type, onOther, { capture: true, passive: true })
    window.addEventListener('gamepadconnected', start)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    start() // For one that is connected already. Without any, this stops after one look.
    return () => {
      window.removeEventListener('keydown', onKey)
      for (const type of others) window.removeEventListener(type, onOther, { capture: true })
      window.removeEventListener('gamepadconnected', start)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      cancelAnimationFrame(frame)
    }
  }, [])
}
