import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Set to make a rename fail, given the path it goes to. */
const fake = vi.hoisted(() => ({ failRename: null as ((to: string) => boolean) | null, full: false, onCopy: (_from: string, _to: string): void => {}, copies: 0, peak: 0, scans: 0, stats: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    readdir: (...args: Parameters<typeof real.readdir>) => { fake.scans++; return real.readdir(...args) },
    lstat: (...args: Parameters<typeof real.lstat>) => { fake.stats++; return real.lstat(...args) },
    rename: async (from: string, to: string) => {
      if (fake.failRename?.(to)) throw Object.assign(new Error('EIO: broken'), { code: 'EIO' })
      return real.rename(from, to)
    },
    copyFile: async (from: string, to: string, mode?: number) => {
      fake.copies++
      fake.peak = Math.max(fake.peak, fake.copies)
      try {
        fake.onCopy(from, to)
        if (fake.full) throw Object.assign(new Error('ENOSPC: full'), { code: 'ENOSPC' })
        await real.copyFile(from, to, mode)
      } finally { fake.copies-- }
    }
  }
})

import {
  backupFolder, backupSaves, checkSaveFolder, detectSavePath, listSaveBackups, measureFolder, moveBackups, overlaps,
  recoverRestores, restoreSaves, usualPlaces, type SaveFolderLimits
} from '../src/main/saves'

const ID = 'steam:570'
let root: string
let live: string
let backups: string
let data: string
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const slot = (text: string): void => put(join(live, 'slot1', 'a.sav'), text)
const now = (): string => readFileSync(join(live, 'slot1', 'a.sav'), 'utf8')
const mine = (id = ID): string => join(backups, backupFolder(id))
const names = (id = ID): string[] => readdirSync(mine(id)).filter(name => !name.endsWith('.manifest.json')).sort()
const restore = (version: string): Promise<void> => restoreSaves(live, backups, ID, version, data)
/** A folder with no traces of a restore beside it. */
const beside = (): string[] => readdirSync(dirname(live)).filter((name) => name.includes('.obsidian-'))

beforeEach(() => {
  Object.assign(fake, { failRename: null, full: false, onCopy: () => {}, peak: 0, copies: 0, scans: 0, stats: 0 })
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'obsidian-saves-')))
  live = join(root, 'games', 'Spiel für Söhne')
  backups = join(root, 'backups')
  data = join(root, 'data')
  mkdirSync(data)
  mkdirSync(backups)
  slot('one')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

describe('backing up', () => {
  it('gives every id a folder Windows accepts, and different ids different ones', async () => {
    for (const id of [ID, 'manual:0c9f7a52-6f0e-4b6e-9d0a-0e6c4f3c2b11', `ea:${'x'.repeat(200)}`]) {
      expect(backupFolder(id)).toMatch(/^[A-Za-z0-9_-]{1,60}-[0-9a-f]{8}$/)
      expect(await backupSaves(live, backups, id)).toBe('made')
      expect(names(id)).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/)])
      expect(readFileSync(join(mine(id), names(id)[0]!, 'slot1', 'a.sav'), 'utf8')).toBe('one')
    }
    expect(backupFolder('a:b')).not.toBe(backupFolder('a_b'))
  })

  it('makes no second copy of the same saves', async () => {
    await backupSaves(live, backups, ID)
    expect(await backupSaves(live, backups, ID)).toBe('unchanged')
    utimesSync(join(live, 'slot1', 'a.sav'), new Date(), new Date(Date.now() + 1000)) // Within what a USB stick rounds off.
    expect(await backupSaves(live, backups, ID)).toBe('unchanged')
    utimesSync(join(live, 'slot1', 'a.sav'), new Date(), new Date(Date.now() + 60_000))
    expect(await backupSaves(live, backups, ID)).toBe('made')
    slot('longer')
    expect(await backupSaves(live, backups, ID)).toBe('made')
    const list = await listSaveBackups(backups, ID)
    expect(list.map((b) => [b.files, b.bytes, b.beforeRestore])).toEqual([[1, 6, false], [1, 3, false], [1, 3, false]])
    expect(list.map((b) => b.id)).toEqual(names().reverse())
    expect(Math.abs(list[0]!.at - Date.now())).toBeLessThan(10_000)
  })

  it('keeps the newest ten, and touches nothing it did not name', async () => {
    put(join(mine(), 'My own copy', 'x'), 'x')
    for (let i = 0; i < 11; i++) {
      slot('x'.repeat(i + 1))
      await backupSaves(live, backups, ID)
    }
    const list = await listSaveBackups(backups, ID)
    expect(list.map((b) => b.bytes)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2])
    expect(names()).toContain('My own copy')
    const manifests = readdirSync(mine()).filter(n => n.endsWith('.manifest.json'))
    expect(manifests.sort()).toEqual(list.map(v => `.${v.id}.manifest.json`).sort())
  })

  it('keeps the most recently created version first and restorable after the clock steps back', async () => {
    let clock = Date.parse('2026-10-30T10:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const stamp = new Date('2020-03-02T00:00:00Z')
    const write = (value: string): void => {
      slot(value)
      utimesSync(join(live, 'slot1', 'a.sav'), stamp, stamp)
    }
    for (let n = 0; n < 10; n++) {
      write(String(n))
      await backupSaves(live, backups, ID)
      clock += 100
    }
    const [previous] = await listSaveBackups(backups, ID)
    write('p')
    await restore(previous!.id)
    const [safety] = await listSaveBackups(backups, ID)
    expect(safety!.beforeRestore).toBe(true)
    clock -= 86_400_000
    write('x')
    expect(await backupSaves(live, backups, ID)).toBe('made')
    const list = await listSaveBackups(backups, ID)
    expect(list.filter(v => !v.beforeRestore)).toHaveLength(10)
    expect(list[0]!.at).toBeGreaterThan(safety!.at)
    expect(list[0]!.beforeRestore).toBe(false)
    expect(readFileSync(join(mine(), list[0]!.id, 'slot1', 'a.sav'), 'utf8')).toBe('x')
    write('y')
    await restore(list[0]!.id)
    expect(now()).toBe('x')
  })

  it('ignores invalid folder dates and fails safely when no later representable timestamp exists', async () => {
    const invalid = '9999-02-31T00-00-00-000Z'
    put(join(mine(), invalid, 'untouched'), 'untouched')
    await backupSaves(live, backups, ID)
    expect(await listSaveBackups(backups, ID)).toHaveLength(1)
    const last = '9999-12-31T23-59-59-999Z'
    put(join(mine(), last, 'older'), 'old')
    const existing = readdirSync(mine())
    slot('new data')
    await expect(backupSaves(live, backups, ID)).rejects.toThrow(/No valid timestamp/)
    expect(readdirSync(mine())).toEqual(existing)
    expect(now()).toBe('new data')
  })

  it('keeps the old backups when there is nothing to back up', async () => {
    await backupSaves(live, backups, ID)
    rmSync(join(live, 'slot1', 'a.sav'))
    expect(await backupSaves(live, backups, ID)).toBe('empty')
    expect(names()).toHaveLength(1)
  })

  it('refuses partial snapshots with links and leaves unrelated contents untouched', async () => {
    put(join(root, 'elsewhere', 'big.bin'), 'x')
    symlinkSync(join(root, 'elsewhere'), join(live, 'link'), 'junction')
    await expect(backupSaves(live, backups, ID)).rejects.toThrow(/complete backup cannot be made/)
    expect(existsSync(mine())).toBe(false)
    expect(readFileSync(join(root, 'elsewhere', 'big.bin'), 'utf8')).toBe('x')
    rmSync(join(live, 'link'))
    mkdirSync(join(mine(), '.saving-12345678'), { recursive: true })
    put(join(mine(), '.saving-12345678.json'), 'unfinished note')
    await backupSaves(live, backups, ID)
    expect(names()).toHaveLength(1)
    expect(readdirSync(join(mine(), names()[0]!))).toEqual(['slot1'])
  })

  it('keeps changed bytes even with exactly the same size and timestamp', async () => {
    const path = join(live, 'slot1', 'a.sav')
    const stamp = new Date('2020-02-01T00:00:00Z')
    utimesSync(path, stamp, stamp)
    await backupSaves(live, backups, ID)
    slot('two'); utimesSync(path, stamp, stamp)
    expect(await backupSaves(live, backups, ID)).toBe('made')
    expect((await listSaveBackups(backups, ID)).map(v => readFileSync(join(mine(), v.id, 'slot1', 'a.sav'), 'utf8'))).toEqual(['two', 'one'])
    expect(await backupSaves(live, backups, ID)).toBe('unchanged')
  })

  it('does not report unchanged when the previous backup was damaged', async () => {
    await backupSaves(live, backups, ID)
    const [version] = names()
    put(join(mine(), version!, 'slot1', 'a.sav'), 'bad')
    expect(await backupSaves(live, backups, ID)).toBe('made')
    expect(names()).toHaveLength(2)
  })

  it('refuses to publish a source that changed during a copy, preserving the previous version', async () => {
    await backupSaves(live, backups, ID)
    const before = readdirSync(mine())
    slot('change triggering new backup')
    fake.onCopy = () => { put(join(live, 'just-written.sav'), 'latest'); fake.onCopy = () => {} }
    await expect(backupSaves(live, backups, ID)).rejects.toThrow(/changed while/)
    expect(readdirSync(mine())).toEqual(before)
    expect(now()).toBe('change triggering new backup')
    expect(readFileSync(join(live, 'just-written.sav'), 'utf8')).toBe('latest')
  })

  it('copies with a bounded worker pool and lists new backups without opening their payloads', async () => {
    for (let n = 0; n < 128; n++) put(join(live, 'lots', String(n)), String(n))
    await backupSaves(live, backups, ID)
    expect(fake.peak).toBeGreaterThan(1)
    expect(fake.peak).toBeLessThanOrEqual(4)
    slot('changed')
    await backupSaves(live, backups, ID)
    fake.scans = 0; fake.stats = 0
    expect((await listSaveBackups(backups, ID)).map(v => v.files)).toEqual([129, 129])
    expect(fake.scans).toBe(1) // The game directory, never the two 129-file trees.
    expect(fake.stats).toBeLessThanOrEqual(6)
  })

  it('counts empty subfolders and keeps user file names separate from integrity metadata', async () => {
    put(join(live, 'snapshot.json'), 'game data')
    await backupSaves(live, backups, ID)
    mkdirSync(join(live, 'empty folder'))
    expect(await backupSaves(live, backups, ID)).toBe('made')
    const [v] = await listSaveBackups(backups, ID)
    expect(readFileSync(join(mine(), v!.id, 'snapshot.json'), 'utf8')).toBe('game data')
    expect(readdirSync(join(mine(), v!.id)).sort()).toEqual(['empty folder', 'slot1', 'snapshot.json'])
  })

  it('says what is in the way, and leaves nothing half done', async () => {
    fake.full = true
    await expect(backupSaves(live, backups, ID)).rejects.toThrow(/isn't enough free space/)
    expect(names()).toEqual([])
    fake.full = false
    // On other platforms a Windows drive path creates a literal folder in the working tree.
    if (process.platform === 'win32') {
      const free = [...'QRSTUVWXYZ'].find((letter) => !existsSync(`${letter}:\\`))!
      await expect(backupSaves(live, `${free}:\\Backups`, ID)).rejects.toThrow(/can't reach the backup folder/)
      await expect(listSaveBackups(`${free}:\\Backups`, ID)).rejects.toThrow(/can't reach the backup folder/)
    }
    await expect(backupSaves(join(root, 'gone'), backups, ID)).rejects.toThrow(/can't find the save folder/)
  })

  it('moves backups along with a game, but never over others', async () => {
    await backupSaves(live, backups, 'ea:1')
    await moveBackups(backups, 'ea:1', 'ea:2')
    expect(await listSaveBackups(backups, 'ea:1')).toEqual([])
    expect(await listSaveBackups(backups, 'ea:2')).toHaveLength(1)
    await backupSaves(live, backups, 'ea:3')
    await moveBackups(backups, 'ea:2', 'ea:3')
    expect(await listSaveBackups(backups, 'ea:2')).toHaveLength(1)
    await moveBackups(backups, 'ea:none', 'ea:4')
    expect(existsSync(mine('ea:4'))).toBe(false)
  })
})

describe('restoring', () => {
  let first: string
  beforeEach(async () => {
    await backupSaves(live, backups, ID)
    first = names()[0]!
    slot('newer')
    put(join(live, 'extra.sav'), 'x')
  })

  it('puts a version back and keeps what was there', async () => {
    await restore(first)
    expect(now()).toBe('one')
    expect(existsSync(join(live, 'extra.sav'))).toBe(false)
    const [kept] = (await listSaveBackups(backups, ID)).filter((b) => b.beforeRestore)
    expect(kept).toMatchObject({ files: 2 })
    expect(readFileSync(join(mine(), kept!.id, 'slot1', 'a.sav'), 'utf8')).toBe('newer')
    expect(beside()).toEqual([])
    expect(readdirSync(data)).toEqual([])
    await restore(kept!.id)
    expect(now()).toBe('newer')
  })

  it('refuses damaged snapshot bytes even when the file count and size still match', async () => {
    put(join(mine(), first, 'slot1', 'a.sav'), 'bad')
    await expect(restore(first)).rejects.toThrow(/incomplete or damaged/)
    expect(now()).toBe('newer')
    expect(readFileSync(join(live, 'extra.sav'), 'utf8')).toBe('x')
    expect(beside()).toEqual([])
    expect(readdirSync(data)).toEqual([])
    expect(names()).toEqual([first])
  })

  it('fails closed with malformed or wrongly bound metadata; legacy raw copies still restore', async () => {
    const meta = join(mine(), `.${first}.manifest.json`)
    const m = JSON.parse(readFileSync(meta, 'utf8'))
    put(meta, '{')
    await expect(restore(first)).rejects.toThrow(/incomplete or damaged/)
    put(meta, JSON.stringify({ ...m, version: 'other' }))
    await expect(restore(first)).rejects.toThrow(/incomplete or damaged/)
    expect(now()).toBe('newer')
    rmSync(meta)
    expect((await listSaveBackups(backups, ID)).find(v => v.id === first)).toMatchObject({ files: 1, bytes: 3 })
    await restore(first)
    expect(now()).toBe('one')
    expect(readdirSync(live)).toEqual(['slot1'])
  })

  it('refuses to replace live files updated while the restore copy was staged', async () => {
    fake.onCopy = (from) => {
      if (from.includes(first)) { slot('fresh progress'); fake.onCopy = () => {} }
    }
    await expect(restore(first)).rejects.toThrow(/changed while/)
    expect(now()).toBe('fresh progress')
    expect(existsSync(join(live, 'extra.sav'))).toBe(true)
    expect(beside()).toEqual([])
  })

  it('refuses an empty legacy version or a version that points outside the backup folder', async () => {
    const empty = '2020-02-01T00-00-00-000Z'
    mkdirSync(join(mine(), empty))
    await expect(restore(empty)).rejects.toThrow(/incomplete or damaged/)
    const linked = '2020-03-01T00-00-00-000Z'
    symlinkSync(live, join(mine(), linked), 'junction')
    await expect(restore(linked)).rejects.toThrow(/no longer there/)
    expect(now()).toBe('newer')
  })

  it('counts the copies from before a restore apart from the others', async () => {
    for (let i = 0; i < 5; i++) await restore(first)
    expect((await listSaveBackups(backups, ID)).map((b) => b.beforeRestore)).toEqual([true, true, true, false])
  })

  it('works when the save folder is gone, as after setting up Windows again', async () => {
    rmSync(join(root, 'games'), { recursive: true })
    await restore(first)
    expect(now()).toBe('one')
    expect(names()).toHaveLength(1)
  })

  it.each([
    ['the new folder cannot take its place', (): void => { fake.failRename = (to) => to === live && !existsSync(live) && ++tries === 1 }],
    ['the copy fails', (): void => { fake.full = true }]
  ])('leaves the saves as they were when %s', async (_name, breakIt) => {
    tries = 0
    breakIt()
    await expect(restore(first)).rejects.toThrow()
    expect(now()).toBe('newer')
    expect(existsSync(join(live, 'extra.sav'))).toBe(true)
    expect(beside()).toEqual([])
    expect(readdirSync(data)).toEqual([])
  })
  let tries = 0

  it('says so when a file is in use', async () => {
    const file = openSync(join(live, 'extra.sav'), 'r')
    try {
      await expect(restore(first)).rejects.toThrow(/another program is holding/)
    } finally {
      closeSync(file)
    }
    expect(now()).toBe('newer')
    expect(beside()).toEqual([])
  })

  it('refuses when the save folder has links in it', async () => {
    symlinkSync(root, join(live, 'link'), 'junction')
    await expect(restore(first)).rejects.toThrow(/has links to other folders/)
    expect(now()).toBe('newer')
  })

  it('refuses a version that is not there', async () => {
    for (const bad of ['..', '../..', '2020-01-01T00-00-00-000Z']) await expect(restore(bad)).rejects.toThrow(/no longer there/)
  })

  it('keeps the saves safe, and puts them back at the next start, when even undoing fails', async () => {
    fake.failRename = (to) => to === live
    await expect(restore(first)).rejects.toThrow(/Your saves are safe in/)
    expect(existsSync(live)).toBe(false)
    fake.failRename = null
    await recoverRestores(data)
    expect(now()).toBe('newer')
    expect(beside()).toEqual([])
    expect(readdirSync(data)).toEqual([])
  })
})

describe('a restore that was cut off', () => {
  const swap = () => ({ live, old: `${live}.obsidian-old-0123abcd`, fresh: `${live}.obsidian-new-0123abcd` })
  const journal = (value: unknown): void => writeFileSync(join(data, 'restoring.json'), JSON.stringify(value))
  const move = async (from: string, to: string): Promise<void> => (await import('node:fs/promises')).rename(from, to)

  it('is undone when the saves had already been moved away', async () => {
    journal([swap()])
    await move(live, swap().old)
    put(join(swap().fresh, 'half'), 'x')
    await recoverRestores(data)
    expect(now()).toBe('one')
    expect(beside()).toEqual([])
    expect(existsSync(join(data, 'restoring.json'))).toBe(false)
  })

  it('leaves no unfinished copy behind, whether or not there were saves', async () => {
    for (const saves of [true, false]) {
      if (!saves) rmSync(live, { recursive: true })
      journal([swap()])
      put(join(swap().fresh, 'half'), 'x')
      await recoverRestores(data)
      expect(existsSync(live)).toBe(saves)
      expect(beside()).toEqual([])
      expect(readdirSync(data)).toEqual([])
    }
  })

  it('is noted down before the copy begins', async () => {
    await backupSaves(live, backups, ID)
    const [backup] = await listSaveBackups(backups, ID)
    let noted = ''
    fake.onCopy = () => { if (beside().length) noted ||= readFileSync(join(data, 'restoring.json'), 'utf8') }
    await restore(backup!.id)
    expect(JSON.parse(noted)).toMatchObject([{ live }])
    expect(readdirSync(data)).toEqual([])
  })

  it('is finished when only the old saves were still to be deleted', async () => {
    journal([{ ...swap(), done: true }])
    put(join(swap().old, 'x'), 'x')
    await recoverRestores(data)
    expect(now()).toBe('one')
    expect(beside()).toEqual([])
  })

  it('never deletes the old saves when something else made a new folder meanwhile', async () => {
    for (const half of [true, false]) {
      journal([swap()])
      put(join(swap().old, 'x'), 'x')
      if (half) put(join(swap().fresh, 'half'), 'x')
      await recoverRestores(data)
      expect(beside()).toEqual([`${parse(live).name}.obsidian-old-0123abcd`])
    }
  })

  it('waits for a drive that is not connected, and ignores a note that makes no sense', async () => {
    rmSync(live, { recursive: true })
    journal([swap()])
    await recoverRestores(data)
    expect(existsSync(join(data, 'restoring.json'))).toBe(true)
    slot('one')
    const precious = join(root, 'precious')
    put(join(precious, 'x'), 'x')
    journal([{ live, old: precious, fresh: precious }, 5, null, { live: 1 }])
    await recoverRestores(data)
    expect(existsSync(join(precious, 'x'))).toBe(true)
    journal({})
    await recoverRestores(data)
  })
})

describe('which folders may be used', () => {
  let limits: SaveFolderLimits
  beforeEach(() => {
    const home = join(root, 'home')
    limits = { places: usualPlaces({ home }), dataDir: data, backupDir: backups, installPath: join(root, 'games', 'Foo') }
    for (const path of ['AppData\\Local', 'AppData\\LocalLow\\Maker\\Unity Game', 'AppData\\Roaming\\Foo', 'Documents\\My Games\\Bar', 'Saved Games']) {
      mkdirSync(join(home, path), { recursive: true })
    }
    mkdirSync(join(limits.installPath!, 'Saves'), { recursive: true })
  })
  const check = (path: string): Promise<string> => checkSaveFolder(path, limits)

  it('refuses drives and shares', async () => {
    for (const path of ['C:\\', 'c:/', '\\\\localhost\\share', '\\\\localhost\\share\\']) await expect(check(path), path).rejects.toThrow(/whole drive/)
  })

  it('refuses folders that many programs share', async () => {
    const home = limits.places.home
    const inHome = ['', '..', 'Documents', 'documents\\MY GAMES', 'Saved Games', 'AppData', 'AppData\\Local', 'AppData\\LocalLow', 'AppData\\Roaming', 'Desktop']
    for (const path of [...inHome.map((p) => join(home, p)), 'C:\\Windows', 'C:\\Windows\\System32', process.env['ProgramFiles']!, 'C:\\Program Files (x86)']) {
      await expect(check(path), path).rejects.toThrow(/more than one game's saves/)
    }
  })

  it("refuses Obsidian's own folders and the game's, but not one inside the game's", async () => {
    await expect(check(data)).rejects.toThrow(/belongs to Obsidian/)
    await expect(check(join(data, 'saves'))).rejects.toThrow(/belongs to Obsidian/)
    await expect(check(limits.installPath!)).rejects.toThrow(/holds the game itself/)
    await expect(check(join(root, 'games'))).rejects.toThrow(/holds the game itself/)
    expect(await check(join(limits.installPath!, 'SAVES'))).toBe(join(limits.installPath!, 'Saves'))
    limits.installPath = undefined
    await expect(check(join(backups, 'x'))).rejects.toThrow(/inside one another/)
    limits.backupDir = join(live, 'backups')
    await expect(check(live)).rejects.toThrow(/inside one another/)
    limits.backupDir = ''
    expect(await check(live)).toBe(live)
    // A name that only starts the same is another folder.
    expect(await overlaps(backups, `${backups} 2`)).toBe(false)
  })

  it('looks through links', async () => {
    const link = join(root, 'link')
    symlinkSync(limits.places.documents, link, 'junction')
    await expect(check(link)).rejects.toThrow(/more than one game's saves/)
    expect(await check(join(link, 'My Games', 'Bar'))).toBe(join(limits.places.documents, 'My Games', 'Bar'))
    expect(await check(join(link, 'Not there yet'))).toBe(join(limits.places.documents, 'Not there yet'))
  })

  it('suggests folders named like the game, and only ones that may be used', async () => {
    const find = (title: string, installPath?: string): Promise<string | null> => detectSavePath(title, installPath, limits.places, check)
    expect(await find('Foo')).toBe(join(limits.places.roaming, 'Foo'))
    expect(await find('Unity Game™')).toBe(join(dirname(limits.places.local), 'LocalLow', 'Maker', 'Unity Game'))
    expect(await find('B.a.r')).toBe(join(limits.places.documents, 'My Games', 'Bar'))
    expect(await find('My Games')).toBeNull()
    expect(await find('ゲーム')).toBeNull()
    expect(await find('ゲーム', limits.installPath)).toBe(join(limits.installPath!, 'Saves'))
  })

  it('stops measuring a folder that is too big', async () => {
    expect(await measureFolder(live)).toEqual({ files: 1, bytes: 3, tooBig: false })
    const { truncateSync } = await import('node:fs')
    put(join(live, 'big'), '')
    // Marked as sparse first, the file would take up no room. Its size is all that is looked at.
    const { execFileSync } = await import('node:child_process')
    execFileSync('fsutil', ['sparse', 'setflag', join(live, 'big')])
    truncateSync(join(live, 'big'), 5 * 1024 ** 3 + 1)
    expect((await measureFolder(live)).tooBig).toBe(true)
  })
})
