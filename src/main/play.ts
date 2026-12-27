/** Everything around a game: cloud saves and the user's own steps, before it starts and after it closes. */
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import { canSyncSaves } from '../shared/launch-support'
import type { Game } from '../shared/types'
import { run, withEnv } from './exec'
import { checkLaunch, launchGame } from './launch'
import type { Helpers } from './stores/helpers'
import { POWERSHELL, systemTool } from './windows'

export interface PlayHooks {
  /** Brings saves on this PC and in the cloud in line, whichever is newer. */
  syncSaves(game: Game): Promise<void>
  /** Copies save files to the backup folder. */
  backupSaves(game: Game): Promise<void>
  /** Tells the user about something that doesn't stop the game, without getting in front of it. */
  note(game: Game, message: string): void
  /** Whether the user has called the start off since. Asked just before the game itself starts. */
  calledOff?(game: Game): boolean
  /** Tells the user about something that went wrong once the game had closed. */
  report(game: Game, message: string): void
}

const STEP_LIMIT_MS = 5 * 60_000

/** Games being started or tidied up after. */
const busy = new Set<string>()
/** Called each time a game stops being busy. */
const waiting = new Set<() => void>()
let closing = false

/** Whether Obsidian is starting a game or tidying up after it, so its files must be left alone. With no id, any game. */
export const isBusy = (id?: string): boolean => (id === undefined ? busy.size > 0 : busy.has(id))

/**
 * For when Obsidian closes: starts no more games, and waits for closing steps and syncs under way to
 * finish. A step may run for minutes, so after `limitMs` it gives up waiting.
 */
export async function finishPlaying(limitMs = 60_000): Promise<void> {
  closing = true
  const until = Date.now() + limitMs
  while (busy.size > 0 && Date.now() < until) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, until - Date.now())
      function done(): void {
        clearTimeout(timer)
        waiting.delete(done)
        resolve()
      }
      waiting.add(done)
    })
  }
}

/**
 * Does something with a game's files while it can't be started. Closing Obsidian waits for it, as it
 * does for a closing step.
 */
export async function whileBusy<T>(id: string, fn: () => Promise<T>): Promise<T> {
  if (closing) throw new Error('Obsidian is closing. Open it again and try once more.')
  if (busy.has(id)) throw new Error('Obsidian is still busy with that game. Try again in a moment.')
  busy.add(id)
  try {
    return await fn()
  } finally {
    free(id)
  }
}

function free(id: string): void {
  busy.delete(id)
  for (const done of [...waiting]) done()
}

/**
 * Syncs and backs up saves, runs the step before, then starts the game. Any failure stops the launch,
 * except that of a backup.
 *
 * That includes a failed sync. Playing on old saves makes them the newest, and the next sync would
 * then replace the progress in the cloud. Without a connection, the user can turn the option off.
 */
export async function playGame(game: Game, helpers: Helpers, hooks: PlayHooks): Promise<void> {
  if (busy.has(game.id)) throw new Error(`Obsidian is still busy with ${game.title}. Try again in a moment.`)
  busy.add(game.id)
  try {
    // Find mistakes in the options before anything has run.
    checkLaunch(game)
    const { before, after, autoSync } = game.options
    const step = before?.trim() ? checkStep(before, 'before') : null
    if (after?.trim()) checkStep(after, 'after')

    if (autoSync && canSyncSaves(game)) {
      await hooks.syncSaves(game).catch((err: unknown) => {
        throw new Error(
          `${game.title} wasn't started, because its cloud saves didn't sync: ${sentence(err)} ` +
            'To play without them, turn off automatic save sync for this game.'
        )
      })
    }
    if (game.options.autoBackupSaves) {
      // Never a restore: the saves here may be newer than the backup.
      await hooks.backupSaves(game).catch((err: unknown) => {
        hooks.note(game, `Your ${game.title} saves weren't backed up before it started: ${sentence(err)}`)
      })
    }
    if (step) {
      await runStep(step).catch((err: unknown) => {
        throw new Error(`${game.title} wasn't started, because the step before it failed: ${sentence(err)}`)
      })
    }
    if (closing) throw new Error(`${game.title} wasn't started, because Obsidian is closing.`)
    if (hooks.calledOff?.(game)) throw new Error(`${game.title} wasn't started, because you stopped it.`)
    await launchGame(game, helpers)
  } finally {
    free(game.id)
  }
}

/** Runs the step after, then syncs saves, so changes the step makes to them are kept. Never throws. */
export async function afterGame(game: Game, hooks: PlayHooks): Promise<void> {
  busy.add(game.id)
  try {
    const { after, autoSync } = game.options
    if (after?.trim()) {
      try {
        await runStep(checkStep(after, 'after'))
      } catch (err) {
        hooks.report(game, `The step after ${game.title} failed: ${sentence(err)}`)
      }
    }
    if (autoSync && canSyncSaves(game)) {
      try {
        await hooks.syncSaves(game)
      } catch (err) {
        hooks.report(game, `Your ${game.title} saves are on this PC but didn't sync: ${sentence(err)}`)
      }
    }
    if (game.options.autoBackupSaves) {
      try {
        await hooks.backupSaves(game)
      } catch (err) {
        hooks.report(game, `Your ${game.title} saves were not backed up: ${sentence(err)}`)
      }
    }
  } finally {
    free(game.id)
  }
}

/** For a game that was started but never seen running, so Obsidian can't tell when it closes. */
export function lostGame(game: Game, hooks: PlayHooks): void {
  const { after, autoSync } = game.options
  const skipped = [
    ...(after?.trim() ? ["the step after it wasn't run"] : []),
    ...(autoSync && canSyncSaves(game) ? ["its saves weren't synced"] : []),
    ...(game.options.autoBackupSaves ? ["its saves weren't backed up"] : [])
  ]
  if (skipped.length) hooks.report(game, `Obsidian never saw ${game.title} running, so ${skipped.join(' and ')}.`)
}

function sentence(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err)).trim()
  return /[.!?]$/.test(text) ? text : `${text}.`
}

/** Checks a before or after step and returns its tidied path. */
export function checkStep(input: string, which: 'before' | 'after'): string {
  const path = input.trim().replace(/^"(.*)"$/, '$1')
  const name = `The program to run ${which} the game`
  if (!/^([a-z]:[\\/]|\\\\[^\\?.])/i.test(path) || /["<>|*?\u0000-\u001f]/.test(path)) {
    throw new Error(`${name} needs a full path, such as C:\\Tools\\step.bat.`)
  }
  if (!['.exe', '.bat', '.cmd', '.ps1'].includes(extname(path).toLowerCase())) {
    throw new Error(`${name} must be an .exe, .bat, .cmd or .ps1 file.`)
  }
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`${name} is missing: ${path}`)
  return path
}

/** Runs a checked step to the end. Throws if it fails or takes too long. */
export async function runStep(path: string, limitMs = STEP_LIMIT_MS): Promise<void> {
  const kind = extname(path).toLowerCase()
  // cmd reads % and & in a command line. A variable is filled in once, inside the quotes, so
  // nothing in the path is taken for a command.
  const [file, args] =
    kind === '.exe' ? [path, []]
    : kind === '.ps1'
      ? [POWERSHELL,
         ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path]]
      : [systemTool('cmd.exe'), ['/d', '/v:off', '/s', '/c', '""%OBSIDIAN_STEP%""']]
  const script = kind !== '.exe'

  await new Promise<void>((resolve, reject) => {
    // Output is dropped rather than piped: a program the step leaves open would hold a pipe open too.
    const child = spawn(file as string, args as string[], {
      cwd: dirname(path),
      env: withEnv(script ? { OBSIDIAN_STEP: path } : {}),
      stdio: 'ignore',
      windowsHide: script,
      windowsVerbatimArguments: kind === '.bat' || kind === '.cmd'
    })
    let late = false
    const timer = setTimeout(() => {
      late = true
      void run(systemTool('taskkill.exe'), ['/pid', String(child.pid), '/t', '/f']).catch(() => child.kill())
    }, limitMs)
    child.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      const why = err.code === 'EACCES' ? "it needs administrator rights, which steps don't get" : err.message
      reject(new Error(`Windows couldn't run ${path}: ${why}.`))
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      if (late) reject(new Error(`${path} hadn't finished after ${Math.round(limitMs / 60_000)} minutes, so Obsidian stopped it.`))
      else if (code) reject(new Error(`${path} ended with error ${code}.`))
      else resolve()
    })
  })
}
