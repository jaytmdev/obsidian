import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { run } from '../src/main/exec'
import { checkJob, fitsPattern, Helpers, runStep, saveFolder, taskArgs, type SaveFolders } from '../src/main/stores/helpers'
import type { Command, InProcessJob, JobControl } from '../src/main/tasks'
import type { InstallOptions, ScannedGame, TaskKind } from '../src/shared/types'

let root: string
let files: string
let known: SaveFolders
let steps: string[]
let onStep: (id: string, args: string[]) => string
let helpers: Helpers

const save = (name: string, value: unknown): void => {
  mkdirSync(dirname(join(files, name)), { recursive: true })
  writeFileSync(join(files, name), JSON.stringify(value))
}
const read = (name: string): Record<string, Record<string, unknown>> => JSON.parse(readFileSync(join(files, name), 'utf8'))
const meta = (id: string, extra: object = {}): void =>
  save(`metadata/${id}.json`, { app_name: id, metadata: { title: id, categories: [{ path: 'games' }], ...extra } })
const dlc = (id: string, parent: string): void =>
  meta(id, { mainGameItem: { releaseInfo: [{ appId: parent }] } })
const entry = (path: string, extra: object = {}): object =>
  ({ version: '1', install_path: path, install_size: 5, ...extra })
const record = (id: string, extra: object = {}): void =>
  save('installed.json', { ...(existsSync(join(files, 'installed.json')) ? read('installed.json') : {}), [id]: entry(join(root, 'Games', 'G'), extra) })
const game = async (): Promise<ScannedGame> => (await helpers.scan('legendary')).find((g) => g.appId === 'G')!
const control = (): JobControl => ({ signal: new AbortController().signal, progress: () => {} })

/** Runs a job to its end and returns its commands. */
const runJob = async (kind: TaskKind, target?: string, options?: InstallOptions): Promise<string[]> => {
  const before = steps.length
  await ((await helpers.prepareJob(await game(), kind, target, options)) as InProcessJob)(control())
  return steps.slice(before)
}

// ---- A stand-in for legendary and Epic's cloud

interface CloudSave { date: number; files: Record<string, string> }
let cloud: CloudSave[]
let calls: string[][]
let trouble: { upload?: boolean; download?: string; locked?: boolean }
let pending: Promise<void> // Holds legendary up, as a slow connection would.
let info: unknown

const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
const tree = (dir: string, prefix = ''): string[] =>
  !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tree(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`])

/** Stands in for a legendary save sync, which empties the folder before a download. */
const fakeRun = (async (_file, args) => {
  calls.push(args)
  await pending
  const reply = (stderr: string): Awaited<ReturnType<typeof run>> => ({ code: 0, stdout: '', stderr })
  if (args[0] === 'info') return { code: 0, stdout: JSON.stringify(info), stderr: '' }
  if (args.join(' ') === 'auth --delete') return reply('')
  if (args[1] !== 'sync-saves') throw new Error(`Unexpected: ${args.join(' ')}`)
  if (trouble.locked) return reply('[cli] ERROR: Unable to lock install data, cannot modify save path.')
  const folder = args[args.indexOf('--save-path') + 1]!
  const has = (flag: string): boolean => args.includes(flag)
  const local = tree(folder)
  const latest = [...cloud].sort((a, b) => a.date - b.date).at(-1)
  const modified = Math.max(0, ...local.map((f) => statSync(join(folder, f)).mtimeMs))
  // It converts the date with today's offset, not the one in force on that date.
  const offset = (at: number): number => new Date(at).getTimezoneOffset() * 60_000
  const newest = modified - offset(modified) + offset(Date.now())
  if (!local.length && !latest) return reply('[cli] INFO: No cloud or local savegame found.')
  if (has('--force-upload')) {
    const contents = Object.fromEntries(local.map((f) => [f, readFileSync(join(folder, f), 'utf8')]))
    if (!trouble.upload) cloud.push({ date: Math.floor(newest / 1000) * 1000, files: contents })
    return reply('[Core] INFO: Finished uploading savegame.')
  }
  if (has('--force-download')) {
    for (const f of local) rmSync(join(folder, f))
    for (const [f, text] of Object.entries(latest!.files)) {
      mkdirSync(dirname(join(folder, f)), { recursive: true })
      writeFileSync(join(folder, f), text)
      utimesSync(join(folder, f), latest!.date / 1000, latest!.date / 1000)
    }
    return reply(`${trouble.download ?? ''}\n[Core] INFO: Successfully completed savegame download.`)
  }
  expect(has('--skip-download') && has('--skip-upload')).toBe(true)
  expect(local).toEqual([])
  return reply(`[cli] INFO: - Cloud save date: ${stamp(latest!.date)}\n[cli] INFO: Save game downloading is disabled, skipping...`)
}) as typeof run

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obsidian-epic-'))
  files = join(root, 'legendary')
  mkdirSync(files)
  known = {
    profile: join(root, 'me'), documents: join(root, 'me', 'OneDrive', 'Documents'),
    savedGames: join(root, 'me', 'Saved Games'), localAppData: join(root, 'me', 'AppData', 'Local')
  }
  cloud = []
  calls = []
  steps = []
  trouble = {}
  pending = Promise.resolve()
  onStep = () => ''
  helpers = new Helpers(root, () => process.execPath, fakeRun, {
    step: async ({ args }) => {
      steps.push(args.join(' '))
      return onStep(args[2]!, args)
    },
    saveFolders: async () => known
  })
  meta('G')
  dlc('D1', 'G')
  dlc('D2', 'G')
  dlc('Other', 'H')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('DLC', () => {
  it('offers owned DLC that has a download and is not installed', async () => {
    save('assets.json', { Windows: ['G', 'D1', 'D2'].map((app_name) => ({ app_name, build_version: '1' })) })
    record('D2', { is_dlc: true })
    info = {
      game: {
        owned_dlc: [
          { app_name: null, title: 'One', installable: [{ appId: 'D1' }] },
          { app_name: 'D2', title: 'Two', installable: [{ appId: 'D2' }] },
          { app_name: null, title: 'Soundtrack', installable: null },
          { app_name: null, title: 'Mac only', installable: [{ appId: 'M' }] }
        ]
      },
      manifest: { download_size: 10, disk_size: 20 }
    }
    expect(await helpers.installSize(await game())).toEqual({
      downloadBytes: 10, diskBytes: 20, dlcs: [{ id: 'D1', title: 'One' }]
    })
    info = { game: { owned_dlc: [] }, manifest: { download_size: 10, disk_size: 20 } }
    expect(await helpers.installSize(await game())).not.toHaveProperty('dlcs')
  })

  it('installs the game, then only the chosen DLC, and picks up where it stopped', async () => {
    const options = { dlcs: ['D1', 'D2'] }
    const job = (await helpers.prepareJob(await game(), 'install', 'D:\\Games', options)) as InProcessJob
    onStep = (id) => {
      if (id === 'D2') throw new Error('Paused')
      record(id)
      return ''
    }
    await expect(job(control())).rejects.toThrow('Paused')
    expect(steps).toEqual([
      '-y install G --base-path D:\\Games --skip-dlcs --skip-sdl',
      '-y install D1 --skip-dlcs --skip-sdl',
      '-y install D2 --skip-dlcs --skip-sdl'
    ])
    await expect(helpers.finishJob(await game(), 'install', '', options)).rejects.toThrow(/some of its DLC/)
    onStep = (id) => {
      record(id)
      return ''
    }
    expect(await runJob('install', 'D:\\Games', options)).toEqual([steps[2]])
    await helpers.finishJob(await game(), 'install', '', options)
  })

  it('adds DLC to an installed game without asking for a folder', async () => {
    record('G')
    const installed = await game()
    checkJob(installed, 'install', undefined, { dlcs: ['D1'] })
    expect(() => checkJob(installed, 'install')).toThrow(/folder/)
    onStep = (id) => {
      record(id)
      return ''
    }
    expect(await runJob('install', undefined, { dlcs: ['D1'] })).toEqual(['-y install D1 --skip-dlcs --skip-sdl'])
  })

  it('refuses DLC of another game, and anything that is not an id', async () => {
    for (const id of ['Other', 'G', '--force', '..\\..\\user']) {
      await expect(helpers.prepareJob(await game(), 'install', 'D:\\', { dlcs: [id] })).rejects.toThrow(/doesn't list/)
    }
  })

  it('stops at a failure legendary does not report in its exit code', async () => {
    const job = (await helpers.prepareJob(await game(), 'install', 'D:\\', { dlcs: ['D1'] })) as InProcessJob
    onStep = () => '[cli] ERROR: Login failed!'
    await expect(job(control())).rejects.toThrow('Login failed!')
    expect(steps).toHaveLength(1)
  })

  it('updates installed DLC with the game, and never installs more', async () => {
    record('G')
    expect(await runJob('update')).toEqual([taskArgs(await game(), 'update').join(' ')])
    steps = []
    expect(taskArgs(await game(), 'update')).toContain('--skip-dlcs')
    record('D1', { is_dlc: true, needs_verification: true })
    record('Other', { is_dlc: true })
    save('assets.json', { Windows: [{ app_name: 'G', build_version: '1' }, { app_name: 'D1', build_version: '2' }] })
    expect((await game()).updateAvailable).toBe(true)
    await ((await helpers.prepareJob(await game(), 'update')) as InProcessJob)(control())
    expect(steps).toEqual([
      '-y update G --skip-dlcs --skip-sdl',
      '-y repair D1 --repair-and-update --skip-dlcs --skip-sdl'
    ])
  })

  it('does not pretend Epic has languages', async () => {
    const scanned = await game()
    expect(() => checkJob(scanned, 'install', 'D:\\', { language: 'de' })).toThrow(/language/)
  })
})

describe('jobs legendary reports wrongly', () => {
  const DONE = '[DLManager] INFO: All done! Download manager quitting...\n[cli] INFO: Finished installation process in 9.00 seconds.'
  const unwritten = `[DLManager] CRITICAL: Writing for Game.exe failed!\n${DONE}`

  it('fails an update with unwritten files, and checks every file on the next try', async () => {
    record('G')
    onStep = () => unwritten
    await expect(runJob('update')).rejects.toThrow(/could not be written/)
    expect(read('installed.json')['G']!['needs_verification']).toBe(true)
    onStep = () => DONE
    expect(await runJob('update')).toEqual(['-y repair G --repair-and-update --skip-dlcs --skip-sdl'])
  })

  it('fails an install whose downloader died, and starts with the game on the next try', async () => {
    const options = { dlcs: ['D1'] }
    onStep = (id) => {
      record(id)
      return '[cli] INFO: Finished installation process in 0.10 seconds.'
    }
    await expect(runJob('install', 'D:\\Games', options)).rejects.toThrow(/stopped before it was complete/)
    onStep = (id) => {
      record(id, { needs_verification: false })
      return DONE
    }
    expect((await runJob('install', 'D:\\Games', options)).map((s) => s.split(' ')[2])).toEqual(['G', 'D1'])
  })

  it('accepts a job with nothing to download', async () => {
    record('G')
    onStep = () => '[cli] INFO: Download size is 0, the game is either already up to date or has not changed. Exiting...'
    await runJob('update')
  })

  it('notices a refusal that is followed by news of an update', async () => {
    record('G')
    onStep = () => '[cli] CRITICAL: Failed to acquire installed data lock\n\nLegendary update available!'
    await expect(runJob('update')).rejects.toThrow(/data lock/)
  })

  it('says which folder is left when files could not be deleted', async () => {
    const folder = join(root, 'Games', 'G')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'g.exe'), 'x')
    const uninstall = (error: string): void => {
      record('G')
      onStep = () => {
        save('installed.json', {})
        return `[LFS Utils] ERROR: Failed deleting file g.exe with ${error}\n[Core] ERROR: Deleting "x" failed, please remove manually.\n[cli] INFO: Game has been uninstalled.`
      }
    }
    uninstall("PermissionError(13, 'Access is denied')")
    await expect(runJob('uninstall')).rejects.toThrow(folder)
    uninstall("FileNotFoundError(2, 'Not found')") // Gone already, and what is left is the user's own.
    await runJob('uninstall')
  })

  it('makes a repair check the files, whatever an earlier one left behind', async () => {
    record('G')
    save('tmp/G.repair', 'hash:g.exe')
    onStep = () => (existsSync(join(files, 'tmp', 'G.repair')) ? 'Using existing repair file' : DONE)
    await runJob('repair')
    expect(existsSync(join(files, 'tmp', 'G.repair'))).toBe(false)
  })
})

describe('running a step', () => {
  it('keeps an early failure through a long download', async () => {
    const code = `console.log('[DLManager] CRITICAL: Writing for a.exe failed!')
      for (let i = 0; i < 9000; i++) console.log('[DLManager] INFO: = Progress: 1.00% (1/9), Running for 00:00:01, ETA: 00:00:01')
      console.log('last')`
    const output = await runStep({ file: process.execPath, args: ['-e', code] }, control())
    expect(output).toMatch(/Writing for a\.exe failed![^]*last/)
    expect(output.length).toBeLessThan(200_000)
  })

  it("gives legendary's reason for refusing, not just that it did", async () => {
    const code = `console.log(' ! Failure: Not enough available disk space! 1.00 GiB < 9.00 GiB')
      console.error('[cli] CRITICAL: Installation cannot proceed, exiting.'); process.exitCode = 1`
    await expect(runStep({ file: process.execPath, args: ['-e', code] }, control())).rejects.toThrow(/^Not enough available disk space! 1/)
  })

  it('passes on progress and output, and explains failures', async () => {
    const seen: object[] = []
    const job = { ...control(), progress: (p: object) => seen.push(p) }
    const node = (code: string): Command => ({ file: process.execPath, args: ['-e', code] })
    expect(await runStep(node('console.log("Progress: 42.5% ETA: 00:01:00")'), job)).toMatch(/42\.5/)
    expect(seen[0]).toEqual({ percent: 42.5, eta: '00:01:00' })
    await expect(runStep(node('console.error("[cli] ERROR: Disk full"); process.exit(1)'), job)).rejects.toThrow('Disk full')
  })

  it('stops the tool when the job is paused', async () => {
    const abort = new AbortController()
    const started = Date.now()
    const running = runStep(
      { file: process.execPath, args: ['-e', 'console.log("Progress: 1"); setTimeout(() => {}, 60000)'] },
      { signal: abort.signal, progress: () => abort.abort() }
    )
    await expect(running).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(15_000)
  }, 20_000)
})

it('moves a game, its DLC record included', async () => {
  const from = join(root, 'Games', 'G')
  mkdirSync(from, { recursive: true })
  writeFileSync(join(from, 'g.exe'), 'x')
  record('G', { keep: 'me' })
  record('D1', { is_dlc: true })
  save('installed.json', { ...read('installed.json'), H: entry('C:\\H') })
  const target = join(root, 'Größe')
  await ((await helpers.prepareJob(await game(), 'move', target)) as InProcessJob)(control())
  expect(readFileSync(join(target, 'G', 'g.exe'), 'utf8')).toBe('x')
  expect(existsSync(from)).toBe(false)
  expect(read('installed.json')).toEqual({
    G: entry(join(target, 'G'), { keep: 'me' }), D1: entry(join(target, 'G'), { is_dlc: true }), H: entry('C:\\H')
  })
  // The tools read their files as plain ASCII with escapes.
  expect(readFileSync(join(files, 'installed.json'), 'utf8')).toMatch(/Gr\\u00f6\\u00dfe/)
})

describe('finding the tool', () => {
  it('takes a custom path, then one-click setup, then PATH, under any official name', async () => {
    const onPath = join(root, 'bin')
    const setup = join(root, 'tools', 'nile')
    mkdirSync(onPath)
    mkdirSync(setup, { recursive: true })
    vi.stubEnv('PATH', `;relative;"${onPath}"`)
    let custom: string | undefined
    const found = new Helpers(root, () => custom, fakeRun)
    expect(await found.locate('nile')).toBeNull()
    const put = (dir: string, name: string): string => {
      writeFileSync(join(dir, name), '')
      return join(dir, name)
    }
    for (const [id, name] of [
      ['nile', 'nile_windows_x86_64.exe'], ['gogdl', 'gogdl_windows_x86_64.exe'], ['legendary', 'legendary_windows_x64.exe']
    ] as const) {
      const file = put(onPath, name)
      expect(await found.locate(id)).toBe(file)
    }
    const own = put(setup, 'nile_windows_x86_64.exe')
    expect(await found.locate('nile')).toBe(own)
    custom = put(root, 'mine.exe')
    expect(await found.locate('nile')).toBe(custom)
    custom = join(root, 'gone.exe')
    expect(await found.locate('nile')).toBe(own)
  })
})

describe('save folders', () => {
  const place = (template: string, account: string | undefined = 'acc'): string | null =>
    saveFolder(template, 'D:\\G', account, known)

  it('fills in the names Epic uses', () => {
    expect(place('{UserDir}/My Games/{EpicID}')).toBe(join(known.documents, 'My Games', 'acc'))
    expect(place('{AppData}/../LocalLow/Dev/')).toBe(join(root, 'me', 'AppData', 'LocalLow', 'Dev'))
    expect(place('{InstallDir}\\Saves')).toBe('D:\\G\\Saves')
  })

  it('gives up on names it does not know', () => {
    expect(place('{Mystery}/Saves')).toBeNull()
    expect(saveFolder('{AppData}/{EpicID}', 'D:\\G', undefined, known)).toBeNull()
    for (const bad of ['C:/Windows', '{InstallDir}/../Other', '{UserProfile}/../someone', '{AppData}/../Roaming/Microsoft/Windows/Start Menu/Programs/Startup', 'x/{AppData}']) {
      expect(place(bad), bad).toBeNull()
    }
  })

  it('matches wildcards, and quickly however many there are', () => {
    for (const [name, pattern] of [['Save1.SAV', '*.sav'], ['a/b.sav', 'a/*'], ['abc', 'a?c'], ['aXbXc', 'a*b*c'], ['', '*'], ['a.b', 'a.b']] as const) {
      expect(fitsPattern(name, pattern), pattern).toBe(true)
    }
    for (const [name, pattern] of [['axb', 'a.b'], ['ab', 'a?c'], ['abcd', 'a*c'], ['a', '']] as const) {
      expect(fitsPattern(name, pattern), pattern).toBe(false)
    }
    expect(fitsPattern('a'.repeat(5000), '*a*a*a*a*a*b')).toBe(false)
    expect(place('Saves')).toBeNull()
  })
})

describe('cloud saves', () => {
  const T = Date.UTC(2026, 0, 10, 12)
  const HOUR = 3_600_000
  let folder: string
  const put = (name: string, text: string, at: number): void => {
    mkdirSync(dirname(join(folder, name)), { recursive: true })
    writeFileSync(join(folder, name), text)
    utimesSync(join(folder, name), at / 1000, at / 1000)
  }
  const onDisk = (): Record<string, string> =>
    Object.fromEntries(tree(folder).map((f) => [f, readFileSync(join(folder, f), 'utf8')]))
  const backups = (): Record<string, string>[] => {
    const dir = join(root, 'saves', 'epic', 'G', 'backups')
    return !existsSync(dir) ? [] : readdirSync(dir).sort().map((name) =>
      Object.fromEntries(tree(join(dir, name)).map((f) => [f, readFileSync(join(dir, name, f), 'utf8')])))
  }
  const sync = async (): Promise<void> => helpers.syncSaves(await game())
  const attributes = (values: Record<string, string>): void =>
    meta('G', { customAttributes: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) })
  const transfers = (): number => calls.filter((c) => c.some((a) => a.startsWith('--force'))).length

  beforeEach(() => {
    folder = join(known.localAppData, 'Dev')
    attributes({ CloudSaveFolder: '{AppData}/Dev', CloudIncludeList: '*.sav' })
    record('G')
  })

  it('uploads the first save unattended, then has nothing to do', async () => {
    put('slot/a.sav', 'mine', T)
    put('game.log', 'noise', T + HOUR)
    await sync()
    expect(cloud).toEqual([{ date: T, files: { 'slot/a.sav': 'mine' } }])
    await sync()
    expect(transfers()).toBe(1)
    expect(calls.every((c) => c[0] === '-y')).toBe(true)
  })

  it('downloads to a new PC', async () => {
    cloud = [{ date: T, files: { 'slot/a.sav': 'theirs' } }]
    await sync()
    expect(onDisk()).toEqual({ 'slot/a.sav': 'theirs' })
    expect(statSync(join(folder, 'slot/a.sav')).mtimeMs).toBe(T)
    await sync()
    expect(transfers()).toBe(1)
  })

  it('takes a newer cloud save, and keeps a copy of the one it replaces', async () => {
    put('a.sav', 'old', T)
    put('b.sav', 'stale', T)
    // legendary alone would call this PC newer because of the log.
    put('game.log', 'noise', T + 9 * HOUR)
    cloud = [{ date: T + HOUR, files: { 'a.sav': 'new' } }]
    await sync()
    expect(onDisk()).toEqual({ 'a.sav': 'new', 'game.log': 'noise' })
    expect(backups()).toEqual([{ 'a.sav': 'old', 'b.sav': 'stale' }])
    expect(cloud).toHaveLength(1)
  })

  it('uploads a newer local save, and keeps a copy of a cloud save it never saw', async () => {
    put('a.sav', 'mine', T + HOUR)
    cloud = [{ date: T, files: { 'a.sav': 'theirs' } }]
    await sync()
    expect(cloud.at(-1)).toEqual({ date: T + HOUR, files: { 'a.sav': 'mine' } })
    expect(backups()).toEqual([{ 'a.sav': 'theirs' }])
    expect(onDisk()).toEqual({ 'a.sav': 'mine' })
    put('a.sav', 'more', T + 2 * HOUR)
    await sync()
    expect(cloud.at(-1)!.files).toEqual({ 'a.sav': 'more' })
    expect(backups()).toHaveLength(1)
  })

  it('respects an old save the user put back', async () => {
    put('a.sav', 'now', T)
    await sync()
    put('a.sav', 'restored', T - 100 * HOUR)
    await sync()
    expect(onDisk()).toEqual({ 'a.sav': 'restored' })
    expect([...cloud].sort((a, b) => a.date - b.date).at(-1)!.files).toEqual({ 'a.sav': 'restored' })
    const before = transfers()
    await sync()
    expect(transfers()).toBe(before)
  })

  it('leaves local saves alone when the download is damaged', async () => {
    put('a.sav', 'old', T)
    cloud = [{ date: T + HOUR, files: { 'a.sav': 'half' } }]
    trouble.download = '[Core] WARNING: Chunk x not in file list, save data may be incomplete!'
    await expect(sync()).rejects.toThrow(/were not changed/)
    expect(onDisk()).toEqual({ 'a.sav': 'old' })
  })

  it('puts local saves back when the new ones cannot be written', async () => {
    put('a.sav', 'old', T)
    mkdirSync(join(folder, 'z.sav')) // A folder where a file has to go.
    cloud = [{ date: T + HOUR, files: { 'a.sav': 'new', 'b.sav': 'new', 'z.sav': 'new' } }]
    await expect(sync()).rejects.toThrow(/your own saves were kept/)
    expect(onDisk()).toEqual({ 'a.sav': 'old' })
  })

  it('notices an upload Epic did not keep, and tries again next time', async () => {
    put('a.sav', 'mine', T)
    trouble.upload = true
    await expect(sync()).rejects.toThrow(/did not confirm/)
    trouble.upload = false
    await sync()
    expect(cloud).toHaveLength(1)
  })

  describe('across a daylight-saving change', () => {
    const summer = (at: number): boolean => at >= Date.UTC(2026, 2, 29, 1) && at < Date.UTC(2026, 9, 25, 1)
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 5, 10, 12) })
      vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (this: Date) {
        return summer(this.getTime()) ? -120 : -60
      })
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it('uploads a winter save in summer with its true date', async () => {
      put('a.sav', 'mine', T)
      cloud = [{ date: T - HOUR / 2, files: { 'a.sav': 'theirs' } }]
      await sync()
      expect(cloud.at(-1)).toEqual({ date: T, files: { 'a.sav': 'mine' } })
      await sync()
      expect(transfers()).toBe(2) // The copy of theirs, and the upload.
      expect(statSync(join(folder, 'a.sav')).mtimeMs).toBe(T)
    })

    it('uploads a summer save in winter, and one made just before the change', async () => {
      vi.setSystemTime(Date.UTC(2026, 11, 1))
      put('a.sav', 'summer', Date.UTC(2026, 6, 1))
      await sync()
      expect(cloud.at(-1)!.date).toBe(Date.UTC(2026, 6, 1))
      vi.setSystemTime(Date.UTC(2027, 0, 1))
      put('a.sav', 'edge', Date.UTC(2026, 9, 25, 1) - HOUR / 2)
      await sync()
      cloud = [] // This one happens in another year.
      vi.setSystemTime(Date.UTC(2026, 6, 1))
      put('a.sav', 'spring', Date.UTC(2026, 2, 29, 1) - HOUR / 2)
      await sync()
      expect(cloud.at(-1)!.files).toEqual({ 'a.sav': 'spring' })
    })
  })

  it("never uploads one account's saves over another's", async () => {
    save('user.json', { account_id: 'A' })
    put('a.sav', 'from A', T + HOUR)
    await sync()
    save('user.json', { account_id: 'B' })
    cloud = [{ date: T, files: { 'a.sav': 'from B' } }]
    await expect(sync()).rejects.toThrow(/another Epic account/)
    expect(cloud).toHaveLength(1)
    expect(onDisk()).toEqual({ 'a.sav': 'from A' })
    rmSync(join(folder, 'a.sav'))
    await sync()
    expect(onDisk()).toEqual({ 'a.sav': 'from B' })
    await sync()
  })

  it('does not mind a change of account when each has a folder of its own', async () => {
    attributes({ CloudSaveFolder: '{AppData}/Dev/{EpicID}', CloudIncludeList: '*.sav' })
    save('user.json', { account_id: 'A' })
    put('A/a.sav', 'from A', T)
    await sync()
    save('user.json', { account_id: 'B' })
    cloud = []
    put('B/a.sav', 'from B', T)
    await sync()
    expect(cloud).toEqual([{ date: T, files: { 'a.sav': 'from B' } }])
  })

  it('makes a job wait for a sync under way, and keeps syncs out until the job ends', async () => {
    put('a.sav', 'mine', T)
    record('D1', { is_dlc: true })
    let release = (): void => {}
    pending = new Promise((r) => { release = r })
    const syncing = sync()
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    const during: Promise<unknown>[] = []
    onStep = () => {
      expect(cloud).toHaveLength(1) // The sync is over.
      during.push(helpers.syncSaves({ helper: 'legendary', appId: 'G', title: 'G' } as ScannedGame).catch((e: Error) => e.message))
      return ''
    }
    const job = runJob('update')
    await new Promise((r) => setTimeout(r, 50))
    expect(steps).toEqual([])
    release()
    await Promise.all([syncing, job])
    expect(steps).toHaveLength(2)
    for (const answer of await Promise.all(during)) expect(answer).toMatch(/during an Epic download/)
    await sync()
  })

  it('explains what stands in the way', async () => {
    trouble.locked = true
    await expect(sync()).rejects.toThrow(/during an Epic download/)
    trouble.locked = false
    meta('G')
    await expect(sync()).rejects.toThrow(/doesn't have Epic cloud saves/)
  })

  it('refuses to treat a whole shared folder as saves', async () => {
    put('a.sav', 'mine', T)
    for (const place of ['{InstallDir}', '{UserDir}', '{AppData}', '{UserProfile}', '{InstallDir}/..']) {
      attributes({ CloudSaveFolder: place })
      await expect(sync()).rejects.toThrow(/can't tell where/)
    }
    expect(calls).toEqual([])
  })

  it('is what the sync job runs', async () => {
    put('a.sav', 'mine', T)
    checkJob(await game(), 'sync')
    await ((await helpers.prepareJob(await game(), 'sync')) as InProcessJob)(control())
    await helpers.finishJob(await game(), 'sync', '')
    expect(cloud).toHaveLength(1)
  })
})

it('keeps only installed games in the list after signing out', async () => {
  meta('G')
  meta('Other')
  record('G')
  expect(await helpers.scan('legendary')).toHaveLength(2)
  await helpers.logout('legendary')
  expect((await helpers.scan('legendary')).map((g) => g.appId)).toEqual(['G'])
})
