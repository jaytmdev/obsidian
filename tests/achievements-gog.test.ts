/** GOG achievements, with GOG's server and gogdl replaced by stand-ins. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gogAchievements, GogSource, type GogDeps } from '../src/main/achievements/gog'
import { Gog } from '../src/main/stores/gog'
import type { Game } from '../src/shared/types'

const game = (extra: Partial<Game> = {}): Game => ({
  id: 'gog:1437060567', store: 'gog', appId: '1437060567', title: 'Butcher', installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})

/** An answer in the shape GOG's gameplay service gives, as the unofficial API documentation and other clients have it. */
const ANSWER = {
  total_count: 3,
  limit: 1000,
  page_token: '0',
  achievements_mode: 'all_visible',
  items: [
    {
      achievement_id: '48497841707623054', achievement_key: 'ACHIEVEMENT_NODEATH1', visible: true, name: 'Early Bird',
      description: 'Complete level 1 «after a long night» without dying',
      image_url_unlocked: 'https://images.gog.com/296efc79_gac_60.jpg', image_url_locked: 'https://images.gog.com/3af2d24d_gac_60.jpg',
      date_unlocked: null, rarity: 12.3, rarity_level_description: 'Rare', rarity_level_slug: 'rare'
    },
    {
      achievement_id: '48225958150521213', achievement_key: 'ACHIEVE_AVALANCHE', visible: false, name: 'Run like hell',
      description: 'Escape the collapsing mine without being crushed',
      image_url_unlocked: 'https://images.gog.com/0c541a40_gac_60.jpg', image_url_locked: 'http://images.gog.com/not-secure.jpg',
      date_unlocked: '2019-02-17T12:12:35+0000', rarity: 55
    },
    { achievement_key: 'ONLY_A_KEY', name: 'Keyed', date_unlocked: 'some day' }
  ]
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

interface Asked {
  url: string
  init: RequestInit
}

function setUp(answers: (() => Response | Promise<Response>)[], extra: Partial<GogDeps> = {}) {
  const asked: Asked[] = []
  const access = vi.fn(async () => ({ token: `token-${access.mock.calls.length}`, userId: '48628349957132247' }))
  const fetcher = (async (url: string, init: RequestInit) => {
    asked.push({ url, init })
    const next = answers.shift()
    if (!next) throw new Error('Nothing more was expected to be asked.')
    return next()
  }) as unknown as typeof fetch
  const source = new GogSource({ account: () => 'someone', access, fetch: fetcher, ...extra })
  return { source, asked, access }
}

afterEach(() => vi.useRealTimers())

describe("GOG's answer", () => {
  it('becomes a list of achievements', () => {
    expect(gogAchievements(ANSWER)).toEqual([
      {
        id: '48497841707623054', name: 'Early Bird', description: 'Complete level 1 «after a long night» without dying',
        icon: 'https://images.gog.com/296efc79_gac_60.jpg', iconLocked: 'https://images.gog.com/3af2d24d_gac_60.jpg',
        hidden: undefined, unlocked: false, unlockedAt: undefined, rarity: 12.3
      },
      {
        id: '48225958150521213', name: 'Run like hell', description: 'Escape the collapsing mine without being crushed',
        icon: 'https://images.gog.com/0c541a40_gac_60.jpg', iconLocked: undefined,
        hidden: true, unlocked: true, unlockedAt: Date.UTC(2019, 1, 17, 12, 12, 35), rarity: 55
      },
      // Unlocked at a time Obsidian can't read is still unlocked.
      { id: 'ONLY_A_KEY', name: 'Keyed', description: undefined, icon: undefined, iconLocked: undefined, hidden: undefined, unlocked: true, unlockedAt: undefined, rarity: undefined }
    ])
  })

  it('is nothing when it is something else', () => {
    expect(gogAchievements({ total_count: 0, items: [] })).toEqual([])
    for (const other of [null, 'text', [], {}, { items: 'none' }, { error: 'unauthorized' }]) expect(gogAchievements(other)).toBeNull()
    expect(gogAchievements({ items: [null, 5, 'x', { name: 'No id' }, { achievement_id: 'a' }] })).toEqual([
      { id: 'a', name: 'a', description: undefined, icon: undefined, iconLocked: undefined, hidden: undefined, unlocked: false, unlockedAt: undefined, rarity: undefined }
    ])
  })
})

describe('asking GOG', () => {
  it('asks for the game and the user with the sign-in Obsidian has', async () => {
    const { source, asked, access } = setUp([() => json(ANSWER)])
    const list = await source.read(game(), 'de')
    expect(list).toHaveLength(3)
    expect(asked).toHaveLength(1)
    expect(asked[0]!.url).toBe('https://gameplay.gog.com/clients/1437060567/users/48628349957132247/achievements')
    expect(asked[0]!.init.headers).toEqual({ Authorization: 'Bearer token-1', 'X-Gog-Lc': 'de-DE' })
    // Time-limited, and never sent on to another address with the sign-in in hand.
    expect(asked[0]!.init.signal).toBeInstanceOf(AbortSignal)
    expect(asked[0]!.init.redirect).toBe('error')
    expect(access).toHaveBeenCalledTimes(1)
  })

  it('only answers for GOG games with GOG ids', () => {
    const { source } = setUp([])
    expect(source.covers(game())).toBe(true)
    expect(source.covers(game({ store: 'steam' }))).toBe(false)
    expect(source.covers(game({ appId: '1/../../users/2' }))).toBe(false)
    expect(source.covers(game({ appId: '' }))).toBe(false)
  })

  it('asks nobody while signed out', async () => {
    let account: string | null = null
    const { source, asked, access } = setUp([() => json(ANSWER)], { account: () => account })
    expect(await source.read(game(), 'en')).toBeNull()
    expect(asked).toEqual([])
    expect(access).not.toHaveBeenCalled()
    account = 'someone'
    expect(await source.read(game(), 'en')).toHaveLength(3)
  })

  it("never asks with another account's sign-in", async () => {
    let account: string | null = 'first'
    const { source, asked, access } = setUp([() => json(ANSWER), () => json(ANSWER), () => json(ANSWER)], { account: () => account })
    await source.read(game(), 'en')
    account = 'second' // Signed out and in again on the Accounts page, with nothing read in between.
    await source.read(game(), 'en')
    account = null
    await source.read(game(), 'en')
    account = 'second'
    await source.read(game(), 'en')
    expect(access).toHaveBeenCalledTimes(3)
    expect(asked.map((a) => (a.init.headers as Record<string, string>)['Authorization'])).toEqual(['Bearer token-1', 'Bearer token-2', 'Bearer token-3'])
  })

  it('asks gogdl once for two games opened together', async () => {
    const { source, access } = setUp([() => json(ANSWER), () => json({ items: [] })])
    const both = await Promise.all([source.read(game(), 'en'), source.read(game({ id: 'gog:2', appId: '2' }), 'en')])
    expect(both.map((list) => list!.length)).toEqual([3, 0])
    expect(access).toHaveBeenCalledTimes(1)
  })

  it("keeps a sign-in for a while, so gogdl isn't started every minute", async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { source, access, asked } = setUp([() => json(ANSWER), () => json(ANSWER), () => json(ANSWER)])
    await source.read(game(), 'en')
    vi.setSystemTime(1_000_000 + 19 * 60_000)
    await source.read(game(), 'en')
    expect(access).toHaveBeenCalledTimes(1)
    vi.setSystemTime(1_000_000 + 21 * 60_000)
    await source.read(game(), 'en')
    expect(access).toHaveBeenCalledTimes(2)
    expect(asked.map((a) => (a.init.headers as Record<string, string>)['Authorization'])).toEqual(['Bearer token-1', 'Bearer token-1', 'Bearer token-2'])
  })

  it('renews a sign-in that was turned down, once', async () => {
    const renewed = setUp([() => json({ error: 'unauthorized' }, 401), () => json(ANSWER)])
    expect(await renewed.source.read(game(), 'en')).toHaveLength(3)
    expect(renewed.access).toHaveBeenCalledTimes(2)
    expect((renewed.asked[1]!.init.headers as Record<string, string>)['Authorization']).toBe('Bearer token-2')

    const refused = setUp([() => json({}, 401), () => json({}, 403), () => json(ANSWER)])
    await expect(refused.source.read(game(), 'en')).rejects.toThrow('GOG turned the sign-in down')
    expect(refused.asked).toHaveLength(2)
  })

  it('takes a game GOG does not know for one without achievements', async () => {
    const { source } = setUp([() => json({ error: 'not_found' }, 404)])
    expect(await source.read(game(), 'en')).toEqual([])
  })

  it('fails, so that the last list stays, when GOG is in trouble or out of reach', async () => {
    const broken = setUp([() => json({ error: 'oops' }, 500)])
    await expect(broken.source.read(game(), 'en')).rejects.toThrow('GOG answered with error 500.')
    const nonsense = setUp([() => new Response('<html>Please sign in</html>'), () => json({ items: 'none' })])
    await expect(nonsense.source.read(game(), 'en')).rejects.toThrow("GOG's answer had no achievements in it.")
    await expect(nonsense.source.read(game(), 'en')).rejects.toThrow("GOG's answer had no achievements in it.")
    const offline = setUp([() => { throw new TypeError('fetch failed') }])
    await expect(offline.source.read(game(), 'en')).rejects.toThrow("The store couldn't be reached, or took too long to answer.")
    const slow = setUp([() => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }])
    await expect(slow.source.read(game(), 'en')).rejects.toThrow("The store couldn't be reached, or took too long to answer.")
    // The time runs out in the middle of the answer.
    const stalls = setUp([() => new Response(new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    }))])
    await expect(stalls.source.read(game(), 'en')).rejects.toThrow("The store couldn't be reached, or took too long to answer.")
    const noTool = setUp([], { access: async () => { throw new Error("Obsidian can't find gogdl.exe.") } })
    await expect(noTool.source.read(game(), 'en')).rejects.toThrow("can't find gogdl.exe")
  })

  it('stops reading an answer that is far too long', async () => {
    const huge = setUp([() => new Response('x'.repeat(5 * 1024 * 1024))])
    await expect(huge.source.read(game(), 'en')).rejects.toThrow('far too long')
  })

  it('sends nothing with a sign-in that could not be one', async () => {
    for (const access of [
      { token: 'fine', userId: '12/../34' },
      { token: 'two\r\nlines', userId: '12' },
      { token: '', userId: '12' }
    ]) {
      const { source, asked } = setUp([() => json(ANSWER)], { access: async () => access })
      await expect(source.read(game(), 'en')).rejects.toThrow("GOG's sign-in made no sense")
      expect(asked).toEqual([])
    }
  })
})

describe('the sign-in Obsidian already has', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const gogWith = (stdout: string, stderr = '') => {
    dir = mkdtempSync(join(tmpdir(), 'obsidian-gog-achievements-'))
    const calls: string[][] = []
    const gog = new Gog({
      dir,
      exec: async (args) => {
        calls.push(args)
        return { code: 0, stdout, stderr }
      },
      fetch: (async () => { throw new Error('Nothing is asked of GOG for this.') }) as unknown as typeof fetch,
      runSteps: async () => []
    })
    return { gog, calls }
  }

  it('comes from gogdl, which renews it by itself', async () => {
    const { gog, calls } = gogWith(JSON.stringify({ access_token: 'abc_DEF-123', user_id: 48628349957132247n.toString(), refresh_token: 'kept by gogdl' }))
    expect(await gog.access()).toEqual({ token: 'abc_DEF-123', userId: '48628349957132247' })
    expect(calls).toEqual([['--auth-config-path', join(dir, 'auth.json'), 'auth']])
  })

  it('is refused when gogdl has none, so that nothing is asked', async () => {
    await expect(gogWith('{}').gog.access()).rejects.toThrow('Your GOG sign-in has expired')
    await expect(gogWith('', '[AUTH] ERROR: Failed to refresh credentials').gog.access()).rejects.toThrow("Obsidian couldn't reach GOG")
  })
})
