/** One key combination that opens quick launch from any program. */
import { globalShortcut } from 'electron'

export class Hotkey {
  private current = ''

  constructor(private readonly opts: { onPress(): void; playing(): boolean }) {}

  /** Uses these keys from now on, or none for ''. When another program has them, says false and keeps the old ones. */
  set(keys: string): boolean {
    if (keys === this.current) return true
    if (keys && !this.register(keys)) return false
    if (this.current) globalShortcut.unregister(this.current)
    this.current = keys
    return true
  }

  /** Call when Obsidian quits. */
  stop(): void {
    this.set('')
  }

  private register(keys: string): boolean {
    try {
      // Bringing Obsidian to the front would minimise a full-screen game.
      return globalShortcut.register(keys, () => {
        if (!this.opts.playing()) this.opts.onPress()
      })
    } catch (err) {
      console.error(`Could not register ${keys}:`, err)
      return false
    }
  }
}
