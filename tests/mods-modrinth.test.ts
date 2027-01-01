import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { best, detect, loadersFor, MODRINTH_API, Modrinth, readHit, readVersion, readVersionName, type Version } from '../src/main/mods/modrinth'
import { fakeWeb, json, type FakeWeb } from './mods-online'
import { hit, modrinthVersion, offerModrinth } from './modrinth-fixtures'

describe('what Minecraft was last played with', () => {
  it('reads the loader and the game version from the name of an installed version', () => {
    expect(readVersionName('fabric-loader-0.15.7-1.20.1')).toEqual({ loader: 'fabric', gameVersion: '1.20.1' })
    expect(readVersionName('quilt-loader-0.23.1-beta.1-1.21')).toEqual({ loader: 'quilt', gameVersion: '1.21' })
    expect(readVersionName('1.20.1-forge-47.2.0')).toEqual({ loader: 'forge', gameVersion: '1.20.1' })
    expect(readVersionName('neoforge-20.4.167')).toEqual({ loader: 'neoforge', gameVersion: '1.20.4' })
    expect(readVersionName('neoforge-21.0.14-beta')).toEqual({ loader: 'neoforge', gameVersion: '1.21' })
    for (const other of ['1.20.1', '24w14a', 'OptiFine_1.20.1', '', 'fabric-loader-0.15.7', '../1.20.1-forge-1']) expect(readVersionName(other), other).toBeNull()
  })

  it("goes by the launcher's own profiles, then by the only loader installed, and guesses nothing else", async () => {
    const minecraft = mkdtempSync(join(tmpdir(), 'obsidian-minecraft-'))
    try {
      expect(await detect(minecraft)).toBeNull()
      for (const name of ['1.20.1', 'fabric-loader-0.15.7-1.20.1']) mkdirSync(join(minecraft, 'versions', name), { recursive: true })
      expect(await detect(minecraft)).toEqual({ loader: 'fabric', gameVersion: '1.20.1' })
      mkdirSync(join(minecraft, 'versions', '1.21-forge-51.0.0'))
      expect(await detect(minecraft)).toBeNull() // Two loaders, and nothing says which.
      writeFileSync(join(minecraft, 'launcher_profiles.json'), JSON.stringify({ profiles: {
        a: { lastVersionId: 'fabric-loader-0.15.7-1.20.1', lastUsed: '2024-01-01T00:00:00Z' },
        b: { lastVersionId: '1.21-forge-51.0.0', lastUsed: '2024-06-01T00:00:00Z' },
        c: { lastVersionId: 'latest-release', lastUsed: '2025-01-01T00:00:00Z' }, d: 'nonsense'
      } }))
      expect(await detect(minecraft)).toEqual({ loader: 'forge', gameVersion: '1.21' })
      writeFileSync(join(minecraft, 'launcher_profiles.json'), '{ damaged')
      expect(await detect(minecraft)).toBeNull()
    } finally {
      rmSync(minecraft, { recursive: true, force: true })
    }
  })
})

describe('what Modrinth says about a mod', () => {
  const sha512 = 'a'.repeat(128)
  const raw = (extra: object = {}, file: object = {}): object => modrinthVersion('P1', 'V1', { sha512, size: 10, ...file }, extra)

  it('takes the file that is the mod, with its size and checksum, and what it cannot do without', () => {
    expect(readVersion(modrinthVersion('P1', 'V1', { sha512: sha512.toUpperCase(), size: 10 }, {
      dependencies: [
        { version_id: 'V9', project_id: 'P9', file_name: null, dependency_type: 'required' }, { version_id: null, project_id: 'P8', dependency_type: 'required' },
        { project_id: 'P7', dependency_type: 'optional' }, { project_id: 'P6', dependency_type: 'incompatible' }, { project_id: 'P5', dependency_type: 'embedded' },
        { project_id: '../x', version_id: null, dependency_type: 'required' }, null
      ]
    }))).toEqual({
      id: 'V1', projectId: 'P1', number: '1.0.0', type: 'release', published: Date.parse('2024-05-01T00:00:00Z'), loaders: ['fabric'], gameVersions: ['1.20.1'],
      file: { url: 'https://cdn.modrinth.com/data/P1/versions/V1/P1-V1.jar', name: 'P1-V1.jar', size: 10, sha512 },
      needs: [{ projectId: 'P9', versionId: 'V9' }, { projectId: 'P8' }]
    } satisfies Version)
    const sources = { url: 'https://cdn.modrinth.com/s.jar', filename: 'sources.jar', primary: false, size: 5, file_type: 'sources-jar', hashes: { sha512: 'b'.repeat(128) } }
    const mod = { url: 'https://cdn.modrinth.com/m.jar', filename: 'mod.jar', primary: false, size: 6, file_type: null, hashes: { sha512: 'c'.repeat(128) } }
    expect(readVersion(raw({ files: [sources, mod] }))!.file.name).toBe('mod.jar')
    expect(readVersion(raw({ files: [mod, { ...sources, primary: true }] }))!.file.name).toBe('sources.jar') // Marked by its maker.
  })

  it('leaves out a version it could not install safely', () => {
    expect(readVersion(raw())).not.toBeNull()
    for (const bad of [
      raw({ files: [] }), raw({ id: '../x' }), raw({ project_id: 'a/b' }), raw({ version_type: 'nightly' }), raw({ status: 'draft' }), raw({ status: 'archived' }),
      raw({}, { sha512: 'abc' }), raw({}, { sha512: null }), raw({}, { size: 0 }), raw({}, { size: '10' }), raw({}, { filename: 'mod.exe' }),
      raw({}, { filename: '../mod.jar' }), raw({}, { filename: 'sub/mod.jar' }), raw({}, { filename: 'sub\\mod.jar' }), raw({}, { filename: 'CON.jar' }),
      raw({}, { filename: 'a:b.jar' }), raw({}, { filename: 'mod.jar.' }), null, [], 'text'
    ]) expect(readVersion(bad), JSON.stringify(bad)?.slice(0, 80)).toBeNull()
  })

  it('picks the newest full release that fits, and a mod for the loader itself before one it merely also loads', () => {
    const v = (id: string, day: number, extra: object = {}): Version =>
      readVersion(modrinthVersion('P1', id, { sha512, size: 1 }, { date_published: `2024-05-${String(day).padStart(2, '0')}T00:00:00Z`, ...extra }))!
    const all = [
      v('old', 1), v('new', 9), v('beta', 20, { version_type: 'beta' }), v('other-game', 25, { game_versions: ['1.21'] }), v('forge', 26, { loaders: ['forge'] })
    ]
    expect(best(all, 'fabric', '1.20.1')!.id).toBe('new')
    expect(best(all, 'forge', '1.20.1')!.id).toBe('forge')
    expect(best(all, 'fabric', '1.21')!.id).toBe('other-game')
    expect(best(all, 'neoforge', '1.20.1')).toBeNull()
    expect(best([v('beta', 20, { version_type: 'beta' }), v('alpha', 21, { version_type: 'alpha' })], 'fabric', '1.20.1')!.id).toBe('alpha')
    // Quilt also loads Fabric's mods, but takes its own first.
    expect(loadersFor('quilt')).toEqual(['quilt', 'fabric'])
    expect(best(all, 'quilt', '1.20.1')!.id).toBe('new')
    expect(best([...all, v('quilt', 2, { loaders: ['quilt'] })], 'quilt', '1.20.1')!.id).toBe('quilt')
  })

  it('reads a search result, and leaves out what is no mod', () => {
    expect(readHit(hit('P1', 'Sodium'))).toEqual({ id: 'P1', name: 'Sodium', owner: 'jellysquid3', description: 'About Sodium', icon: 'https://cdn.modrinth.com/data/P1/icon.png', downloads: 1000, updated: 1714521600000 })
    expect(readHit({ ...hit('P1', 'Sodium'), icon_url: 'javascript:alert(1)' })!.icon).toBe('')
    for (const bad of [{ ...hit('P1', 'X'), project_id: '../x' }, { ...hit('P1', 'X'), title: '' }, null, 5]) expect(readHit(bad)).toBeNull()
  })
})

describe('asking Modrinth', () => {
  let dir: string
  let web: FakeWeb
  let now: number
  let modrinth: Modrinth
  const asked = (part: string): number => web.asked.filter((a) => a.url.includes(part)).length
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'obsidian-modrinth-'))
    web = fakeWeb()
    now = 1_700_000_000_000
    modrinth = new Modrinth(dir, web.fetch, '1.2.3', () => now)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

  it('searches for mods that fit the loader and the version, and says who is asking', async () => {
    const facets = new URLSearchParams({ facets: '[["project_type:mod"],["categories:quilt","categories:fabric"],["versions:1.20.1"]]' }).toString()
    const url = (query: string, index: string, offset: number): string =>
      `${MODRINTH_API}/search?query=${query}&${facets}&index=${index}&limit=30&offset=${offset}`
    web.pages.set(url('', 'downloads', 0), json({ hits: [hit('P1', 'Sodium'), { nonsense: true }, hit('P2', 'Lithium')], offset: 0, limit: 30, total_hits: 2 }))
    web.pages.set(url('sod+ium', 'relevance', 60), json({ hits: [], offset: 60, limit: 30, total_hits: 61 }))
    expect(await modrinth.search('quilt', '1.20.1', '', 0)).toMatchObject({ total: 2, packages: [{ id: 'P1', name: 'Sodium' }, { id: 'P2', name: 'Lithium' }] })
    expect(await modrinth.search('quilt', '1.20.1', 'sod ium', 2)).toEqual({ total: 61, packages: [] })
    expect(web.asked[0]!.headers['User-Agent']).toBe('jaytmdev/obsidian/1.2.3')
    web.pages.set(url('x', 'relevance', 0), json({ error: 'nope' }))
    await expect(modrinth.search('quilt', '1.20.1', 'x', 0)).rejects.toThrow(/wasn't what Obsidian expected/)
  })

  it('works out what a mod needs, each once, by the exact version where that fits and the best one where not', async () => {
    offerModrinth(web, [
      { id: 'Cool', title: 'Cool Mod', versions: [{ id: 'coolV2', needs: [{ version_id: 'libV1' }, { project_id: 'Api' }, { version_id: 'oldV1', project_id: 'Old' }] }] },
      { id: 'Api', title: 'Fabric API', versions: [{ id: 'apiV3', needs: [{ project_id: 'Lib' }] }] },
      // The newer Lib would do too, but Cool Mod names the one it was made with.
      { id: 'Lib', title: 'Lib', versions: [{ id: 'libV2', day: 9 }, { id: 'libV1', day: 1, needs: [{ project_id: 'Cool' }] }] },
      // Named by a version for another Minecraft, so the one for this Minecraft is taken.
      { id: 'Old', title: 'Old Thing', versions: [{ id: 'oldV1', gameVersions: ['1.19.2'] }, { id: 'oldV2' }] }
    ])
    const order = await modrinth.resolve('Cool', 'fabric', '1.20.1')
    expect(order.map((w) => `${w.title} ${w.version.id}`)).toEqual(['Lib libV1', 'Fabric API apiV3', 'Old Thing oldV2', 'Cool Mod coolV2'])
    const before = web.asked.length
    await modrinth.resolve('Cool', 'fabric', '1.20.1')
    expect(web.asked.length).toBe(before) // Remembered for a while.
    now += 11 * 60_000
    await modrinth.resolve('Cool', 'fabric', '1.20.1')
    expect(web.asked.length).toBeGreaterThan(before)
  })

  it('says which mod has no fitting version, and refuses ids that are no ids', async () => {
    offerModrinth(web, [
      { id: 'Cool', title: 'Cool Mod', versions: [{ id: 'coolV1', needs: [{ project_id: 'Gone' }] }] },
      { id: 'Gone', title: 'Forge Only', versions: [{ id: 'goneV1', loaders: ['forge'] }] }, { id: 'Empty', title: 'Nothing Yet', versions: [] }
    ])
    await expect(modrinth.resolve('Cool', 'fabric', '1.20.1')).rejects.toThrow(/Cool Mod needs Forge Only, which has no version for fabric on Minecraft 1\.20\.1/)
    await expect(modrinth.resolve('Empty', 'fabric', '1.20.1')).rejects.toThrow(/Nothing Yet has no version for fabric on Minecraft 1\.20\.1/)
    await expect(modrinth.resolve('../../v2/user', 'fabric', '1.20.1')).rejects.toThrow(/no longer has that mod/)
    await expect(modrinth.resolve('Missing', 'fabric', '1.20.1')).rejects.toThrow(/couldn't reach Modrinth|no longer has/)
    expect(asked('/user')).toBe(0)
  })

  it('keeps a download only when it has the size and the checksum Modrinth gave', async () => {
    const version = offerModrinth(web, [{ id: 'Cool', title: 'Cool Mod', versions: [{ id: 'coolV1', jar: 'the real jar' }] }])[0]!.versions[0]!
    const file = await modrinth.fetchFile(version)
    expect(readFileSync(file, 'utf8')).toBe('the real jar')
    expect(file.startsWith(join(dir, 'downloads'))).toBe(true)
    web.pages.set(version.file.url, { body: 'the fake jar' }) // The same length, but not the same file.
    await expect(modrinth.fetchFile(version)).rejects.toThrow(/didn't match what Modrinth said/)
    await expect(modrinth.fetchFile({ ...version, file: { ...version.file, url: 'https://cdn.modrinth.com.evil.test/x.jar' } })).rejects.toThrow(/isn't its own/)
    await expect(modrinth.fetchFile({ ...version, file: { ...version.file, sha512: createHash('sha512').update('other').digest('hex') } })).rejects.toThrow(/didn't match/)
    await modrinth.clearDownloads()
    expect(existsSync(join(dir, 'downloads'))).toBe(false)
  })
})
