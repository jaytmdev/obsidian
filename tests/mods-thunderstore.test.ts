import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  categoriesOf, communityFor, isNewer, ItemSplitter, readEcosystem, readPackage, resolve, route, routeLoader, SCHEMA_URL, search, Thunderstore, withLoader,
  type Community, type Package
} from '../src/main/mods/thunderstore'
import { makeZip } from './make-zip'
import { listed, schema, version } from './thunderstore-fixtures'
import { fakeWeb, json, redirect, type FakeWeb } from './mods-online'

const eco = readEcosystem(schema)
const lethal = eco.communities.find((c) => c.slug === 'lethal-company')!

describe("Thunderstore's list of games", () => {
  it('gives each game its community, loader and rules, leaving out servers and what makes no sense', () => {
    expect(eco.communities.map((c) => [c.slug, c.name, c.loader, c.unsupported])).toEqual([
      ['lethal-company', 'Lethal Company', 'bepinex', undefined], ['valheim', 'Valheim', 'bepinex', undefined],
      ['bonelab', 'BONELAB', 'melonloader', undefined], ['scheduled', 'Scheduled', 'recursive-melonloader', undefined], ['northstar', 'Titanfall 2', 'northstar', 'loader'], ['odd', 'Odd Game', 'bepinex', 'rules'],
      ['escape', 'Escape', 'bepinex', 'rules']
    ])
    expect(lethal).toMatchObject({ listUrl: 'https://thunderstore.io/c/lethal-company/api/v1/package/', exeNames: ['Lethal Company.exe'], exclusions: ['license'] })
    expect(lethal.rules.map((r) => [r.route, r.leaf, r.tracking, r.isDefault])).toEqual([
      ['BepInEx/plugins', 'plugins', 'subdir', true], ['BepInEx/core', 'core', 'subdir', false], ['BepInEx/patchers', 'patchers', 'subdir', false],
      ['BepInEx/monomod', 'monomod', 'subdir', false], ['BepInEx/config', 'config', 'none', false]
    ])
    // A rule inside another is under its route.
    expect(eco.communities[2]!.rules.map((r) => r.route)).toEqual(['Mods', 'UserData', 'UserData/Textures'])
    expect(eco.loaderPacks).toEqual([{ id: 'BepInEx-BepInExPack', rootFolder: 'BepInExPack' }, { id: 'LavaGang-MelonLoader', rootFolder: '' }])
    // The list of packages is always asked of Thunderstore itself, whatever the schema says.
    expect(eco.communities.every((c) => c.listUrl.startsWith('https://thunderstore.io/c/'))).toBe(true)
  })

  it('is refused when it is something else', () => {
    for (const other of [null, [], 'text', {}, { games: [] }]) expect(() => readEcosystem(other)).toThrow(/wasn't what Obsidian expected/)
  })

  it("finds a game by the store's own id, or by a name that is exactly the same", () => {
    const find = (store: string, appId: string, title: string): string | undefined => communityFor(eco, { store, appId, title })?.slug
    expect(find('steam', '1966720', 'Anything')).toBe('lethal-company')
    expect(find('xbox', 'IronGate.Valheim', 'Valheim (PC)')).toBe('valheim')
    expect(find('epic', '1966720', 'Another Game')).toBeUndefined() // Another store's id that happens to be the same.
    expect(find('gog', '1', 'VALHEIM')).toBe('valheim')
    expect(find('manual', 'x', 'Lethal Company™')).toBe('lethal-company')
    expect(find('gog', '1', 'Valheim 2')).toBeUndefined()
    expect(find('gog', '1', '')).toBeUndefined()
  })
})

describe('where the files of a package go', () => {
  const at = (files: string[], community: Pick<Community, 'rules' | 'exclusions'> = lethal): Record<string, string> =>
    Object.fromEntries(route(files, community, 'Owner-Cool').map((p) => [p.entry, p.path]))
  const soft = (files: string[]): string[] => route(files, lethal, 'Owner-Cool').filter((p) => p.soft).map((p) => p.path)

  it('follows the folders a package names, and puts the rest by its ending or in the default place', () => {
    expect(at([
      'manifest.json', 'icon.png', 'README.md', 'CHANGELOG.md', 'LICENSE', 'Cool.dll', 'assets/bundle', 'plugins/Cool/Other.dll', 'BepInEx/plugins/Deep.dll',
      'BepInEx/patchers/Patch.dll', 'config/cool.cfg', 'BepInEx/config/sub/more.cfg', 'Hook.mm.dll', 'core/Lib.dll', 'docs/manifest.json'
    ])).toEqual({
      'Cool.dll': 'BepInEx/plugins/Owner-Cool/Cool.dll',
      'assets/bundle': 'BepInEx/plugins/Owner-Cool/bundle', // Flattened, as it is in no folder that has a rule.
      'plugins/Cool/Other.dll': 'BepInEx/plugins/Owner-Cool/Cool/Other.dll',
      'BepInEx/plugins/Deep.dll': 'BepInEx/plugins/Owner-Cool/Deep.dll',
      'BepInEx/patchers/Patch.dll': 'BepInEx/patchers/Owner-Cool/Patch.dll',
      'config/cool.cfg': 'BepInEx/config/cool.cfg', // Shared by every mod, so in no folder of its own.
      'BepInEx/config/sub/more.cfg': 'BepInEx/config/sub/more.cfg',
      'Hook.mm.dll': 'BepInEx/monomod/Owner-Cool/Hook.mm.dll', // The longer ending wins over ".dll".
      'core/Lib.dll': 'BepInEx/core/Owner-Cool/Lib.dll',
      'docs/manifest.json': 'BepInEx/plugins/Owner-Cool/manifest.json'
    })
  })

  it('marks settings, which are shared by all mods and changed by the user, as files that give way to what is there', () => {
    expect(soft(['Cool.dll', 'config/cool.cfg', 'plugins/x.cfg', 'BepInEx/config/a/b.cfg'])).toEqual(['BepInEx/config/cool.cfg', 'BepInEx/config/a/b.cfg'])
  })

  it('keeps folders where the rule says so, and one of two files that end up with the same name', () => {
    const bonelab = eco.communities[2]!
    expect(at(['Cool.dll', 'Mods/Cool.dll', 'sub/readme.txt', 'UserData/a/b.json', 'UserData/Textures/t.png'], bonelab)).toEqual({
      'Mods/Cool.dll': 'Mods/Cool.dll', 'sub/readme.txt': 'Mods/sub/readme.txt', 'UserData/a/b.json': 'UserData/Owner-Cool/a/b.json',
      'UserData/Textures/t.png': 'UserData/Owner-Cool/Textures/t.png'
    })
    expect(at(['a/same.png', 'b/same.png'])).toEqual({ 'b/same.png': 'BepInEx/plugins/Owner-Cool/same.png' })
  })

  it('gives each mod a folder of its own for the newer MelonLoader, with the manifest that it is known by', () => {
    const scheduled = eco.communities.find((c) => c.slug === 'scheduled')!
    expect(at(['manifest.json', 'icon.png', 'README.md', 'Cool.dll', 'Mods/Other.dll', 'UserLibs/Lib.dll', 'UserData/cool.cfg', 'extra/UserData/x.txt'], scheduled)).toEqual({
      'manifest.json': 'Mods/Owner-Cool/manifest.json', 'Cool.dll': 'Mods/Owner-Cool/Cool.dll', 'Mods/Other.dll': 'Mods/Owner-Cool/Mods/Other.dll',
      'UserLibs/Lib.dll': 'Mods/Owner-Cool/UserLibs/Lib.dll', 'UserData/cool.cfg': 'UserData/Owner-Cool/cool.cfg', 'extra/UserData/x.txt': 'Mods/Owner-Cool/extra/UserData/x.txt'
    })
    expect(() => route(['manifest.json', 'icon.png'], scheduled, 'Owner-Cool')).toThrow(/no files for the game's folder/)
  })

  it('brings MelonLoader along where a mod does not say that it needs it', () => {
    const scheduled = eco.communities.find((c) => c.slug === 'scheduled')!
    const packages = new Map([listed('LavaGang', 'MelonLoader', [version('LavaGang', 'MelonLoader', '0.7.0')]), listed('Owner', 'Cool', [version('Owner', 'Cool', '1.0.0')]),
      listed('Owner', 'Says', [version('Owner', 'Says', '1.0.0', ['LavaGang-MelonLoader-0.7.0'])])].map((raw) => { const p = readPackage(raw)!; return [p.id, p] as const }))
    const of = (id: string, community: Community, has = false): string[] => withLoader(resolve(packages, id), packages, community, has).map((p) => p.id)
    expect(of('Owner-Cool', scheduled)).toEqual(['LavaGang-MelonLoader', 'Owner-Cool'])
    expect(of('Owner-Says', scheduled)).toEqual(['LavaGang-MelonLoader', 'Owner-Says'])
    expect(of('Owner-Cool', scheduled, true)).toEqual(['Owner-Cool'])
    expect(of('Owner-Cool', lethal)).toEqual(['Owner-Cool'])
  })

  it('leaves out what has no place, and refuses a package with nothing left', () => {
    const noDefault = { rules: lethal.rules.filter((r) => !r.isDefault), exclusions: [] }
    expect(at(['notes.txt', 'patchers/P.dll'], noDefault)).toEqual({ 'patchers/P.dll': 'BepInEx/patchers/Owner-Cool/P.dll' })
    const metadata = ['manifest.json', 'icon.png', 'README.md']
    expect(route(metadata, lethal, 'Owner-Pack', ['Owner-Mod'])).toEqual([])
    expect(route(metadata, eco.communities.find((c) => c.slug === 'scheduled')!, 'Owner-Pack', ['Owner-Mod'])).toEqual([])
    expect(() => route(['icon.png'], lethal, 'Owner-Pack', ['Owner-Mod'])).toThrow()
    expect(() => route(['manifest.json', 'icon.png', 'README.md'], lethal, 'Owner-Cool')).toThrow(/no files for the game's folder/)
  })

  it("puts a mod loader's own package into the game's folder as it is", () => {
    expect(routeLoader(['manifest.json', 'icon.png', 'BepInExPack/winhttp.dll', 'BepInExPack/BepInEx/core/BepInEx.dll'], eco.loaderPacks[0]!)).toEqual([
      { entry: 'BepInExPack/winhttp.dll', path: 'winhttp.dll' }, { entry: 'BepInExPack/BepInEx/core/BepInEx.dll', path: 'BepInEx/core/BepInEx.dll' }
    ])
    expect(routeLoader(['manifest.json', 'README.md', 'version.dll', 'MelonLoader/net6/MelonLoader.dll'], eco.loaderPacks[1]!).map((p) => p.path))
      .toEqual(['version.dll', 'MelonLoader/net6/MelonLoader.dll'])
    expect(() => routeLoader(['manifest.json', 'Other/winhttp.dll'], eco.loaderPacks[0]!)).toThrow(/isn't laid out/)
  })
})

const pack = listed('BepInEx', 'BepInExPack', [version('BepInEx', 'BepInExPack', '5.4.2100', [], { downloads: 5000 })])
const lib = listed('Evaisa', 'Lib', [version('Evaisa', 'Lib', '1.1.0', ['BepInEx-BepInExPack-5.4.2100']), version('Evaisa', 'Lib', '1.0.0')])
const cool = listed('Owner', 'Cool_Mod', [version('Owner', 'Cool_Mod', '2.0.0', ['BepInEx-BepInExPack-5.4.2100', 'Evaisa-Lib-1.0.0'], { downloads: 900 })])
const all = (items: object[]): Map<string, Package> => new Map(items.map((i) => readPackage(i)!).map((p) => [p.id, p]))

describe('the packages of a community', () => {
  it('reads the newest version that is still offered', () => {
    expect(readPackage(cool)).toEqual({
      id: 'Owner-Cool_Mod', owner: 'Owner', name: 'Cool_Mod', version: '2.0.0', description: 'About Cool_Mod', needs: ['BepInEx-BepInExPack', 'Evaisa-Lib'],
      icon: 'https://gcdn.thunderstore.io/live/repository/icons/Owner-Cool_Mod-2.0.0.png', url: 'https://thunderstore.io/package/download/Owner/Cool_Mod/2.0.0/',
      bytes: 1234, downloads: 900, rating: 5, deprecated: false, nsfw: false, updated: Date.parse('2024-06-01T00:00:00Z'), categories: ['Mods']
    })
    expect(readPackage(listed('A', 'B', [version('A', 'B', '2.0.0', [], { is_active: false }), version('A', 'B', '1.0.0')]))!.version).toBe('1.0.0')
    expect(readPackage(lib)!.downloads).toBe(200)
  })

  it('leaves out a package it could not install', () => {
    const bad = (extra: object, inVersion: object = {}): Package | null => readPackage(listed('A', 'B', [version('A', 'B', '1.0.0', [], inVersion)], extra))
    expect(bad({})).not.toBeNull()
    expect(bad({ versions: [] })).toBeNull()
    expect(bad({ full_name: '../../evil' })).toBeNull()
    expect(bad({ full_name: 'A-B-C' })).toBeNull()
    expect(bad({}, { version_number: 'latest' })).toBeNull()
    expect(bad({}, { file_size: 0 })).toBeNull()
    expect(bad({}, { file_size: '12' })).toBeNull()
    expect(bad({}, { download_url: 'http://thunderstore.io/x' })).toBeNull()
    expect(bad({}, { is_active: false })).toBeNull()
    expect(bad({}, { dependencies: ['nonsense', 5, 'A-Dep-1.0.0'] })!.needs).toEqual(['A-Dep'])
    expect(bad({}, { icon: 'javascript:alert(1)' })!.icon).toBe('')
    for (const other of [null, 5, 'text', []]) expect(readPackage(other)).toBeNull()
  })

  it('cuts a long list into its items, wherever the pieces happen to end', () => {
    const items = [{ a: 1, text: 'brace } and bracket ] and quote \\" in a string', deep: { list: [[1, 2], { x: '{[' }] } }, { b: 'ünï ✓ \\\\' }, {}, { c: [] }]
    const bytes = Buffer.from(` \n${JSON.stringify(items, null, 1)}\n`)
    for (let size = 1; size <= bytes.length; size += size < 40 ? 1 : 17) {
      const found: unknown[] = []
      const splitter = new ItemSplitter((item) => found.push(JSON.parse(item)))
      for (let at = 0; at < bytes.length; at += size) splitter.push(bytes.subarray(at, at + size))
      expect(found, `pieces of ${size}`).toEqual(items)
      expect(splitter.complete).toBe(true)
    }
    const cut = new ItemSplitter(() => {})
    cut.push(bytes.subarray(0, bytes.length - 10))
    expect(cut.complete).toBe(false)
    expect(() => new ItemSplitter(() => {}).push(Buffer.from('{"detail":"Not found."}'))).toThrow(/wasn't what Obsidian expected/)
    // One item that never ends is not kept for ever.
    const endless = new ItemSplitter(() => {}, 50)
    endless.push(Buffer.from('[{"a":"'))
    expect(() => endless.push(Buffer.from('x'.repeat(100)))).toThrow(/wasn't what Obsidian expected/)
  })

  it('installs what a package needs first, each once, also when two need each other', () => {
    expect(resolve(all([pack, lib, cool]), 'Owner-Cool_Mod').map((p) => `${p.id} ${p.version}`)).toEqual([
      'BepInEx-BepInExPack 5.4.2100', 'Evaisa-Lib 1.1.0', 'Owner-Cool_Mod 2.0.0' // The newest Lib, though 1.0.0 was named.
    ])
    const a = listed('X', 'A', [version('X', 'A', '1.0.0', ['X-B-1.0.0'])])
    const b = listed('X', 'B', [version('X', 'B', '1.0.0', ['X-A-1.0.0', 'X-B-1.0.0', 'X-C-1.0.0'])])
    const c = listed('X', 'C', [version('X', 'C', '1.0.0', ['X-A-1.0.0'])])
    expect(resolve(all([a, b, c]), 'X-A').map((p) => p.id)).toEqual(['X-C', 'X-B', 'X-A'])
    expect(resolve(all([a, b, c]), 'X-C').map((p) => p.id)).toEqual(['X-B', 'X-A', 'X-C'])
  })

  it('says which package is missing, and stops at a list that is too long', () => {
    expect(() => resolve(all([cool, pack]), 'Owner-Cool_Mod')).toThrow(/Owner-Cool_Mod needs Evaisa-Lib, which Thunderstore doesn't have/)
    expect(() => resolve(all([cool]), 'No-One')).toThrow(/no longer has that package/)
    const chain = Array.from({ length: 400 }, (_, i) => listed('X', `P${i}`, [version('X', `P${i}`, '1.0.0', i < 399 ? [`X-P${i + 1}-1.0.0`] : [])]))
    expect(() => resolve(all(chain), 'X-P0')).toThrow(/more other packages than Obsidian installs/)
  })

  it('finds packages by what they say, the most downloaded first', () => {
    const old = listed('Owner', 'Old_Mod', [version('Owner', 'Old_Mod', '1.0.0', [], { downloads: 99999 })], { is_deprecated: true })
    const adult = listed('Owner', 'Adult', [version('Owner', 'Adult', '1.0.0', [], { downloads: 99999 })], { has_nsfw_content: true })
    const packages = all([pack, lib, cool, old, adult])
    expect(search(packages, '', 0, ['BepInEx-BepInExPack']).packages.map((p) => p.id)).toEqual(['Owner-Cool_Mod', 'Evaisa-Lib'])
    expect(search(packages, '', 0).total).toBe(3)
    expect(search(packages, 'cool mod', 0).packages.map((p) => p.id)).toEqual(['Owner-Cool_Mod'])
    expect(search(packages, 'COOL_MOD', 0).total).toBe(1)
    expect(search(packages, 'old', 0).packages.map((p) => p.id)).toEqual(['Owner-Old_Mod']) // Only when asked for.
    expect(search(packages, 'evaisa about', 0).total).toBe(1)
    const mods = new Map([['a', 5, 10, 3, ['Mono', 'Mods']], ['b', 9, 20, 1, ['Mods']], ['c', 1, 30, 9, undefined]].map(([id, downloads, updated, rating, categories]) =>
      [id, { ...packages.get('Owner-Cool_Mod')!, id, downloads, updated, rating, categories } as Package] as [string, Package]))
    const order = (...more: [('downloads' | 'updated' | 'rated')?, string?]): string => search(mods, '', 0, [], ...more).packages.map((p) => p.id).join('')
    expect([order(), order('updated'), order('rated'), order('downloads', 'Mono'), order('updated', 'Mods')]).toEqual(['bac', 'cba', 'cab', 'a', 'ba'])
    expect(categoriesOf(mods)).toEqual(['Mods', 'Mono'])
    expect(search(packages, 'nothing like it', 0)).toEqual({ total: 0, packages: [] })
    const many = all(Array.from({ length: 65 }, (_, i) => listed('X', `P${i}`, [version('X', `P${i}`, '1.0.0', [], { downloads: 1000 - i })])))
    expect(search(many, '', 0).packages).toHaveLength(30)
    expect(search(many, '', 2).packages.map((p) => p.id)).toEqual(['X-P60', 'X-P61', 'X-P62', 'X-P63', 'X-P64'])
    expect(search(many, '', 9).packages).toEqual([])
  })

  it('compares versions by their numbers', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true)
    expect(isNewer('2.0.0', '10.0.0')).toBe(false)
    expect(isNewer('1.0.0', '1.0.0')).toBe(false)
    expect(isNewer('1.0.1', '1.0.0')).toBe(true)
  })
})

describe('asking Thunderstore', () => {
  const LIST = 'https://thunderstore.io/c/lethal-company/api/v1/package/'
  let dir: string
  let web: FakeWeb
  let now: number
  let store: Thunderstore
  const open = (): Thunderstore => new Thunderstore(dir, web.fetch, '1.2.3', () => now)
  const asked = (url: string): number => web.asked.filter((a) => a.url === url).length
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'obsidian-thunderstore-'))
    now = 1_700_000_000_000
    web = fakeWeb({ [SCHEMA_URL]: json(schema), [LIST]: { body: JSON.stringify([pack, lib, cool, 'junk', { versions: 5 }]), pieces: 50 } })
    store = open()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it('asks for the list of games once a day, says which program is asking, and keeps the answer between starts', async () => {
    expect((await store.games()).communities).toHaveLength(7)
    await Promise.all([store.games(), store.games()])
    expect(asked(SCHEMA_URL)).toBe(1)
    expect(web.asked[0]!.headers['User-Agent']).toBe('Obsidian-Launcher/1.2.3')
    now += 23 * 60 * 60_000
    expect((await open().games()).loaderPacks).toHaveLength(2)
    expect(asked(SCHEMA_URL)).toBe(1)
    now += 2 * 60 * 60_000
    await open().games()
    expect(asked(SCHEMA_URL)).toBe(2)
  })

  it('makes do with the list of games it has when Thunderstore cannot be reached', async () => {
    await store.games()
    now += 48 * 60 * 60_000
    web.pages.delete(SCHEMA_URL)
    expect((await open().games()).communities).toHaveLength(7)
    const fresh = mkdtempSync(join(tmpdir(), 'obsidian-thunderstore-'))
    await expect(new Thunderstore(fresh, web.fetch, '1', () => now).games()).rejects.toThrow(/couldn't reach Thunderstore/)
    rmSync(fresh, { recursive: true })
  })

  it('reads the packages of a community piece by piece, and asks again only after an hour or when told to', async () => {
    const first = await store.list(lethal)
    expect([...first.packages.keys()]).toEqual(['BepInEx-BepInExPack', 'Evaisa-Lib', 'Owner-Cool_Mod'])
    expect(first.at).toBe(now)
    await Promise.all([store.list(lethal), store.list(lethal)])
    now += 59 * 60_000
    expect((await open().list(lethal)).packages.size).toBe(3) // From what was kept on disk.
    expect(asked(LIST)).toBe(1)
    await store.list(lethal, true)
    expect(asked(LIST)).toBe(2)
    now += 61 * 60_000
    expect((await store.list(lethal)).at).toBe(now)
    expect(asked(LIST)).toBe(3)
  })

  it('refuses a list that was cut short or is something else, and keeps nothing of it', async () => {
    const whole = JSON.stringify([pack, lib, cool])
    web.pages.set(LIST, { body: whole.slice(0, whole.length - 20) })
    await expect(store.list(lethal)).rejects.toThrow(/cut short/)
    web.pages.set(LIST, { body: '{"detail":"Not found."}' })
    await expect(store.list(lethal)).rejects.toThrow(/wasn't what Obsidian expected/)
    web.pages.set(LIST, { body: '[{"a":}]' })
    await expect(store.list(lethal)).rejects.toThrow(/wasn't what Obsidian expected/)
    web.pages.set(LIST, { status: 503 })
    await expect(store.list(lethal)).rejects.toThrow(/error 503/)
    expect(readdirSync(dir)).toEqual([])
  })

  it('does not trust what it kept on disk more than what Thunderstore sends', async () => {
    await store.list(lethal)
    const file = join(dir, 'packages-lethal-company.json')
    const kept = JSON.parse(readFileSync(file, 'utf8'))
    kept.value.push({ id: '../evil', version: '1.0.0' }, { ...kept.value[0], id: 'Fine-Other', needs: 'none' }, null)
    writeFileSync(file, JSON.stringify(kept))
    expect([...(await open().list(lethal)).packages.keys()]).toEqual(['BepInEx-BepInExPack', 'Evaisa-Lib', 'Owner-Cool_Mod'])
    writeFileSync(file, JSON.stringify({ at: now + 60_000, value: kept.value })) // From the future, so not from Obsidian.
    await open().list(lethal)
    expect(asked(LIST)).toBe(2)
  })

  it('downloads a package from Thunderstore and its own file host, and only the size it said', async () => {
    const { packages } = await store.list(lethal)
    const found = packages.get('Owner-Cool_Mod')!
    const bytes = makeZip([{ name: 'manifest.json', data: '{}' }, { name: 'Cool.dll', data: 'x'.repeat(2000) }])
    web.pages.set(found.url, redirect('https://gcdn.thunderstore.io/live/repository/packages/Owner-Cool_Mod-2.0.0.zip'))
    web.pages.set('https://gcdn.thunderstore.io/live/repository/packages/Owner-Cool_Mod-2.0.0.zip', { body: bytes })
    await expect(store.fetchPackage(found)).rejects.toThrow(/didn't match what Thunderstore said|more than Obsidian takes/)
    const file = await store.fetchPackage({ ...found, bytes: bytes.length })
    expect(readFileSync(file)).toEqual(bytes)
    expect(file.startsWith(join(dir, 'downloads'))).toBe(true)
    web.pages.set(found.url, redirect('https://files.elsewhere.test/Owner-Cool_Mod-2.0.0.zip'))
    await expect(store.fetchPackage({ ...found, bytes: bytes.length })).rejects.toThrow(/isn't its own/)
    await expect(store.fetchPackage({ ...found, url: 'https://thunderstore.io.evil.test/x.zip' })).rejects.toThrow(/isn't its own/)
    await store.clearDownloads()
    expect(existsSync(join(dir, 'downloads'))).toBe(false)
  })
})
