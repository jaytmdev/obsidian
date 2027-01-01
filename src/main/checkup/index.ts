/** Runs the check-up when it is asked for, and remembers which findings the user has put aside. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stat, statfs } from 'node:fs/promises'
import { isAbsolute, parse } from 'node:path'
import type { Check, CheckPart, CheckResult, WindowsPage } from '../../shared/checkup'
import type { Drive, Game } from '../../shared/types'
import { replaceFile } from '../data'
import { answers } from '../stores/local'
import { obsidianChecks, windowsChecks, type ObsidianFacts } from './checks'
import type { WindowsFacts } from './windows-facts'

/** Where Windows' settings have these pages. Nothing but these is ever opened. */
export const WINDOWS_ADDRESSES: Record<WindowsPage, string> = {
  drivers: 'ms-settings:windowsupdate-optionalupdates',
  graphics: 'ms-settings:display-advancedgraphics',
  gameMode: 'ms-settings:gaming-gamemode',
  power: 'ms-settings:powersleep',
  system: 'ms-settings:about'
}

/** What Windows said is good for this long. Asking starts a program. */
const WINDOWS_KEPT_MS = 10 * 60_000
/** Older ones have long been about something else. */
const DISMISSED_MAX = 200

/** Stands for what was found and not for how it is worded. Free space changes all the time and would bring it back at once. */
export function keyOf({ id, say, values, items }: Check): string {
  const named = (items ?? []).map((item) => (typeof item === 'string' ? item : 'drive' in item ? item.drive : `${item.driver} ${item.version}`))
  const text = JSON.stringify([say, values?.version, values?.name, values?.count, named])
  return `${id}.${createHash('sha256').update(text).digest('hex').slice(0, 16)}`
}

export interface CheckupDeps {
  /** Where the findings that were put aside are kept. */
  file: string
  obsidian(): Promise<ObsidianFacts>
  windows(): Promise<WindowsFacts>
  /** The number of problems that haven't been put aside has changed. */
  onProblems(): void
}

export class Checkup {
  private dismissed: string[]
  private readonly last: Partial<Record<CheckPart, Check[]>> = {}
  private asked: { at: number; facts: Promise<WindowsFacts> } | null = null
  /** For the badge. */
  problems = 0

  constructor(private readonly deps: CheckupDeps) {
    this.dismissed = readDismissed(deps.file)
  }

  /** `again` asks Windows anew. What Obsidian knows itself is always looked up. */
  async run(part: CheckPart, again = false): Promise<CheckResult[]> {
    this.last[part] = part === 'obsidian' ? obsidianChecks(await this.deps.obsidian()) : windowsChecks(await this.windows(again))
    this.count()
    return this.results(part)
  }

  /** Puts a finding aside until it changes, or takes that back. */
  dismiss(key: string, on: boolean): void {
    const known = Object.values(this.last).flat().some((check) => keyOf(check) === key)
    if (!known && on) throw new Error('That has changed since. Check again.')
    this.dismissed = [...this.dismissed.filter((k) => k !== key), ...(on ? [key] : [])].slice(-DISMISSED_MAX)
    replaceFile(this.deps.file, JSON.stringify({ version: 1, dismissed: this.dismissed }))
    this.count()
  }

  private windows(again: boolean): Promise<WindowsFacts> {
    if (!this.asked || again || Date.now() - this.asked.at > WINDOWS_KEPT_MS) this.asked = { at: Date.now(), facts: this.deps.windows().catch(() => ({})) }
    return this.asked.facts
  }

  private results(part: CheckPart): CheckResult[] {
    return (this.last[part] ?? []).map((check) => {
      const key = keyOf(check)
      return { ...check, key, dismissed: check.state !== 'ok' && this.dismissed.includes(key) }
    })
  }

  private count(): void {
    const now = [...this.results('obsidian'), ...this.results('windows')].filter((c) => c.state === 'problem' && !c.dismissed).length
    if (now === this.problems) return
    this.problems = now
    this.deps.onProblems()
  }
}

function readDismissed(file: string): string[] {
  try {
    const { dismissed } = JSON.parse(readFileSync(file, 'utf8')) as { dismissed?: unknown }
    return Array.isArray(dismissed) ? dismissed.filter((key): key is string => typeof key === 'string' && key.length < 100).slice(-DISMISSED_MAX) : []
  } catch {
    return [] // None yet, or damaged: then they show again.
  }
}

/** Not there at all, or on a drive that is away. Something Windows won't let Obsidian look at is there. */
async function isGone(path: string): Promise<boolean> {
  if (!(await answers(path))) return true
  return stat(path).then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT' || err.code === 'ENOTDIR')
}

/**
 * Installed games that can't be started as their files aren't there. A game that Obsidian starts itself needs its
 * program. For one its store starts, only its folder is known for sure.
 */
export async function missingGames(games: Game[]): Promise<Game[]> {
  const gone = await Promise.all(games.map(async (g) => {
    if (!g.installed) return false
    if (g.store === 'manual') return !!g.missing
    const path = g.helper && g.exe && isAbsolute(g.exe) ? g.exe : g.installPath
    return !!path && isAbsolute(path) && isGone(path)
  }))
  return games.filter((_, i) => gone[i])
}

/** The drives with games and the one for new games, as they are now. */
export async function drivesNow(drives: Drive[], installDir: string): Promise<ObsidianFacts['drives']> {
  const target = parse(installDir).root.toUpperCase()
  const roots = new Set([...(target ? [target] : []), ...drives.map((d) => d.root)])
  return Promise.all([...roots].map(async (root) => {
    const fs = (await answers(root)) ? await statfs(root).catch(() => null) : null
    return { root, free: fs && fs.bavail * fs.bsize, total: fs ? fs.blocks * fs.bsize : 0, forInstalls: root === target }
  }))
}

/** Whether a folder the user chose can be read now. */
export const isReachable = async (folder: string): Promise<boolean> =>
  (await answers(folder)) && stat(folder).then((info) => info.isDirectory(), () => false)
