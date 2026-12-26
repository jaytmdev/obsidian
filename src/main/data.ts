import { copyFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import type { GameMeta, ManualGameInput, MetaPatch, Settings } from '../shared/types'

export interface ManualGame extends ManualGameInput {
  id: string
}

interface DataFile {
  settings: Settings
  meta: Record<string, GameMeta>
  manual: ManualGame[]
  /** Ids of games owned on an account, and of the installed copies they turned out to be. */
  links: Record<string, string>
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
function replaceFile(file: string, text: string): void {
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

  constructor(
    private readonly file: string,
    private readonly onProblem: (message: string) => void = () => {}
  ) {}

  save(text: string): void {
    this.pending = text
    this.attempt()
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

export class DataStore {
  private readonly out: SavedFile

  private constructor(
    readonly dir: string,
    readonly data: DataFile,
    onProblem: (message: string) => void,
    /** Something the user should know about how the data was read. */
    readonly warning?: string
  ) {
    this.out = new SavedFile(join(dir, 'obsidian.json'), onProblem)
  }

  static async open(
    dir: string, defaults: Settings, onProblem: (message: string) => void, waitMs?: number
  ): Promise<DataStore> {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'obsidian.json')
    const text = await readWhenFree(file, waitMs)
    const loaded = text === null ? {} : parseData(text)
    if (loaded) {
      if (text !== null) keepCopy(`${file}.bak`, text)
      return new DataStore(dir, complete(loaded, defaults), onProblem)
    }
    // Keep the unreadable file too, as something may still be recovered from it.
    copyFileSync(file, `${file}.damaged-${Date.now()}`)
    const copy = parseData((await readWhenFree(`${file}.bak`, waitMs)) ?? '')
    const warning = copy
      ? 'Obsidian\'s data file was damaged, so Obsidian went back to the last good copy. Changes made since then may be missing.'
      : "Obsidian's data file was damaged, so Obsidian started again with its usual settings."
    const store = new DataStore(dir, complete(copy ?? {}, defaults), onProblem, `${warning} The damaged file is kept in ${dir}.`)
    store.save()
    return store
  }

  meta(id: string): GameMeta {
    return (this.data.meta[id] ??= {})
  }

  /** For a game that turns out to have another id. What is already said under that one wins. */
  moveMeta(from: string, to: string): void {
    const old = this.data.meta[from]
    if (!old || from === to) return
    this.data.meta[to] = { ...old, ...this.data.meta[to] }
    delete this.data.meta[from]
  }

  /** Never throws, so that a busy file can't stop whatever else was going on. */
  save(): void {
    this.out.save(JSON.stringify(this.data, null, 2))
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

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= 32_767
const isFlag = (value: unknown): boolean => typeof value === 'boolean'

/** What a data file holds, or null when it isn't one. */
function parseData(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

/** Leaves out what makes no sense, as one bad value would otherwise cause trouble at every start. */
function complete(loaded: Record<string, unknown>, defaults: Settings): DataFile {
  const settings = isObject(loaded['settings']) ? loaded['settings'] : {}
  const links = isObject(loaded['links']) ? Object.entries(loaded['links']) : []
  const manual: unknown[] = Array.isArray(loaded['manual']) ? loaded['manual'] : []
  return {
    settings: { ...defaults, ...Object.fromEntries(Object.entries(settings).filter(([key, v]) => isSetting(key, v))) },
    meta: isObject(loaded['meta']) ? (loaded['meta'] as DataFile['meta']) : {},
    manual: manual.filter((m): m is ManualGame => isObject(m) && [m['id'], m['title'], m['exe']].every(isText)),
    links: Object.fromEntries(links.filter((link): link is [string, string] => isText(link[1])))
  }
}

const TOOLS = ['legendary', 'gogdl', 'nile']

const SETTINGS: Record<keyof Settings, (value: unknown) => boolean> = {
  theme: (v) => ['obsidian', 'daylight', 'blackout'].includes(v as string),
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
  saveBackupDir: (v) => typeof v === 'string' && (v === '' || isAbsolute(v))
}

const isSetting = (key: string, value: unknown): boolean =>
  Object.hasOwn(SETTINGS, key) && SETTINGS[key as keyof Settings](value)

/** Checks changes from the page, as they are saved and used at every later start. */
export function checkSettings(patch: unknown): Partial<Settings> {
  if (!isObject(patch) || !Object.entries(patch).every(([key, value]) => isSetting(key, value))) {
    throw new Error("Obsidian can't use that setting. Choose something else.")
  }
  return patch as Partial<Settings>
}

/** The same for what the user says about one game. Its options are checked separately. */
export function checkMeta(patch: unknown): MetaPatch {
  const fits = (key: string, value: unknown): boolean => {
    if (value === undefined || key === 'options') return true
    if (key === 'favorite' || key === 'hidden') return isFlag(value)
    if (key === 'collections') return Array.isArray(value) && value.every(isText)
    return ['title', 'cover', 'args'].includes(key) && isText(value)
  }
  if (!isObject(patch) || !Object.entries(patch).every(([key, value]) => fits(key, value))) {
    throw new Error("Those game details aren't valid. Check them and try again.")
  }
  return patch as MetaPatch
}
