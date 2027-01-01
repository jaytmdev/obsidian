/** Epic achievements, with legendary replaced by a stand-in that prints what legendary prints. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { epicAchievements, EpicSource, type EpicDeps } from '../src/main/achievements/epic'
import type { run, RunResult } from '../src/main/exec'
import { Helpers } from '../src/main/stores/helpers'
import type { InProcessJob } from '../src/main/tasks'
import type { Game } from '../src/shared/types'

const game = (extra: Partial<Game> = {}): Game => ({
  id: 'epic:Sugar', store: 'epic', appId: 'Sugar', title: 'Rocket League', installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})

const entry = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name, is_base: true, hidden: false, xp: 10, unlocked: false, progress: 0, unlock_date: null, display_name: `${name} shown`,
  description: `${name} described`, icon_id: `${name}-icon`, icon_link: `https://shared-static-prod.epicgames.com/epic-achievements/${name}.png`,
  tier: { name: 'bronze', hexColor: '#aa7744', min: 5, max: 45 }, rarity: { percent: 42.5 }, ...extra
})

/** What `legendary achievements <game> --json` prints from version 0.21 on: four lists and some totals. */
const ANSWER = {
  total_achievements: 5, total_product_xp: 50, achievement_sets: [{ achievementSetId: 'x', isBase: true, totalAchievements: 5, totalXP: 50 }],
  platinum_rarity: { percent: 1.2 },
  // Python writes a date as text in its own way.
  completed: [entry('first', { unlocked: true, progress: 1, unlock_date: '2026-03-04 05:06:07.123000+00:00' })],
  in_progress: [entry('halfway', { progress: 0.5 })],
  uninitiated: [entry('untouched', { rarity: null })],
  hidden: [entry('secret', { hidden: true, icon_link: 'not an address' }), { xp: 5 }],
  user_unlocked: 1, user_xp: 10, user_awards: []
}

const printed = (stdout: string, stderr = '', code = 0): RunResult => ({ code, stdout, stderr })

function setUp(results: (RunResult | null)[], extra: Partial<EpicDeps> = {}) {
  const run = vi.fn(async (_id: string) => {
    if (!results.length) throw new Error('legendary was not expected to be started.')
    return results.shift()!
  })
  return { source: new EpicSource({ signedIn: () => true, run, ...extra }), run }
}

afterEach(() => vi.useRealTimers())

describe("legendary's answer", () => {
  it('becomes one list, with what Epic shows for the state each one is in', () => {
    const icon = (name: string): string => `https://shared-static-prod.epicgames.com/epic-achievements/${name}.png`
    expect(epicAchievements(ANSWER)).toEqual([
      {
        id: 'first', name: 'first shown', description: 'first described', icon: icon('first'), iconLocked: undefined, hidden: undefined,
        unlocked: true, unlockedAt: Date.UTC(2026, 2, 4, 5, 6, 7, 123), rarity: 42.5
      },
      { id: 'halfway', name: 'halfway shown', description: 'halfway described', icon: undefined, iconLocked: icon('halfway'), hidden: undefined, unlocked: false, unlockedAt: undefined, rarity: 42.5 },
      { id: 'untouched', name: 'untouched shown', description: 'untouched described', icon: undefined, iconLocked: icon('untouched'), hidden: undefined, unlocked: false, unlockedAt: undefined, rarity: undefined },
      { id: 'secret', name: 'secret shown', description: 'secret described', icon: undefined, iconLocked: undefined, hidden: true, unlocked: false, unlockedAt: undefined, rarity: 42.5 }
    ])
  })

  it('is nothing when it is something else', () => {
    expect(epicAchievements({ completed: [], in_progress: [], uninitiated: [], hidden: [] })).toEqual([])
    expect(epicAchievements({ completed: [entry('only')] })).toHaveLength(1)
    for (const other of [null, 'text', [], {}, { completed: 'all of them' }, { account: 'someone', games_available: 3 }]) {
      expect(epicAchievements(other)).toBeNull()
    }
  })
})

describe('asking legendary', () => {
  it('asks for the game by its id, and reads the line of JSON', async () => {
    const { source, run } = setUp([printed(`${JSON.stringify(ANSWER)}\n`, '[cli] INFO: Logging in...\n')])
    expect((await source.read(game()))!.map((a) => a.id)).toEqual(['first', 'halfway', 'untouched', 'secret'])
    expect(run).toHaveBeenCalledExactlyOnceWith('Sugar')
  })

  it('only answers for Epic games, whose id can not be taken for an option', () => {
    const { source } = setUp([])
    expect(source.covers(game())).toBe(true)
    expect(source.covers(game({ appId: '9773aa1aa54f4f7b80e44bef04986cea' }))).toBe(true)
    expect(source.covers(game({ store: 'gog' }))).toBe(false)
    expect(source.covers(game({ appId: '--delete' }))).toBe(false)
    expect(source.covers(game({ appId: 'a b' }))).toBe(false)
    expect(source.covers(game({ appId: '' }))).toBe(false)
  })

  it("doesn't start legendary while signed out, and waits while it is busy with a download", async () => {
    let signedIn = false
    const { source, run } = setUp([null, printed(JSON.stringify(ANSWER))], { signedIn: () => signedIn })
    expect(await source.read(game())).toBeNull()
    expect(run).not.toHaveBeenCalled()
    signedIn = true
    expect(await source.read(game())).toBeNull()
    expect(await source.read(game())).toHaveLength(4)
  })

  it('knows a game without achievements from a failure', async () => {
    const none = setUp([printed('', '[cli] INFO: No achievements found for "Sugar"\n')])
    expect(await none.source.read(game())).toEqual([])
    const unknown = setUp([printed('', '[cli] ERROR: No game found for "Sugar"\n')])
    await expect(unknown.source.read(game())).rejects.toThrow('No game found for "Sugar"')
    const signedOut = setUp([printed('', '[cli] ERROR: Login failed! Unable to check for EULAs.\n', 1)])
    await expect(signedOut.source.read(game())).rejects.toThrow('Login failed!')
    const silent = setUp([printed('')])
    await expect(silent.source.read(game())).rejects.toThrow("legendary didn't list any achievements.")
    const other = setUp([printed('{"account": "someone", "games_available": 3}\n')])
    await expect(other.source.read(game())).rejects.toThrow("legendary didn't list any achievements.")
    const slow = setUp([{ ...printed(''), code: 1, stopped: true }])
    await expect(slow.source.read(game())).rejects.toThrow('legendary took too long to answer.')
    const gone = setUp([], { run: async () => { throw new Error("Obsidian can't find legendary.exe.") } })
    await expect(gone.source.read(game())).rejects.toThrow("can't find legendary.exe")
  })

  it('starts one legendary at a time, however many games are asked about', async () => {
    const order: string[] = []
    const waiting: (() => void)[] = []
    const { source } = setUp([], {
      run: async (id) => {
        order.push(`start ${id}`)
        await new Promise<void>((done) => waiting.push(done))
        order.push(`end ${id}`)
        if (id === 'B') throw new Error('B went wrong.')
        return printed(JSON.stringify(ANSWER))
      }
    })
    const all = ['A', 'B', 'C'].map((appId) => source.read(game({ appId })).then((list) => list!.length, (err: Error) => err.message))
    for (let turn = 0; turn < 3; turn++) {
      await vi.waitFor(() => expect(waiting).toHaveLength(turn + 1))
      expect(order).toHaveLength(2 * turn + 1)
      waiting[turn]!()
    }
    // One that fails doesn't hold up the next.
    expect(await Promise.all(all)).toEqual([4, 'B went wrong.', 4])
    expect(order).toEqual(['start A', 'end A', 'start B', 'end B', 'start C', 'end C'])
  })

  it('says when legendary is too old, and then leaves it alone for a while', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const usage = "usage: legendary [-h] ...\nlegendary: error: argument <command>: invalid choice: 'achievements' (choose from 'activate', 'alias')\n"
    const { source, run } = setUp([printed('', usage, 2), printed(JSON.stringify(ANSWER))])
    await expect(source.read(game())).rejects.toThrow('too old to read Epic achievements')
    vi.setSystemTime(1_000_000 + 29 * 60_000)
    expect(await source.read(game())).toBeNull()
    expect(run).toHaveBeenCalledTimes(1)
    // It may have been updated meanwhile.
    vi.setSystemTime(1_000_000 + 31 * 60_000)
    expect(await source.read(game())).toHaveLength(4)
  })
})

describe('the way to legendary', () => {
  let root: string
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const setUpHelpers = (step: () => Promise<string> = async () => '') => {
    root = mkdtempSync(join(tmpdir(), 'obsidian-epic-achievements-'))
    const calls: { args: string[]; opts: Parameters<typeof run>[2] }[] = []
    const fakeRun = (async (_file, args, opts) => {
      calls.push({ args, opts })
      return printed(JSON.stringify(ANSWER))
    }) as typeof run
    const helpers = new Helpers(root, () => process.execPath, fakeRun, {
      step,
      saveFolders: async () => ({ profile: root, documents: root, savedGames: root, localAppData: root })
    })
    return { helpers, calls }
  }

  it("runs legendary's own command, with Obsidian's sign-in and a time limit", async () => {
    const { helpers, calls } = setUpHelpers()
    const result = await helpers.epicAchievements('Sugar')
    expect(epicAchievements(JSON.parse(result!.stdout))).toHaveLength(4)
    expect(calls).toEqual([
      { args: ['achievements', 'Sugar', '--json'], opts: { env: { LEGENDARY_CONFIG_PATH: join(root, 'legendary') }, timeoutMs: 45_000 } }
    ])
  })

  it('stays out of the way of a download', async () => {
    let release = (): void => {}
    let begun = (): void => {}
    const started = new Promise<void>((done) => { begun = done })
    const { helpers, calls } = setUpHelpers(async () => {
      begun()
      await new Promise<void>((done) => { release = done })
      return ''
    })
    mkdirSync(join(root, 'legendary', 'metadata'), { recursive: true })
    writeFileSync(join(root, 'legendary', 'metadata', 'G.json'), JSON.stringify({ app_name: 'G', metadata: { title: 'G', categories: [{ path: 'games' }] } }))
    const owned = (await helpers.scan('legendary')).find((g) => g.appId === 'G')!
    const job = (await helpers.prepareJob(owned, 'install', join(root, 'Games'))) as InProcessJob
    const running = job({ signal: new AbortController().signal, progress: () => {} }).catch(() => {}) // Nothing gets installed here.
    await started
    expect(await helpers.epicAchievements('G')).toBeNull()
    expect(calls).toEqual([])
    release()
    await running
    expect(await helpers.epicAchievements('G')).not.toBeNull()
  })
})
