import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { cleanGenres, COLLECTION_MAX, DESCRIPTION_MAX, DEVELOPER_MAX, GENRE_MAX, GENRES_MAX, isDay, NOTES_MAX } from '../shared/details'
import { isCustomColours } from '../shared/custom-theme'
import { isDiscordAppId } from '../shared/discord'
import { formatDateTime, t } from '../shared/i18n'
import { SAVED_FILTERS_MAX } from '../shared/library-view'
import { CORNERS, OVERLAY_OPACITIES, OVERLAY_SIZES, READINGS } from '../shared/performance'
import {
  ACCENTS, PLAY_STATUSES, THEMES, UI_SCALES, type BulkPatch, type GameMeta, type GameOptions, type ManualGameInput, type MetaPatch, type PlayStatus,
  type Settings, type ThemeId
} from '../shared/types'
import { isLibraryView, isSavedFilters, readLibraryView, readSavedFilters } from './library-settings'
import { readPlace, type WindowPlace } from './window-place'

/** The images a game can have. */
export const ART = ['cover', 'hero', 'logo'] as const

export interface ManualGame extends ManualGameInput {
  id: string
}

export interface DataFile {
  settings: Settings
  meta: Record<string, GameMeta>
  manual: ManualGame[]
  /** Ids of games owned on an account, and of the installed copies they turned out to be. */
  links: Record<string, string>
  /** Not a setting, so that the page can neither see nor change it. */
  window?: WindowPlace
  /** Save backups that still have to follow a game to its new id, newest first. */
  backupMoves?: BackupMove[]
}

export interface BackupMove {
  /** The backup folder at that time. */
  dir: string
  from: string
  to: string
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/**
 * Reads a file, or returns null when there is none. A backup or virus scanner may be holding it,
 * so this keeps trying, and then throws: taking it for a missing file would lose what is in it.
 */
export async function readWhenFree(file: string, waitMs = 5000): Promise<string | null> {
  for (const end = Date.now() + waitMs; ; await sleep(100)) {
    try {
      return await readFile(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      if (Date.now() < end) continue
      throw new Error(
        `Obsidian can't read ${file}. Close any program that may be using it, such as a backup or virus scanner, and start Obsidian again.`
      )
    }
  }
}

/** Written out in full before it takes the old file's place, so a crash or power cut leaves one or the other. */
export function replaceFile(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text, { flush: true })
  renameSync(`${file}.tmp`, file)
}

/** Tries before the user is told, which is after about ten seconds. */
const TRIES_BEFORE_NOTICE = 8

/** Saves a file, and tries again later when another program is in the way. */
export class SavedFile {
  private pending: string | null = null
  private timer: NodeJS.Timeout | undefined
  private failures = 0
  private stopped = false

  constructor(
    private readonly file: string,
    private readonly onProblem: (message: string) => void = () => {}
  ) {}

  save(text: string): void {
    if (this.stopped) return
    this.pending = text
    this.attempt()
  }

  /** Whether what was last asked for isn't in the file. */
  get behind(): boolean {
    return this.stopped || this.pending !== null
  }

  /** Writes nothing more, whatever is asked. */
  stop(): void {
    this.stopped = true
    this.pending = null
    clearTimeout(this.timer)
  }

  /** Waits a moment for a save that is still outstanding, before Obsidian closes. */
  async settle(waitMs = 3000): Promise<void> {
    for (const end = Date.now() + waitMs; this.pending !== null && Date.now() < end; await sleep(100)) this.attempt()
  }

  private attempt(): void {
    clearTimeout(this.timer)
    if (this.pending === null) return
    try {
      replaceFile(this.file, this.pending)
      this.pending = null
      this.failures = 0
    } catch (err) {
      console.error(`Could not save ${this.file}:`, err)
      if (++this.failures === TRIES_BEFORE_NOTICE) {
        this.onProblem(`Obsidian can't save to ${this.file}. Check that the drive has free space and that no other program is using the file.`)
      }
      this.timer = setTimeout(() => this.attempt(), Math.min(400 * this.failures, 5000))
    }
  }
}

/** Copies kept of the data file: one for each day Obsidian was started, and one from before each restore. */
const DAILY = /^obsidian-\d{4}-\d\d-\d\d\.json$/
const BEFORE_RESTORE = /^obsidian-before-restore-[\dTZ-]+\.json$/
const DAILY_KEPT = 7
const BEFORE_RESTORE_KEPT = 3

export interface DataCopy {
  id: string
  at: number
}

/** What Obsidian went back to when the data file was damaged. */
type Rescue = { from: 'last' | 'nothing' } | { from: 'day'; at: number }

export class DataStore {
  private readonly out: SavedFile

  private constructor(
    readonly dir: string,
    readonly data: DataFile,
    private readonly defaults: Settings,
    onProblem: (message: string) => void,
    private readonly rescue?: Rescue
  ) {
    this.out = new SavedFile(join(dir, 'obsidian.json'), onProblem)
  }

  /** Something the user should know about how the data was read, in the language chosen by now. */
  get warning(): string | undefined {
    const { rescue, dir: folder } = this
    if (!rescue) return undefined
    if (rescue.from === 'day') return t('dialog.dataDamagedDated', { date: formatDateTime(rescue.at), folder })
    return t(rescue.from === 'last' ? 'dialog.dataDamagedCopy' : 'dialog.dataDamagedReset', { folder })
  }

  static async open(
    dir: string, defaults: Settings, onProblem: (message: string) => void, waitMs?: number
  ): Promise<DataStore> {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'obsidian.json')
    const text = await readWhenFree(file, waitMs)
    const loaded = text === null ? {} : parseData(text)
    if (loaded) {
      if (text !== null) {
        keepCopy(`${file}.bak`, text)
        keepDaily(dir, text)
      }
      return new DataStore(dir, complete(loaded, text === null ? defaults : known(defaults)), defaults, onProblem)
    }
    // Keep the unreadable file too, as something may still be recovered from it.
    copyFileSync(file, `${file}.damaged-${Date.now()}`)
    let copy = parseData((await readWhenFree(`${file}.bak`, waitMs)) ?? '')
    let rescue: Rescue = { from: copy ? 'last' : 'nothing' }
    if (!copy) {
      for (const { id, at } of listCopies(dir).filter((c) => DAILY.test(c.id))) {
        copy = parseData(await readFile(join(copiesDir(dir), id), 'utf8').catch(() => ''))
        if (!copy) continue
        rescue = { from: 'day', at }
        break
      }
    }
    const store = new DataStore(dir, complete(copy ?? {}, known(defaults)), defaults, onProblem, rescue)
    store.save()
    return store
  }

  /** The copies the user can go back to, newest first. */
  copies(): DataCopy[] {
    return listCopies(this.dir)
  }

  /** What a copy holds. `id` has to be one that `copies` gives now, so no other file can be asked for. */
  async readCopy(id: unknown): Promise<DataFile> {
    if (typeof id !== 'string' || !this.copies().some((c) => c.id === id)) {
      throw new Error('That copy is no longer there. Choose another one.')
    }
    const loaded = parseData(await readFile(join(copiesDir(this.dir), id), 'utf8').catch(() => ''))
    if (!loaded) throw new Error("Obsidian can't read that copy. Choose another one.")
    const data = complete(loaded, known(this.defaults))
    // Art chosen back then may have been deleted since. Without it the store's own shows again.
    const gone = (file: string | undefined): boolean => !!file && !existsSync(file)
    for (const meta of Object.values(data.meta)) for (const kind of ART) if (gone(meta[kind])) delete meta[kind]
    for (const game of data.manual) if (gone(game.cover)) delete game.cover
    return data
  }

  /**
   * Puts other data in the file's place and saves nothing after that, as what this copy of Obsidian
   * holds is out of date. Obsidian has to restart next.
   */
  async replaceAndFreeze(data: DataFile): Promise<void> {
    await this.out.settle()
    const copies = copiesDir(this.dir)
    try {
      mkdirSync(copies, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      replaceFile(join(copies, `obsidian-before-restore-${stamp}.json`), this.text())
      for (let tries = 1; ; tries++) {
        try {
          replaceFile(join(this.dir, 'obsidian.json'), JSON.stringify(data, null, 2))
          break
        } catch (err) {
          if (tries === 10) throw err // Another program, such as a virus scanner, may hold it for a moment.
          await sleep(200)
        }
      }
    } catch (err) {
      console.error('Could not go back to a copy of the data file:', err)
      throw new Error(`Obsidian couldn't write to ${this.dir}, so nothing was restored. Check that the drive has free space and that no other program is using the folder.`)
    }
    this.out.stop()
    prune(copies, BEFORE_RESTORE, BEFORE_RESTORE_KEPT)
  }

  meta(id: string): GameMeta {
    return (this.data.meta[id] ??= {})
  }

  /**
   * For a game that turns out to have another id. What the user already said under that one wins, but
   * what Obsidian itself has counted is put together.
   */
  moveMeta(from: string, to: string): void {
    const old = this.data.meta[from]
    if (!old || from === to) return
    const now = this.data.meta[to] ?? {}
    const joined: GameMeta = { ...old, ...now }
    const [before, since] = [playedSeconds(old), playedSeconds(now)]
    if (before && since) Object.assign(joined, playtimeOf(before + since))
    if (old.lastPlayed && now.lastPlayed) joined.lastPlayed = Math.max(old.lastPlayed, now.lastPlayed)
    if (old.storePlaytimeMin && now.storePlaytimeMin) joined.storePlaytimeMin = Math.max(old.storePlaytimeMin, now.storePlaytimeMin)
    if (old.firstSeen && now.firstSeen) joined.firstSeen = Math.min(old.firstSeen, now.firstSeen)
    this.data.meta[to] = joined
    delete this.data.meta[from]
  }

  /** Never throws, so that a busy file can't stop whatever else was going on. */
  save(): void {
    this.out.save(this.text())
  }

  private text(): string {
    return JSON.stringify(this.data, null, 2)
  }

  settle(): Promise<void> {
    return this.out.settle()
  }
}

function keepCopy(file: string, text: string): void {
  try {
    replaceFile(file, text)
  } catch (err) {
    console.error('Could not keep a copy of the data file:', err)
  }
}

const copiesDir = (dir: string): string => join(dir, 'backups')

/** Newest first. Going by the time in the file system, as the name of a daily copy only has the day. */
function listCopies(dir: string): DataCopy[] {
  try {
    return readdirSync(copiesDir(dir))
      .filter((name) => DAILY.test(name) || BEFORE_RESTORE.test(name))
      .flatMap((id) => {
        const info = statSync(join(copiesDir(dir), id), { throwIfNoEntry: false })
        return info?.isFile() ? [{ id, at: Math.round(info.mtimeMs) }] : []
      })
      .sort((a, b) => b.at - a.at)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Could not list the copies of the data file:', err)
    return []
  }
}

/** Keeps the data as it was at the first start of each day. */
function keepDaily(dir: string, text: string): void {
  const now = new Date()
  const two = (n: number): string => String(n).padStart(2, '0')
  const name = `obsidian-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`
  try {
    mkdirSync(copiesDir(dir), { recursive: true })
    if (!existsSync(join(copiesDir(dir), name))) replaceFile(join(copiesDir(dir), name), text)
  } catch (err) {
    console.error("Could not keep today's copy of the data file:", err)
  }
  prune(copiesDir(dir), DAILY, DAILY_KEPT, name)
}

/** Deletes all but the newest, going by name. `spare` stays even when the PC's clock has gone backwards. */
function prune(folder: string, pattern: RegExp, keep: number, spare?: string): void {
  try {
    const names = readdirSync(folder).filter((name) => pattern.test(name)).sort().reverse()
    const kept = new Set([...(spare ? [spare] : []), ...names.filter((name) => name !== spare)].slice(0, keep))
    for (const name of names) if (!kept.has(name)) rmSync(join(folder, name), { force: true })
  } catch (err) {
    console.error('Could not delete old copies of the data file:', err)
  }
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= 32_767
const isFlag = (value: unknown): boolean => typeof value === 'boolean'
const isCount = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value >= 0
/**
 * How long a game was played by Obsidian's own count. Whichever figure says more wins, as the minutes can
 * have grown by themselves: in a library file from an older version, or when two records were put together.
 */
export const playedSeconds = (meta: GameMeta): number => Math.max(meta.playtimeSec ?? 0, (meta.playtimeMin ?? 0) * 60)

/** Both figures for a playtime, so that they never disagree. */
export const playtimeOf = (seconds: number): Pick<GameMeta, 'playtimeMin' | 'playtimeSec'> =>
  ({ playtimeMin: Math.floor(seconds / 60), playtimeSec: Math.floor(seconds) })

/** Dates end at this one, and writing out a later one would fail. */
export const isTime = (value: unknown): value is number => isCount(value) && (value as number) <= 8.64e15
/** Names every object already has. A game by such a name would change all of them. */
export const isId = (id: string): boolean => !['__proto__', 'constructor', 'prototype'].includes(id)

/** What a data file holds, or null when it isn't one. */
function parseData(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

/**
 * For data that is already there, even if damaged. Whoever it belongs to knows Obsidian, so only a new user is welcomed,
 * and only they have nothing to be told about what is new.
 */
const known = (defaults: Settings): Settings => ({ ...defaults, welcomed: true, seenVersion: '' })

/** Leaves out what makes no sense, as one bad value would otherwise cause trouble at every start. */
export function complete(loaded: Record<string, unknown>, defaults: Settings): DataFile {
  const settings = isObject(loaded['settings']) ? loaded['settings'] : {}
  const links = isObject(loaded['links']) ? Object.entries(loaded['links']) : []
  const manual: unknown[] = Array.isArray(loaded['manual']) ? loaded['manual'] : []
  const window = readPlace(loaded['window'])
  const moves = (Array.isArray(loaded['backupMoves']) ? loaded['backupMoves'] : []).filter((m): m is BackupMove =>
    isObject(m) && [m['dir'], m['from'], m['to']].every(isText) && isAbsolute(m['dir'] as string))
  return {
    settings: {
      ...defaults, ...Object.fromEntries(Object.entries(settings).filter(([key, v]) => isSetting(key, v))),
      library: readLibraryView(settings['library'], defaults.library),
      savedFilters: readSavedFilters(settings['savedFilters'])
    },
    meta: isObject(loaded['meta']) ? completeMeta(loaded['meta']) : {},
    manual: manual.filter((m): m is ManualGame => isObject(m) && [m['id'], m['title'], m['exe']].every(isText) && isId(m['id'] as string)),
    links: Object.fromEntries(links.filter((link): link is [string, string] => isText(link[1]) && isId(link[0]) && isId(link[1]))),
    ...(window && { window }),
    ...(moves.length && { backupMoves: moves })
  }
}

/** Drops the fields that make no sense and keeps the rest of what is known about each game. */
function completeMeta(loaded: Record<string, unknown>): DataFile['meta'] {
  const fitting = (value: Record<string, unknown>, table: Record<string, (v: unknown) => boolean>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(value).filter(([key, v]) => Object.hasOwn(table, key) && table[key]!(v)))
  const out: DataFile['meta'] = {}
  for (const [id, entry] of Object.entries(loaded)) {
    if (!isId(id) || !isObject(entry)) continue
    const meta: GameMeta = fitting(entry, META)
    if (meta.options) meta.options = fitting(meta.options as Record<string, unknown>, OPTIONS)
    out[id] = meta
  }
  return out
}

const OPTIONS: Record<keyof GameOptions, (value: unknown) => boolean> = {
  env: isText,
  before: isText,
  after: isText,
  runAsAdmin: isFlag,
  gameExe: isText,
  autoSync: isFlag,
  autoBackupSaves: isFlag
}

const upTo = (max: number) => (value: unknown): boolean => typeof value === 'string' && value.length <= max

/** What each detail of a game may be, whether it comes from the page or from the data file. */
const META: Record<keyof GameMeta, (value: unknown) => boolean> = {
  options: isObject,
  favorite: isFlag,
  hidden: isFlag,
  collections: (v) => Array.isArray(v) && v.every(isText),
  title: isText,
  cover: isText,
  hero: isText,
  logo: isText,
  developer: upTo(DEVELOPER_MAX),
  description: upTo(DESCRIPTION_MAX),
  genres: (v) =>
    Array.isArray(v) && v.length <= GENRES_MAX && v.every((g) => isText(g) && !!g.trim() && g.trim().length <= GENRE_MAX),
  releasedAt: isDay,
  status: (v) => PLAY_STATUSES.includes(v as PlayStatus),
  notes: upTo(NOTES_MAX),
  rating: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5,
  args: isText,
  savePath: (v) => isText(v) && v.length <= 1000 && (v === '' || /^([a-z]:[\\/]|\\\\)/i.test(v)),
  firstSeen: isTime,
  updatedAt: isTime,
  lastPlayed: isTime,
  playtimeMin: isCount,
  playtimeSec: isCount,
  storePlaytimeMin: isCount
}

/** The details the page may change. The rest is Obsidian's own bookkeeping. */
const PATCHABLE: Record<keyof MetaPatch, true> = {
  favorite: true, hidden: true, collections: true, title: true, cover: true, hero: true, logo: true, args: true, options: true,
  savePath: true, developer: true, description: true, genres: true, releasedAt: true, status: true, notes: true, rating: true
}

/** What the page sends to take a detail away. It then goes from the data file too. */
const CLEARED: Partial<Record<string, unknown>> = { developer: '', description: '', releasedAt: null, status: '', notes: '', rating: 0 }
const isCleared = (key: string, value: unknown): boolean =>
  key === 'genres' ? Array.isArray(value) && !value.length : Object.hasOwn(CLEARED, key) && CLEARED[key] === value

const TOOLS = ['legendary', 'gogdl', 'nile']

/** Shift alone would take a capital letter or a sign away from every other program. */
const GLOBAL_KEYS = /^(?:Ctrl\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z\d]|F(?:[1-9]|1\d|2[0-4])|Space)$/

const isGlobalKeys = (v: unknown): boolean => typeof v === 'string' && (v === '' || GLOBAL_KEYS.test(v))
const oneOf = (list: readonly unknown[]) => (v: unknown): boolean => list.includes(v)

const SETTINGS: Record<keyof Settings, (value: unknown) => boolean> = {
  accent: (v) => ACCENTS.some(id => id === v),
  ambient: isFlag,
  theme: (v) => v === 'custom' || THEMES.includes(v as ThemeId),
  customTheme: isCustomColours,
  coverSize: (v) => typeof v === 'number' && v >= 50 && v <= 1000,
  installDir: (v) => isText(v) && isAbsolute(v),
  minimizeOnLaunch: isFlag,
  closeToTray: isFlag,
  startWithWindows: isFlag,
  notifications: isFlag,
  language: (v) => isText(v) && /^[a-z-]{2,20}$/i.test(v),
  helperPaths: (v) =>
    isObject(v) && Object.entries(v).every(([id, path]) =>
      TOOLS.includes(id) && isText(path) && isAbsolute(path) && extname(path).toLowerCase() === '.exe'),
  saveBackupDir: (v) => typeof v === 'string' && (v === '' || isAbsolute(v)),
  pauseWhilePlaying: isFlag,
  keepAwake: isFlag,
  autoUpdate: isFlag,
  welcomed: isFlag,
  globalShortcut: isGlobalKeys,
  uiScale: (v) => (UI_SCALES as readonly unknown[]).includes(v),
  startFullScreen: isFlag,
  library: isLibraryView,
  savedFilters: isSavedFilters,
  showOneCopy: isFlag,
  discordPresence: isFlag,
  discordAppId: isDiscordAppId,
  discordShowPlaytime: isFlag,
  seenVersion: (v) => typeof v === 'string' && /^[\w.+-]{0,40}$/.test(v),
  achievementPopups: isFlag,
  overlay: isFlag,
  overlayCorner: oneOf(CORNERS),
  overlaySize: oneOf(OVERLAY_SIZES),
  overlayOpacity: oneOf(OVERLAY_OPACITIES),
  overlayReadings: (v) => Array.isArray(v) && v.every(oneOf(READINGS)) && new Set(v).size === v.length,
  overlayShortcut: isGlobalKeys,
  liveReadings: isFlag
}

export const isSetting = (key: string, value: unknown): boolean =>
  Object.hasOwn(SETTINGS, key) && SETTINGS[key as keyof Settings](value)

/** Checks changes from the page, as they are saved and used at every later start. */
export function checkSettings(patch: unknown): Partial<Settings> {
  if (isObject(patch) && Array.isArray(patch['savedFilters']) && patch['savedFilters'].length > SAVED_FILTERS_MAX) {
    throw new Error(`You can have up to ${SAVED_FILTERS_MAX} saved shelves. Delete one you no longer use, then try again.`)
  }
  if (!isObject(patch) || !Object.entries(patch).every(([key, value]) => isSetting(key, value))) {
    throw new Error("Obsidian can't use that setting. Choose something else.")
  }
  return patch as Partial<Settings>
}

/** The same for what the user says about one game. Its options are checked separately. */
export function checkMeta(patch: unknown): MetaPatch {
  const fits = (key: string, value: unknown): boolean =>
    Object.hasOwn(PATCHABLE, key) && (value === undefined || isCleared(key, value) || META[key as keyof MetaPatch](value))
  if (!isObject(patch) || !Object.entries(patch).every(([key, value]) => fits(key, value))) {
    throw new Error("Those game details aren't valid. Check them and try again.")
  }
  return patch as MetaPatch
}

/** Puts a checked change into what is known about a game. */
export function applyPatch(meta: GameMeta, patch: MetaPatch): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (isCleared(key, value)) delete meta[key as keyof MetaPatch]
    else Object.assign(meta, { [key]: key === 'genres' ? cleanGenres(value as string[]) : value })
  }
}

/** The tidied name for a collection. One that is in use already may be longer than a new one. */
export function collectionName(name: unknown, inUse: (name: string) => boolean): string {
  if (typeof name === 'string' && inUse(name)) return name
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || (clean.length > COLLECTION_MAX && !inUse(clean))) {
    throw new Error(`Give the collection a name of 1 to ${COLLECTION_MAX} characters.`)
  }
  return clean
}

const BULK: Record<keyof BulkPatch, (value: unknown) => boolean> = {
  favorite: isFlag,
  hidden: isFlag,
  status: (v) => v === '' || META.status(v),
  addCollection: isText,
  removeCollection: isText
}

/** The same as checkMeta for a change to many games. */
export function checkBulk(patch: unknown): BulkPatch {
  const entries = isObject(patch) ? Object.entries(patch).filter(([, value]) => value !== undefined) : []
  if (!entries.length || !entries.every(([key, value]) => Object.hasOwn(BULK, key) && BULK[key as keyof BulkPatch](value))) {
    throw new Error("Those game details aren't valid. Check them and try again.")
  }
  return Object.fromEntries(entries)
}
