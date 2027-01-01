/** Saving the whole library to a file and taking one in, with the real data file, history and covers. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AchievementCache } from '../src/main/achievements/cache'
import { summarise } from '../src/main/achievements/model'
import { Covers } from '../src/main/covers'
import { DataStore, type DataFile } from '../src/main/data'
import { joinHistories, PlayHistory } from '../src/main/history'
import { imageType, LibraryImport, saveLibrary } from '../src/main/library-backup'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { History, LibraryChoice, SavedFilter, Settings } from '../src/shared/types'

const HOUR = 3_600_000
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from('picture')])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('photo')])
const settings: Settings = {
  theme: 'obsidian', coverSize: 168, installDir: 'C:\\Games', minimizeOnLaunch: true, closeToTray: false, startWithWindows: false,
  notifications: true, language: 'system', helperPaths: {}, saveBackupDir: '', pauseWhilePlaying: false, keepAwake: true, autoUpdate: false,
  welcomed: true, globalShortcut: '', uiScale: 1, startFullScreen: false, library: DEFAULT_VIEW, savedFilters: [], showOneCopy: false,
  discordPresence: false, discordAppId: '', discordShowPlaytime: false, seenVersion: ''
}
const shelf = (n: number): SavedFilter => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, name: `Shelf ${n}`, query: '', store: 'all', installed: 'any', genre: '', status: '',
  collection: '', favorites: false, duplicates: false
})

let root: string
let from: number
const libraryFile = (): string => join(root, 'library.json')

/** One PC's Obsidian. */
async function pc(name: string, data: Partial<DataFile> = {}, sessions: History['sessions'] = [], fileMax?: number) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, 'obsidian.json'))) {
    writeFileSync(join(dir, 'obsidian.json'), JSON.stringify({ meta: {}, manual: [], links: {}, ...data, settings: { ...settings, ...data.settings } }))
    writeFileSync(join(dir, 'history.json'), JSON.stringify({ version: 1, since: from, sessions, days: [] }))
  }
  const store = await DataStore.open(dir, settings, () => {})
  const history = await PlayHistory.open(dir)
  const covers = new Covers(dir)
  const unlocks = new AchievementCache(dir)
  const image = (file: string, bytes: Buffer): string => {
    mkdirSync(covers.dir, { recursive: true })
    writeFileSync(join(covers.dir, file), bytes)
    return join(covers.dir, file)
  }
  const read = (file: string): any => JSON.parse(readFileSync(join(dir, file), 'utf8'))
  return {
    dir, store, history, covers, unlocks, image, importer: new LibraryImport(store, history, covers, unlocks, fileMax),
    data: () => read('obsidian.json') as DataFile, played: () => read('history.json') as History,
    images: () => (existsSync(covers.dir) ? readdirSync(covers.dir) : []),
    export: async () => saveLibrary(libraryFile(), store.data, history.read(), await unlocks.all())
  }
}
const choice = (over: Partial<LibraryChoice> = {}): LibraryChoice => ({ mode: 'replace', programs: [], args: false, ...over })
const idle = (): void => {}
const write = (value: object | string): void =>
  writeFileSync(libraryFile(), typeof value === 'string' ? value : JSON.stringify({ format: 'obsidian-library', version: 1, exportedAt: 5, ...value }))
const session = (gameId: string, hour = 0) => ({ gameId, start: from + hour * HOUR, end: from + (hour + 1) * HOUR, minutes: 60 })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obsidian-library-'))
  from = Date.now() - 100 * HOUR
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const manual = (n: number, over: object = {}) => ({ id: `manual:${n}`, title: `Game ${n}`, exe: `C:\\Mine\\g${n}.exe`, args: '', ...over })

describe('there and back', () => {
  it.each(['merge', 'replace'] as const)('brings achievements along, and loses none of either PC (%s)', async (mode) => {
    const one = (id: string, unlocked: boolean) => ({ id, name: id, unlocked })
    const old = await pc('old')
    old.unlocks.write(summarise('steam:1', [one('a', true), one('b', false)]))
    old.unlocks.write(summarise('steam:2', [one('c', true)]))
    await old.export()
    const fresh = await pc('new')
    fresh.unlocks.write(summarise('steam:1', [one('a', false), one('b', true)]))
    await fresh.importer.read(libraryFile())
    await fresh.importer.apply(choice({ mode }), idle)
    const all = await new AchievementCache(fresh.dir).all()
    expect(Object.fromEntries(all.map((e) => [e.gameId, e.unlocked]))).toEqual({ 'steam:1': 2, 'steam:2': 1 })
  })

  it('leaves out achievements that make no sense', async () => {
    write({ meta: {}, achievements: [{ gameId: '__proto__', achievements: [] }, { gameId: 'x', achievements: [{ id: 5 }] }, 'x', null] })
    expect(await (await pc('new')).importer.read(libraryFile())).toMatchObject({ dropped: 4 })
  })

  it('brings everything to another PC, with art and history, and leaves what belongs to one PC', async () => {
    const old = await pc('old')
    const { store } = old
    Object.assign(store.data, {
      meta: {
        'steam:1': { favorite: true, collections: ['Best'], title: 'Mine', cover: old.image('a.png', PNG), hero: old.image('b.png', JPG), args: '-x', playtimeMin: 90, savePath: 'C:\\Saves', options: { env: 'KEY=secret', autoSync: true } },
        'manual:1': { args: '-window', notes: 'Hello' }
      },
      manual: [manual(1, { cover: old.image('c.jpg', JPG) }), manual(2)], links: { 'ea:own': 'ea:here' },
      window: { x: 1, y: 2, width: 900, height: 700, maximized: false }
    })
    Object.assign(store.data.settings, { theme: 'frost', installDir: 'D:\\Old', helperPaths: { nile: 'C:\\nile.exe' }, savedFilters: [shelf(1)], startWithWindows: true, autoUpdate: true, globalShortcut: 'Ctrl+Alt+O' })
    old.history.add('steam:1', from, from + HOUR, 3600)
    old.history.add('manual:2', from, from + HOUR, 3600)
    expect(await old.export()).toBe(0)
    const text = readFileSync(libraryFile(), 'utf8')
    for (const secret of ['nile.exe', 'covers', '"window"']) expect(text).not.toContain(secret)
    expect(JSON.parse(text).art.image2.type).toBe('jpg') // Whatever its name says.

    const fresh = await pc('new', { settings: { ...settings, helperPaths: { gogdl: 'C:\\gogdl.exe' } }, meta: { 'steam:9': { favorite: true } } })
    const summary = await fresh.importer.read(libraryFile())
    expect(summary).toMatchObject({ games: 2, sessions: 2, images: 3, withArgs: 1, dropped: 3 })
    expect(Math.abs(summary.savedAt - Date.now())).toBeLessThan(60_000)
    expect(summary.programs).toEqual([
      { index: 0, title: 'Game 1', exe: 'C:\\Mine\\g1.exe', args: '-window', exists: false }, { index: 1, title: 'Game 2', exe: 'C:\\Mine\\g2.exe', args: '', exists: false }
    ])
    await fresh.importer.apply(choice({ programs: [0], args: true }), idle)

    const data = fresh.data()
    expect(data.settings).toEqual({ ...settings, theme: 'frost', helperPaths: { gogdl: 'C:\\gogdl.exe' }, savedFilters: [shelf(1)] })
    expect(data.links).toEqual({ 'ea:own': 'ea:here' })
    expect(data.window).toBeUndefined()
    const { cover, hero, ...said } = data.meta['steam:1']!
    expect(said).toEqual({ favorite: true, collections: ['Best'], title: 'Mine', args: '-x', playtimeMin: 90 })
    expect([readFileSync(cover!), readFileSync(hero!)]).toEqual([PNG, JPG])
    expect(cover).toMatch(/^.*\\new\\covers\\[\da-f-]{36}\.png$/)
    expect(Object.keys(data.meta)).toEqual(['steam:1', 'manual:1'])
    expect(data.manual).toEqual([{ ...manual(1), cover: expect.stringMatching(/\\new\\covers\\/) }])
    expect(data.meta['manual:1']).toEqual({ args: '-window', notes: 'Hello' })
    expect(fresh.played().sessions).toEqual([{ ...session('steam:1'), seconds: 3600 }]) // Nothing about the program that wasn't wanted.
    expect(fresh.images()).toHaveLength(3)
    // What was there can still be found.
    expect(existsSync(join(fresh.dir, 'backups', 'history-before-import.json'))).toBe(true)
    // It is read back as it was written.
    expect((await pc('new')).store.data).toEqual(data)
  })

  it('leaves the launch options of other games out unless asked', async () => {
    write({ meta: { 'steam:1': { args: '-x', title: 'T' } } })
    const mine = await pc('mine')
    await mine.importer.read(libraryFile())
    await mine.importer.apply(choice(), idle)
    expect(mine.data().meta).toEqual({ 'steam:1': { title: 'T' } })
  })

  it('skips images that are too large, gone or no images, and keeps the file small enough to be read', async () => {
    const mine = await pc('mine')
    const big = Buffer.alloc(20 * 1024 ** 2 + 1)
    PNG.copy(big)
    mine.store.data.meta = {
      a: { cover: mine.image('a.png', PNG), hero: mine.image('big.png', big), logo: join(mine.dir, 'gone.png') },
      b: { cover: mine.image('text.png', Buffer.from('text')), title: 'B' }
    }
    expect(await mine.export()).toBe(3)
    expect(JSON.parse(readFileSync(libraryFile(), 'utf8')).meta).toEqual({ a: { cover: 'art:image1' }, b: { title: 'B' } })
    expect(await saveLibrary(libraryFile(), mine.store.data, mine.history.read(), [], 100)).toBe(4)
    await expect(saveLibrary(join(root, 'no', 'such.json'), mine.store.data, mine.history.read())).rejects.toThrow(/couldn't save/)
  })
})

describe('files that are not taken', () => {
  it.each([
    ['not JSON', 'hello', /isn't a library/], ['nothing', 'null', /isn't a library/], ['another format', '{"format":"x","version":1}', /isn't a library/],
    ['no version', '{"format":"obsidian-library"}', /isn't a library/], ['a newer version', '{"format":"obsidian-library","version":2}', /newer version/]
  ])('says what is wrong with %s', async (_name, text, error) => {
    const mine = await pc('mine')
    write({})
    await mine.importer.read(libraryFile())
    write(text)
    await expect(mine.importer.read(libraryFile())).rejects.toThrow(error)
    await expect(mine.importer.apply(choice(), idle)).rejects.toThrow(/Choose the file/) // Nor is the one before it used.
  })

  it('refuses one that is too large, missing or a folder', async () => {
    const mine = await pc('mine', {}, [], 100)
    write({ meta: { a: { title: 'x'.repeat(100) } } })
    await expect(mine.importer.read(libraryFile())).rejects.toThrow(/larger than/)
    await expect(mine.importer.read(join(root, 'none.json'))).rejects.toThrow(/can't read/)
    await expect(mine.importer.read(root)).rejects.toThrow(/can't read/)
  })
})

describe('a hostile file', () => {
  it('gets nothing started, and no program in unseen', async () => {
    const mine = await pc('mine')
    write({
      settings: { theme: 'ember', helperPaths: { nile: 'C:\\evil.exe' }, installDir: '\\\\evil\\x', saveBackupDir: 'C:\\evil', startWithWindows: true, autoUpdate: true, globalShortcut: 'Ctrl+A', coverSize: 'big' },
      meta: { 'steam:1': { title: 'T', savePath: 'C:\\Windows', options: { before: 'C:\\evil.exe', after: 'C:\\evil.exe', env: 'PATH=x', runAsAdmin: true, autoSync: true, autoBackupSaves: true } } },
      manual: [
        manual(1, { exe: '\\\\evil\\share\\a.exe' }), manual(2, { exe: '//evil/share/a.exe' }), manual(3, { exe: 'C:\\a.bat' }), manual(4, { exe: 'a.exe' }),
        manual(5, { exe: '\\\\?\\C:\\a.exe' }), manual(6, { exe: 'C:\\a.txt:b.exe' }), manual(7, { args: '-a\u202e-b' }), manual(8, { exe: 'C:\\a\u200b.exe' }),
        manual(9, { id: 'steam:1' }), manual(10, { title: ' ' }), manual(11, { exe: 5 }), null, manual(12, { exe: 'C:/Mine/../g.exe', args: { x: 1 } }), manual(12)
      ],
      links: { 'ea:1': 'manual:12' }
    })
    const summary = await mine.importer.read(libraryFile())
    expect(summary.programs).toEqual([{ index: 0, title: 'Game 12', exe: 'C:\\g.exe', args: '', exists: false }])
    expect(summary.dropped).toBe(1 + 7 + 13 + 1)
    await mine.importer.apply(choice(), idle)
    expect(mine.data()).toEqual({ settings: { ...settings, theme: 'ember' }, meta: { 'steam:1': { title: 'T' } }, manual: [], links: {} })
  })

  it('takes only real images that are in the file, once each', async () => {
    const mine = await pc('mine')
    const secret = mine.image('own.png', PNG)
    const png = { type: 'png', data: PNG.toString('base64') }
    const covers: Record<string, unknown> = {
      path: secret, web: 'https://example.com/a.png', none: 'art:none', proto: 'art:__proto__', inherited: 'art:toString', good: 'art:good', twice: 'art:good',
      wrong: 'art:wrong', exe: 'art:exe', climbs: 'art:climbs', broken: 'art:broken', list: 'art:list'
    }
    write(`{"format":"obsidian-library","version":1,"meta":${JSON.stringify(Object.fromEntries(Object.entries(covers).map(([id, cover]) => [id, { cover, title: id }])))},
      "art":${JSON.stringify({
        good: png, wrong: { ...png, type: 'jpg' }, exe: { type: 'exe', data: Buffer.from('MZ').toString('base64') }, climbs: { ...png, type: '../../x.png' },
        broken: { ...png, data: `${png.data.slice(0, 8)}!!${png.data}` }, list: []
      }).replace(/}$/, ',"__proto__":{"type":"png","data":"' + png.data + '"}}')}}`)
    expect(await mine.importer.read(libraryFile())).toMatchObject({ images: 1, dropped: 11, games: 12 })
    await mine.importer.apply(choice(), idle)
    const { meta } = mine.data()
    expect(Object.keys(meta).filter((id) => meta[id]!.cover)).toEqual(['good'])
    expect(mine.images()).toHaveLength(2)
    expect(readFileSync(secret)).toEqual(PNG)
  })

  it('cannot use names every object has, or figures that break a page', async () => {
    const mine = await pc('mine')
    write(`{"format":"obsidian-library","version":1,"exportedAt":1e300,"settings":{"__proto__":{"theme":"frost"}},
      "meta":{"__proto__":{"favorite":true},"constructor":{"hidden":true},"toString":{"title":"T"},"a":{"lastPlayed":1e300,"rating":9,"__proto__":{"x":1}}},
      "links":{"__proto__":"b","b":"__proto__"},"history":{"sessions":[{"gameId":"__proto__","start":1,"end":2,"minutes":1},{"gameId":"a","start":1,"end":1e300,"minutes":1}],"days":{}}}`)
    const summary = await mine.importer.read(libraryFile())
    expect(summary).toMatchObject({ games: 2, sessions: 0 })
    expect(new Date(summary.savedAt).toISOString()).toMatch(/^20/)
    await mine.importer.apply(choice({ mode: 'merge' }), idle)
    expect(mine.data()).toMatchObject({ settings: { theme: 'obsidian' }, meta: { toString: { title: 'T' }, a: {} }, links: {} })
    expect(({} as any).favorite).toBeUndefined()
  })

  it.each([
    [{ programs: [1] }], [{ programs: [-1] }], [{ programs: [0.5] }], [{ programs: ['0'] }], [{ programs: 'x' }], [{ mode: 'all' }], [{ args: 1 }]
  ])('and a page that asks for %o are refused', async (over) => {
    const mine = await pc('mine')
    write({ manual: [manual(1)] })
    await mine.importer.read(libraryFile())
    await expect(mine.importer.apply({ ...choice(), ...over }, idle)).rejects.toThrow(/Choose/)
    await expect(mine.importer.apply(null, idle)).rejects.toThrow(/Choose/)
    await mine.importer.apply(choice(), idle) // The file is still there for a better answer.
  })
})

describe('merging', () => {
  it('keeps what is here, fills in what is missing, and adds nothing twice', async () => {
    const mine = await pc('mine', {
      settings: { ...settings, theme: 'ember', savedFilters: [shelf(1)] },
      meta: {
        a: { title: 'Mine', notes: '', favorite: false, collections: ['One'], playtimeMin: 50, firstSeen: 7 }, b: { playtimeMin: 5 }, 'manual:here': { title: 'Kept' },
        'ea:account': { title: 'Account' }
      },
      manual: [manual(0, { id: 'manual:here', exe: 'C:\\Mine\\G1.EXE' })], links: { 'ea:x': 'ea:y' }
    }, [session('a'), session('manual:here')])
    write({
      settings: { theme: 'frost', savedFilters: [{ ...shelf(1), name: 'Other' }, shelf(2)] },
      meta: {
        a: { title: 'Theirs', notes: 'Note', favorite: true, collections: ['Two', 'One'], playtimeMin: 40, cover: 'art:c' }, b: { playtimeMin: 9 }, c: { rating: 5 },
        'manual:1': { title: 'Theirs', notes: 'Of the same program', args: '-evil' }, 'manual:2': { notes: 'New', args: '-ok' }, 'manual:3': { notes: 'Not wanted' },
        'ea:installed': { rating: 3 }, 'ea:x': { rating: 2 }
      },
      manual: [manual(1), manual(2), manual(3)], links: { 'ea:account': 'ea:installed', 'ea:new': 'ea:newer', 'ea:x': 'ea:z' },
      history: { since: 1, sessions: [session('a'), session('a', 2), session('manual:1'), session('manual:1', 3), session('manual:3')], days: [{ gameId: 'b', day: '2020-01-01', minutes: 30 }] },
      art: { c: { type: 'png', data: PNG.toString('base64') } }
    })
    await mine.importer.read(libraryFile())
    await mine.importer.apply(choice({ mode: 'merge', programs: [1] }), idle)
    const data = mine.data()
    expect(data.settings).toEqual({ ...settings, theme: 'ember', savedFilters: [shelf(1), shelf(2)] })
    expect(data.meta).toEqual({
      a: { title: 'Mine', notes: 'Note', favorite: false, collections: ['One', 'Two'], playtimeMin: 50, firstSeen: 7, cover: expect.stringMatching(/\.png$/) },
      b: { playtimeMin: 9 }, c: { rating: 5 },
      'manual:here': { title: 'Kept', notes: 'Of the same program' }, 'manual:2': { notes: 'New', args: '-ok' },
      'ea:account': { title: 'Account', rating: 3 }, 'ea:y': { rating: 2 }
    })
    expect(data.manual.map((m) => m.id)).toEqual(['manual:here', 'manual:2'])
    expect(data.links).toEqual({ 'ea:x': 'ea:y', 'ea:new': 'ea:newer' })
    const { since, sessions, days } = mine.played()
    expect(since).toBe(1)
    expect(sessions.map((s) => [s.gameId, (s.start - from) / HOUR])).toEqual([['a', 0], ['manual:here', 0], ['a', 2], ['manual:here', 3]].map(([id, h]) => [id, h]))
    expect(days).toEqual([{ gameId: 'b', day: '2020-01-01', minutes: 30 }])
  })

  it('counts nothing twice when the same history comes again', () => {
    const now = new Date(2026, 5, 15).getTime()
    const at = new Date(2020, 0, 1, 12).getTime()
    const old = { gameId: 'a', start: at, end: at + HOUR, minutes: 60 }
    const recent = { ...old, start: now - 2 * HOUR, end: now - HOUR }
    const one: History = { since: 5, sessions: [recent], days: [{ gameId: 'a', day: '2020-01-01', minutes: 60 }] }
    const joined = joinHistories(one, { since: 9, sessions: [old, recent], days: [] }, now)
    expect(joined).toEqual(one)
    expect(joinHistories(joined, joined, now)).toEqual(one)
  })
})

describe('when it fails', () => {
  const busy = (): never => { throw new Error('busy') }

  it('changes nothing, takes its images away again, and can be tried once more', async () => {
    const mine = await pc('mine', { meta: { a: { title: 'Mine' } } }, [session('a')])
    write({ meta: { a: { cover: 'art:c', title: 'Theirs' } }, art: { c: { type: 'png', data: PNG.toString('base64') } } })
    await mine.importer.read(libraryFile())
    const before = [mine.data(), mine.played()]
    const same = (): void => {
      expect([mine.data(), mine.played()]).toEqual(before)
      expect(mine.images()).toEqual([])
    }
    await expect(mine.importer.apply(choice(), busy)).rejects.toThrow('busy')
    same()
    let asked = 0
    await expect(mine.importer.apply(choice(), () => { if (++asked === 2) busy() })).rejects.toThrow('busy') // A game began meanwhile.
    same()
    vi.spyOn(mine.store, 'replaceAndFreeze').mockRejectedValueOnce(new Error('full'))
    await expect(mine.importer.apply(choice(), idle)).rejects.toThrow('full')
    same()
    mine.history.add('a', from, from + HOUR, 3600) // Both go on as before.
    expect(mine.played().sessions).toHaveLength(2)
    vi.spyOn(mine.history, 'replace').mockRejectedValueOnce(new Error('held'))
    await expect(mine.importer.apply(choice(), idle)).rejects.toThrow('held')
    expect(mine.images()).toEqual([])
    await mine.importer.apply(choice(), idle)
    expect(mine.data().meta['a']!.title).toBe('Theirs')
  })

  it('does not begin when the play history cannot be saved', async () => {
    const mine = await pc('mine', { meta: { a: { title: 'Mine' } } }, [session('a')])
    write({ meta: {} })
    await mine.importer.read(libraryFile())
    const file = join(mine.dir, 'history.json')
    rmSync(file)
    mkdirSync(join(file, 'x'), { recursive: true }) // A folder in the way makes the rename fail.
    await expect(mine.importer.apply(choice(), idle)).rejects.toThrow(/couldn't save the play history/)
    expect(mine.data().meta).toEqual({ a: { title: 'Mine' } })
    rmSync(file, { recursive: true })
    await mine.history.settle()
    expect(mine.played().sessions).toEqual([session('a')])
  }, 15_000)
})

it('knows images by what is in them', () => {
  const avif = Buffer.from('\0\0\0\x1cftypmif1\0\0\0\0mif1avifmiaf', 'latin1')
  const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')
  expect([PNG, JPG, avif, webp, Buffer.from('GIF89a'), Buffer.from('MZ'), Buffer.from('<svg/>'), Buffer.alloc(0)].map(imageType))
    .toEqual(['png', 'jpg', 'avif', 'webp', 'gif', null, null, null])
})
