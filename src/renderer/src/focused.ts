/** Acting on the game whose cover has the focus, for the keyboard and the gamepad. */

/** The cover's place in the library: the cover itself with its buttons. */
function focusedItem(): Element | null {
  const item = document.activeElement?.closest('li')
  return item?.querySelector('[data-game]') ? item : null
}

/** Presses a button of the focused cover. False when no cover has the focus. A game that can't be played has no play button. */
export function pressOnCover(button: '.play-btn' | '.star-btn'): boolean {
  const item = focusedItem()
  item?.querySelector<HTMLElement>(button)?.click()
  return item !== null
}

/** Asks for the menu of whatever has the focus, as a right click would. */
export function askForMenu(): void {
  const el = document.activeElement
  if (!el || el === document.body) return
  const box = el.getBoundingClientRect()
  el.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2
  }))
}
