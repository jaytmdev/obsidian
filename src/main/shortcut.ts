import { app, shell } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Game } from '../shared/types'
import { answers } from './stores/local'
import { playArg } from './launch-args'

/** What a shortcut has to start. A portable copy runs from a temporary folder, so that is no use. */
export const ownProgram = (): string => process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath

/**
 * Whether shortcuts and the taskbar can start this copy of Obsidian. A development copy needs more than
 * its program, and one with its data elsewhere would open the wrong library.
 */
export const canBeStarted = (): boolean => app.isPackaged && !process.env['OBSIDIAN_DATA_DIR']

/** The game's own program, for its icon. For Steam and Battle.net it is the store's app, so Obsidian's own does. */
export async function iconFor(game: Pick<Game, 'store' | 'exe'>): Promise<string> {
  const own = game.store !== 'steam' && game.store !== 'battlenet' && game.exe
  // Looking on a PC that is switched off would freeze Obsidian for 20 seconds.
  return own && (await answers(own)) && existsSync(own) ? own : ownProgram()
}

const NAME_MAX = 100
/** Windows keeps these for devices, whatever comes after the first dot. */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3])\s*(\.|$)/i

/** A game's name as Windows allows it for a file. */
export function safeName(title: string): string {
  const allowed = title.toWellFormed().replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  const name = [...allowed].slice(0, NAME_MAX).join('').replace(/[. ]+$/, '')
  return !name || RESERVED.test(name) ? 'Game' : name
}

const isSame = (path: string, target: string, args: string): boolean => {
  try {
    const link = shell.readShortcutLink(path)
    return link.target.toLowerCase() === target.toLowerCase() && link.args === args
  } catch {
    return false // Not one Windows can read, so leave it alone.
  }
}

/** Puts a shortcut on the desktop that starts the game through Obsidian. */
export async function createShortcut(game: Pick<Game, 'id' | 'title' | 'store' | 'exe'>): Promise<void> {
  if (!canBeStarted()) throw new Error("This copy of Obsidian can't make shortcuts. Install Obsidian and make it from there.")
  const target = ownProgram()
  const args = playArg(game.id)
  const name = safeName(game.title)
  const icon = await iconFor(game)
  for (let n = 1; n <= 100; n++) {
    const path = join(app.getPath('desktop'), `${name}${n > 1 ? ` (${n})` : ''}.lnk`)
    if (existsSync(path)) {
      if (isSame(path, target, args)) return
      continue
    }
    if (shell.writeShortcutLink(path, 'create', { target, args, cwd: dirname(target), description: game.title.slice(0, 200), icon, iconIndex: 0 })) return
    throw new Error(`Windows couldn't make the shortcut ${path}. Check that you can add files to your desktop.`)
  }
  throw new Error(`There are already many shortcuts called ${name} on your desktop. Delete some and try again.`)
}
