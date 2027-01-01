/** What the PC check-up finds, as the page and the main process say it to each other. */
import type { Key } from './i18n'

/** In the order they are shown. The first ones are about Obsidian and the games, the others about Windows. */
export const OBSIDIAN_CHECKS = ['app', 'scan', 'signIn', 'tools', 'programs', 'jobs', 'space', 'backupFolder', 'backups'] as const
export const WINDOWS_CHECKS = ['graphics', 'driver', 'memory', 'pagefile', 'gpuScheduling', 'gameMode', 'powerPlan'] as const
export type CheckPart = 'obsidian' | 'windows'
export type CheckId = (typeof OBSIDIAN_CHECKS)[number] | (typeof WINDOWS_CHECKS)[number]

/** 'note' is worth knowing and nothing is broken, or Windows didn't say. Only a 'problem' is counted. */
export type CheckState = 'ok' | 'note' | 'problem'

/** Pages of Windows' own settings that a check can open. */
export const WINDOWS_PAGES = ['drivers', 'graphics', 'gameMode', 'power', 'system'] as const
export type WindowsPage = (typeof WINDOWS_PAGES)[number]

/** The one thing a check offers. Each only opens a page, and changes nothing. */
export type CheckAction =
  | { kind: 'page'; page: 'accounts' | 'downloads' | 'storage' }
  | { kind: 'setting'; setting: 'updates' | 'saveBackup' | 'installFolder' }
  | { kind: 'game'; gameId: string }
  | { kind: 'windows'; page: WindowsPage }

export type CheckText = Extract<Key, `checkup.say.${string}`>

/** Something a check names: as it is, or figures the page writes in the user's language. */
export type CheckItem =
  | string
  | { drive: string; free: number; total: number }
  | { driver: string; version: string; at: number | null }

export interface Check {
  id: CheckId
  state: CheckState
  say: CheckText
  /** What goes into the text. `size` is in bytes. */
  values?: { count?: number; size?: number; version?: string; error?: string; name?: string }
  items?: CheckItem[]
  action?: CheckAction
}

export interface CheckResult extends Check {
  /** Stands for exactly this finding. When something about it changes, so does this, and it shows again. */
  key: string
  dismissed: boolean
}
