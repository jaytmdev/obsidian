/**
 * Saves the whole library to one file, and takes such a file in again. Anybody can have made that file, so
 * nothing in it is trusted, and what could start a program needs the user's yes.
 */
import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { SAVED_FILTERS_MAX } from '../shared/library-view'
import type { GameAchievements, GameMeta, History, LibraryChoice, LibrarySummary, Settings } from '../shared/types'
import { type AchievementCache, readEntry } from './achievements/cache'
import { keepUnlocked, summarise } from './achievements/model'
import { type Covers, IMAGE_TYPES } from './covers'
import { ART, complete, type DataFile, type DataStore, isId, isObject, isSetting, isTime, type ManualGame, replaceFile } from './data'
import { joinHistories, type PlayHistory, readHistory } from './history'
import { answers, exists } from './stores/local'

const FORMAT = 'obsidian-library'
const VERSION = 1
const FILE_MAX = 300 * 1024 ** 2
const IMAGE_MAX = 20 * 1024 ** 2

interface Image {
  type: string
  bytes: Buffer
}

/** A file that has been read and checked. */
interface LibraryFile {
  savedAt: number
  data: DataFile
  history: History
  achievements: GameAchievements[]
  /** Each is used by one game only, and that says 'art:<key>' in place of a path. */
  art: Map<string, Image>
  dropped: number
}

type Holder = Partial<Record<(typeof ART)[number], string>>

/** Every place in the data that names an image. */
const artIn = ({ meta, manual }: Pick<DataFile, 'meta' | 'manual'>): [holder: Holder, kind: (typeof ART)[number], value: string][] =>
  [...Object.values(meta), ...manual].flatMap((holder: Holder) => ART.flatMap((kind) => (holder[kind] ? [[holder, kind, holder[kind]] as [Holder, typeof kind, string]] : [])))

/** What an image really is, going by its first bytes. Its name may say something else. */
export function imageType(bytes: Buffer): string | null {
  const text = (from: number, to: number): string => bytes.toString('latin1', from, to)
  if (text(0, 3) === '\xff\xd8\xff') return 'jpg'
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'png'
  if (/^GIF8[79]a$/.test(text(0, 6))) return 'gif'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp'
  if (text(4, 8) === 'ftyp' && /avi[fs]/.test(text(8, Math.min(64, bytes.readUInt32BE(0))))) return 'avif'
  return null
}

async function readImage(path: string): Promise<Image | null> {
  if (!isAbsolute(path) || !(await answers(path))) return null
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > IMAGE_MAX) return null
    const bytes = await readFile(path)
    const type = imageType(bytes)
    return type ? { type, bytes } : null
  } catch (err) {
    console.error('An image could not be read for the library file:', err)
    return null
  }
}

/** Writes the file, and says how many images had to be left out. */
export async function saveLibrary(file: string, data: DataFile, history: History, achievements: GameAchievements[] = [], fileMax = FILE_MAX): Promise<number> {
  const { settings: { helperPaths: _tools, ...settings }, meta, manual, links } = data
  // A copy, as the games go on being used while the images are read.
  const copy = structuredClone({ format: FORMAT, version: VERSION, exportedAt: Date.now(), settings, meta, manual, links, history, achievements })
  const art: Record<string, { type: string; data: string }> = {}
  let skipped = 0
  // A file over the limit couldn't be read back.
  let room = fileMax - Buffer.byteLength(JSON.stringify(copy))
  for (const [holder, kind, path] of artIn(copy)) {
    delete holder[kind]
    const image = await readImage(path)
    const size = image ? image.bytes.length * 4 / 3 + 200 : 0
    if (!image || size > room) {
      skipped++
      continue
    }
    room -= size
    const key = `image${Object.keys(art).length + 1}`
    art[key] = { type: image.type, data: image.bytes.toString('base64') }
    holder[kind] = `art:${key}`
  }
  try {
    replaceFile(file, JSON.stringify({ ...copy, art }))
  } catch (err) {
    console.error('Could not save the library file:', err)
    throw new Error(`Obsidian couldn't save ${file}. Check that the drive has free space and that no other program is using the file.`)
  }
  return skipped
}

const isManual = (id: string): boolean => id.startsWith('manual:')
/** However a path was written, as Windows ignores capitals and takes either slash. */
const pathKey = (path: string): string => resolve(path).toLowerCase()
/** Characters that don't show, or turn what follows around, so that a command looks like another one. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** The full path of a program on a drive of this PC, or null for anything else. */
function programPath(exe: string): string | null {
  if (!/^[a-z]:[\\/][^<>:"|?*]+$/i.test(exe) || UNSEEN.test(exe)) return null
  const path = resolve(exe)
  return extname(path).toLowerCase() === '.exe' ? path : null
}

function decodeImage(value: unknown): Image | null {
  if (!isObject(value)) return null
  const { type, data } = value
  if (typeof type !== 'string' || !IMAGE_TYPES.includes(type) || typeof data !== 'string') return null
  if (data.length > IMAGE_MAX * 4 / 3 + 4 || !/^[A-Za-z\d+/]+={0,2}$/.test(data)) return null
  const bytes = Buffer.from(data, 'base64')
  return imageType(bytes) === (type === 'jpeg' ? 'jpg' : type) ? { type, bytes } : null
}

const count = (value: unknown): number => (Array.isArray(value) ? value.length : isObject(value) ? Object.keys(value).length : 0)

/** Reads a file and leaves out what makes no sense, isn't safe, or belongs to one PC only. */
async function readLibrary(file: string, settings: Settings, now: number, fileMax: number): Promise<LibraryFile> {
  const unreadable = (err?: unknown): Error => {
    console.error('Could not read a library file:', err ?? 'not a file')
    return new Error(`Obsidian can't read ${file}. Check that it is still there and that no other program is using it.`)
  }
  const info = await stat(file).catch((err: unknown) => { throw unreadable(err) })
  if (!info.isFile()) throw unreadable()
  if (info.size > fileMax) throw new Error("That file is larger than 300 MB, so it isn't one Obsidian saved. Choose another file.")
  const text = await readFile(file, 'utf8').catch((err: unknown) => { throw unreadable(err) })
  let loaded: unknown
  try {
    loaded = JSON.parse(text)
  } catch {
    // Said below.
  }
  const version = isObject(loaded) && loaded['format'] === FORMAT ? loaded['version'] : undefined
  if (typeof version === 'number' && version > VERSION) throw new Error('That file is from a newer version of Obsidian. Update Obsidian, then try again.')
  if (!isObject(loaded) || version !== VERSION) throw new Error("That file isn't a library saved by Obsidian. Choose another file.")

  const given = Object.entries(isObject(loaded['settings']) ? loaded['settings'] : {}).filter(([key]) => key !== 'helperPaths')
  let dropped = given.filter(([key, value]) => !isSetting(key, value)).length
  const { meta, links, ...rest } = complete(
    { settings: Object.fromEntries(given), meta: loaded['meta'], manual: loaded['manual'], links: loaded['links'] }, settings
  )
  const data: DataFile = { settings: rest.settings, meta, manual: [], links }

  for (const [id, entry] of Object.entries(isObject(loaded['meta']) ? loaded['meta'] : {})) {
    const kept = isId(id) && Object.hasOwn(meta, id) ? meta[id]! : null
    if (!kept) {
      dropped++
      continue
    }
    dropped += count(entry) - count(kept)
    // Programs, rights and folders that only the user of this PC can decide on.
    dropped += Object.values(kept.options ?? {}).filter(Boolean).length + (kept.savePath ? 1 : 0)
    delete kept.options
    delete kept.savePath
  }
  for (const [from, to] of Object.entries(links)) if (isManual(from) || isManual(to)) delete links[from]
  dropped += count(loaded['links']) - count(links)

  const seen = new Set<string>()
  for (const { id, title, exe, args, cover } of rest.manual) {
    const program = programPath(exe)
    const ownArgs = typeof args === 'string' ? args : ''
    if (!program || !isManual(id) || id.length > 500 || seen.has(id) || !title.trim() || UNSEEN.test(ownArgs + (meta[id]?.args ?? ''))) continue
    seen.add(id)
    data.manual.push({ id, title: title.trim(), exe: program, args: ownArgs, ...(typeof cover === 'string' && { cover }) })
  }
  dropped += count(loaded['manual']) - data.manual.length

  const art = new Map<string, Image>()
  const images = isObject(loaded['art']) ? loaded['art'] : {}
  for (const [holder, kind, value] of artIn(data)) {
    const key = value.startsWith('art:') ? value.slice(4) : ''
    // Once each, as a copy is made for every use and one image could otherwise fill the drive.
    const image = isId(key) && Object.hasOwn(images, key) && !art.has(key) ? decodeImage(images[key]) : null
    if (image) art.set(key, image)
    else {
      delete holder[kind]
      dropped++
    }
  }

  const raw = isObject(loaded['history']) ? loaded['history'] : {}
  const history = readHistory(raw, now)
  dropped += count(raw['sessions']) + count(raw['days']) - history.sessions.length - history.days.length
  // Files from before 1.1.7 have none.
  const lists: unknown[] = Array.isArray(loaded['achievements']) ? loaded['achievements'] : []
  const achievements = lists.flatMap((entry) => {
    const id = isObject(entry) ? entry['gameId'] : undefined
    const read = typeof id === 'string' && id.length <= 500 && isId(id) ? readEntry(JSON.stringify({ version: 1, ...(entry as object) }), id) : null
    return read ? [read] : []
  })
  dropped += lists.length - achievements.length
  const savedAt = loaded['exportedAt']
  return { savedAt: isTime(savedAt) ? savedAt : info.mtimeMs, data, history, achievements, art, dropped }
}

const isEmpty = (value: unknown): boolean => value === undefined || value === '' || (Array.isArray(value) && !value.length)

/** Fills in what isn't known about a game yet. */
function fill(mine: GameMeta, theirs: GameMeta): GameMeta {
  const missing = Object.entries(theirs).filter(([key]) => isEmpty(mine[key as keyof GameMeta]))
  const filled: GameMeta = { ...mine, ...Object.fromEntries(missing) }
  if (theirs.collections) filled.collections = [...new Set([...(mine.collections ?? []), ...theirs.collections])]
  if (theirs.playtimeMin !== undefined) filled.playtimeMin = Math.max(mine.playtimeMin ?? 0, theirs.playtimeMin)
  if (theirs.storePlaytimeMin !== undefined) filled.storePlaytimeMin = Math.max(mine.storePlaytimeMin ?? 0, theirs.storePlaytimeMin)
  if (theirs.playtimeSec !== undefined) filled.playtimeSec = Math.max(mine.playtimeSec ?? 0, theirs.playtimeSec)
  return filled
}

/** Settings that are about this PC, or that change it, so a file has no say in them. */
const STAYS = ['installDir', 'saveBackupDir', 'startWithWindows', 'autoUpdate', 'globalShortcut', 'helperPaths', 'welcomed', 'seenVersion'] as const

/** What Obsidian's data becomes. Changes neither side, and leaves 'art:<key>' where an image from the file goes. */
function combine(mine: DataFile, myHistory: History, file: LibraryFile, { mode, programs, args }: LibraryChoice): { data: DataFile; history: History; achievements: GameAchievements[] } {
  const merge = mode === 'merge'
  const chosen = new Set(programs.map((index) => file.data.manual[index]!.id))
  const has = (id: string): boolean => Object.hasOwn(mine.meta, id)
  const linked = (id: string): string | undefined => (Object.hasOwn(mine.links, id) ? mine.links[id] : undefined)

  /** Games added by hand, by the id they have in the file. Those left out aren't in it. */
  const manualIds = new Map<string, string>()
  const manual: ManualGame[] = merge ? structuredClone(mine.manual) : []
  for (const game of file.data.manual) {
    const same = merge ? manual.find((m) => m.id === game.id || pathKey(m.exe) === pathKey(game.exe)) : undefined
    if (same) {
      manualIds.set(game.id, same.id)
      if (!same.cover && !mine.meta[same.id]?.cover && game.cover) same.cover = game.cover
    } else if (chosen.has(game.id)) {
      manualIds.set(game.id, game.id)
      manual.push({ ...game })
    }
  }

  // The same game can go by its id on the account here, and by that of its installed copy on the other PC.
  const links = merge ? { ...mine.links } : { ...file.data.links }
  const accountIds = new Map<string, string>()
  if (merge) {
    for (const [from, to] of Object.entries(file.data.links)) {
      if (linked(from) === undefined && !has(from)) links[from] = to
      else accountIds.set(to, linked(from) ?? from)
    }
  }
  const idHere = (id: string): string | undefined => {
    if (isManual(id)) return manualIds.get(id)
    return merge ? (linked(id) ?? (has(id) ? id : (accountIds.get(id) ?? id))) : id
  }

  const meta: DataFile['meta'] = merge ? { ...mine.meta } : {}
  for (const [id, { args: launchArgs, ...said }] of Object.entries(file.data.meta)) {
    const to = idHere(id)
    if (!to) continue
    // Those of a program were shown next to it.
    const theirs: GameMeta = (isManual(id) ? chosen.has(id) : args) && launchArgs !== undefined ? { ...said, args: launchArgs } : said
    meta[to] = fill(Object.hasOwn(meta, to) ? meta[to]! : {}, theirs)
  }

  const played: History = {
    since: file.history.since,
    sessions: file.history.sessions.flatMap((s) => { const gameId = idHere(s.gameId); return gameId ? [{ ...s, gameId }] : [] }),
    days: file.history.days.flatMap((d) => { const gameId = idHere(d.gameId); return gameId ? [{ ...d, gameId }] : [] })
  }
  const { savedFilters } = mine.settings
  const settings: Settings = merge
    ? {
        ...mine.settings,
        savedFilters: [
          ...savedFilters, ...file.data.settings.savedFilters.filter((f) => !savedFilters.some((s) => s.id === f.id))
        ].slice(0, SAVED_FILTERS_MAX)
      }
    : { ...file.data.settings, ...Object.fromEntries(STAYS.map((key) => [key, mine.settings[key]])) }
  return {
    data: { ...mine, settings, meta, manual, links },
    history: merge ? joinHistories(myHistory, played, Date.now()) : played,
    achievements: file.achievements.flatMap((a) => { const gameId = idHere(a.gameId); return gameId ? [{ ...a, gameId }] : [] })
  }
}

function checkChoice(value: unknown, programs: number): LibraryChoice {
  const choice = isObject(value) ? value : {}
  const list = choice['programs']
  if (choice['mode'] !== 'merge' && choice['mode'] !== 'replace') throw new Error('Choose whether to merge the libraries or to replace yours.')
  if (typeof choice['args'] !== 'boolean') throw new Error('Choose whether to use the launch options in the file.')
  if (!Array.isArray(list) || !list.every((n) => Number.isInteger(n) && n >= 0 && n < programs)) {
    throw new Error("One of those programs isn't in the file. Choose the file again.")
  }
  return { mode: choice['mode'], programs: list as number[], args: choice['args'] }
}

/** Takes a file in, in two steps: the page is only told what is in it, and then says what to use. */
export class LibraryImport {
  private file: LibraryFile | null = null

  constructor(
    private readonly store: DataStore,
    private readonly history: PlayHistory,
    private readonly covers: Covers,
    private readonly unlocks: AchievementCache,
    private readonly fileMax = FILE_MAX
  ) {}

  async read(path: string): Promise<LibrarySummary> {
    this.file = null
    const file = await readLibrary(path, this.store.data.settings, Date.now(), this.fileMax)
    const { meta, manual } = file.data
    const programs = await Promise.all(manual.map(async ({ id, title, exe, args }, index) => ({
      index, title, exe, args: [args, meta[id]?.args].filter(Boolean).join(' '), exists: await exists(exe)
    })))
    this.file = file
    return {
      savedAt: file.savedAt,
      games: count(meta),
      sessions: file.history.sessions.length,
      images: file.art.size,
      programs,
      withArgs: Object.entries(meta).filter(([id, { args }]) => !isManual(id) && !!args?.trim()).length,
      dropped: file.dropped
    }
  }

  /**
   * Puts the file's library in place. Obsidian has to restart next, as nothing is saved after that. When it
   * fails, all is as it was. `needIdle` throws while something is going on that this would get in the way of.
   */
  async apply(wanted: unknown, needIdle: () => void): Promise<void> {
    const { file, store } = this
    if (!file) throw new Error('Choose the file to import first.')
    const choice = checkChoice(wanted, file.data.manual.length)
    needIdle()
    this.file = null // So that asking twice does it once.
    const added = new Map<string, string>()
    let undo = (): void => {}
    try {
      const plan = (): ReturnType<typeof combine> => combine(store.data, this.history.read(), file, choice)
      for (const [, , value] of artIn(plan().data)) {
        const image = file.art.get(value.slice(4))
        if (value.startsWith('art:') && image) added.set(value, await this.covers.write(image.type, image.bytes))
      }
      needIdle() // Writing took a moment, and so the library is looked at again too.
      const { data, history, achievements } = plan()
      for (const [holder, kind, value] of artIn(data)) {
        if (!value.startsWith('art:')) continue
        if (added.has(value)) holder[kind] = added.get(value)!
        else delete holder[kind]
      }
      const before = JSON.stringify({ version: 1, ...this.history.read() })
      undo = await this.history.replace(history)
      await store.replaceAndFreeze(data)
      // Last, and added to what is here whichever way was chosen: nothing that was earned on either PC goes.
      for (const { gameId, achievements: theirs } of achievements) {
        const mine = await this.unlocks.read(gameId)
        this.unlocks.write(summarise(gameId, mine ? keepUnlocked(theirs, mine.achievements) : theirs))
      }
      try {
        replaceFile(join(store.dir, 'backups', 'history-before-import.json'), before)
      } catch (err) {
        console.error('Could not keep the play history from before the import:', err)
      }
    } catch (err) {
      undo()
      for (const copy of added.values()) await this.covers.remove(copy)
      this.file = file
      throw err
    }
  }
}
