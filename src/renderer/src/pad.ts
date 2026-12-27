/** What a gamepad asks for, worked out from its state and the time alone. nav.ts carries it out. */

export type Direction = 'up' | 'down' | 'left' | 'right'

export type PadButton = 'select' | 'back' | 'play' | 'favorite' | 'menu' | 'palette' | 'previous' | 'next'
export type PadAction = { do: PadButton } | { do: 'move'; dir: Direction } | { do: 'scroll'; by: number }

export interface PadState {
  axes: readonly number[]
  buttons: readonly { readonly pressed: boolean }[]
}

/** Standard gamepad layout. */
const MOVES: Record<Direction, number> = { up: 12, down: 13, left: 14, right: 15 }
const BUTTONS: Record<PadButton, number> = { select: 0, back: 1, play: 2, favorite: 3, previous: 4, next: 5, palette: 8, menu: 9 }
const RIGHT_STICK_Y = 3

const REPEAT_DELAY = 380
const REPEAT_EVERY = 110
/** Sticks seldom rest at exactly 0. */
const DEAD_ZONE = 0.2
/** Pixels a millisecond with the stick all the way over. */
const SCROLL_SPEED = 1.6
/** After a pause, such as a slow page, the page mustn't jump. */
const LONGEST_FRAME = 100

export class PadReader {
  /** What is held down, and when it counts as pressed again. */
  private readonly held = new Map<string, number>()
  private last: number | null = null
  /** The part of a pixel that is still to be scrolled. */
  private rest = 0

  /** `covered` means that a dialog or menu is open, where only moving, A, B and scrolling do something. */
  read(pad: PadState | null, now: number, covered: boolean): PadAction[] {
    if (!pad) {
      this.release()
      return []
    }
    const out: PadAction[] = []
    for (const dir of Object.keys(MOVES) as Direction[]) {
      if (this.press(dir, moves(pad, dir), now, true)) out.push({ do: 'move', dir })
    }
    for (const button of Object.keys(BUTTONS) as PadButton[]) {
      // Noted even when it does nothing here, so that it isn't new once the dialog has closed.
      const pressed = this.press(button, isDown(pad, BUTTONS[button]), now, false)
      if (pressed && (!covered || button === 'select' || button === 'back')) out.push({ do: button })
    }
    const by = this.scroll(pad.axes[RIGHT_STICK_Y] ?? 0, now)
    if (by) out.push({ do: 'scroll', by })
    return out
  }

  /** What is down now was meant for something else, such as the game that just closed. It counts once let go and pressed again. */
  ignoreHeld(pad: PadState, now: number): void {
    this.release()
    this.last = now
    for (const dir of Object.keys(MOVES) as Direction[]) if (moves(pad, dir)) this.held.set(dir, Infinity)
    for (const button of Object.keys(BUTTONS) as PadButton[]) if (isDown(pad, BUTTONS[button])) this.held.set(button, Infinity)
  }

  private release(): void {
    this.held.clear()
    this.last = null
    this.rest = 0
  }

  private press(id: string, down: boolean, now: number, repeats: boolean): boolean {
    if (!down) {
      this.held.delete(id)
      return false
    }
    const next = this.held.get(id)
    if (next !== undefined && (!repeats || now < next)) return false
    this.held.set(id, now + (next === undefined ? REPEAT_DELAY : REPEAT_EVERY))
    return true
  }

  /** By time rather than by frame, or a faster display would scroll faster. */
  private scroll(stick: number, now: number): number {
    const passed = Math.min(LONGEST_FRAME, now - (this.last ?? now))
    this.last = now
    const push = Math.abs(stick) - DEAD_ZONE
    if (!(push > 0)) {
      this.rest = 0
      return 0
    }
    const exact = this.rest + Math.sign(stick) * (push / (1 - DEAD_ZONE)) * SCROLL_SPEED * passed
    const whole = Math.trunc(exact)
    this.rest = exact - whole
    return whole
  }
}

const isDown = (pad: PadState, button: number): boolean => !!pad.buttons[button]?.pressed

/** The left stick and the cross do the same. */
function moves(pad: PadState, dir: Direction): boolean {
  const [x = 0, y = 0] = pad.axes
  const stick: Record<Direction, boolean> = { left: x < -0.6, right: x > 0.6, up: y < -0.6, down: y > 0.6 }
  return stick[dir] || isDown(pad, MOVES[dir])
}
