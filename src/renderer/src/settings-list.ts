/** Every setting: which group it is in, and the texts it is found by. Pure functions only. */
import { DISCORD_APP_ID } from '../../shared/discord'
import type { AppState, Settings } from '../../shared/types'
import { findBest, type Findable } from './find'
import { t } from './i18n'
import type { PlainKey } from './shortcuts'

/** The groups, in the order they are shown in. */
export const GROUPS = {
  appearance: 'settings.appearance',
  library: 'nav.library',
  playing: 'settings.playing',
  downloads: 'nav.downloads',
  data: 'settings.data',
  controls: 'settings.controls',
  about: 'settings.about'
} as const satisfies Record<string, PlainKey>
export type GroupId = keyof typeof GROUPS
export const GROUP_IDS = Object.keys(GROUPS) as GroupId[]

interface Entry extends Findable {
  group: GroupId
  name: PlainKey
  /** What it changes, for the word that says it was saved. Buttons that only do something have none. */
  saves?: (keyof Settings)[]
}

/** In the order of the page. */
const LIST = {
  theme: { group: 'appearance', name: 'settings.theme', words: ['words.theme'], saves: ['theme', 'customTheme'] },
  accent: { group: 'appearance', name: 'settings.accent', words: ['words.accent'], saves: ['accent'] },
  ambient: { group: 'appearance', name: 'settings.ambient', words: ['words.ambient'], saves: ['ambient'] },
  resetLook: { group: 'appearance', name: 'settings.resetLook', words: ['words.resetLook'] },
  textSize: { group: 'appearance', name: 'settings.textSize', words: ['words.textSize'], saves: ['uiScale'] },
  language: { group: 'appearance', name: 'settings.language', words: ['words.language'], saves: ['language'] },
  startFullScreen: { group: 'appearance', name: 'settings.startFullScreen', words: ['words.startFullScreen'], saves: ['startFullScreen'] },
  fullScreen: { group: 'appearance', name: 'big.enter', words: ['words.fullScreen'] },
  startWithWindows: { group: 'appearance', name: 'settings.startWithWindows', words: ['words.startWithWindows'], saves: ['startWithWindows'] },
  tray: { group: 'appearance', name: 'settings.tray', words: ['words.tray'], saves: ['closeToTray'] },
  notifications: { group: 'appearance', name: 'settings.notifications', words: ['words.notifications'], saves: ['notifications'] },
  coverSize: { group: 'library', name: 'settings.coverSize', words: ['words.coverSize'], saves: ['coverSize'] },
  oneCopy: { group: 'library', name: 'settings.oneCopy', words: ['words.oneCopy'], hint: 'settings.oneCopyHint', saves: ['showOneCopy'] },
  minimise: { group: 'playing', name: 'settings.minimise', words: ['words.minimise'], saves: ['minimizeOnLaunch'] },
  achievementPopups: { group: 'playing', name: 'settings.achievementPopups', words: ['words.achievementPopups'], hint: 'settings.achievementPopupsHint', saves: ['achievementPopups'] },
  overlay: { group: 'playing', name: 'overlay.show', words: ['words.overlay'], hint: 'overlay.hint', saves: ['overlay'] },
  overlaySize: { group: 'playing', name: 'overlay.size', words: ['words.overlaySize'], saves: ['overlaySize'] },
  overlayCorner: { group: 'playing', name: 'overlay.corner', words: ['words.overlayCorner'], saves: ['overlayCorner'] },
  overlayOpacity: { group: 'playing', name: 'overlay.opacity', words: ['words.overlayOpacity'], saves: ['overlayOpacity'] },
  overlayReadings: { group: 'playing', name: 'overlay.readings', words: ['words.overlayReadings'], hint: 'overlay.readingsHint', saves: ['overlayReadings'] },
  overlayKey: { group: 'playing', name: 'overlay.key', words: ['words.overlayKey'], hint: 'overlay.keyHint', saves: ['overlayShortcut'] },
  liveReadings: { group: 'playing', name: 'overlay.live', words: ['words.liveReadings'], hint: 'overlay.liveHint', saves: ['liveReadings'] },
  frameTool: { group: 'playing', name: 'overlay.tool', words: ['words.frameTool'], hint: 'overlay.toolHint' },
  discordPresence: { group: 'playing', name: 'settings.discordPresence', words: ['words.discordPresence'], hint: 'settings.discordPresenceHint', saves: ['discordPresence'] },
  discordPlaytime: { group: 'playing', name: 'settings.discordPlaytime', words: ['words.discordPlaytime'], saves: ['discordShowPlaytime'] },
  discordAppId: { group: 'playing', name: 'settings.discordAppId', words: ['words.discordAppId'], hint: 'settings.discordAppIdHint', saves: ['discordAppId'] },
  installFolder: { group: 'downloads', name: 'settings.installFolder', words: ['words.installFolder'], hint: 'settings.installFolderHint', saves: ['installDir'] },
  autoUpdate: { group: 'downloads', name: 'settings.autoUpdate', words: ['words.autoUpdate'], hint: 'settings.autoUpdateHint', saves: ['autoUpdate'] },
  pauseWhilePlaying: { group: 'downloads', name: 'settings.pauseWhilePlaying', words: ['words.pauseWhilePlaying'], saves: ['pauseWhilePlaying'] },
  keepAwake: { group: 'downloads', name: 'settings.keepAwake', words: ['words.keepAwake'], saves: ['keepAwake'] },
  saveBackup: { group: 'data', name: 'settings.saveBackup', words: ['words.saveBackup'], hint: 'settings.noBackupFolder', saves: ['saveBackupDir'] },
  console: { group: 'data', name: 'console.open', words: ['words.console'], hint: 'settings.diagnosticsHint' },
  openLogs: { group: 'data', name: 'settings.openLogs', words: ['words.openLogs'] },
  openDataFolder: { group: 'data', name: 'settings.openDataFolder', words: ['words.openDataFolder'] },
  copyDiagnostics: { group: 'data', name: 'settings.copyDiagnostics', words: ['words.copyDiagnostics'] },
  exportLibrary: { group: 'data', name: 'transfer.export', words: ['words.exportLibrary'], hint: 'transfer.notIncluded' },
  importLibrary: { group: 'data', name: 'transfer.import', words: ['words.importLibrary'] },
  copies: { group: 'data', name: 'settings.copies', words: ['words.copies'], hint: 'settings.copiesHint' },
  keys: { group: 'controls', name: 'keys.title', words: ['words.keys'], hint: 'settings.controlsHint' },
  globalKey: { group: 'controls', name: 'settings.globalKey', words: ['words.globalKey'], hint: 'settings.globalKeyHint', saves: ['globalShortcut'] },
  updates: { group: 'about', name: 'update.title', words: ['words.updates', 'update.check'] },
  notes: { group: 'about', name: 'banner.thisVersion', words: ['words.notes'] },
  welcome: { group: 'about', name: 'welcome.again', words: ['words.welcome'] }
} as const satisfies Record<string, Entry>
export type SettingId = keyof typeof LIST

export interface SettingEntry extends Entry {
  id: SettingId
}

/** Also found by the name of their group. */
export const SETTINGS: SettingEntry[] = (Object.entries(LIST) as [SettingId, Entry][])
  .map(([id, entry]) => ({ ...entry, id, place: [GROUPS[entry.group]] }))

/** Those that are on the page now. */
export const settingsNow = ({ versionNotes }: Pick<AppState, 'versionNotes'>, ownDiscordApp = DISCORD_APP_ID): SettingEntry[] =>
  SETTINGS.filter(({ id }) => (id !== 'notes' || !!versionNotes) && (id !== 'discordAppId' || !ownDiscordApp))

/** One of the names ends in a colon, as the keys follow it. */
export const settingName = (id: SettingId): string => t(LIST[id].name).replace(/\s*:$/, '')

export const findSettings = (state: Pick<AppState, 'versionNotes'>, query: string): SettingEntry[] => findBest(settingsNow(state), query)

/** The setting that a change belongs to. Resetting the look changes several at once, and has a name of its own. */
export function settingOf(patch: Partial<Settings>): SettingId | undefined {
  const changed = Object.keys(patch) as (keyof Settings)[]
  if (changed.length > 1) return changed.includes('theme') ? 'resetLook' : undefined
  return SETTINGS.find(({ saves }) => saves?.some((key) => changed.includes(key)))?.id
}

/**
 * The group that is being read: the last one whose top has passed `line`, or the last of all when the page is at its end.
 * `tops` are in the order of the page.
 */
export function groupAt(tops: number[], line: number, atEnd: boolean): number {
  if (atEnd) return tops.length - 1
  return Math.max(0, tops.findLastIndex((top) => top <= line))
}
