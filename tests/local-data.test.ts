import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepArtwork } from '../src/main/art-backup'
import { AchievementCache } from '../src/main/achievements/cache'
import { summarise } from '../src/main/achievements/model'
import { Covers } from '../src/main/covers'
import { DataStore, replaceFile } from '../src/main/data'
import { PlayHistory } from '../src/main/history'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { Settings } from '../src/shared/types'

const defaults: Settings = {
  theme: 'obsidian', coverSize: 168, installDir: '', minimizeOnLaunch: true, closeToTray: false,
  startWithWindows: false, notifications: true, language: 'system', helperPaths: {}, saveBackupDir: '',
  pauseWhilePlaying: false, keepAwake: true, autoUpdate: false, welcomed: false, globalShortcut: '',
  uiScale: 1, startFullScreen: false, library: DEFAULT_VIEW, savedFilters: [], showOneCopy: false,
  discordPresence: false, discordAppId: '', discordShowPlaytime: false, seenVersion: '1.1.11'
}
const DAY = 86_400_000
let dir: string
const main = (): string => join(dir, 'obsidian.json')
const open = (problem: (message: string) => void = () => {}) => DataStore.open(dir, defaults, problem, 0)
const read = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8'))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-local-data-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

it.each(['missing', 'damaged', 'valid JSON with the wrong shape'])('repairs a %s library from its latest successful save, without a prior restart', async (failure) => {
  const store = await open()
  store.data.settings.theme = 'blackout'
  store.meta('game').notes = 'My local notes'
  store.save()
  store.meta('game').favorite = true
  store.save()
  if (failure === 'missing') rmSync(main())
  else writeFileSync(main(), failure === 'damaged' ? '{"' : '{}')

  const recovered = await open()
  expect(recovered.warning).toMatch(/last good copy/)
  expect(recovered.data.settings.theme).toBe('blackout')
  expect(recovered.data.meta.game).toEqual({ notes: 'My local notes', favorite: true })
  expect(read(main()).meta).toEqual(recovered.data.meta)
  expect(read(`${main()}.bak`).meta).toEqual(recovered.data.meta)
})

it('keeps seven distinct daily milestones in a running launcher, and does not prune after a failed backup', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const store = await open()
  const folder = join(dir, 'backups')
  for (let day = 1; day <= 9; day++) {
    vi.setSystemTime(new Date(2027, 0, day, 12))
    store.meta('game').rating = day
    store.save()
  }
  const filenames = (): string[] => readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && /^obsidian-\d{4}-\d\d-\d\d\.json$/.test(e.name)).map((e) => e.name)
  expect(filenames()).toHaveLength(7)
  expect(filenames()).toContain('obsidian-2027-01-03.json')
  vi.setSystemTime(new Date(2027, 0, 10, 12))
  mkdirSync(join(folder, 'obsidian-2027-01-10.json')) // The backup write cannot replace a directory.
  store.meta('game').favorite = true
  store.save()
  expect(filenames()).toHaveLength(7)
  expect(filenames()).toContain('obsidian-2027-01-03.json')
  expect(read(main()).meta).toMatchObject({ game: { favorite: true } })
})

it('keeps using the primary when its mirror cannot be replaced, and reports the lost redundancy', async () => {
  const messages: string[] = []
  const store = await open((message) => messages.push(message))
  mkdirSync(`${main()}.bak`)
  store.meta('a').notes = 'Keep this even when the backup is unavailable'
  store.save()
  expect(read(main()).meta).toEqual(store.data.meta)
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatch(/couldn't update its local backup/)
  rmSync(`${main()}.bak`, { recursive: true })
  await store.settle()
  expect(read(`${main()}.bak`).meta).toEqual(store.data.meta)
})

it('restores latest history after deletion and finds an older milestone when both newest files are damaged', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const start = new Date(2027, 0, 1, 12).getTime()
  vi.setSystemTime(start)
  const history = await PlayHistory.open(dir)
  history.add('a', start, start + 60_000, 60, start)
  vi.setSystemTime(start + DAY)
  history.add('b', start + DAY, start + DAY + 60_000, 60, start + DAY)
  const file = join(dir, 'history.json')
  rmSync(file)
  expect((await PlayHistory.open(dir)).read().sessions.map((row) => row.gameId)).toEqual(['a', 'b'])
  writeFileSync(file, 'broken')
  writeFileSync(`${file}.bak`, 'broken')
  const recovered = await PlayHistory.open(dir)
  expect(recovered.read().sessions.map((row) => row.gameId)).toEqual(['a', 'b'])
  expect(readdirSync(dir).some((x) => x.startsWith('history.json.damaged-'))).toBe(true)
})

it('can discover and export achievement progress even when its first primary file is gone', async () => {
  const cache = new AchievementCache(dir)
  cache.write(summarise('steam:test', [{ id: 'first', name: 'First', unlocked: true }]))
  rmSync(cache.file('steam:test'))
  const choices = await new AchievementCache(dir).all()
  expect(choices).toMatchObject([{ gameId: 'steam:test', total: 1, unlocked: 1 }])
})

it('preserves local artwork independently of the source and restores a dated library picture that was replaced', async () => {
  const covers = new Covers(dir)
  const first = await covers.write('png', Buffer.from('first picture'))
  const store = await open()
  store.meta('a').cover = first
  store.save()
  const older = store.copies()[0]!.id
  expect(readFileSync(join(dir, 'backups', 'artwork', basename(first)), 'utf8')).toBe('first picture')

  const next = await covers.write('png', Buffer.from('second picture'))
  store.meta('a').cover = next
  store.save()
  await covers.remove(first)
  expect(existsSync(first)).toBe(false)
  expect((await store.readCopy(older)).meta.a?.cover).toBe(first)
  expect(readFileSync(first, 'utf8')).toBe('first picture')

  rmSync(next)
  const reopened = await open()
  expect(reopened.data.meta.a?.cover).toBe(next)
  expect(readFileSync(next, 'utf8')).toBe('second picture')
})

it('does not write the same backup again for an unchanged application save', async () => {
  const store = await open()
  store.meta('a').favorite = true
  store.save()
  const file = `${main()}.bak`
  const past = new Date(2000, 0, 1)
  utimesSync(file, past, past)
  store.save()
  expect(statSync(file).mtimeMs).toBe(past.getTime())
})

it('prunes only old orphaned managed artwork, not a retained copy or unrelated files', async () => {
  const covers = new Covers(dir)
  const kept = await covers.write('png', Buffer.from('kept'))
  const obsolete = await covers.write('png', Buffer.from('obsolete'))
  const archive = join(dir, 'backups', 'artwork')
  const unrelated = join(archive, 'my-photo.png')
  writeFileSync(unrelated, 'mine')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 2 * DAY)
  await keepArtwork(dir, [], [kept])
  expect(existsSync(join(archive, basename(kept)))).toBe(true)
  expect(existsSync(join(archive, basename(obsolete)))).toBe(false)
  expect(readFileSync(unrelated, 'utf8')).toBe('mine')
})

it.each(['backups', 'artwork'])('never writes or prunes through a redirected %s directory', async (which) => {
  const outside = mkdtempSync(join(tmpdir(), 'obsidian-unrelated-'))
  const all = join(dir, 'backups')
  try {
    const outsideArt = which === 'backups' ? join(outside, 'artwork') : outside
    mkdirSync(outsideArt, { recursive: true })
    const image = '12345678-abcd-abcd-abcd-1234567890ab.png'
    writeFileSync(join(outsideArt, image), 'keep my file')
    if (which === 'backups') symlinkSync(outside, all, 'junction')
    else {
      mkdirSync(all)
      symlinkSync(outside, join(all, 'artwork'), 'junction')
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 2 * DAY)
    await keepArtwork(dir, [], [])
    const covers = new Covers(dir)
    await expect(covers.write('png', Buffer.from('new image'))).rejects.toThrow(/couldn't copy/)
    expect(readdirSync(outsideArt)).toEqual([image])
    expect(readFileSync(join(outsideArt, image), 'utf8')).toBe('keep my file')
    if (which === 'backups') {
      writeFileSync(main(), '{"meta":{"existing":{"favorite":true}}}')
      const store = await open()
      store.meta('a').favorite = true
      store.save()
      expect(readdirSync(outside)).toEqual(['artwork'])
      expect(store.copies()).toEqual([])
    }
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

it('does not delete someone’s unrelated image sitting in the covers folder', async () => {
  const covers = new Covers(dir)
  mkdirSync(covers.dir)
  const unknown = join(covers.dir, 'my photo.png')
  writeFileSync(unknown, 'mine')
  await covers.remove(unknown)
  expect(readFileSync(unknown, 'utf8')).toBe('mine')
})

it('repairs an empty artwork mirror before removing the original, but keeps both when nonempty copies disagree', async () => {
  const covers = new Covers(dir)
  const first = await covers.write('png', Buffer.from('intact'))
  const mirror = join(dir, 'backups', 'artwork', basename(first))
  writeFileSync(mirror, 'broken') // Same size, wrong bytes: this must not count as redundancy.
  await covers.remove(first)
  expect(readFileSync(first, 'utf8')).toBe('intact')
  expect(readFileSync(mirror, 'utf8')).toBe('broken')
  writeFileSync(mirror, '')
  await covers.remove(first)
  expect(existsSync(first)).toBe(false)
  expect(readFileSync(mirror, 'utf8')).toBe('intact')
})

it('does not reuse a predetermined temporary path for an atomic save', () => {
  const outside = mkdtempSync(join(tmpdir(), 'obsidian-save-temp-'))
  try {
    const untouched = join(outside, 'mine.json')
    writeFileSync(untouched, 'mine')
    symlinkSync(outside, `${main()}.tmp`, 'junction')
    replaceFile(main(), '{"meta":{"a":{"favorite":true}}}')
    expect(read(main()).meta).toMatchObject({ a: { favorite: true } })
    expect(readFileSync(untouched, 'utf8')).toBe('mine')
    expect(readdirSync(outside)).toEqual(['mine.json'])
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

it('does not begin an empty library when the only dated checkpoint cannot be read', async () => {
  const folder = join(dir, 'backups')
  mkdirSync(folder)
  const checkpoint = join(folder, 'obsidian-2027-01-01.json')
  mkdirSync(checkpoint) // A path that cannot be opened as an ordinary file.
  await expect(open()).rejects.toThrow(/snapshot is not a regular file/)
  expect(existsSync(main())).toBe(false)
  expect(existsSync(`${main()}.bak`)).toBe(false)
  rmSync(checkpoint, { recursive: true })
  writeFileSync(checkpoint, JSON.stringify({ meta: { a: { favorite: true } } }))
  expect((await open()).data.meta).toEqual({ a: { favorite: true } })
})

it('stays read-only when the only dated play history cannot be read', async () => {
  const folder = join(dir, 'backups')
  mkdirSync(folder)
  const checkpoint = join(folder, 'history-2027-01-01.json')
  mkdirSync(checkpoint)
  const messages: string[] = []
  const now = Date.now()
  const history = await PlayHistory.open(dir, (message) => messages.push(message), now, 0)
  history.add('one', now - 60_000, now, 60, now)
  await history.settle()
  expect(existsSync(join(dir, 'history.json'))).toBe(false)
  expect(existsSync(join(dir, 'history.json.bak'))).toBe(false)
  expect(messages[0]).toMatch(/couldn't read a local play history backup/)
  rmSync(checkpoint, { recursive: true })
  writeFileSync(checkpoint, JSON.stringify({ version: 1, since: now, sessions: [{ gameId: 'one', start: now - 60_000, end: now, minutes: 1 }], days: [] }))
  expect((await PlayHistory.open(dir)).read().sessions.map((s) => s.gameId)).toEqual(['one'])
})

it('keeps a valid legacy window-only file and its local mirror', async () => {
  const window = { x: 40, y: 50, width: 1000, height: 700, maximized: true }
  writeFileSync(main(), JSON.stringify({ window }))
  const store = await open()
  expect(store.data.window).toEqual(window)
  expect(store.warning).toBeUndefined()
  expect(read(`${main()}.bak`)).toEqual({ window })
})

it('keeps a legacy file that only has valid pending backup moves', async () => {
  const move = { dir: join(dir, 'game-saves'), from: 'manual:old', to: 'steam:new' }
  writeFileSync(main(), JSON.stringify({ backupMoves: [move] }))
  const store = await open()
  expect(store.data.backupMoves).toEqual([move])
  expect(store.warning).toBeUndefined()
  expect(read(`${main()}.bak`)).toEqual({ backupMoves: [move] })
})

it('recovers a healthy mirror instead of treating malformed backup moves alone as a valid library', async () => {
  writeFileSync(main(), JSON.stringify({ backupMoves: [null, { dir: 'relative', from: 'a', to: 'b' }] }))
  writeFileSync(`${main()}.bak`, JSON.stringify({ meta: { game: { favorite: true } } }))
  const reopened = await open()
  expect(reopened.data.meta).toEqual({ game: { favorite: true } })
  expect(reopened.warning).toMatch(/last good copy/)
  expect(read(`${main()}.bak`).meta).toEqual({ game: { favorite: true } })
})
