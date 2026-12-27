import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

/** Where a menu opens: at the pointer, or under the control when it was asked for with a key. */
export function menuSpot(e: MouseEvent): { x: number; y: number } {
  const box = e.currentTarget.getBoundingClientRect()
  const inside = e.clientX > box.left && e.clientX < box.right && e.clientY > box.top && e.clientY < box.bottom
  // A click made with the keyboard has no button presses to count.
  return inside && (e.type === 'contextmenu' || e.detail > 0) ? { x: e.clientX, y: e.clientY } : { x: box.left + 12, y: box.bottom }
}

/** Beside the pointer, or on its other side where there is no room, and never past an edge. */
export function menuPlace(at: number, size: number, room: number): number {
  return Math.max(0, Math.min(at + size > room ? at - size : at, room - size))
}

/** The item a key moves to, or -1 when it isn't for moving. A letter goes to the next item that starts with it. */
export function nextItem(labels: string[], current: number, key: string): number {
  const { length } = labels
  if (!length) return -1
  if (key === 'ArrowDown') return (current + 1) % length
  if (key === 'ArrowUp') return current < 0 ? length - 1 : (current - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  if ([...key].length !== 1 || key === ' ') return -1 // A space presses the item.
  const order = labels.map((_, i) => (current + 1 + i) % length)
  return order.find((i) => labels[i]!.trim().toLowerCase().startsWith(key.toLowerCase())) ?? -1
}

interface Props {
  x: number
  y: number
  label?: string
  onClose: () => void
  children: ReactNode
}

/** A list of actions over the page. It takes the focus, and gives it back when it closes. */
export function Menu({ x, y, label, onClose, children }: Props): ReactNode {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { offsetWidth: width, offsetHeight: height } = el // Its box is still growing, as the menu opens with an animation.
    el.style.left = `${menuPlace(x, width, globalThis.innerWidth)}px`
    el.style.top = `${menuPlace(y, height, globalThis.innerHeight)}px`
  }, [x, y])

  useEffect(() => {
    const opener = document.activeElement
    const menu = ref.current
    menu?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    return () => {
      // Unless something else has been clicked since.
      const now = document.activeElement
      if (opener instanceof HTMLElement && opener.isConnected && (!now || now === document.body || menu?.contains(now))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])

  useEffect(() => {
    const close = (e: globalThis.MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    // Caught on the way down, as Escape would also leave the page behind the menu.
    const esc = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc, true)
    }
  }, [onClose])

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
      return
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]
    const next = nextItem(items.map((el) => el.textContent), items.indexOf(document.activeElement as HTMLElement), e.key)
    if (next < 0) return
    e.preventDefault() // Also keeps the arrows from moving over the page.
    items[next]!.focus()
  }

  return (
    <div ref={ref} className="context-menu" style={{ left: x, top: y }} role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {children}
    </div>
  )
}
