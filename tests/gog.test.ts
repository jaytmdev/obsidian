import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstallOptions } from '../src/shared/types'
import { extractGogCode, parseProgress } from '../src/main/parse'
import type { SetupStep } from '../src/main/elevate'
import { Gog, gogLaunchTarget } from '../src/main/stores/gog'
import { sameLanguage } from '../src/main/stores/gog-setup'

/** Lets a test pretend that a folder is on another drive, and act while files are copied there. */
const fake = vi.hoisted(() => ({ otherDrive: '', onCopy: (): void => {} }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (fake.otherDrive && from.startsWith(fake.otherDrive) !== to.startsWith(fake.otherDrive)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
      return real.rename(from, to)
    },
    copyFile: async (from: string, to: string, mode?: number) => {
      await real.copyFile(from, to, mode)
      fake.onCopy()
    }
  }
})

const CODE = 'abcdefghijklmnop_-1234'
let dir: string
let games: string
let calls: string[][]
let folderName: string
let latestBuild: string
let gog: Gog
let ran: { base: string; steps: SetupStep[] }[]
let exitCodes: number[]
let info: Record<string, unknown>
let genres: object[] | undefined
let saved: unknown
/** Replace GOG's usual answers: the list of builds, the manifest, and lists of files by address. */
let builds: object[] | undefined
let online: object | undefined
let lists: Record<string, object>
/** What gogdl's auth command does instead of answering. */
let authFailure: { code: number; stdout: string; stderr: string } | undefined

const REPOSITORY = [
  { dependencyId: 'DirectX', readableName: 'DirectX 9.0c', executable: { path: '__redist/DirectX/DXSETUP.exe', arguments: '/silent' } },
  { dependencyId: 'MSVC2010', readableName: 'Visual C++ 2010', executable: { path: '__redist/MSVC2010/vc.exe', arguments: '/q' } },
  { dependencyId: 'DOSBox074', readableName: 'DOSBox', executable: { path: '', arguments: '' } }
]

/** The manifest gogdl leaves behind. Installing writes it again, as gogdl does when it finishes. */
function saveManifest(manifest: unknown): void {
  saved = manifest
  const folder = join(dir, 'heroic_gogdl', 'manifests')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, '1'), JSON.stringify(manifest))
}

function touch(...parts: string[]): void {
  mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true })
  writeFileSync(join(dir, ...parts), '')
}

/** Stands in for gogdl, answering as the real one does. */
async function exec(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  calls.push(args)
  const [flag, authFile, command, ...rest] = args
  expect(flag).toBe('--auth-config-path')
  const token = { access_token: 'tok', refresh_token: 'r', user_id: '42' }
  if (command === 'auth') {
    if (authFailure) return authFailure
    if (rest.includes('--code')) writeFileSync(authFile!, JSON.stringify({ client: token }))
    return { code: 0, stdout: existsSync(authFile!) ? JSON.stringify(token) : '{"error": true}', stderr: '' }
  }
  if (command === 'info') {
    const answer = { folder_name: folderName, buildId: latestBuild, ...info }
    return { code: 0, stdout: `note\n${JSON.stringify(answer)}\n`, stderr: '' }
  }
  if (command === 'redist') {
    for (const id of rest[rest.indexOf('--ids') + 1]!.split(',')) {
      const path = REPOSITORY.find((r) => r.dependencyId === id)?.executable.path ?? '__redist/ISI/scriptinterpreter.exe'
      touch('redist', ...path.split('/'))
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  throw new Error(`unexpected ${command}`)
}

/** Stands in for GOG's web services. */
const fakeFetch = (async (input: string, init?: RequestInit) => {
  const url = new URL(input)
  const reply = (body: unknown): Response => Response.json(body)
  if (url.host === 'users.gog.com') return reply({ username: 'tester' })
  if (url.host === 'galaxy-library.gog.com') {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tok')
    return url.searchParams.has('page_token')
      ? reply({ items: [{ platform_id: 'gog', external_id: '2' }, { platform_id: 'gog', external_id: '3' }] })
      : reply({
          items: [{ platform_id: 'gog', external_id: '1' }, { platform_id: 'steam', external_id: '9' }],
          next_page_token: 'p2'
        })
  }
  if (url.pathname === '/dependencies/repository') return reply({ repository_manifest: 'https://cdn.test/list' })
  if (url.host === 'cdn.test') return new Response(deflateSync(JSON.stringify({ depots: REPOSITORY })))
  if (url.host === 'content-system.gog.com' && builds) return reply({ items: builds })
  if (url.host === 'gog-cdn-fastly.gog.com') return new Response(`\n${JSON.stringify({ depot: lists[url.pathname] })}`)
  if (url.host === 'content-system.gog.com') {
    const build = (build_id: string, branch: string | null = null): object => ({ build_id, branch, link: `https://meta.test/${build_id}` })
    return reply({ items: [build('beta', 'beta'), build(latestBuild), build('b0')] })
  }
  if (url.host === 'meta.test') {
    const manifest = online ?? { version: 2, buildId: url.pathname.slice(1), dependencies: ['DirectX'] }
    return new Response(deflateSync(JSON.stringify(manifest)))
  }
  const id = url.pathname.split('/').at(-1)
  if (id === '3') return new Response('', { status: 500 })
  return reply({
    type: id === '2' ? 'dlc' : 'game',
    title: { '*': `Title ${id}` },
    first_release_date: '2016-02-26T00:00:00+0000',
    game: {
      genres,
      visible_in_library: true,
      developers: [{ name: 'Studio' }],
      vertical_cover: { url_format: 'https://images.gog.com/a{formatter}.{ext}?namespace=gamesdb' }
    }
  })
}) as typeof fetch

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'obsidian-gog-'))
  dir = join(root, 'data')
  games = join(root, 'games')
  mkdirSync(dir)
  mkdirSync(games)
  calls = []
  folderName = 'Title One'
  latestBuild = 'b1'
  ran = []
  exitCodes = []
  saved = builds = online = authFailure = undefined
  lists = {}
  genres = [{ name: { '*': 'Adventure' } }, { name: {} }]
  info = {
    size: {
      '*': { download_size: 500, disk_size: 1000 },
      'en-US': { download_size: 12, disk_size: 24 },
      'de-DE': { download_size: 90, disk_size: 99 }
    },
    languages: ['en-US', 'de-DE'],
    dlcs: [
      { id: '7', title: 'Extra', size: { '*': { download_size: 5, disk_size: 10 }, 'de-DE': { download_size: 1, disk_size: 2 } } },
      { id: '8', title: 'More', size: { '*': { download_size: 7, disk_size: 20 } } }
    ]
  }
  gog = new Gog({
    dir,
    exec,
    fetch: fakeFetch,
    runSteps: async (base, steps) => {
      ran.push({ base, steps })
      return steps.map((_, i) => exitCodes[i] ?? 0)
    }
  })
})
afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }))

/** Installs game 1 the way the queue would, creating the files gogdl would leave. */
async function install(options?: InstallOptions): Promise<string> {
  await gog.jobArgs('1', 'Title 1', 'install', games, options)
  if (saved) saveManifest(saved)
  const path = join(games, folderName)
  mkdirSync(join(path, 'bin'), { recursive: true })
  const playTasks = [
    { type: 'URLTask', isPrimary: true, link: 'https://x' },
    { type: 'FileTask', path: 'setup.exe' },
    { type: 'FileTask', isPrimary: true, path: 'bin\\game.exe', workingDir: 'bin', arguments: '-a "b c"' }
  ]
  writeFileSync(join(path, 'goggame-1.info'), JSON.stringify({ playTasks }))
  await gog.jobFinished('1', 'install')
  return path
}

describe('GOG account', () => {
  it('takes the code from the landing address, or bare', () => {
    expect(extractGogCode(`https://embed.gog.com/on_login_success?origin=client&code=${CODE}`)).toBe(CODE)
    expect(extractGogCode(CODE)).toBe(CODE)
    expect(extractGogCode('https://embed.gog.com/on_login_success?origin=client')).toBeNull()
    expect(extractGogCode('--auth-config-path-x')).toBeNull()
  })

  it('signs in and out, keeping installed games', async () => {
    expect(await gog.account()).toBeNull()
    await gog.login(CODE)
    expect(await gog.account()).toBe('tester')
    await gog.sync()
    await install()
    await gog.logout()
    expect(await gog.account()).toBeNull()
    expect(await gog.scan()).toMatchObject([{ id: 'gog:1', title: 'Title 1', installed: true }])
  })
})

describe('GOG library', () => {
  it('reads every page, skips DLC and other platforms, and survives one bad title', async () => {
    await gog.login(CODE)
    await gog.sync()
    expect(await gog.scan()).toMatchObject([
      { id: 'gog:1', title: 'Title 1', installed: false, helper: 'gogdl', developer: 'Studio',
        genres: ['Adventure'], releasedAt: Date.UTC(2016, 1, 26),
        cover: 'https://images.gog.com/a.jpg?namespace=gamesdb' }
    ])
  })

  it('fills in genres for a library saved before Obsidian kept them, and keeps the game if that fails', async () => {
    await gog.login(CODE)
    const old = (id: string): object => ({ id, title: `Old ${id}`, playable: true })
    writeFileSync(join(dir, 'library.json'), JSON.stringify([old('1'), old('3')]))
    await gog.sync()
    const [one, three] = await gog.scan()
    expect(one).toMatchObject({ title: 'Title 1', genres: ['Adventure'] })
    expect(three).toMatchObject({ title: 'Old 3', genres: undefined })
    // Once known, it isn't asked for again.
    genres = undefined
    await gog.sync()
    expect((await gog.scan())[0]!.genres).toEqual(['Adventure'])
  })

  it('reports an expired sign-in instead of emptying the library', async () => {
    await expect(gog.sync()).rejects.toThrow(/expired/)
  })

  it('tells having no connection from an expired sign-in', async () => {
    authFailure = { code: 0, stdout: 'null\n', stderr: '[AUTH] ERROR: Failed to refresh credentials' }
    await expect(gog.sync()).rejects.toThrow(/couldn't reach GOG/)
    authFailure = { code: 0, stdout: '{"error": true}\n', stderr: '[AUTH] ERROR: Failed to reach GOG (ConnectionError)' }
    await expect(gog.login(CODE)).rejects.toThrow(/couldn't reach GOG/)
    authFailure = { code: 0, stdout: 'null\n', stderr: '' }
    await expect(gog.sync()).rejects.toThrow(/expired/)
  })

  it('notices a newer public build, and clears the mark after updating', async () => {
    await gog.login(CODE)
    await gog.sync()
    const path = await install()
    expect((await gog.scan())[0]).toMatchObject({ installed: true, updateAvailable: false, sizeBytes: 1024 })
    latestBuild = 'b2'
    await gog.sync()
    expect((await gog.scan())[0]!.updateAvailable).toBe(true)
    const args = await gog.jobArgs('1', 'Title 1', 'update')
    expect(args.slice(args.indexOf('--path'))).toEqual(['--path', path])
    await gog.jobFinished('1', 'update')
    expect((await gog.scan())[0]!.updateAvailable).toBe(false)
  })
})

describe('taking over a GOG game', () => {
  /** A folder as GOG's own installer would leave it. */
  function existing(info: object, dlc = false): string {
    const path = join(games, 'Old Copy')
    mkdirSync(path)
    writeFileSync(join(path, 'goggame-1.info'), JSON.stringify({ gameId: '1', rootGameId: '1', languages: ['en-US'], ...info }))
    if (dlc) writeFileSync(join(path, 'goggame-7.info'), JSON.stringify({ gameId: '7', rootGameId: '1' }))
    return path
  }
  const manifest = (): Record<string, unknown> =>
    JSON.parse(readFileSync(join(dir, 'heroic_gogdl', 'manifests', '1'), 'utf8')) as Record<string, unknown>

  it('uses the manifest of the build that is installed, and keeps its DLC', async () => {
    const path = existing({ buildId: 'b0' }, true)
    await gog.importGame('1', 'Title 1', path)
    expect((await gog.scan())[0]).toMatchObject({
      installed: true, installPath: path, updateAvailable: true, setupSteps: ['DirectX 9.0c'], setupPending: false
    })
    expect(manifest()).toMatchObject({ buildId: 'b0', HGLInstallLanguage: 'en-US', HGLdlcs: [{ id: '7' }] })
    const args = await gog.jobArgs('1', 'Title 1', 'update')
    expect(args).toEqual(expect.arrayContaining(['update', '--with-dlcs', '--dlcs', '7']))
    expect(args).not.toContain('--skip-dlcs')
  })

  it('compares every file when the installed build is unknown to GOG', async () => {
    const path = existing({ buildId: 'ancient' })
    await gog.importGame('1', 'Title 1', path)
    expect(manifest()).toMatchObject({ buildId: 'b1' })
    expect((await gog.scan())[0]).toMatchObject({ updateAvailable: true, unchecked: true })
    const args = await gog.jobArgs('1', 'Title 1', 'update')
    expect(args).toContain('repair')
    expect(args[args.indexOf('--build') + 1]).toBe('b1')
    await gog.jobFinished('1', 'update')
    expect((await gog.scan())[0]).toMatchObject({ updateAvailable: false, unchecked: undefined })
  })

  it('keeps the language the copy is in', async () => {
    const path = existing({ buildId: 'b0', languages: ['German'] })
    await gog.importGame('1', 'Title 1', path)
    expect(manifest()).toMatchObject({ HGLInstallLanguage: 'de-DE' })
    const args = await gog.jobArgs('1', 'Title 1', 'update')
    expect(args[args.indexOf('--lang') + 1]).toBe('de-DE')
    expect((await gog.scan())[0]!.sizeBytes).toBe(1099)
  })

  it('refuses the wrong folder and languages GOG has dropped, changing nothing', async () => {
    await expect(gog.importGame('1', 'Title 1', games)).rejects.toThrow(/isn't in that folder/)
    const path = existing({ buildId: 'b0', languages: ['fr-FR'] })
    await expect(gog.importGame('1', 'Title 1', path)).rejects.toThrow(/language of this copy \(fr-FR\)/)
    expect(await gog.scan()).toEqual([])
    expect(readdirSync(path)).toEqual(['goggame-1.info'])
  })

  it("uninstalls only what is the game's own, as its folder may hold other things", async () => {
    online = { version: 2, depots: [{ manifest: 'aabb01' }], offlineDepot: { manifest: 'ccdd02' } }
    lists = {
      '/content-system/v2/meta/aa/bb/aabb01': {
        items: [{ path: 'bin\\game.exe' }, { path: '/DATA/a.pak' }, { path: 'app\\setup.exe', flags: ['support'] }, { path: '..\\x' }]
      },
      '/content-system/v2/meta/cc/dd/ccdd02': { items: [{ path: 'goggame-1.info' }] }
    }
    const path = existing({ buildId: 'b0' }, true)
    for (const parts of [['bin', 'game.exe'], ['data', 'a.pak'], ['data2', 'b.pak'], ['app', 'mine.txt'], ['Another Game', 'other.exe']]) {
      mkdirSync(join(path, parts[0]!))
      writeFileSync(join(path, ...parts), '')
    }
    writeFileSync(join(path, 'unins000.exe'), '')
    writeFileSync(join(path, 'goggame-99.info'), '{}')
    await gog.importGame('1', 'Title 1', path)
    // An update brings a folder of its own.
    lists['/content-system/v2/meta/cc/dd/ccdd02'] = { items: [{ path: 'data2/b.pak' }] }
    await gog.jobArgs('1', 'Title 1', 'update')
    await gog.jobFinished('1', 'update')
    await gog.uninstall('1')
    expect(readdirSync(path).sort()).toEqual(['Another Game', 'app', 'goggame-99.info'])
    expect(existsSync(join(path, 'Another Game', 'other.exe'))).toBe(true)
    expect(await gog.scan()).toEqual([])
  })

  it('removes the folder too when nothing else is in it', async () => {
    const path = existing({ buildId: 'b0' })
    await gog.importGame('1', 'Title 1', path)
    await gog.uninstall('1')
    expect(existsSync(path)).toBe(false)
  })

  it('fails an install that left no game behind', async () => {
    await gog.jobArgs('1', 'Title 1', 'install', games)
    await expect(gog.jobFinished('1', 'install', '[MAIN] ERROR: Connection lost')).rejects.toThrow('Connection lost')
    expect(await gog.scan()).toEqual([])
  })
})

/** GOG lists these builds under one id, and gogdl reports the other one, as a number. */
describe('older GOG games', () => {
  const setup = [{ gameID: '1', executable: '/setup.exe', languages: ['Neutral'] }]
  const manifest = {
    version: 1,
    product: { timestamp: 26556934, depots: [{ redist: 'DirectX' }, { gameIDs: ['1'], manifest: 'x.json' }], support_commands: setup }
  }
  const state = async (): Promise<unknown> => (await gog.scan()).map((g) => g.updateAvailable)
  beforeEach(async () => {
    const build = { build_id: '5631', legacy_build_id: 26556934, branch: null, link: 'https://meta.test/x' }
    builds = [build]
    info = { buildId: 26556934, builds: { items: builds }, languages: ['en-US'] }
    online = manifest
    lists = { '/content-system/v1/manifests/1/windows/26556934/x.json': { files: [{ path: '/Sw.exe' }, { directory: '/MUSIC' }, { path: '/s.exe', support: true }] } }
    await gog.login(CODE)
  })

  it('sets them up, and offers no update when there is none', async () => {
    saveManifest(manifest)
    await install()
    touch('support', '1', '1', 'setup.exe')
    await gog.setup('1')
    expect(ran[0]!.steps[1]!.args).toContain('/buildId="5631"')
    await gog.sync()
    expect(await state()).toEqual([false])
    const args = await gog.jobArgs('1', 'Title 1', 'repair')
    expect(args.at(-1)).toBe('5631')
    builds = [{ build_id: '5700', legacy_build_id: 30000000, branch: null, link: 'https://meta.test/x' }, ...builds!]
    await gog.sync()
    expect(await state()).toEqual([true])
  })

  it('corrects one recorded under the other id', async () => {
    info = { ...info, builds: undefined }
    await install()
    await gog.sync()
    expect(await state()).toEqual([false])
  })

  it.each([undefined, '26556934', '5631', 'ancient'])('takes over a copy that says its build is %s', async (buildId) => {
    const path = join(games, 'Old Copy')
    mkdirSync(path)
    writeFileSync(join(path, 'goggame-1.info'), JSON.stringify({ gameId: '1', rootGameId: '1', buildId }))
    mkdirSync(join(path, 'MUSIC'))
    writeFileSync(join(path, 's.exe'), '')
    await gog.importGame('1', 'Title 1', path)
    const known = buildId === '26556934' || buildId === '5631'
    expect((await gog.scan())[0]).toMatchObject({ updateAvailable: !known, unchecked: known ? undefined : true })
    const args = await gog.jobArgs('1', 'Title 1', 'repair')
    expect(args.at(-1)).toBe('5631')
    await gog.uninstall('1')
    expect(readdirSync(path)).toEqual(['s.exe'])
  })
})

it('does not take a repair for the update that was given up before it', async () => {
  const path = await install()
  await gog.login(CODE)
  latestBuild = 'b2'
  await gog.sync()
  await gog.jobArgs('1', 'Title 1', 'update', undefined, { dlcs: ['7'] })
  await gog.move('1', join(games, 'other'))
  await gog.jobArgs('1', 'Title 1', 'repair')
  await gog.jobFinished('1', 'repair')
  expect((await gog.scan())[0]).toMatchObject({ updateAvailable: true, installPath: join(games, 'other', 'Title One') })
  expect(await gog.jobArgs('1', 'Title 1', 'repair')).toContain('--skip-dlcs')
  expect(existsSync(path)).toBe(false)
})

it('does not record a GOG update that stopped on an error', async () => {
  await install()
  latestBuild = 'b2'
  await gog.jobArgs('1', 'Title 1', 'update')
  await expect(gog.jobFinished('1', 'update', '[MAIN] ERROR: Disk full')).rejects.toThrow('Disk full')
  const saved = JSON.parse(readFileSync(join(dir, 'installed.json'), 'utf8')) as Record<string, { buildId: string }>
  expect(saved['1']!.buildId).toBe('b1')
})

describe('GOG setup', () => {
  const game = async (): Promise<unknown> => {
    const [g] = await gog.scan()
    return { steps: g!.setupSteps, pending: g!.setupPending }
  }

  it('leaves games that need nothing alone', async () => {
    saveManifest({ version: 2, dependencies: ['DOSBox074'], products: [{ productId: '1', temp_executable: '' }] })
    await install()
    expect(await game()).toEqual({ steps: undefined, pending: undefined })
  })

  it('runs runtimes, then the script runner, and does not repeat what worked', async () => {
    saveManifest({ version: 2, dependencies: ['DirectX', 'MSVC2010', 'DOSBox074'], scriptInterpreter: true })
    const path = await install()
    expect(await game()).toEqual({ steps: ['DirectX 9.0c', 'Visual C++ 2010', "The game's own setup"], pending: true })

    exitCodes = [3010, 1603, 0]
    await expect(gog.setup('1')).rejects.toThrow('These did not install: Visual C++ 2010 (code 1603).')
    expect(await game()).toMatchObject({ pending: true })
    expect(ran[0]!.base).toBe(dir)
    expect(ran[0]!.steps[0]).toEqual({ file: join('redist', '__redist', 'DirectX', 'DXSETUP.exe'), args: '/silent' })
    expect(ran[0]!.steps[2]!.file).toBe(join('redist', '__redist', 'ISI', 'scriptinterpreter.exe'))
    expect(ran[0]!.steps[2]!.args).toContain(`/DIR="${path}"`)
    expect(ran[0]!.steps[2]!.args).toContain(`/supportDir="${join(dir, 'support', '1')}"`)

    exitCodes = []
    await gog.setup('1')
    expect(ran[1]!.steps.map((s) => s.args.slice(0, 11))).toEqual(['/q', '/VERYSILENT'])
    expect(await game()).toMatchObject({ pending: false })
  })

  it('sets up in the chosen language, and covers installed DLC', async () => {
    const products = ['1', '7', '8'].map((productId) => ({ productId, temp_executable: 'setup.exe' }))
    const path = await install({ language: 'de-DE', dlcs: ['7'] })
    saveManifest({ version: 2, scriptInterpreter: true, products })
    await gog.setup('1')
    const args = ran[0]!.steps.map((s) => s.args)
    expect(args.map((a) => /ProductId="(\d+)"/.exec(a)![1])).toEqual(['1', '7'])
    expect(args[0]).toContain(`/DIR="${path}" /Language=German /LANG=German /lang-code=de-DE`)

    for (const id of ['1', '7']) touch('support', '1', id, 'setup.exe')
    saveManifest({ version: 2, products })
    await gog.setup('1')
    expect(ran[1]!.steps.map((s) => s.file)).toEqual(['1', '7'].map((id) => join('support', '1', id, 'setup.exe')))

    const command = (executable: string, language: string): object => ({ gameID: '1', executable, languages: [language] })
    for (const file of ['de.exe', 'en.exe']) touch('support', '1', '1', file)
    saveManifest({ version: 1, product: { support_commands: [command('/en.exe', 'English'), command('/de.exe', 'German')] } })
    await gog.setup('1')
    expect(ran[2]!.steps.map((s) => s.file)).toEqual([join('support', '1', '1', 'de.exe')])
  })

  it("runs the game's own programs, skipping DLC and other languages", async () => {
    touch('support', '1', '1', 'setup.exe')
    saveManifest({
      version: 2,
      products: [{ productId: '1', temp_executable: 'setup.exe' }, { productId: '2', temp_executable: 'dlc.exe' }]
    })
    await install()
    await gog.setup('1')
    expect(ran[0]!.steps.map((s) => s.file)).toEqual([join('support', '1', '1', 'setup.exe')])

    const command = (executable: string, language: string): object => ({ gameID: '1', executable, languages: [language] })
    saveManifest({ version: 1, product: { support_commands: [command('/setup.exe', 'Neutral'), command('/de.exe', 'German')] } })
    await gog.setup('1')
    expect(ran[1]!.steps.map((s) => s.file)).toEqual([join('support', '1', '1', 'setup.exe')])
  })

  it('never runs a program outside its own folder, or a missing one', async () => {
    saveManifest({ version: 2, products: [{ productId: '1', temp_executable: '..\\..\\..\\..\\evil.exe' }] })
    await install()
    await expect(gog.setup('1')).rejects.toThrow(/unusable/)
    saveManifest({ version: 2, products: [{ productId: '1', temp_executable: 'gone.exe' }] })
    await expect(gog.setup('1')).rejects.toThrow(/missing/)
    expect(ran).toEqual([])
  })

  it("uses the game's uninstaller when there is one, and keeps the files if it fails", async () => {
    const path = await install()
    writeFileSync(join(path, 'unins000.exe'), '')
    exitCodes = [5]
    await expect(gog.uninstall('1')).rejects.toThrow(/uninstaller failed/)
    expect(existsSync(path)).toBe(true)
    exitCodes = []
    await gog.uninstall('1')
    expect(ran[1]).toMatchObject({ base: path, steps: [{ file: 'unins000.exe' }] })
    expect(existsSync(path)).toBe(false)
  })
})

describe('GOG jobs', () => {
  it('installs into the parent folder but repairs the game folder', async () => {
    const first = await gog.jobArgs('1', 'Title 1', 'install', games)
    expect(first).toContain('download')
    expect(first[first.indexOf('--path') + 1]).toBe(games)
    const path = await install()
    const repair = await gog.jobArgs('1', 'Title 1', 'repair')
    expect(repair[repair.indexOf('--path') + 1]).toBe(path)
    expect(repair[repair.indexOf('--build') + 1]).toBe('b1')
  })

  it('counts shared and English files, and lists what can be chosen', async () => {
    expect(await gog.installSize('1')).toEqual({
      downloadBytes: 512, diskBytes: 1024, languages: ['de-DE', 'en-US'],
      dlcs: [
        { id: '7', title: 'Extra', downloadBytes: 5, diskBytes: 10 },
        { id: '8', title: 'More', downloadBytes: 7, diskBytes: 20 }
      ]
    })
    info = { ...info, languages: ['en-US'], dlcs: [] }
    expect(await gog.installSize('1')).toMatchObject({ languages: undefined, dlcs: undefined })
  })

  it('counts the language and DLC an installed game has', async () => {
    await install({ language: 'de-DE', dlcs: ['7'] })
    expect(await gog.installSize('1')).toMatchObject({ downloadBytes: 596, diskBytes: 1111 })
    expect((await gog.scan())[0]!.sizeBytes).toBe(1111)
  })

  const choices = (args: string[]): unknown => ({
    command: args[2], lang: args[args.indexOf('--lang') + 1], dlcs: args.includes('--dlcs') ? args[args.indexOf('--dlcs') + 1] : null
  })

  it('remembers the chosen language and DLC for updates and repairs', async () => {
    const options = { language: 'de', dlcs: ['7'] }
    expect(choices(await gog.jobArgs('1', 'Title 1', 'install', games, options))).toEqual({ command: 'download', lang: 'de-DE', dlcs: '7' })
    await install(options)
    expect(choices(await gog.jobArgs('1', 'Title 1', 'update'))).toEqual({ command: 'update', lang: 'de-DE', dlcs: '7' })
    expect(choices(await gog.jobArgs('1', 'Title 1', 'repair'))).toEqual({ command: 'repair', lang: 'de-DE', dlcs: '7' })
  })

  it('installs English without DLC unless asked, or what there is when there is no English', async () => {
    expect(choices(await gog.jobArgs('1', 'Title 1', 'install', games))).toEqual({ command: 'download', lang: 'en-US', dlcs: null })
    info = { ...info, languages: ['pl-PL'] }
    expect(choices(await gog.jobArgs('1', 'Title 1', 'install', games))).toMatchObject({ lang: 'pl-PL' })
  })

  it.each(['install', 'update', 'repair'] as const)('adds DLC to an installed game through %s, keeping the rest', async (kind) => {
    const path = await install({ language: 'de-DE', dlcs: ['7'] })
    const args = await gog.jobArgs('1', 'Title 1', kind, games, { dlcs: ['8'] })
    expect(choices(args)).toEqual({ command: 'update', lang: 'de-DE', dlcs: '7,8' })
    expect(args[args.indexOf('--path') + 1]).toBe(path)
    // Nothing is recorded until the download has finished.
    expect(choices(await gog.jobArgs('1', 'Title 1', 'repair'))).toMatchObject({ dlcs: '7' })
    await gog.jobArgs('1', 'Title 1', kind, games, { dlcs: ['8'] })
    await gog.jobFinished('1', kind)
    expect(choices(await gog.jobArgs('1', 'Title 1', 'repair'))).toMatchObject({ dlcs: '7,8' })
  })

  it('refuses DLC the account does not own and languages that are not offered', async () => {
    await expect(gog.jobArgs('1', 'Title 1', 'install', games, { dlcs: ['99'] })).rejects.toThrow(/doesn't own that DLC/)
    await expect(gog.jobArgs('1', 'Title 1', 'install', games, { language: '--path' })).rejects.toThrow(/in that language/)
  })

  it('installs again after the folder was deleted by hand', async () => {
    rmSync(await install(), { recursive: true })
    saveManifest({ version: 2 })
    expect(choices(await gog.jobArgs('1', 'Title 1', 'install', games))).toMatchObject({ command: 'download' })
    expect(existsSync(join(dir, 'heroic_gogdl', 'manifests', '1'))).toBe(false)
  })

  it('tells languages apart however GOG writes them', () => {
    for (const [a, b] of [['de-DE', 'German'], ['en', 'English'], ['pt-BR', 'br'], ['cz', 'cs-CZ'], ['zh_Hans', 'Chinese (Simplified)'], ['no', 'Norwegian']]) {
      expect(sameLanguage(a!, b!), `${a} ${b}`).toBe(true)
    }
    for (const [a, b] of [['pt-BR', 'pt-PT'], ['zh-Hans', 'zh-Hant'], ['en-GB', 'en-US'], ['xx', 'en'], ['es-MX', 'es-ES']]) {
      expect(sameLanguage(a!, b!), `${a} ${b}`).toBe(false)
    }
  })

  it('moves a game, and runs its setup again at the new place', async () => {
    saveManifest({ version: 2, scriptInterpreter: true })
    const path = await install()
    await gog.setup('1')
    const other = join(games, 'other')
    await gog.move('1', other)
    expect((await gog.scan())[0]).toMatchObject({ installed: true, installPath: join(other, 'Title One'), setupPending: true })
    expect(existsSync(path)).toBe(false)
  })

  it('stops a move to another drive when it is paused, and leaves the game where it was', async () => {
    const path = await install()
    const other = join(games, 'other')
    const stop = new AbortController()
    Object.assign(fake, { otherDrive: other, onCopy: () => stop.abort() })
    try {
      await expect(gog.move('1', other, stop.signal)).rejects.toThrow(/abort/i)
    } finally {
      Object.assign(fake, { otherDrive: '', onCopy: () => {} })
    }
    expect(readdirSync(other)).toEqual([])
    expect((await gog.scan())[0]!.installPath).toBe(path)
    expect(existsSync(join(path, 'goggame-1.info'))).toBe(true)
  })

  it('keeps the record when a game cannot be moved', async () => {
    const path = await install()
    await expect(gog.move('1', games)).rejects.toThrow(/already exists/)
    await expect(gog.move('2', games)).rejects.toThrow(/didn't install/)
    expect((await gog.scan())[0]!.installPath).toBe(path)
    rmSync(join(path, 'goggame-1.info'))
    await expect(gog.move('1', join(games, 'other'))).rejects.toThrow(/doesn't look like/)
    expect(existsSync(path)).toBe(true)
  })

  it('refuses a folder name that escapes the install folder', async () => {
    for (const bad of ['..\\elsewhere', 'C:\\Windows', '.']) {
      folderName = bad
      await expect(gog.jobArgs('1', 'Title 1', 'install', games)).rejects.toThrow(/folder name/)
    }
  })

  it('uninstalls only a folder that still holds the game', async () => {
    await expect(gog.uninstall('1')).rejects.toThrow(/didn't install/)
    const path = await install()
    const info = join(path, 'goggame-1.info')
    const saved = readFileSync(info)
    rmSync(info)
    await expect(gog.uninstall('1')).rejects.toThrow(/doesn't look like/)
    expect(existsSync(path)).toBe(true)
    writeFileSync(info, saved)
    await gog.uninstall('1')
    expect(existsSync(path)).toBe(false)
    expect(existsSync(games)).toBe(true)
    expect(await gog.scan()).toEqual([])
  })

  it('finds the program to launch and rejects one outside the game', async () => {
    const path = await install()
    expect(await gogLaunchTarget(path, '1')).toMatchObject({ exe: join(path, 'bin', 'game.exe'), args: ['-a', 'b c'] })
    const playTasks = [{ type: 'FileTask', isPrimary: true, path: '..\\other.exe' }]
    writeFileSync(join(path, 'goggame-1.info'), JSON.stringify({ playTasks }))
    await expect(gogLaunchTarget(path, '1')).rejects.toThrow(/outside/)
  })

  it("reads gogdl's progress lines", () => {
    const text =
      '[PROGRESS] INFO: = Progress: 12.50 125/1000, Running for: 00:00:09, ETA: 00:01:03\n[PROGRESS] INFO:  + Download\t- 21.75 MiB/s (raw) / 30.00 MiB/s (decompressed)'
    expect(parseProgress(text)).toEqual({ percent: 12.5, eta: '00:01:03', speedMiB: 21.75 })
  })
})
