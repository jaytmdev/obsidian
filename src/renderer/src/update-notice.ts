/** When Obsidian speaks up about a new version of itself. Pure functions only. */
import type { AppState, Task, UpdateStatus } from '../../shared/types'

/**
 * The version to offer above the page: one that is downloaded and hasn't been put off.
 * `later` is the version "Later" was chosen for, so the next one is offered again.
 */
export const bannerVersion = (update: UpdateStatus, later: string | null): string | null =>
  update.state === 'ready' && update.version !== later ? update.version : null

/**
 * Why Obsidian can't restart into an update right now, as far as the page can tell.
 * The main process decides, and knows of more: this only saves a click that would be refused.
 */
export function restartBlock({ running, tidying }: Pick<AppState, 'running' | 'tidying'>, tasks: Task[]): 'game' | 'job' | null {
  if (Object.keys(running).length || tidying.length) return 'game'
  return tasks.some((task) => task.status === 'running') ? 'job' : null
}

/**
 * What a start does about the version that is running: show what is new in it, just remember it as seen,
 * or nothing when that was done before. Notes are shown once, and a version without any is never news.
 */
export function versionNews({ version, versionNotes, settings }: Pick<AppState, 'version' | 'versionNotes'> & { settings: Pick<AppState['settings'], 'seenVersion' | 'welcomed'> }): 'show' | 'remember' | null {
  if (settings.seenVersion === version) return null
  // The welcome comes first, and one dialog at a start is enough.
  return versionNotes && settings.welcomed ? 'show' : 'remember'
}
