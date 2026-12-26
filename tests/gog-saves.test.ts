import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { regQuery } from '../src/main/exec'
import { Gog } from '../src/main/stores/gog'
import { saveLocations, windowsSaveFolders, type SaveFolders } from '../src/main/stores/gog-saves'

interface CloudFile {
  text: string
  changed: number
}

let root: string
let dir: string
let docs: string
let install: string
let gog: Gog
/** Keyed by "<location>/<path>", as in GOG's cloud. */
let cloud: Map<string, CloudFile>
let storage: object
let headers: Record<string, string>
let user: string
/** Seconds. Moves on by itself, so nothing here waits on the real clock. */
let now: number
/** How many seconds this PC's clock is behind GOG's. */
let cloudAhead: number
let calls: string[][]
/** What gogdl prints on stderr when a file fails, or null. */
let failure: { choice: string; stderr: string; code: number } | null

const local = (...parts: string[]): string => join(docs, 'My Game', ...parts)

function put(path: string, text: string, at = now): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  utimesSync(path, at, at)
}

function files(folder: string): Record<string, string> {
  if (!existsSync(folder)) return {}
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [join(e.parentPath, e.name).slice(folder.length + 1).replaceAll('\\', '/'), readFileSync(join(e.parentPath, e.name), 'utf8')])
  )
}

/** The same, but going into linked folders, as gogdl does. */
function filesIn(folder: string, below = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const name of readdirSync(join(folder, below))) {
    const path = below + name
    if (statSync(join(folder, path)).isDirectory()) Object.assign(found, filesIn(folder, `${path}/`))
    else found[path] = readFileSync(join(folder, path), 'utf8')
  }
  return found
}

/** Stands in for `gogdl save-sync`. */
function saveSync(args: string[]): { code: number; stdout: string; stderr: string } {
  const [folder = '', , ...flags] = args
  const files = filesIn
  const flag = (name: string): string => flags[flags.indexOf(name) + 1]!
  const [since, name, choice] = [Number(flag('--ts')), flag('--name'), flags.at(-1)!]
  mkdirSync(folder, { recursive: true })
  const mine = files(folder)
  const theirs = new Map([...cloud].filter(([k]) => k.startsWith(`${name}/`)).map(([k, v]) => [k.slice(name.length + 1), v]))
  const done = (stderr = ''): { code: number; stdout: string; stderr: string } => ({ code: 0, stdout: `${now + 0.5}`, stderr })
  const upload = (names: string[]): void => names.forEach((f) => cloud.set(`${name}/${f}`, { text: mine[f]!, changed: now + cloudAhead }))
  const download = (names: string[]): void => names.forEach((f) => put(join(folder, f), theirs.get(f)!.text, theirs.get(f)!.changed))
  if (failure?.choice === choice) {
    if (choice === '--skip-upload') download([...theirs.keys()].slice(0, 1))
    return { code: failure.code, stdout: failure.code ? '' : `${now}`, stderr: failure.stderr }
  }
  if (Object.keys(mine).length && !theirs.size) return upload(Object.keys(mine)), done()
  if (!Object.keys(mine).length && theirs.size) return download([...theirs.keys()]), done()

  let newMine = Object.keys(mine).filter((f) => mtime(join(folder, f)) > since)
  let newTheirs = [...theirs].filter(([, f]) => f.changed > since).map(([f]) => f)
  let action = newMine.length && newTheirs.length ? 'conflict' : newMine.length ? 'upload' : newTheirs.length ? 'download' : 'none'
  if (choice === '--force-upload') [action, newMine] = ['upload', Object.keys(mine)]
  if (choice === '--force-download') [action, newTheirs] = ['download', [...theirs.keys()]]
  if (choice === '--skip-download' && action === 'download') {
    return { code: 0, stdout: `${flag('--ts')}\n`, stderr: '[SAVES] WARNING: Refused to upload files, newer files in the cloud' }
  }
  if (action === 'conflict') return done('[SAVES] WARNING: Files in conflict force downloading or uploading of files')
  if (action === 'upload') {
    upload(newMine)
    for (const f of theirs.keys()) if (!(f in mine)) cloud.delete(`${name}/${f}`)
  } else if (action === 'download') {
    download(newTheirs)
    for (const f of Object.keys(mine)) if (!theirs.has(f)) rmSync(join(folder, f))
  }
  return done()
}

const mtime = (path: string): number => statSync(path).mtimeMs / 1000

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obsidian-saves-'))
  dir = join(root, 'data')
  docs = join(root, 'Documents')
  install = join(root, 'games', 'Game')
  for (const d of [dir, docs, install]) mkdirSync(d, { recursive: true })
  cloud = new Map()
  storage = { enabled: true, locations: [{ name: 'saves', location: '<?DOCUMENTS?>\\\\My Game' }] }
  headers = {}
  user = '42'
  now = 1_700_000_000
  calls = []
  cloudAhead = 0
  failure = null
  writeFileSync(join(install, 'goggame-1.info'), JSON.stringify({ gameId: '1', clientId: '555' }))
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ client: {} }))
  writeFileSync(join(dir, 'installed.json'), JSON.stringify({ 1: { title: 'Game', path: install, sizeBytes: 1, buildId: 'b' } }))
  gog = new Gog({
    dir,
    exec: async ([, , command, ...args]) => {
      if (command === 'auth') return { code: 0, stdout: JSON.stringify({ access_token: 't', user_id: user }), stderr: '' }
      expect(command).toBe('save-sync')
      calls.push(args)
      now += 10
      return saveSync(args)
    },
    fetch: (async (url: string) => {
      expect(new URL(url).pathname).toBe('/components/galaxy_client/clients/555')
      return Response.json({ content: { Windows: { cloudStorage: storage } } }, { headers })
    }) as typeof fetch,
    runSteps: async (_, steps) => steps.map(() => 0),
    saveFolders: async () => ({ DOCUMENTS: docs, APPLICATION_DATA_LOCAL: join(root, 'Local') })
  })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const inCloud = (): Record<string, string> => Object.fromEntries([...cloud].map(([k, v]) => [k, v.text]))
const play = (text: string): void => {
  now += 100
  put(local('slot1.sav'), text)
  now += 100
}
const playElsewhere = (text: string): void => {
  now += 100
  cloud.set('saves/slot1.sav', { text, changed: now })
  now += 100
}

describe('syncing GOG saves', () => {
  it('uploads, then takes newer saves from the cloud, keeping a copy of the old ones', async () => {
    play('one')
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'one' })
    playElsewhere('two')
    await gog.syncSaves('1')
    expect(files(local())).toEqual({ 'slot1.sav': 'two' })
    const kept = join(dir, 'saves', '1', 'saves')
    expect(readdirSync(kept).map((f) => files(join(kept, f)))).toEqual([{ 'slot1.sav': 'one' }])
    play('three')
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'three' })
  })

  it('downloads to a PC that has no saves yet', async () => {
    playElsewhere('one')
    await gog.syncSaves('1')
    expect(files(local())).toEqual({ 'slot1.sav': 'one' })
  })

  it('changes nothing when both sides are new, until told which to keep', async () => {
    play('one')
    await gog.syncSaves('1')
    play('mine')
    playElsewhere('theirs')
    const untouched = async (): Promise<void> => {
      await expect(gog.syncSaves('1')).rejects.toThrow(/both new, so neither was changed/)
      expect(files(local())).toEqual({ 'slot1.sav': 'mine' })
      expect(inCloud()).toEqual({ 'saves/slot1.sav': 'theirs' })
    }
    await untouched()
    await untouched() // Still unsettled, so a second try must not pick a side either.
    expect(files(join(dir, 'saves', '1', 'saves', 'cloud'))).toEqual({ 'slot1.sav': 'theirs' })

    await gog.syncSaves('1', 'local')
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'mine' })
    play('mine 2')
    playElsewhere('theirs 2')
    await gog.syncSaves('1', 'cloud')
    expect(files(local())).toEqual({ 'slot1.sav': 'theirs 2' })
    await gog.syncSaves('1')
  })

  it("changes neither side of a conflict, and emptying the folder takes the cloud's saves", async () => {
    play('mine')
    playElsewhere('theirs')
    await expect(gog.syncSaves('1')).rejects.toThrow(/are both new, so neither was changed/)
    rmSync(local(), { recursive: true })
    await gog.syncSaves('1')
    expect(files(local())).toEqual({ 'slot1.sav': 'theirs' })
  })

  it('accepts matching saves on the first sync', async () => {
    play('same')
    playElsewhere('same')
    await gog.syncSaves('1')
    play('next')
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'next' })
  })

  it('starts afresh for another account, so its saves are not replaced', async () => {
    play('one')
    await gog.syncSaves('1')
    user = '43'
    play('two')
    await expect(gog.syncSaves('1')).rejects.toThrow(/both new/)
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'one' })
  })

  it('puts local saves back when a download fails part way', async () => {
    play('one')
    await gog.syncSaves('1')
    playElsewhere('two')
    failure = { choice: '--skip-upload', stderr: '[SAVES] ERROR: Downloading file failed', code: 0 }
    await expect(gog.syncSaves('1')).rejects.toThrow('could not be synced: Downloading file failed')
    expect(files(local())).toEqual({ 'slot1.sav': 'one' })
    failure = null
    await gog.syncSaves('1')
    expect(files(local())).toEqual({ 'slot1.sav': 'two' })
  })

  const kept = (): Record<string, string>[] => {
    const folder = join(dir, 'saves', '1', 'saves')
    return existsSync(folder) ? readdirSync(folder).sort().map((f) => files(join(folder, f))) : []
  }

  it('copies what an upload is about to delete from the cloud', async () => {
    play('80 hours')
    await gog.syncSaves('1')
    rmSync(local(), { recursive: true })
    now += 100
    put(local('settings.ini'), 'fresh')
    now += 100
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/settings.ini': 'fresh' })
    expect(kept()).toEqual([{ 'slot1.sav': '80 hours' }])
    // Nothing else goes missing, so there is nothing more to copy.
    play('new game')
    await gog.syncSaves('1')
    expect(kept()).toHaveLength(1)
  })

  it('still copies it when a sync in between left it in the cloud', async () => {
    play('one')
    put(local('b.sav'), 'two')
    now += 100
    await gog.syncSaves('1')
    rmSync(local('slot1.sav'))
    now += 100
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'one', 'saves/b.sav': 'two' })
    expect(kept()).toEqual([])
    now += 100
    put(local('b.sav'), 'three')
    now += 100
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/b.sav': 'three' })
    expect(kept()).toEqual([{ 'slot1.sav': 'one', 'b.sav': 'two' }])
  })

  it("does not take its own upload for someone else's when this PC's clock is slow", async () => {
    play('one')
    cloudAhead = 60
    await gog.syncSaves('1')
    play('two')
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'two' })
    play('mine')
    playElsewhere('theirs')
    await expect(gog.syncSaves('1')).rejects.toThrow(/both new/)
    expect(inCloud()).toEqual({ 'saves/slot1.sav': 'theirs' })
  })

  it('copies and restores saves in a folder that is a link', async () => {
    mkdirSync(join(root, 'OneDrive'))
    mkdirSync(join(root, 'Deep'))
    symlinkSync(join(root, 'OneDrive'), local(), 'junction')
    symlinkSync(join(root, 'Deep'), local('deep'), 'junction')
    put(local('deep', 'a.sav'), 'deep')
    play('one')
    await gog.syncSaves('1')
    const real = (): unknown => [readFileSync(join(root, 'OneDrive', 'slot1.sav'), 'utf8'), readFileSync(join(root, 'Deep', 'a.sav'), 'utf8')]
    playElsewhere('two')
    failure = { choice: '--skip-upload', stderr: '[SAVES] ERROR: Downloading file failed', code: 0 }
    await expect(gog.syncSaves('1')).rejects.toThrow('Downloading file failed')
    expect(real()).toEqual(['one', 'deep'])
    failure = null
    await gog.syncSaves('1')
    expect(real()).toEqual(['two', 'deep'])
    // Real copies, which a later change to the saves can't touch.
    expect(kept().at(-1)).toEqual({ 'slot1.sav': 'one', 'deep/a.sav': 'deep' })
  })

  it('does not count a failed upload as synced, or show a crash to the user', async () => {
    play('one')
    failure = { choice: '--skip-download', stderr: 'Traceback (most recent call last):\nTypeError: x', code: 1 }
    await expect(gog.syncSaves('1')).rejects.toThrow(/could not be synced\. Check your connection/)
    expect(existsSync(join(dir, 'saves.json'))).toBe(false)
  })

  it('handles each location by itself, and still syncs the rest when one fails', async () => {
    storage = {
      enabled: true,
      locations: [{ name: 'config', location: '<?INSTALL?>/cfg' }, { name: 'saves', location: '<?DOCUMENTS?>/My Game' }]
    }
    put(join(install, 'cfg', 'a.ini'), 'mine')
    cloud.set('config/a.ini', { text: 'theirs', changed: now })
    play('one')
    await expect(gog.syncSaves('1')).rejects.toThrow(/both new/)
    expect(inCloud()).toEqual({ 'config/a.ini': 'theirs', 'saves/slot1.sav': 'one' })
  })

  it('knows moved saves are the same ones, and forgets saves removed with the game', async () => {
    storage = { enabled: true, locations: [{ name: 'saves', location: '<?INSTALL?>/saves' }] }
    put(join(install, 'saves', 'a.sav'), 'one')
    await gog.syncSaves('1')
    await gog.move('1', join(root, 'elsewhere'))
    const moved = join(root, 'elsewhere', 'Game')
    now += 100
    put(join(moved, 'saves', 'a.sav'), 'two')
    now += 100
    await gog.syncSaves('1')
    expect(inCloud()).toEqual({ 'saves/a.sav': 'two' })

    await gog.uninstall('1')
    expect(JSON.parse(readFileSync(join(dir, 'saves.json'), 'utf8'))).toEqual({ 1: {} })
  })

  it('runs one sync at a time for a game', async () => {
    play('one')
    await Promise.all([gog.syncSaves('1'), gog.syncSaves('1')])
    expect(calls).toHaveLength(1)
  })

  it('explains why there is nothing to sync', async () => {
    storage = { enabled: false, locations: [] }
    await expect(gog.syncSaves('1')).rejects.toThrow("This game doesn't have GOG cloud saves.")
    await expect(gog.syncSaves('2')).rejects.toThrow(/Install this game/)
    writeFileSync(join(install, 'goggame-1.info'), '{}')
    await expect(gog.syncSaves('1')).rejects.toThrow("This game doesn't have GOG cloud saves.")
    rmSync(join(dir, 'auth.json'))
    await expect(gog.syncSaves('1')).rejects.toThrow(/Sign in to GOG/)
    expect(calls).toEqual([])
  })

  it("stops when this PC's clock is far off, allowing for cached answers", async () => {
    play('one')
    headers = { date: new Date(Date.now() - 3_600_000).toUTCString() }
    await expect(gog.syncSaves('1')).rejects.toThrow(/clock is wrong/)
    headers['age'] = '3600'
    await gog.syncSaves('1')
    expect(calls).toHaveLength(1)
  })
})

describe('GOG save locations', () => {
  const folders: SaveFolders = { DOCUMENTS: 'C:\\Docs', APPLICATION_DATA_LOCAL: 'C:\\Local' }
  const at = (location: string, name = 'saves'): string =>
    saveLocations({ enabled: true, locations: [{ name, location }] }, '5', folders, 'D:\\Game')[0]!.path

  it('fills in the variables GOG uses', () => {
    expect(at('<?DOCUMENTS?>\\\\The Witcher 3')).toBe('C:\\Docs\\The Witcher 3')
    expect(at('<?INSTALL?>/cloud_saves')).toBe('D:\\Game\\cloud_saves')
    expect(saveLocations({ enabled: true, locations: [] }, '5', folders, 'D:\\Game')).toEqual([
      { name: '__default', path: 'C:\\Local\\GOG.com\\Galaxy\\Applications\\5\\Storage\\Shared\\Files' }
    ])
  })

  it('never leaves the named folder, or takes all of it', () => {
    for (const bad of ['<?DOCUMENTS?>/../x', '<?DOCUMENTS?>', '<?DOCUMENTS?>/', '<?DOCUMENTS?>/a/../..', '<?DOCUMENTS?>/%TEMP%/x', '<?DOCUMENTS?>C:/x', '<?DOCUMENTS?>/<?INSTALL?>/x']) {
      expect(() => at(bad), bad).toThrow(/unusable/)
    }
    expect(at('<?DOCUMENTS?>-other')).toBe('C:\\Docs\\-other')
    for (const unknown of ['C:/Windows', '<?NEW_THING?>/x', '<?SAVED_GAMES?>/x', '<?constructor?>/x', '']) {
      expect(() => at(unknown), unknown).toThrow(/doesn't know where/)
    }
    for (const name of ['..', '../x', '--force-upload', 'a/b', '', 'x.']) {
      expect(() => at('<?DOCUMENTS?>/x', name), name).toThrow(/unusable/)
    }
  })

  it('reads folders in any alphabet, and never guesses when Windows gives no answer', async () => {
    // Already in Windows, and with a letter that the console's own code page garbles.
    const layout = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Keyboard Layouts\\0002040c'
    const text = await regQuery(layout, [])
    if (text) expect(text).toContain('BÉPO')
    const found = await windowsSaveFolders(async () => 'HKEY_CURRENT_USER\\x\r\n    Personal    REG_EXPAND_SZ    D:\\ドキュメント\r\n')
    expect(found.DOCUMENTS).toBe('D:\\ドキュメント')
    await expect(windowsSaveFolders(async () => '')).rejects.toThrow(/saves were not synced/)
  })

  it('asks Windows where the folders are', async () => {
    const found = Object.values(await windowsSaveFolders())
    expect(found).toHaveLength(5)
    for (const path of found) expect(isAbsolute(path!) && existsSync(path!), path).toBe(true)
  })
})
