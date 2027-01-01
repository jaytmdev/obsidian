import { describe, expect, it } from 'vitest'
import type { ScannedGame, Task } from '../src/shared/types'
import { mergeScans, toGame } from '../src/main/library'
import {
  extractAmazonCode, extractEpicCode, finalError, lastErrorLine, parseProgress, parseRegQuery, parseVdf, splitArgs,
  vdfNode, vdfString
} from '../src/main/parse'
import { isRunningFrom } from '../src/main/sessions'
import { taskArgs } from '../src/main/stores/helpers'
import { TaskQueue } from '../src/main/tasks'

describe('parsers', () => {
  it('reads nested VDF with escaped paths and mixed-case keys', () => {
    const vdf = parseVdf('"Root"\n{\n "0"\n {\n  "Path" "D:\\\\Games\\\\Steam"\n  "label" ""\n }\n}')
    expect(vdfString(vdfNode(vdf, 'root', '0'), 'PATH')).toBe('D:\\Games\\Steam')
    expect(vdfString(vdfNode(vdf, 'root', '0'), 'label')).toBe('')
  })

  it('reads reg query output, including names with spaces and empty data', () => {
    const out = parseRegQuery(
      'HKEY_LOCAL_MACHINE\\X\\1\r\n    gameName    REG_SZ    A  Game\r\n    launch Param    REG_SZ    \r\n\r\nHKEY_LOCAL_MACHINE\\X\\2\r\n    id    REG_DWORD    0x10\r\n'
    )
    expect(out['HKEY_LOCAL_MACHINE\\X\\1']).toEqual({ gamename: 'A  Game', 'launch param': '' })
    expect(Number(out['HKEY_LOCAL_MACHINE\\X\\2']!['id'])).toBe(16)
  })

  it('splits arguments with quotes', () => {
    expect(splitArgs('-w "C:\\My Mods" --name="a b" ""')).toEqual(['-w', 'C:\\My Mods', '--name=a b', ''])
    expect(splitArgs('   ')).toEqual([])
  })

  it('reads the latest progress figures in a chunk', () => {
    expect(
      parseProgress(
        '= Progress: 1.50% (3/200), Running for 00:00:10, ETA: 00:12:30\n - Downloaded: 12.25 MiB, Written: 20 MiB\n + Download\t- 8.40 MiB/s (raw)\n= Progress: 2.00% (4/200), ETA: 00:12:00'
      )
    ).toEqual({ percent: 2, eta: '00:12:00', downloadedMiB: 12.25, speedMiB: 8.4 })
  })

  it('takes sign-in codes in the forms people paste', () => {
    const code = '0123456789abcdef0123456789abcdef'
    expect(extractEpicCode(`{"redirectUrl":"x","authorizationCode":"${code}"}`)).toBe(code)
    expect(extractEpicCode(` ${code} `)).toBe(code)
    expect(extractEpicCode('--delete')).toBeNull()
    expect(extractAmazonCode('https://www.amazon.com/?openid.oa2.authorization_code=ABCdef123')).toBe('ABCdef123')
    expect(extractAmazonCode('https://www.amazon.com/')).toBeNull()
  })

  it('notices when a tool stops on an error, but not one it recovered from', () => {
    expect(finalError('[cli] INFO: a\n[cli] ERROR: Login failed!\n')).toBe('Login failed!')
    expect(finalError('[cli] ERROR: hash mismatch\n[cli] INFO: Repaired\n')).toBeUndefined()
    expect(finalError('')).toBeUndefined()
  })

  it('explains real failures from legendary 0.21.1', () => {
    const crash = (error: string): string =>
      `Traceback (most recent call last):\n  File "cli.py", line 3262, in <module>\n${error}\n[PYI-6012:ERROR] Failed to execute script 'cli' due to unhandled exception!\n`
    expect(lastErrorLine(crash('ValueError: No saved credentials'))).toMatch(/signed out/)
    expect(lastErrorLine(crash('ValueError: Bad manifest'))).toBe('ValueError: Bad manifest')
    expect(
      lastErrorLine(
        '[EPCAPI] ERROR: Login to EGS API failed with errorCode: errors.com.epicgames.account.oauth.authorization_code_not_found\n[cli] ERROR: Login attempt failed, please see log for details.\n'
      )
    ).toMatch(/expired or was already used/)
    expect(finalError('[cli] ERROR: Game X not installed, cannot uninstall!')).toBe('Game X not installed, cannot uninstall!')
  })

  it('finds the error in tool output', () => {
    expect(lastErrorLine('[cli] INFO: hi\n[cli] ERROR: Disk full\n[cli] INFO: bye')).toBe('Disk full')
  })
})

describe('library', () => {
  const base: ScannedGame = { id: 'epic:A', store: 'epic', appId: 'A', title: 'A', installed: false }

  it('keeps account art but leaves the Epic client in charge of its own install', () => {
    const owned = { ...base, helper: 'legendary' as const, cover: 'https://x/c.jpg' }
    const client = { ...base, installed: true, launchUri: 'com.epicgames.launcher://a' }
    for (const order of [[owned, client], [client, owned]]) {
      const merged = mergeScans(order).get('epic:A')!
      expect(merged).toMatchObject({ installed: true, cover: 'https://x/c.jpg', launchUri: client.launchUri })
      expect(merged.helper).toBeUndefined()
    }
  })

  it('offers to take over a game only when an account owns it, and wins once it has', () => {
    const owned = { ...base, helper: 'legendary' as const }
    const client = { ...base, installed: true, launchUri: 'x' }
    for (const order of [[owned, client], [client, owned]]) {
      expect(mergeScans(order).get('epic:A')!.adoptBy).toBe('legendary')
    }
    expect(mergeScans([client]).get('epic:A')!.adoptBy).toBeUndefined()
    for (const order of [[{ ...owned, installed: true }, client], [client, { ...owned, installed: true }]]) {
      expect(mergeScans(order).get('epic:A')).toMatchObject({ helper: 'legendary', adoptBy: undefined })
    }
  })

  it("goes by the store's update time, and by Obsidian's own when there is none", () => {
    expect(toGame(base, { updatedAt: 5 }).updatedAt).toBe(5)
    expect(toGame({ ...base, updatedAt: 9 }, { updatedAt: 5 }).updatedAt).toBe(9)
  })

  it("prefers the user's own details, and goes back to the store's without them", () => {
    const store = { ...base, cover: 'c', hero: 'h', logo: 'l', developer: 'Dev', description: 'Text', genres: ['RPG'], releasedAt: 86_400_000 }
    const own = { cover: 'C', hero: 'H', logo: 'L', developer: 'Me', description: 'Mine', genres: ['Puzzle'], releasedAt: 0 }
    expect(toGame(store, own)).toMatchObject({ ...own, custom: ['cover', 'hero', 'logo', 'developer', 'description', 'genres', 'releasedAt'] })
    const { id: _id, store: _store, ...shown } = store
    for (const none of [{}, { cover: '', hero: '', logo: '', genres: [] }]) expect(toGame(store, none)).toMatchObject({ ...shown, custom: [] })
    expect(toGame(store, { genres: ['Puzzle'] })).toMatchObject({ developer: 'Dev', custom: ['genres'] })
    expect(toGame({ ...base, store: 'manual', cover: 'c' }, {}).custom).toEqual(['cover'])
  })

  it('checks unchecked Epic files before updating them', () => {
    const game = { helper: 'legendary' as const, appId: 'x', title: 'X' }
    expect(taskArgs(game, 'update')).toContain('update')
    expect(taskArgs({ ...game, unchecked: true }, 'update')).toContain('--repair-and-update')
  })

  it('prefers playtime reported by the store', () => {
    expect(toGame({ ...base, storePlaytimeMin: 90 }, { playtimeMin: 5 }).playtimeMin).toBe(90)
    expect(toGame(base, { playtimeMin: 5 }).playtimeMin).toBe(5)
    // Obsidian's own count is to the second. A store's is in minutes, and says so.
    expect(toGame(base, { playtimeMin: 5, playtimeSec: 359 })).toMatchObject({ playtimeMin: 5, playtimeSec: 359 })
    expect(toGame(base, { playtimeMin: 9, playtimeSec: 359 })).toMatchObject({ playtimeMin: 9, playtimeSec: 540 })
    // What a store once said still counts when it has forgotten, and whoever counted most is believed.
    expect(toGame({ ...base, storePlaytimeMin: 0 }, { storePlaytimeMin: 90 })).toMatchObject({ playtimeMin: 90, playtimeFromStore: true })
    expect(toGame(base, { storePlaytimeMin: 90 }).playtimeMin).toBe(90)
    expect(toGame({ ...base, storePlaytimeMin: 1 }, { playtimeSec: 359 })).toMatchObject({ playtimeMin: 5, playtimeSec: 359 })
    expect(toGame(base, {})).not.toHaveProperty('playtimeFromStore')
    expect(toGame({ ...base, storePlaytimeMin: 90 }, { playtimeSec: 7 })).toMatchObject({ playtimeMin: 90, playtimeSec: 5400, playtimeFromStore: true })
  })

  it('matches running programs by folder, not by name prefix', () => {
    const game = { store: 'gog' as const, installPath: 'C:\\Games\\Foo' }
    expect(isRunningFrom(['c:\\games\\foo\\bin\\foo.exe'], game)).toBe(true)
    expect(isRunningFrom(['c:\\games\\foo 2\\foo.exe'], game)).toBe(false)
  })

  it('refuses jobs a store cannot do', () => {
    expect(() => taskArgs({ helper: 'nile', appId: 'x', title: 'X' }, 'sync')).toThrow()
    expect(() => taskArgs({ helper: 'legendary', appId: 'x', title: 'X' }, 'install')).toThrow(/folder/)
  })
})

describe('task queue', () => {
  const script = (code: string) => async () => ({ file: process.execPath, args: ['-e', code] })
  const until = async (check: () => boolean): Promise<void> => {
    const end = Date.now() + 15_000
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  it('runs jobs one at a time and reports progress', async () => {
    const finished: string[] = []
    let mostRunning = 0
    const q = new TaskQueue({
      command: script('console.error("Progress: 42.00% ETA: 00:00:05"); setTimeout(()=>{}, 150)'),
      onChange: (l) => { mostRunning = Math.max(mostRunning, l.filter((t) => t.status === 'running').length) },
      onFinished: (t: Task) => void finished.push(t.gameId)
    })
    q.add('a', 'A', 'install')
    q.add('b', 'B', 'install')
    expect(() => q.add('a', 'A', 'install')).toThrow(/already/)
    await until(() => finished.length === 2)
    expect(finished).toEqual(['a', 'b'])
    expect(mostRunning).toBe(1)
  })

  it('fails a job whose tool claims success but whose result is wrong', async () => {
    const q = new TaskQueue({
      command: script('console.log("[cli] ERROR: Not owned")'),
      onChange: () => {},
      onFinished: async (_t: Task, output: string) => { throw new Error(output.trim()) }
    })
    const t = q.add('a', 'A', 'install')
    await until(() => t.status === 'failed')
    expect(t.error).toBe('[cli] ERROR: Not owned')
  })

  it('surfaces the tool error on failure', async () => {
    const q = new TaskQueue({
      command: script('console.error("[cli] ERROR: Not enough space"); process.exit(3)'),
      onChange: () => {}, onFinished: () => {}
    })
    const t = q.add('a', 'A', 'install')
    await until(() => t.status === 'failed')
    expect(t.error).toBe('Not enough space')
  })

  it('runs its own work, refuses to pause it, and records the result before finishing', async () => {
    let release = (): void => {}
    let recorded = false
    const q = new TaskQueue({
      command: async () => () => new Promise<void>((r) => { release = r }),
      onChange: () => {},
      onFinished: async (t: Task) => {
        expect(t.status).toBe('running')
        recorded = true
      }
    })
    const t = q.add('a', 'A', 'uninstall')
    await new Promise((r) => setTimeout(r, 20))
    expect(() => q.pause(t.id)).toThrow(/can't be paused/)
    release()
    await until(() => t.status === 'done')
    expect(recorded).toBe(true)
  })

  it('pauses by stopping the process, then resumes', async () => {
    let quick = false
    const q = new TaskQueue({
      command: () => script(quick ? '' : 'console.log("Progress: 10.00"); setInterval(()=>{}, 1000)')(),
      onChange: () => {}, onFinished: () => {}
    })
    const t = q.add('a', 'A', 'install')
    await until(() => t.percent === 10)
    q.pause(t.id)
    expect(t.status).toBe('paused')
    quick = true
    q.resume(t.id)
    await until(() => t.status === 'done')
  })
})
