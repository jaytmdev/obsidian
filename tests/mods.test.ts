import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Set to make moving a file into place fail, given where it goes. */
const fake = vi.hoisted(() => ({ failRename: null as ((to: string) => string | false) | null }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const code = fake.failRename?.(to)
      if (code) throw Object.assign(new Error(`${code}: broken`), { code, path: to })
      return real.rename(from, to)
    }
  }
})

import { parseManifest } from '../src/main/mods/manifest'
import { checkGameFolder } from '../src/main/mods/paths'
import { nameFromFile, place, suggest, wrapper } from '../src/main/mods/place'
import { GameMods, type NewMod } from '../src/main/mods/store'
import { route } from '../src/main/mods/thunderstore'
import { makeZip, type Made } from './make-zip'

let root: string
let game: string
let data: string
let mods: GameMods
let zips = 0

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const inGame = (path: string): string | null => (existsSync(join(game, path)) ? readFileSync(join(game, path), 'utf8') : null)
/** Every file in a folder, with forward slashes. */
const tree = (folder: string, inside = ''): string[] =>
  !existsSync(join(folder, inside)) ? [] : readdirSync(join(folder, inside), { withFileTypes: true }).flatMap((e) => {
    const path = inside ? `${inside}/${e.name}` : e.name
    return e.isDirectory() ? tree(folder, path) : [path]
  }).sort()
const folders = (folder: string, inside = ''): string[] =>
  readdirSync(join(folder, inside), { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => {
    const path = inside ? `${inside}/${e.name}` : e.name
    return [path, ...folders(folder, path)]
  }).sort()
const zip = (files: Record<string, string> | Made[]): string => {
  const file = join(root, `mod-${zips++}.zip`)
  writeFileSync(file, makeZip(Array.isArray(files) ? files : Object.entries(files).map(([name, text]) => ({ name, data: text }))))
  return file
}
const as = (name: string, folder = '', strip = ''): NewMod => ({ name, source: 'file', folder, place: (files) => place(files, folder, strip) })
const add = async (name: string, files: Record<string, string>, folder = ''): Promise<string> => {
  await mods.install(zip(files), as(name, folder))
  return (await mods.list()).mods.at(-1)!.id
}
const list = async (): Promise<Record<string, unknown>[]> => (await mods.list()).mods as unknown as Record<string, unknown>[]
const manifest = (): any => JSON.parse(readFileSync(join(data, 'mods.json'), 'utf8'))
/** What Obsidian holds besides the list: copies of archives and of the game's files. */
const held = (): { archives: number; backups: number } =>
  ({ archives: tree(join(data, 'archives')).length, backups: tree(join(data, 'backups')).length })

beforeEach(() => {
  fake.failRename = null
  zips = 0
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'obsidian-mods-')))
  game = join(root, 'Spiel für Söhne')
  data = join(root, 'data', 'mods', 'game')
  put(join(game, 'game.exe'), 'the game')
  put(join(game, 'Data', 'textures.pak'), 'original textures')
  put(join(game, 'Data', 'sound.pak'), 'original sound')
  mods = new GameMods(data, game)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

describe('installing a mod', () => {
  it('remembers a dependency-only Thunderstore pack without taking ownership of its mods', async () => {
    await mods.install(zip({ 'Base.dll': 'code' }), { ...as('Base'), source: 'thunderstore', ref: 'Owner-Base' })
    const before = tree(game)
    const metadata = JSON.stringify({ dependencies: ['Owner-Base-1.0.0'] })
    await mods.install(zip({ 'manifest.json': metadata, 'README.md': 'Base' }), {
      name: 'Pack', source: 'thunderstore', ref: 'Owner-Pack', version: '1.0.0',
      place: (files) => route(files, { rules: [], exclusions: [] }, 'Owner-Pack', ['Owner-Base'])
    })
    expect(tree(game)).toEqual(before)
    const reopened = new GameMods(data, game)
    const { mods: installed } = await reopened.list()
    expect(installed).toMatchObject([
      { ref: 'Owner-Base', files: 1, replaced: 0 },
      { ref: 'Owner-Pack', version: '1.0.0', files: 0, bytes: 0, enabled: true, unfinished: false }
    ])
    await reopened.remove(installed[1]!.id)
    expect(await list()).toMatchObject([{ ref: 'Owner-Base', enabled: true, files: 1 }])
    expect(inGame('Base.dll')).toBe('code')
    expect(held()).toEqual({ archives: 1, backups: 0 })
  })

  it('copies its files in, and takes exactly those out again', async () => {
    const before = tree(game)
    const report = await mods.install(zip({ 'BepInEx/plugins/Cool/Cool.dll': 'code', 'BepInEx/config/cool.cfg': 'a=1', 'readme.txt': 'hi' }), as('Cool'))
    expect(report).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(inGame('BepInEx/plugins/Cool/Cool.dll')).toBe('code')
    expect(inGame('readme.txt')).toBe('hi')
    const [mod] = await list()
    expect(mod).toMatchObject({ name: 'Cool', source: 'file', enabled: true, files: 3, bytes: 9, unfinished: false, replaced: 0, changed: 0 })
    expect(manifest().mods[0].files.map((f: any) => [f.path, f.size, f.sha256.length])).toEqual([
      ['BepInEx/plugins/Cool/Cool.dll', 4, 64], ['BepInEx/config/cool.cfg', 3, 64], ['readme.txt', 2, 64]
    ])
    expect(held()).toEqual({ archives: 1, backups: 0 })

    expect(await mods.remove(mod!['id'] as string)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(tree(game)).toEqual(before)
    expect(folders(game)).toEqual(['Data']) // The folders it made are gone too.
    expect(await list()).toEqual([])
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it("keeps the game's own file when a mod replaces it, and brings it back", async () => {
    const report = await mods.install(zip({ 'Data/textures.pak': 'better textures', 'Data/new.pak': 'new' }), as('HD'))
    expect(report.backedUp).toBe(1)
    expect(inGame('Data/textures.pak')).toBe('better textures')
    expect(held()).toEqual({ archives: 1, backups: 1 })
    const original = Object.values(manifest().originals)[0] as any
    expect(original).toMatchObject({ path: 'Data/textures.pak', size: 17 })
    expect(readFileSync(join(data, 'backups', original.file), 'utf8')).toBe('original textures')

    const id = (await list())[0]!['id'] as string
    expect(await mods.setEnabled(id, false)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(inGame('Data/new.pak')).toBeNull()
    expect(held()).toEqual({ archives: 1, backups: 0 })
    expect(await list()).toMatchObject([{ enabled: false, files: 2 }])

    expect((await mods.setEnabled(id, true)).backedUp).toBe(1)
    expect(inGame('Data/textures.pak')).toBe('better textures')
    await mods.remove(id)
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(inGame('Data/sound.pak')).toBe('original sound')
  })

  it('puts the files in the folder that was chosen, without the folder that only wraps them', async () => {
    await mods.install(zip({ 'CoolMod-1.2/Cool.dll': 'code', 'CoolMod-1.2/docs/readme.md': 'hi' }), as('Cool', 'Mods/Cool', 'CoolMod-1.2'))
    expect(tree(game)).toContain('Mods/Cool/Cool.dll')
    expect(tree(game)).toContain('Mods/Cool/docs/readme.md')
    expect((await mods.list()).folder).toBe('Mods/Cool')
    await mods.install(zip({ 'other.dll': 'x' }), as('Other', ''))
    expect((await mods.list()).folder).toBeNull()
  })

  it('treats names that differ only in capitals as one file, as Windows does', async () => {
    await add('Lower', { 'Data/Textures.PAK': 'mine' })
    // On Windows the two names are one file. Elsewhere they aren't, so only the list can be asked.
    expect(Object.keys(manifest().originals)).toEqual(process.platform === 'win32' ? ['data/textures.pak'] : [])
    const second = await add('Upper', { 'DATA/textures.pak': 'theirs' })
    expect(await list()).toMatchObject([{ name: 'Lower', replaced: 1 }, { name: 'Upper', replaced: 0 }])
    await mods.remove(second)
    expect(await list()).toMatchObject([{ name: 'Lower', replaced: 0 }])
  })

  it('refuses names that are no good, and a mod without one', async () => {
    const file = zip({ 'a.txt': 'a' })
    await expect(mods.install(file, as(''))).rejects.toThrow(/Give the mod a name/)
    await expect(mods.install(file, as('x'.repeat(121)))).rejects.toThrow(/Give the mod a name/)
    await expect(mods.install(file, as('Fine', '../outside'))).rejects.toThrow(/folder inside the game/)
    await expect(mods.install(file, as('Fine', 'C:/Windows'))).rejects.toThrow(/folder inside the game/)
    await expect(mods.install(file, as('Fine', 'Mods', 'nothing-like-this'))).rejects.toThrow(/no files to install/)
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(await list()).toEqual([])
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('changes nothing when the archive is damaged', async () => {
    const bad = zip([{ name: 'Data/textures.pak', data: 'better' }, { name: 'Data/extra.pak', data: 'extra', crc: 1 }])
    await expect(mods.install(bad, as('Broken'))).rejects.toThrow(/extra\.pak is damaged.*Nothing was installed/)
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(await list()).toEqual([])
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('changes nothing when the archive holds a path that leads out of the game', async () => {
    for (const name of ['../outside.txt', '/abs.txt', 'C:\\evil.txt', 'a.txt:stream', 'NUL.txt']) {
      await expect(mods.install(zip([{ name: 'ok.txt', data: 'ok' }, { name, data: 'bad' }]), as('Bad'))).rejects.toThrow(/Nothing was installed/)
    }
    expect(tree(root).filter((f) => !f.endsWith('.zip'))).toEqual(['Spiel für Söhne/Data/sound.pak', 'Spiel für Söhne/Data/textures.pak', 'Spiel für Söhne/game.exe'])
  })

  it("writes nothing through a link that leads out of the game's folder", async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, join(game, 'Mods'), 'junction')
    await expect(mods.install(zip({ 'Mods/evil.dll': 'x' }), as('Sneaky'))).rejects.toThrow(/outside the game's folder.*Nothing was installed/)
    expect(readdirSync(outside)).toEqual([])
    // A link that stays inside the game is just another way to one of its folders.
    symlinkSync(join(game, 'Data'), join(game, 'Content'), 'junction')
    await mods.install(zip({ 'Content/extra.pak': 'x' }), as('Fine'))
    expect(inGame('Data/extra.pak')).toBe('x')
  })

  it('never takes the place of a folder or of a link', async () => {
    mkdirSync(join(game, 'plugin.dll'))
    await expect(mods.install(zip({ 'plugin.dll': 'x' }), as('Clash'))).rejects.toThrow(/folder or a link/)
    const secret = join(root, 'secret.txt')
    writeFileSync(secret, 'secret')
    symlinkSync(secret, join(game, 'linked.txt'))
    await expect(mods.install(zip({ 'linked.txt': 'x' }), as('Clash'))).rejects.toThrow(/folder or a link/)
    expect(readFileSync(secret, 'utf8')).toBe('secret')
    expect(await list()).toEqual([])
  })

  it('refuses when the game is not there', async () => {
    const id = await add('Cool', { 'a.txt': 'a' })
    rmSync(game, { recursive: true })
    await expect(mods.install(zip({ 'b.txt': 'b' }), as('Other'))).rejects.toThrow(/can't find the game's folder/)
    await expect(mods.setEnabled(id, false)).rejects.toThrow(/can't find the game's folder/)
    expect(existsSync(game)).toBe(false)
    expect(await list()).toMatchObject([{ name: 'Cool', enabled: true }])
  })

  it('puts everything back when a file cannot be written half way', async () => {
    const first = await add('First', { 'Data/textures.pak': 'first textures', 'Mods/first.dll': '1' })
    fake.failRename = (to) => to.endsWith('sound.pak') && 'EIO'
    await expect(mods.install(zip({ 'Data/extra.pak': 'x', 'Data/textures.pak': 'second textures', 'Data/sound.pak': 'loud', 'Mods/second.dll': '2' }), as('Second')))
      .rejects.toThrow(/Nothing was installed/)
    fake.failRename = null
    expect(inGame('Data/textures.pak')).toBe('first textures')
    expect(inGame('Data/sound.pak')).toBe('original sound')
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'Mods/first.dll', 'game.exe'])
    expect(await list()).toMatchObject([{ id: first, name: 'First', unfinished: false, replaced: 0 }])
    expect(held()).toEqual({ archives: 1, backups: 1 })
  })

  it('says so when Windows holds a file, and leaves the game as it was', async () => {
    fake.failRename = (to) => to.endsWith('textures.pak') && 'EBUSY'
    await expect(mods.install(zip({ 'Data/textures.pak': 'new' }), as('Busy'))).rejects.toThrow(/Windows won't let Obsidian change .*textures\.pak.*Close the game/)
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
  })
})

describe('two mods with the same file', () => {
  let a: string
  let b: string
  beforeEach(async () => {
    a = await add('A', { 'Data/textures.pak': 'A textures', 'Mods/shared.cfg': 'from A', 'Mods/a.dll': 'a' })
    b = await add('B', { 'Data/textures.pak': 'B textures', 'Mods/shared.cfg': 'from B', 'Mods/b.dll': 'b' })
  })

  it('uses the one installed later, and says which files of the other are replaced', async () => {
    expect(inGame('Data/textures.pak')).toBe('B textures')
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    expect(await list()).toMatchObject([{ name: 'A', replaced: 2 }, { name: 'B', replaced: 0 }])
    expect(held()).toEqual({ archives: 2, backups: 1 }) // One copy of the game's own file, however many mods replace it.
  })

  it("brings the earlier mod's files back when the later one is turned off or removed", async () => {
    await mods.setEnabled(b, false)
    expect(inGame('Data/textures.pak')).toBe('A textures')
    expect(inGame('Mods/shared.cfg')).toBe('from A')
    expect(inGame('Mods/b.dll')).toBeNull()
    await mods.setEnabled(b, true)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    await mods.remove(b)
    expect(inGame('Data/textures.pak')).toBe('A textures')
    expect(inGame('Mods/shared.cfg')).toBe('from A')
    expect(await list()).toMatchObject([{ name: 'A', replaced: 0 }])
  })

  it('keeps the order: the earlier mod does not win by being turned off and on', async () => {
    await mods.setEnabled(a, false)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    expect(inGame('Mods/a.dll')).toBeNull()
    await mods.setEnabled(a, true)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    expect(inGame('Data/textures.pak')).toBe('B textures')
    expect(inGame('Mods/a.dll')).toBe('a')
    expect((await list()).map((m) => m['name'])).toEqual(['A', 'B'])
  })

  it("brings the game's own file back only when the last mod that replaced it has gone", async () => {
    await mods.remove(a)
    expect(inGame('Data/textures.pak')).toBe('B textures')
    expect(held().backups).toBe(1)
    await mods.remove(b)
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('goes through three mods in any order', async () => {
    const c = await add('C', { 'Mods/shared.cfg': 'from C' })
    expect(inGame('Mods/shared.cfg')).toBe('from C')
    await mods.setEnabled(b, false)
    expect(inGame('Mods/shared.cfg')).toBe('from C')
    await mods.setEnabled(c, false)
    expect(inGame('Mods/shared.cfg')).toBe('from A')
    await mods.setEnabled(b, true)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    await mods.remove(a)
    await mods.remove(b)
    expect(inGame('Mods/shared.cfg')).toBeNull()
    await mods.setEnabled(c, true)
    expect(inGame('Mods/shared.cfg')).toBe('from C')
    await mods.remove(c)
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
  })

  it('leaves alone a file that is the same in both', async () => {
    const same = await add('Same as B', { 'Mods/shared.cfg': 'from B' })
    await mods.remove(same)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    expect((await mods.remove(b)).changed).toEqual([])
    expect(inGame('Mods/shared.cfg')).toBe('from A')
  })
})

describe('files that changed after a mod was installed', () => {
  it('are left as they are, and named', async () => {
    const id = await add('Cool', { 'Mods/cool.cfg': 'speed=1', 'Mods/cool.dll': 'code' })
    put(join(game, 'Mods', 'cool.cfg'), 'speed=99 (my own settings)')
    expect(await list()).toMatchObject([{ changed: 1 }])
    const report = await mods.setEnabled(id, false)
    expect(report).toEqual({ backedUp: 0, changed: ['Mods/cool.cfg'], kept: null })
    expect(inGame('Mods/cool.cfg')).toBe('speed=99 (my own settings)')
    expect(inGame('Mods/cool.dll')).toBeNull()
    expect(existsSync(join(game, 'Mods'))).toBe(true) // It isn't empty, so it stays.
  })

  it("are not replaced by the game's older file, which is kept where it can be found", async () => {
    const id = await add('HD', { 'Data/textures.pak': 'HD textures' })
    put(join(game, 'Data', 'textures.pak'), 'textures from the update')
    const report = await mods.remove(id)
    expect(report.changed).toEqual(['Data/textures.pak'])
    expect(inGame('Data/textures.pak')).toBe('textures from the update')
    expect(readFileSync(join(report.kept!, 'Data', 'textures.pak'), 'utf8')).toBe('original textures')
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('need nothing done when the game has put its own file back', async () => {
    const id = await add('HD', { 'Data/textures.pak': 'HD textures', 'Data/hd.pak': 'x' })
    put(join(game, 'Data', 'textures.pak'), 'original textures') // As a repair of the game does.
    rmSync(join(game, 'Data', 'hd.pak'))
    expect(await mods.remove(id)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('are copied before another mod takes their place', async () => {
    await add('A', { 'Mods/shared.cfg': 'from A' })
    put(join(game, 'Mods', 'shared.cfg'), 'my own edit')
    const report = await mods.install(zip({ 'Mods/shared.cfg': 'from B' }), as('B'))
    expect(report.changed).toEqual(['Mods/shared.cfg'])
    expect(readFileSync(join(report.kept!, 'Mods', 'shared.cfg'), 'utf8')).toBe('my own edit')
    expect(inGame('Mods/shared.cfg')).toBe('from B')
  })

  it('stay when the file under them is wanted back, with the mod counted as changed', async () => {
    const a = await add('A', { 'Mods/shared.cfg': 'from A' })
    const b = await add('B', { 'Mods/shared.cfg': 'from B' })
    put(join(game, 'Mods', 'shared.cfg'), 'my own edit, longer')
    expect((await mods.remove(b)).changed).toEqual(['Mods/shared.cfg'])
    expect(inGame('Mods/shared.cfg')).toBe('my own edit, longer')
    expect(await list()).toMatchObject([{ name: 'A', changed: 1 }])
    expect((await mods.remove(a)).changed).toEqual(['Mods/shared.cfg'])
    expect(inGame('Mods/shared.cfg')).toBe('my own edit, longer')
  })

  it('are noticed even when they have the same length', async () => {
    const id = await add('Cool', { 'cool.cfg': 'speed=1' })
    put(join(game, 'cool.cfg'), 'speed=9')
    expect((await mods.remove(id)).changed).toEqual(['cool.cfg'])
    expect(inGame('cool.cfg')).toBe('speed=9')
  })
})

describe('settings that a mod brings', () => {
  const withSettings = (name: string, text: string): NewMod => ({
    name, source: 'file', place: (files) => files.map((entry) => ({ entry, path: entry, soft: entry.endsWith('.cfg') }))
  })
  const settings = (): string | null => inGame('config/cool.cfg')

  it('give way to the ones that are there, and stay when the user has changed them', async () => {
    put(join(game, 'config', 'cool.cfg'), 'already here')
    expect(await mods.install(zip({ 'config/cool.cfg': 'default 1', 'cool.dll': '1' }), withSettings('One', 'default 1'))).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(settings()).toBe('already here')
    expect(await list()).toMatchObject([{ changed: 0 }])
    const id = (await list())[0]!['id'] as string
    expect(await mods.remove(id)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(settings()).toBe('already here')
    expect(inGame('cool.dll')).toBeNull()
  })

  it('are written when there are none, replaced by a newer mod while untouched, and taken away with the mod', async () => {
    await mods.install(zip({ 'config/cool.cfg': 'default 1' }), withSettings('One', ''))
    expect(settings()).toBe('default 1')
    await mods.install(zip({ 'config/cool.cfg': 'default 2' }), withSettings('Two', ''))
    expect(settings()).toBe('default 2')
    const [one, two] = (await list()).map((m) => m['id'] as string)
    await mods.remove(one!)
    expect(settings()).toBe('default 2')
    await mods.remove(two!)
    expect(settings()).toBeNull()
  })

  it('are never replaced once they were changed, and nothing is said about that', async () => {
    await mods.install(zip({ 'config/cool.cfg': 'default 1' }), withSettings('One', ''))
    put(join(game, 'config', 'cool.cfg'), 'my own')
    expect(await mods.install(zip({ 'config/cool.cfg': 'default 2' }), withSettings('Two', ''))).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(settings()).toBe('my own')
    for (const m of await list()) expect(await mods.remove(m['id'] as string)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(settings()).toBe('my own')
  })
})

describe('a mod that is one file', () => {
  const jar = (text: string | Buffer): string => {
    const file = join(root, `download-${zips++}.jar`)
    writeFileSync(file, text)
    return file
  }
  const whole = (name: string, fileName: string): NewMod => ({ name, source: 'modrinth', ref: name, whole: fileName, place: () => [{ entry: fileName, path: fileName }] })

  it('goes in as it is, without being unpacked, and comes back from Obsidian\'s copy after being turned off', async () => {
    const bytes = makeZip([{ name: 'fabric.mod.json', data: '{}' }, { name: '../../not-unpacked.txt', data: 'x' }])
    const there = (): Buffer | null => (existsSync(join(game, 'sodium-0.5.8.jar')) ? readFileSync(join(game, 'sodium-0.5.8.jar')) : null)
    expect(await mods.install(jar(bytes), whole('Sodium', 'sodium-0.5.8.jar'))).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(there()).toEqual(bytes)
    expect(await list()).toMatchObject([{ name: 'Sodium', source: 'modrinth', ref: 'Sodium', files: 1, bytes: bytes.length }])
    expect(readdirSync(join(data, 'archives'))).toEqual([expect.stringMatching(/\.file$/)])
    const id = (await list())[0]!['id'] as string
    await mods.setEnabled(id, false)
    expect(there()).toBeNull()
    await mods.setEnabled(id, true)
    expect(there()).toEqual(bytes)
    put(join(data, 'archives', 'left-over.file'), 'x')
    await mods.remove(id)
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('keeps a file of the same name that was there, and is only used while it is what was installed', async () => {
    put(join(game, 'lithium.jar'), 'put here by hand')
    expect((await mods.install(jar('from Modrinth'), whole('Lithium', 'lithium.jar'))).backedUp).toBe(1)
    const id = (await list())[0]!['id'] as string
    await mods.setEnabled(id, false)
    expect(inGame('lithium.jar')).toBe('put here by hand')
    writeFileSync(join(data, 'archives', `${id}.file`), 'something else')
    await expect(mods.setEnabled(id, true)).rejects.toThrow(/copy of that mod has changed/)
    expect(inGame('lithium.jar')).toBe('put here by hand')
    rmSync(join(data, 'archives', `${id}.file`))
    await expect(mods.setEnabled(id, true)).rejects.toThrow(/copy of that mod is missing/)
  })

  it('is refused under a name that leads elsewhere', async () => {
    await expect(mods.install(jar('x'), whole('Bad', '../bad.jar'))).rejects.toThrow(/Nothing was installed/)
    await expect(mods.install(jar('x'), { ...whole('Bad', 'ok.jar'), place: () => [{ entry: 'other.jar', path: 'ok.jar' }] })).rejects.toThrow(/places of that mod wrong/)
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })
})

describe('a step that was cut off', () => {
  it('leaves the mod in the list as unfinished, and doing it again finishes it', async () => {
    const id = await add('HD', { 'Data/textures.pak': 'HD textures', 'Data/sound.pak': 'HD sound', 'Mods/hd.dll': 'x' })
    fake.failRename = (to) => to.endsWith('sound.pak') && 'EBUSY'
    await expect(mods.setEnabled(id, false)).rejects.toThrow(/isn't fully off yet/)
    fake.failRename = null
    expect(await list()).toMatchObject([{ enabled: false, unfinished: true }])
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(inGame('Data/sound.pak')).toBe('HD sound')
    // Nothing is reported as changed by someone else, though half of it was already back.
    expect(await mods.setEnabled(id, false)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(await list()).toMatchObject([{ enabled: false, unfinished: false }])
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(inGame('Data/sound.pak')).toBe('original sound')
    expect(held()).toEqual({ archives: 1, backups: 0 })
  })

  it('can be removed when neither the step nor undoing it worked', async () => {
    fake.failRename = (to) => to.endsWith('sound.pak') && 'EBUSY'
    // Undoing only deletes and copies back, so make the copy back fail too.
    const file = zip({ 'Data/textures.pak': 'HD textures', 'Data/sound.pak': 'HD sound' })
    fake.failRename = (to) => (to.endsWith('sound.pak') || (to.endsWith('textures.pak') && inGame('Data/textures.pak') === 'HD textures')) && 'EBUSY'
    await expect(mods.install(file, as('HD'))).rejects.toThrow(/Nothing was installed/)
    fake.failRename = null
    const [mod] = await list()
    expect(mod).toMatchObject({ name: 'HD', unfinished: true, enabled: false })
    expect(inGame('Data/textures.pak')).toBe('HD textures')
    writeFileSync(join(game, 'Data', 'sound.pak.obsidian-mod-0123abcd'), 'half a file')
    expect(await mods.remove(mod!['id'] as string)).toEqual({ backedUp: 0, changed: [], kept: null })
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe'])
    expect(inGame('Data/textures.pak')).toBe('original textures')
    expect(held()).toEqual({ archives: 0, backups: 0 })
  })

  it('clears away copies that no list refers to', async () => {
    await add('Cool', { 'a.txt': 'a' })
    put(join(data, 'archives', '00000000-0000-4000-8000-000000000000.zip'), 'left over')
    put(join(data, 'backups', '00000000-0000-4000-8000-000000000001'), 'left over')
    await add('Other', { 'b.txt': 'b' })
    expect(held()).toEqual({ archives: 2, backups: 0 })
  })

  it("says so when Obsidian's own copy of a mod is gone or has changed", async () => {
    const a = await add('A', { 'Mods/shared.cfg': 'from A' })
    const b = await add('B', { 'Mods/shared.cfg': 'from B' })
    writeFileSync(join(data, 'archives', `${a}.zip`), makeZip([{ name: 'Mods/shared.cfg', data: 'not from A' }]))
    await expect(mods.remove(b)).rejects.toThrow(/copy of that mod has changed/)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
    rmSync(join(data, 'archives', `${a}.zip`))
    await expect(mods.setEnabled(b, false)).rejects.toThrow(/copy of that mod is missing/)
    expect(inGame('Mods/shared.cfg')).toBe('from B')
  })
})

describe('the list of mods', () => {
  it('stops everything when it cannot be read, and keeps the one from before', async () => {
    await add('A', { 'a.txt': 'a' })
    await add('B', { 'b.txt': 'b' })
    const good = readFileSync(join(data, 'mods.json'), 'utf8')
    writeFileSync(join(data, 'mods.json'), '{ damaged')
    await expect(mods.list()).rejects.toThrow(/can't read its list of this game's mods/)
    await expect(mods.install(zip({ 'c.txt': 'c' }), as('C'))).rejects.toThrow(/can't read its list/)
    expect(inGame('c.txt')).toBeNull()
    expect(JSON.parse(readFileSync(join(data, 'mods.json.bak'), 'utf8')).mods).toHaveLength(2)
    writeFileSync(join(data, 'mods.json'), good)
    expect(await list()).toHaveLength(2)
  })

  it('is refused when it names a place outside the game', () => {
    const file = { path: 'a.txt', entry: 'a.txt', size: 1, sha256: 'a'.repeat(64) }
    const mod = { id: '00000000-0000-4000-8000-000000000000', name: 'A', source: 'file', enabled: true, installedAt: 1, files: [file] }
    const list = (change: (m: any) => void): string => {
      const m = { version: 1, mods: [structuredClone(mod)], originals: {} as any }
      change(m)
      return JSON.stringify(m)
    }
    expect(parseManifest(list(() => {})).mods[0]!.files).toEqual([file])
    for (const path of ['../a.txt', '/etc/passwd', 'C:\\Windows\\a.dll', 'a\\b.txt', 'a.txt:s', 'nul', 'a//b']) {
      expect(() => parseManifest(list((m) => { m.mods[0].files[0].path = path })), path).toThrow()
      expect(() => parseManifest(list((m) => { m.originals['x'] = { path, file: mod.id, size: 1, sha256: file.sha256 } })), path).toThrow()
    }
    expect(() => parseManifest(list((m) => { m.mods[0].id = '../../x' }))).toThrow()
    expect(() => parseManifest(list((m) => { m.mods.push(m.mods[0]) }))).toThrow()
    expect(() => parseManifest(list((m) => { m.mods[0].files[0].sha256 = 'short' }))).toThrow()
    expect(() => parseManifest(list((m) => { m.mods[0].source = 'elsewhere' }))).toThrow()
    expect(() => parseManifest(list((m) => { m.originals['a.txt'] = { path: 'a.txt', file: '../../x', size: 1, sha256: file.sha256 } }))).toThrow()
    expect(() => parseManifest(list((m) => { m.version = 2 }))).toThrow()
    expect(() => parseManifest('[]')).toThrow()
    // What is only a hint is dropped when it makes no sense.
    expect(parseManifest(list((m) => { m.folder = '../x'; m.made = ['Mods', '../x', 5] }))).toMatchObject({ made: ['Mods'] })
    expect(parseManifest(list((m) => { m.folder = '../x' })).folder).toBeUndefined()
  })

  it('does one thing at a time', async () => {
    const files = { 'Mods/shared.cfg': 'x' }
    await Promise.all([mods.install(zip(files), as('One')), mods.install(zip({ 'Mods/shared.cfg': 'y' }), as('Two')), mods.install(zip(files), as('Three'))])
    expect((await list()).map((m) => [m['name'], m['replaced']])).toEqual([['One', 1], ['Two', 1], ['Three', 0]])
    expect(inGame('Mods/shared.cfg')).toBe('x')
  })
})

describe('looking into an archive', () => {
  it("offers the game's folder for an archive laid out like the game", async () => {
    const preview = await mods.preview(zip({ 'Data/textures.pak': 'x', 'Data/new.pak': 'y', 'readme.txt': 'z' }))
    expect(preview).toMatchObject({ name: 'mod-0', files: 3, bytes: 3 })
    expect(preview.targets).toEqual([{ folder: '', strip: '', why: 'layout', sample: 'Data/textures.pak', replaces: 1 }])
    expect(tree(game)).toEqual(['Data/sound.pak', 'Data/textures.pak', 'game.exe']) // Looking changes nothing.
  })

  it('looks inside a folder that only wraps the rest', async () => {
    mkdirSync(join(game, 'BepInEx', 'plugins'), { recursive: true })
    const { targets } = await mods.preview(zip({ 'CoolMod-1.2/BepInEx/plugins/Cool.dll': 'x', 'CoolMod-1.2/readme.md': 'y' }))
    expect(targets.map((t) => [t.folder, t.strip, t.why, t.sample])).toEqual([
      ['', 'CoolMod-1.2', 'layout', 'BepInEx/plugins/Cool.dll'], ['', '', 'root', 'CoolMod-1.2/BepInEx/plugins/Cool.dll']
    ])
    // Loose files go to a folder that mods are read from, when the game has one.
    expect((await mods.preview(zip({ 'Cool.dll': 'x' }))).targets.map((t) => [t.folder, t.why, t.sample])).toEqual([
      ['BepInEx/plugins', 'known', 'BepInEx/plugins/Cool.dll'], ['Data', 'known', 'Data/Cool.dll'], ['', 'root', 'Cool.dll']
    ])
  })

  it('does not count files of other mods as files of the game', async () => {
    await add('A', { 'Mods/shared.cfg': 'a' })
    const { targets } = await mods.preview(zip({ 'Mods/shared.cfg': 'b', 'game.exe': 'patched' }))
    expect(targets[0]).toMatchObject({ folder: '', why: 'layout', replaces: 1 })
  })

  it('reads the name and version a Thunderstore package gives itself', async () => {
    const said = JSON.stringify({ name: 'Cool_Mod', version_number: '1.2.3', dependencies: [] })
    expect(await mods.preview(zip({ 'manifest.json': `\ufeff${said}`, 'Cool.dll': 'x' }))).toMatchObject({ name: 'Cool Mod', version: '1.2.3' })
    expect(await mods.preview(zip({ 'Wrap/manifest.json': said, 'Wrap/Cool.dll': 'x' }))).toMatchObject({ name: 'Cool Mod', version: '1.2.3' })
    for (const other of ['{ not json', '[]', JSON.stringify({ name: 5, version_number: '1.0.0' }), JSON.stringify({ name: 'X', version_number: 'new' })]) {
      const preview = await mods.preview(zip({ 'manifest.json': other, 'Cool.dll': 'x' }))
      expect(preview.name).toMatch(/^mod-\d+$/)
      expect(preview.version).toBeUndefined()
    }
  })

  it('works out the place for a folder the user chose', async () => {
    const file = zip({ 'Cool/Cool.dll': 'x' })
    expect(await mods.targetFor(file, 'Plugins/Mine')).toEqual({ folder: 'Plugins/Mine', strip: '', why: 'chosen', sample: 'Plugins/Mine/Cool/Cool.dll', replaces: 0 })
    await expect(mods.targetFor(file, '../elsewhere')).rejects.toThrow(/folder inside the game/)
  })

  it('refuses an archive with nothing in it', async () => {
    await expect(mods.preview(zip([{ name: 'empty/' }]))).rejects.toThrow(/no files in it/)
    await expect(mods.preview(zip({}))).rejects.toThrow(/no files in it/)
  })
})

describe('where an archive goes', () => {
  const has = (...there: string[]) => (folder: string): boolean => there.includes(folder.toLowerCase())

  it('finds the folder that only wraps the rest', () => {
    expect(wrapper(['Cool/a.dll', 'Cool/docs/b.md'])).toBe('Cool')
    expect(wrapper(['Cool/a.dll', 'readme.md'])).toBe('')
    expect(wrapper(['Cool/a.dll', 'Other/b.dll'])).toBe('')
    expect(wrapper(['a.dll'])).toBe('')
    expect(wrapper([])).toBe('')
  })

  it('offers folders the game has, and always the game itself', () => {
    expect(suggest(['Cool.dll'], has())).toEqual([{ folder: '', strip: '', why: 'root' }])
    expect(suggest(['Cool.dll'], has('bepinex', 'bepinex/plugins', 'mods'))).toEqual([
      { folder: 'BepInEx/plugins', strip: '', why: 'known' }, { folder: 'Mods', strip: '', why: 'known' }, { folder: '', strip: '', why: 'root' }
    ])
    expect(suggest(['Cool/Cool.dll'], has())).toEqual([{ folder: '', strip: '', why: 'root' }, { folder: '', strip: 'Cool', why: 'root' }])
  })

  it("takes a top folder named like the game's for that very folder", () => {
    expect(suggest(['plugins/Cool.dll'], has('bepinex', 'bepinex/plugins'))[0]).toEqual({ folder: 'BepInEx/plugins', strip: 'plugins', why: 'known' })
    expect(suggest(['MODS/Cool/a.dll'], has('mods'))[0]).toEqual({ folder: '', strip: '', why: 'layout' })
  })

  it('gives each file its place, and refuses places that are no good', () => {
    expect(place(['Wrap/a.dll', 'Wrap/sub/b.cfg', 'other.txt'], 'Mods/Cool', 'Wrap')).toEqual([
      { entry: 'Wrap/a.dll', path: 'Mods/Cool/a.dll' }, { entry: 'Wrap/sub/b.cfg', path: 'Mods/Cool/sub/b.cfg' }
    ])
    expect(place(['a.dll'], '', '')).toEqual([{ entry: 'a.dll', path: 'a.dll' }])
    expect(() => place(['a.dll'], '..', '')).toThrow(/folder inside the game/)
    expect(() => place(['a.dll'], 'Mods/', '')).toThrow(/folder inside the game/)
    expect(() => place(['a.dll'], 'Mods\\Cool', '')).toThrow(/folder inside the game/)
    expect(() => place(['a.dll'], 'Mods', 'Wrap')).toThrow(/no files to install/)
    expect(() => place(['a.dll'], 'x'.repeat(200), '').length).not.toThrow()
    expect(() => place([`${'y'.repeat(200)}/a.dll`], `${'x/'.repeat(450)}x`, '')).toThrow(/too long/)
  })

  it('names a mod after its file', () => {
    expect(nameFromFile('Cool_Mod-1.2.ZIP')).toBe('Cool Mod-1.2')
    expect(nameFromFile('.zip')).toBe('Mod')
    expect(nameFromFile('x'.repeat(300))).toHaveLength(120)
  })
})

describe('the folder of a game', () => {
  it('is refused when it holds more than the game', async () => {
    const home = join(root, 'home')
    const windows = join(root, 'Windows')
    const own = join(root, 'data')
    for (const folder of [join(home, 'Desktop'), join(home, 'Games', 'Good'), join(windows, 'System32'), own]) mkdirSync(folder, { recursive: true })
    const check = (folder: string): Promise<void> => checkGameFolder(folder, [home, join(home, 'Desktop'), join(home, 'Games')], [windows, own])
    await expect(check(join(home, 'Games', 'Good'))).resolves.toBeUndefined()
    await expect(check(game)).resolves.toBeUndefined()
    for (const folder of [home, join(home, 'Desktop'), join(home, 'Games'), root, windows, join(windows, 'System32'), own, join(own, 'mods'), '/']) {
      await expect(check(folder), folder).rejects.toThrow(/holds more than this game/)
    }
    // Also when a link leads there.
    symlinkSync(join(home, 'Desktop'), join(root, 'link'), 'junction')
    await expect(check(join(root, 'link'))).rejects.toThrow(/holds more than this game/)
  })
})
