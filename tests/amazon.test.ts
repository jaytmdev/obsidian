import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { run } from '../src/main/exec'
import { checkJob, Helpers } from '../src/main/stores/helpers'
import type { InProcessJob, JobControl } from '../src/main/tasks'
import type { TaskKind } from '../src/shared/types'

let root: string
let files: string
let calls: string[]
let updates: { code: number; stdout: string; stderr: string }
let reply: typeof updates
let helpers: Helpers
let steps: string[]
let onStep: (command: string) => string
let onRegister: () => void
const control: JobControl = { signal: new AbortController().signal, progress: () => {} }

const save = (name: string, value: unknown): void => writeFileSync(join(files, name), JSON.stringify(value))
const installed = (version: string): void =>
  save('installed.json', [
    { id: 'a', path: 'C:\\Games\\A', size: 10, version },
    { id: 'b', path: 'C:\\Games\\B', size: 10, version: 'v1' }
  ])

/** Stands in for nile, which keeps its files in <NILE_CONFIG_PATH>\nile. */
const fakeRun = (async (_file, args, opts) => {
  expect(join(opts!.env!['NILE_CONFIG_PATH']!, 'nile')).toBe(files)
  calls.push(args.join(' '))
  if (args[0] === 'register') onRegister()
  if (args[0] === 'register') save('current_user.json', { user_id: 'u1', name: 'Tester' })
  if (args[0] === 'auth') {
    return { code: 0, stdout: JSON.stringify({ url: 'https://x', code_verifier: 'v', serial: 's', client_id: 'c' }), stderr: '' }
  }
  if (args[0] === 'install') return reply
  return args[0] === 'list-updates' ? updates : { code: 0, stdout: '', stderr: '' }
}) as typeof run

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obsidian-amazon-'))
  files = join(root, 'nile', 'nile')
  mkdirSync(files, { recursive: true })
  calls = []
  updates = { code: 0, stdout: '["a"]\n', stderr: '' }
  // Any file that exists will do for the tool's path, as it is never really run.
  helpers = new Helpers(root, () => process.execPath, fakeRun, {
    step: async ({ args }) => {
      steps.push(args.join(' '))
      return onStep(args[0]!)
    },
    saveFolders: () => Promise.reject(new Error('Not for Amazon'))
  })
  steps = []
  onStep = () => ''
  onRegister = () => {}
  save('library.json', ['a', 'b', 'c'].map((id) => ({ product: { id, title: id.toUpperCase() } })))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('signs in and reads the account nile saved', async () => {
  expect((await helpers.status('nile')).account).toBeNull()
  await helpers.beginLogin('nile')
  await helpers.finishLogin('nile', 'https://www.amazon.com/?openid.oa2.authorization_code=ABCdef123')
  expect((await helpers.status('nile')).account).toBe('Tester')
})

it('marks games with updates, and clears the mark once updated', async () => {
  installed('v1')
  await helpers.syncLibrary('nile')
  const marks = async (): Promise<unknown> => (await helpers.scan('nile')).map((g) => [g.appId, g.installed, g.updateAvailable])
  expect(await marks()).toEqual([['a', true, true], ['b', true, false], ['c', false, false]])
  installed('v2')
  expect(await marks()).toEqual([['a', true, false], ['b', true, false], ['c', false, false]])
})

it('reads the download size, and copes when there is none', async () => {
  const [game] = await helpers.scan('nile')
  reply = { code: 0, stdout: '{"download_size": 2048}', stderr: '' }
  expect(await helpers.installSize(game!)).toEqual({ downloadBytes: 2048, diskBytes: undefined })
  expect(calls.at(-1)).toBe('install --info --json a')
  reply = { code: 0, stdout: '', stderr: '' }
  expect(await helpers.installSize(game!)).toEqual({ downloadBytes: undefined, diskBytes: undefined })
  reply = { code: 1, stdout: '', stderr: 'ERROR [CLI]: Not owned' }
  await expect(helpers.installSize(game!)).rejects.toThrow(/Not owned/)
})

it('trusts what nile recorded, not its exit code', async () => {
  const [game] = await helpers.scan('nile')
  const failed = 'INFO [IMPORT]: Verifying\nERROR [IMPORT]: There are missing or corrupted files'
  await expect(helpers.finishJob(game!, 'import', failed)).rejects.toThrow(/missing or corrupted/)
  await helpers.finishJob(game!, 'uninstall', '')
  installed('v1')
  await helpers.finishJob(game!, 'import', '')
  await expect(helpers.finishJob(game!, 'uninstall', 'ERROR [CLI]: In use')).rejects.toThrow(/In use/)
  await expect(helpers.finishJob(game!, 'update', 'ERROR [CLI]: Offline')).rejects.toThrow(/Offline/)
})

it('sends an import to the account that owns the game', async () => {
  const [owned] = await helpers.scan('nile')
  onStep = () => {
    installed('v1')
    return ''
  }
  const job = await helpers.prepareJob({ ...owned!, helper: undefined, adoptBy: 'nile' }, 'import', 'D:\\Old Game')
  await (job as InProcessJob)(control)
  expect(steps).toEqual(['import a --path D:\\Old Game'])
})

describe('jobs', () => {
  const COMPLETE = 'INFO [CLI]: Download complete'
  const place = (): string => join(root, 'Games', 'A')
  const record = (version: string): void => save('installed.json', [{ id: 'a', path: place(), size: 10, version }])
  const runJob = async (kind: TaskKind, target?: string): Promise<string[]> => {
    steps = []
    const [game] = await helpers.scan('nile')
    await ((await helpers.prepareJob(game!, kind, target)) as InProcessJob)(control)
    return steps
  }
  beforeEach(() => {
    mkdirSync(place(), { recursive: true })
    updates.stdout = '[]'
    onStep = () => COMPLETE
  })

  it('updates a game where it is', async () => {
    record('v1')
    expect(await runJob('update')).toEqual([`update --path ${place()} a`])
  })

  it("won't check files while an update is waiting, as that would hide it", async () => {
    record('v1')
    updates.stdout = '["a"]'
    await expect(runJob('repair')).rejects.toThrow(/Update it first/)
    expect(steps).toEqual([])
    expect((await helpers.scan('nile'))[0]!.updateAvailable).toBe(true)
    updates.stdout = '[]'
    expect(await runJob('repair')).toEqual([`verify --path ${place()} a`])
  })

  it('notices that nile gave up, though it says the download is complete', async () => {
    record('v1')
    onStep = () => `ERROR [DOWNLOAD]:\t Not enough space available\n${COMPLETE}`
    await expect(runJob('update')).rejects.toThrow(/enough free space/)
    await expect(runJob('repair')).rejects.toThrow(/as much as the whole game/)
  })

  it('fetches files that did not arrive', async () => {
    onStep = (command) => {
      record('v1')
      if (command === 'install') writeFileSync(join(place(), 'data.bin.patch'), 'half')
      return COMPLETE
    }
    expect((await runJob('install', join(root, 'Games'))).map((s) => s.split(' ')[0])).toEqual(['install', 'verify'])
    rmSync(join(place(), 'data.bin.patch'))
    expect(await runJob('update')).toHaveLength(1)
  })

  it('checks a new partial file even when the filesystem clock trails the job clock', async () => {
    onStep = (command) => {
      record('v1')
      if (command === 'install') {
        const part = join(place(), 'late.patch')
        writeFileSync(part, 'partial')
        utimesSync(part, 1000, 1000)
      }
      return COMPLETE
    }
    expect((await runJob('install', join(root, 'Games'))).map(s => s.split(' ')[0])).toEqual(['install', 'verify'])
  })

  it('detects a growing partial file when timestamps have coarse precision', async () => {
    record('v1')
    const part = join(place(), 'content.patch')
    writeFileSync(part, 'a')
    utimesSync(part, 1000, 1000)
    onStep = (command) => {
      writeFileSync(part, command === 'update' ? 'ab' : 'abc')
      utimesSync(part, 1000, 1000)
      return COMPLETE
    }
    await expect(runJob('update')).rejects.toThrow(/did not download properly/)
  })

  it('leaves an unchanged game patch alone even when its timestamp is in the future', async () => {
    record('v1')
    const own = join(place(), 'mod.patch')
    writeFileSync(own, 'game content')
    const later = new Date(Date.now() + 60_000)
    utimesSync(own, later, later)
    expect(await runJob('update')).toHaveLength(1)
  })

  it('fails while files are missing, and still looks for them on the next try', async () => {
    record('v1')
    onStep = () => `${COMPLETE}\nChecksum error for ${join(place(), 'data.bin')}`
    await expect(runJob('update')).rejects.toThrow(/did not download properly/)
    // This time nile sees its record and has nothing to do.
    onStep = () => COMPLETE
    expect((await runJob('update')).map((s) => s.split(' ')[0])).toEqual(['update', 'verify'])
    expect(await runJob('update')).toHaveLength(1)
  })

  it("doesn't mistake a game's own .patch file for a broken download", async () => {
    record('v1')
    const own = join(place(), 'mod.patch')
    onStep = (command) => {
      if (command === 'update') writeFileSync(own, 'x')
      else utimesSync(own, 1000, 1000) // Checking leaves it as it was.
      return COMPLETE
    }
    await runJob('update')
  })
})

it('starts the library afresh for a new sign-in', async () => {
  writeFileSync(join(files, 'syncpoint.raw'), '1700000000.0')
  await helpers.beginLogin('nile')
  let left = true
  onRegister = () => { left = existsSync(join(files, 'syncpoint.raw')) }
  await helpers.finishLogin('nile', 'https://www.amazon.com/?openid.oa2.authorization_code=ABCdef123')
  expect(left).toBe(false)
})

it('signs out even when Amazon has already ended the session', async () => {
  const tokens = `${createHash('md5').update('u1').digest('hex')}.enc`
  save('current_user.json', { user_id: 'u1', name: 'Tester' })
  save(tokens, {})
  installed('v1')
  await helpers.logout('nile') // The stand-in, like nile, says nothing and leaves both files.
  expect((await helpers.status('nile')).account).toBeNull()
  expect(existsSync(join(files, tokens))).toBe(false)
  // Installed games stay. The rest belonged to the account.
  expect((await helpers.scan('nile')).map((g) => g.appId)).toEqual(['a', 'b'])
})

it('reads genres and the release date when Amazon gives them', async () => {
  const product = (id: string, details: object): object => ({ product: { id, title: id, productDetail: { details } } })
  save('library.json', [
    product('a', { genres: ['Action', 'Puzzle'], releaseDate: '2019-04-02T07:00:00Z' }),
    product('b', { genres: [], releaseDate: 'soon' }),
    { product: { id: 'c' } }
  ])
  const [a, b, c] = await helpers.scan('nile')
  expect(a).toMatchObject({ genres: ['Action', 'Puzzle'], releasedAt: Date.UTC(2019, 3, 2, 7) })
  expect([b!.genres, b!.releasedAt, c!.genres, c!.title]).toEqual([undefined, undefined, undefined, 'c'])
})

describe('moving a game', () => {
  const move = async (): Promise<void> => {
    const [game] = await helpers.scan('nile')
    await ((await helpers.prepareJob(game!, 'move', join(root, 'new'))) as InProcessJob)(control)
  }
  const from = (): string => join(root, 'old', 'A')
  beforeEach(() => {
    mkdirSync(from(), { recursive: true })
    writeFileSync(join(from(), 'a.exe'), 'x')
  })

  it("moves the files and changes only that game's record", async () => {
    const other = { id: 'b', path: from(), version: 'v1' }
    save('installed.json', [other, { id: 'a', path: from(), size: 10, version: 'v1' }])
    await move()
    expect(readFileSync(join(root, 'new', 'A', 'a.exe'), 'utf8')).toBe('x')
    expect(existsSync(from())).toBe(false)
    expect(JSON.parse(readFileSync(join(files, 'installed.json'), 'utf8'))).toEqual([
      other, { id: 'a', path: join(root, 'new', 'A'), size: 10, version: 'v1' }
    ])
  })

  it('leaves the game where it was when the record cannot be changed', async () => {
    save('installed.json', [{ id: 'a', path: from(), size: 10, version: 'v1' }])
    mkdirSync(join(files, 'installed.json.obsidian-new')) // Stands in the way of the new record.
    await expect(move()).rejects.toThrow()
    expect(existsSync(join(from(), 'a.exe'))).toBe(true)
    expect(existsSync(join(root, 'new', 'A'))).toBe(false)
  })

  it('needs a folder, and an installed game', async () => {
    const [game] = await helpers.scan('nile')
    await expect(helpers.prepareJob(game!, 'move')).rejects.toThrow(/folder/)
    await expect(move()).rejects.toThrow(/isn't installed/)
  })
})

it('has no DLC, languages or cloud saves', async () => {
  const [game] = await helpers.scan('nile')
  expect(() => checkJob(game!, 'install', 'D:\\', { dlcs: ['x'] })).toThrow(/DLC/)
  expect(() => checkJob(game!, 'install', 'D:\\', { language: 'de' })).toThrow(/language/)
  expect(() => checkJob(game!, 'sync')).toThrow(/can't sync/)
  await expect(helpers.syncSaves(game!)).rejects.toThrow(/can't sync/)
})

it('skips the check when nothing is installed', async () => {
  await helpers.syncLibrary('nile')
  expect(calls).toEqual(['library sync'])
})

it('reports a failed check but keeps the library and earlier marks', async () => {
  installed('v1')
  await helpers.syncLibrary('nile')
  updates = { code: 1, stdout: '', stderr: 'ERROR [CLI]: Network unreachable' }
  await expect(helpers.syncLibrary('nile')).rejects.toThrow(/Network unreachable/)
  const games = await helpers.scan('nile')
  expect(games).toHaveLength(3)
  expect(games[0]!.updateAvailable).toBe(true)
})
