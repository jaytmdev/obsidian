/** Achievements: Steam's files, the cache, what counts as news, and how it is told and shown. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Achievement, AchievementsChange, Game } from '../src/shared/types'

const made = vi.hoisted(() => ({ images: [] as Buffer[] }))
vi.mock('electron', () => ({
  Notification: class {},
  nativeImage: {
    createFromBuffer: (bytes: Buffer) => {
      made.images.push(bytes)
      return { isEmpty: () => bytes.length < 4, bytes }
    }
  }
}))

const { AchievementCache, readEntry } = await import('../src/main/achievements/cache')
const { announce, trackAchievements } = await import('../src/main/achievements')
const { kvNode, kvNumber, kvText, readKv, KV_MAX_BYTES } = await import('../src/main/achievements/kv')
const { ACHIEVEMENTS_MAX, httpsAddress, newUnlocks, storeTime, summarise, tidyList } = await import('../src/main/achievements/model')
const { ask, fetchIcon } = await import('../src/main/achievements/net')
const { steamAchievements, SteamSource } = await import('../src/main/achievements/steam')
const { steamUser } = await import('../src/main/stores/steam')
const { AchievementTracker, ASK_EVERY_MS, LAST_LOOK_AFTER_MS, LOOK_EVERY_MS } = await import('../src/main/achievements/tracker')
const { checkSettings, complete } = await import('../src/main/data')
const { achievementMessages, achievementNotice } = await import('../src/main/notify')
const { AchievementList } = await import('../src/renderer/src/Achievements')
const { filterAchievements, FIRST_CARDS, highlights, orderAchievements, pictureOf, share } = await import('../src/renderer/src/achievement-list')
const { setLanguage } = await import('../src/shared/i18n')

type Source = import('../src/main/achievements/model').AchievementSource

/**
 * Binary KeyValues, written out the way Steam does: a type byte, the key as text ending on a zero
 * byte, then the value. 0 opens a node that 8 closes, 1 is text, 2 a 32-bit number, 3 a float and
 * 7 a 64-bit number, all little-endian. A file is one node and a last 8.
 */
const z = (text: string): Buffer => Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0])])
const node = (name: string, ...children: Buffer[]): Buffer => Buffer.concat([Buffer.from([0]), z(name), ...children, Buffer.from([8])])
const text = (name: string, value: string): Buffer => Buffer.concat([Buffer.from([1]), z(name), z(value)])
const int = (name: string, value: number): Buffer => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value >>> 0)
  return Buffer.concat([Buffer.from([2]), z(name), bytes])
}
const tree = (...top: Buffer[]): Buffer => Buffer.concat([...top, Buffer.from([8])])

/** One achievement as UserGameStatsSchema has it, under the number of its bit. */
const bit = (n: number, id: string, display: Buffer[]): Buffer =>
  node(String(n), text('name', id), int('bit', n), node('display', ...display))

const HASH = 'a'.repeat(40)
/** A game with two rows of achievements and a stat that counts something. */
const schemaBytes = (): Buffer =>
  tree(
    node('480',
      text('gamename', 'Spacewar'),
      text('version', '12'),
      node('stats',
        node('1',
          text('type', '4'),
          text('id', '1'),
          node('bits',
            bit(0, 'ACH_WIN', [
              node('name', text('english', 'Winner'), text('german', 'Gewinner'), text('token', 'NEW_ACHIEVEMENT_1_0_NAME')),
              node('desc', text('english', 'Win one game.'), text('german', 'Gewinne ein Spiel.')),
              text('hidden', '0'),
              text('icon', `${HASH}.jpg`),
              text('icon_gray', `${'b'.repeat(40)}.jpg`)
            ]),
            bit(1, 'ACH_SECRET', [
              node('name', text('english', 'The Twist')),
              node('desc', text('english', 'See how it ends.')),
              text('hidden', '1'),
              text('icon', 'c'.repeat(40)),
              text('icon_gray', '../../evil.jpg')
            ]),
            bit(31, 'ACH_LAST', [text('name', 'Last Bit'), int('hidden', 0)])
          )
        ),
        node('2', text('type', '1'), text('name', 'games_played'), int('default', 0), node('display', text('name', 'Games played'))),
        node('3',
          int('type_int', 4),
          node('bits', bit(2, 'ACH_TRAVEL', [node('name', text('token', 'X'), text('french', 'Voyageur')), node('desc', text('french', 'Loin.'))]))
        )
      )
    )
  )

/** What one user has: a row of bits for each group, and the time each bit was set, in seconds. */
const statsBytes = (first: number, times: Record<number, number>, third = 0): Buffer =>
  tree(
    node('cache',
      int('crc', 0x12345678),
      int('PendingChanges', 0),
      node('1', int('data', first), node('AchievementTimes', ...Object.entries(times).map(([n, at]) => int(n, at)))),
      node('2', int('data', 7)),
      node('3', int('data', third), node('AchievementTimes'))
    )
  )

const game = (extra: Partial<Game> = {}): Game => ({
  id: 'steam:480', store: 'steam', appId: '480', title: 'Spacewar', installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})

const ach = (id: string, extra: Partial<Achievement> = {}): Achievement => ({
  id, name: id, description: undefined, icon: undefined, iconLocked: undefined, hidden: undefined, unlocked: false,
  unlockedAt: undefined, rarity: undefined, ...extra
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-achievements-'))
  made.images = []
  setLanguage('en', 'en-US')
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

describe('the reader of binary KeyValues', () => {
  it('reads a file spelt out byte by byte', () => {
    // Node "cache" { int "crc" = 0x12345678, text "A" = "b" }, then the end of the tree.
    const bytes = Buffer.from([
      0x00, 0x63, 0x61, 0x63, 0x68, 0x65, 0x00,
      0x02, 0x63, 0x72, 0x63, 0x00, 0x78, 0x56, 0x34, 0x12,
      0x01, 0x41, 0x00, 0x62, 0x00,
      0x08,
      0x08
    ])
    expect(readKv(bytes)).toEqual({ cache: { crc: 0x12345678, a: 'b' } })
    // The same place other tools read the checksum from, which shows the layout is the one they know.
    expect(bytes.readUInt32LE(12)).toBe(0x12345678)
  })

  it('reads every kind of value, with keys in small letters', () => {
    const float = Buffer.alloc(4)
    float.writeFloatLE(1.5)
    const big = Buffer.alloc(8)
    big.writeBigUInt64LE(76561198000000000n)
    const negative = Buffer.alloc(8)
    negative.writeBigInt64LE(-5n)
    const bytes = tree(
      node('Top',
        text('Name', 'Größe ✓'),
        int('Number', -2),
        Buffer.concat([Buffer.from([3]), z('float'), float]),
        Buffer.concat([Buffer.from([4]), z('pointer'), Buffer.from([1, 0, 0, 0])]),
        Buffer.concat([Buffer.from([5]), z('wide'), Buffer.from('hé', 'utf16le'), Buffer.from([0, 0])]),
        Buffer.concat([Buffer.from([6]), z('color'), Buffer.from([2, 0, 0, 0])]),
        Buffer.concat([Buffer.from([7]), z('id'), big]),
        Buffer.concat([Buffer.from([10]), z('signed'), negative]),
        Buffer.concat([Buffer.from([0]), z('other end'), Buffer.from([11])])
      )
    )
    expect(readKv(bytes)).toEqual({
      top: {
        name: 'Größe ✓', number: -2, float: 1.5, pointer: 1, wide: 'hé', color: 2, id: '76561198000000000', signed: '-5', 'other end': {}
      }
    })
  })

  it('finds values by their path, whatever kind Steam wrote them as', () => {
    const kv = readKv(tree(node('a', node('b', text('n', '12'), int('m', 3), text('word', 'x'), text('empty', '')))))!
    expect(kvNumber(kvNode(kv, 'a', 'b'), 'n')).toBe(12)
    expect(kvText(kvNode(kv, 'a', 'b'), 'm')).toBe('3')
    expect(kvNumber(kvNode(kv, 'a', 'b'), 'word')).toBeUndefined()
    expect(kvText(kvNode(kv, 'a', 'b'), 'empty')).toBeUndefined()
    expect(kvNode(kv, 'a', 'b', 'n')).toBeUndefined()
    expect(kvNode(kv, 'a', 'missing', 'deeper')).toBeUndefined()
    expect(kvText(kvNode(kv, 'a'), 'b')).toBeUndefined()
  })

  it('takes a file without its last end mark, and ignores what follows the tree', () => {
    const whole = statsBytes(1, { 0: 100 })
    expect(readKv(whole.subarray(0, -1))).toEqual(readKv(whole))
    expect(readKv(Buffer.concat([whole, Buffer.from('anything at all')]))).toEqual(readKv(whole))
  })

  it('gives nothing for a file that was cut short, wherever the cut is', () => {
    const whole = schemaBytes()
    for (let length = 0; length < whole.length - 1; length++) {
      expect(readKv(whole.subarray(0, length)), `cut at ${length}`).toBeNull()
    }
    expect(readKv(whole)).not.toBeNull()
  })

  it('never throws on bytes that are no such file', () => {
    // The same "random" bytes at every run.
    let seed = 42
    const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 16
    for (let round = 0; round < 3000; round++) {
      const junk = Buffer.from(Array.from({ length: next() % 200 }, () => next() & 0xff))
      expect(() => readKv(junk)).not.toThrow()
    }
    expect(readKv(Buffer.alloc(0))).toBeNull()
    expect(readKv(Buffer.from('not a stats file'))).toBeNull()
    expect(readKv(Buffer.concat([Buffer.from([9]), z('unknown type'), Buffer.from([8])]))).toBeNull()
    expect(readKv(Buffer.from([2, 0x61, 0, 1, 2]))).toBeNull() // A number with only two of its four bytes.
    expect(readKv(Buffer.from([1, 0x61, 0, 0x62]))).toBeNull() // Text that never ends.
    expect(readKv(Buffer.from([5, 0x61, 0, 0x62, 0, 0x63]))).toBeNull()
  })

  it('gives up on a file made to exhaust it', () => {
    // Ten thousand nodes inside each other, each one two bytes.
    const deep = Buffer.concat([Buffer.alloc(20_000), Buffer.alloc(10_001, 8)])
    expect(readKv(deep)).toBeNull()
    // And more values side by side than any real file has.
    const wide = Buffer.concat([Buffer.from([0, 0x61, 0]), Buffer.alloc(600_000 * 3, Buffer.from([1, 0, 0])), Buffer.from([8, 8])])
    expect(readKv(wide)).toBeNull()
    expect(readKv(Buffer.alloc(KV_MAX_BYTES + 1, 8))).toBeNull()
  })

  it('keeps keys that are names of every object as plain keys', () => {
    const kv = readKv(tree(node('__proto__', text('polluted', 'yes')), node('constructor', text('a', 'b'))))!
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(kvText(kvNode(kv, '__proto__'), 'polluted')).toBe('yes')
    expect(kvNode(kv, 'tostring')).toBeUndefined()
    expect(kvNode(kv, 'hasownproperty')).toBeUndefined()
  })
})

describe("Steam's files", () => {
  const schema = (): NonNullable<ReturnType<typeof readKv>> => readKv(schemaBytes())!

  it('puts what there is to unlock together with what the user has', () => {
    const stats = readKv(statsBytes(0b1 | (1 << 31), { 0: 1_700_000_000, 31: 0 }, 0b100))
    const list = steamAchievements('480', schema(), stats, 'en')
    expect(list.map((a) => a.id)).toEqual(['ACH_WIN', 'ACH_SECRET', 'ACH_LAST', 'ACH_TRAVEL'])
    expect(list[0]).toEqual({
      id: 'ACH_WIN', name: 'Winner', description: 'Win one game.', hidden: undefined, unlocked: true, unlockedAt: 1_700_000_000_000,
      icon: `https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/480/${HASH}.jpg`,
      iconLocked: `https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/480/${'b'.repeat(40)}.jpg`,
      rarity: undefined
    })
    // Hidden and locked. A hash without its ending gets one, and a name that leads elsewhere gets no picture.
    expect(list[1]).toMatchObject({ name: 'The Twist', hidden: true, unlocked: false, unlockedAt: undefined, iconLocked: undefined })
    expect(list[1]!.icon).toBe(`https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/480/${'c'.repeat(40)}.jpg`)
    // The highest bit, unlocked at a time Steam didn't keep.
    expect(list[2]).toMatchObject({ id: 'ACH_LAST', name: 'Last Bit', unlocked: true, unlockedAt: undefined })
    // A second row of bits, in a schema of the older kind. No English, so the one language it has.
    expect(list[3]).toMatchObject({ id: 'ACH_TRAVEL', name: 'Voyageur', description: 'Loin.', unlocked: true })
  })

  it('names them in the language Obsidian is in, or else in English', () => {
    expect(steamAchievements('480', schema(), null, 'de')[0]).toMatchObject({ name: 'Gewinner', description: 'Gewinne ein Spiel.' })
    expect(steamAchievements('480', schema(), null, 'it')[0]).toMatchObject({ name: 'Winner', description: 'Win one game.' })
  })

  it('shows everything as locked when Steam has nothing about the user', () => {
    const list = steamAchievements('480', schema(), null, 'en')
    expect(list).toHaveLength(4)
    expect(list.some((a) => a.unlocked || a.unlockedAt)).toBe(false)
    // A time alone doesn't unlock anything: the bits say what is unlocked.
    const onlyTimes = steamAchievements('480', schema(), readKv(statsBytes(0, { 0: 1_700_000_000 })), 'en')
    expect(onlyTimes[0]).toMatchObject({ unlocked: false, unlockedAt: undefined })
  })

  it('finds nothing in files that are something else', () => {
    expect(steamAchievements('480', readKv(tree(node('x', text('a', 'b'))))!, null, 'en')).toEqual([])
    expect(steamAchievements('480', readKv(statsBytes(1, {}))!, readKv(schemaBytes()), 'en')).toEqual([])
    // Bits that can't be bits, and an achievement without a name.
    const odd = readKv(tree(node('480', node('stats', node('1', node('bits',
      node('32', text('name', 'TOO_HIGH')), node('x', text('name', 'NOT_A_NUMBER')), node('3', text('nothing', 'here')), node('4', text('name', 'FINE'))
    ))))))!
    expect(steamAchievements('480', odd, null, 'en').map((a) => a.id)).toEqual(['FINE'])
  })

  describe('read from a Steam folder', () => {
    const put = (name: string, bytes: Buffer): string => {
      const file = join(dir, 'appcache', 'stats', name)
      mkdirSync(join(dir, 'appcache', 'stats'), { recursive: true })
      writeFileSync(file, bytes)
      return file
    }
    const source = (user: string | null = '12345', steam: string | null = 'here'): InstanceType<typeof SteamSource> =>
      new SteamSource({ findSteam: async () => (steam === 'here' ? dir : steam), user: async () => user })

    it('reads the signed-in user, and only Steam games with a number', async () => {
      put('UserGameStatsSchema_480.bin', schemaBytes())
      put('UserGameStats_12345_480.bin', statsBytes(1, { 0: 1_700_000_000 }))
      put('UserGameStats_999_480.bin', statsBytes(0b11, { 0: 5, 1: 6 }))
      const steam = source()
      expect(steam.covers(game())).toBe(true)
      expect(steam.covers(game({ store: 'gog' }))).toBe(false)
      expect(steam.covers(game({ appId: '..\\x' }))).toBe(false)
      const list = await steam.read(game(), 'en')
      expect(list!.filter((a) => a.unlocked).map((a) => a.id)).toEqual(['ACH_WIN'])
      expect((await source('999').read(game(), 'en'))!.filter((a) => a.unlocked)).toHaveLength(2)
    })

    it('knows nothing of a game Steam has no files for, or without Steam', async () => {
      expect(await source().read(game(), 'en')).toBeNull()
      expect(await source('12345', null).read(game(), 'en')).toBeNull()
      expect(await source().stamp(game(), 'en')).toContain('-')
      expect(await source('12345', null).stamp(game(), 'en')).toBe('')
    })

    it('shows all as locked without a user or a record of theirs', async () => {
      put('UserGameStatsSchema_480.bin', schemaBytes())
      expect((await source().read(game(), 'en'))!.every((a) => !a.unlocked)).toBe(true)
      expect((await source(null).read(game(), 'en'))!.every((a) => !a.unlocked)).toBe(true)
      expect((await source('../1').read(game(), 'en'))!.every((a) => !a.unlocked)).toBe(true)
    })

    it('says so rather than guess when Steam is in the middle of writing a file', async () => {
      const whole = statsBytes(1, { 0: 1_700_000_000 })
      put('UserGameStatsSchema_480.bin', schemaBytes())
      put('UserGameStats_12345_480.bin', whole.subarray(0, 30))
      await expect(source().read(game(), 'en')).rejects.toThrow(/record of your achievements in Spacewar/)
      put('UserGameStats_12345_480.bin', whole)
      put('UserGameStatsSchema_480.bin', schemaBytes().subarray(0, 50))
      await expect(source().read(game(), 'en')).rejects.toThrow(/list of achievements for Spacewar/)
    })

    it('can tell without reading whether a file has changed', async () => {
      put('UserGameStatsSchema_480.bin', schemaBytes())
      const file = put('UserGameStats_12345_480.bin', statsBytes(1, { 0: 1_700_000_000 }))
      const steam = source()
      const before = await steam.stamp(game(), 'en')
      expect(await steam.stamp(game(), 'en')).toBe(before)
      expect(await steam.stamp(game(), 'de')).not.toBe(before)
      utimesSync(file, new Date(2_000_000_000_000), new Date(2_000_000_000_000))
      expect(await steam.stamp(game(), 'en')).not.toBe(before)
    })

    it('goes by the user Steam last signed in, as the library does', async () => {
      const config = (user: string, time: number): string => {
        const file = join(dir, 'userdata', user, 'config', 'localconfig.vdf')
        mkdirSync(join(dir, 'userdata', user, 'config'), { recursive: true })
        writeFileSync(file, '"UserLocalConfigStore" {}')
        utimesSync(file, new Date(time), new Date(time))
        return file
      }
      expect(await steamUser(dir)).toBeNull()
      config('111', 1_000_000_000_000)
      const newest = config('222', 1_500_000_000_000)
      mkdirSync(join(dir, 'userdata', '333'), { recursive: true }) // Never signed in on this PC.
      expect(await steamUser(dir)).toEqual({ id: '222', config: newest })
    })

    it("doesn't ask where Steam is at every look", async () => {
      vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
      let there = true
      const findSteam = vi.fn(async () => {
        if (!there) throw new Error('Windows took too long to answer.')
        return dir
      })
      const steam = new SteamSource({ findSteam, user: async () => '12345' })
      await steam.stamp(game(), 'en')
      await steam.read(game(), 'en')
      await steam.stamp(game({ appId: '10' }), 'en')
      vi.setSystemTime(1_000_000 + 9 * 60_000)
      await steam.stamp(game(), 'en')
      expect(findSteam).toHaveBeenCalledTimes(1)
      // Now and then it does, and when Windows doesn't answer it asks again sooner.
      there = false
      vi.setSystemTime(1_000_000 + 11 * 60_000)
      expect(await steam.stamp(game(), 'en')).toBe('')
      expect(await steam.read(game(), 'en')).toBeNull()
      expect(findSteam).toHaveBeenCalledTimes(2)
      there = true
      vi.setSystemTime(1_000_000 + 12 * 60_000 + 1)
      expect(await steam.stamp(game(), 'en')).not.toBe('')
      expect(findSteam).toHaveBeenCalledTimes(3)
    })
  })
})

describe('what stores say', () => {
  it('is tidied: no junk, nothing twice, and only https pictures', () => {
    const list = tidyList([
      { id: ' A ', name: '  First ', description: '', icon: 'https://cdn.example/a.jpg', iconLocked: 'http://cdn.example/a.jpg', unlocked: true, unlockedAt: 5.4, rarity: 12.5 },
      { id: 'A', name: 'Again' },
      { id: '', name: 'No id' },
      { id: 7, name: 'Wrong kind' },
      null,
      { id: 'B', name: 3, hidden: 'yes', unlocked: 'yes', unlockedAt: 99, rarity: 101, icon: 'javascript:alert(1)', iconLocked: 'https://user:pw@cdn.example/x.jpg' }
    ])
    expect(list).toEqual([
      { id: 'A', name: 'First', description: undefined, icon: 'https://cdn.example/a.jpg', iconLocked: undefined, hidden: undefined, unlocked: true, unlockedAt: 5, rarity: 12.5 },
      { id: 'B', name: 'B', description: undefined, icon: undefined, iconLocked: undefined, hidden: undefined, unlocked: false, unlockedAt: undefined, rarity: undefined }
    ])
    expect(tidyList(Array.from({ length: ACHIEVEMENTS_MAX + 10 }, (_, i) => ({ id: `a${i}` })))).toHaveLength(ACHIEVEMENTS_MAX)
    expect(tidyList([{ id: 'x'.repeat(5000), name: 'y'.repeat(5000), description: 'z'.repeat(5000) }])[0]).toMatchObject({
      id: 'x'.repeat(300), name: 'y'.repeat(300), description: 'z'.repeat(2000)
    })
    expect(httpsAddress(`https://cdn.example/${'a'.repeat(3000)}`)).toBeUndefined()
    expect(httpsAddress('not an address')).toBeUndefined()
  })

  it('is dated in more than one way', () => {
    expect(storeTime('2019-02-17T12:12:35+0000')).toBe(Date.UTC(2019, 1, 17, 12, 12, 35))
    expect(storeTime('2024-05-01 12:34:56.789000+00:00')).toBe(Date.UTC(2024, 4, 1, 12, 34, 56, 789))
    expect(storeTime('2024-05-01T12:34:56.5Z')).toBe(Date.UTC(2024, 4, 1, 12, 34, 56, 500))
    expect(storeTime('2024-05-01T12:34:56')).toBe(Date.UTC(2024, 4, 1, 12, 34, 56))
    expect(storeTime('2024-05-01T14:34:56+02:00')).toBe(Date.UTC(2024, 4, 1, 12, 34, 56))
    expect(storeTime('2024-05-01T07:04:56-0530')).toBe(Date.UTC(2024, 4, 1, 12, 34, 56))
    for (const junk of ['N/A', '', 'yesterday', '2024-05-01', null, undefined, 1714566896]) expect(storeTime(junk)).toBeUndefined()
  })
})

describe('what counts as unlocked just now', () => {
  const since = Date.UTC(2026, 0, 1, 20)
  const during = since + 30 * 60_000

  it('is nothing at the first look at a game', () => {
    expect(newUnlocks(null, [ach('a', { unlocked: true, unlockedAt: during })], since)).toEqual([])
  })

  it('is what was locked, or not there, at the last look', () => {
    const before = [ach('a', { unlocked: true, unlockedAt: 5 }), ach('b'), ach('c')]
    const after = [
      ach('a', { unlocked: true, unlockedAt: 5 }), ach('b', { unlocked: true, unlockedAt: during }), ach('c'),
      ach('d', { unlocked: true, unlockedAt: during })
    ]
    expect(newUnlocks(before, after, since).map((a) => a.id)).toEqual(['b', 'd'])
    expect(newUnlocks(after, after, since)).toEqual([])
    expect(newUnlocks([], after, since).map((a) => a.id)).toEqual(['b', 'd'])
  })

  it("isn't what was unlocked before the game was opened, and has only arrived now", () => {
    const before = [ach('a'), ach('b'), ach('c'), ach('d')]
    const after = [
      ach('a', { unlocked: true, unlockedAt: since - 86_400_000 }), // On another PC, yesterday.
      ach('b', { unlocked: true, unlockedAt: since - 60_000 }), // The clocks may differ by a minute.
      ach('c', { unlocked: true }), // The store doesn't say when, so it is taken for new.
      ach('d', { unlocked: true, unlockedAt: since - 10 * 60_000 })
    ]
    expect(newUnlocks(before, after, since).map((a) => a.id)).toEqual(['b', 'c'])
  })
})

describe('the cache', () => {
  const list = [ach('a', { name: 'First', unlocked: true, unlockedAt: 1_700_000_000_000, rarity: 3.5 }), ach('b', { hidden: true, icon: 'https://cdn.example/b.png' })]

  it('keeps a list for each game, in a file whose name any id can have', async () => {
    const ids = ['steam:480', 'gog:1207658924', 'epic:..\\..\\evil', 'manual:a/b?c*d', 'x'.repeat(500)]
    const cache = new AchievementCache(dir)
    for (const id of ids) cache.write(summarise(id, list))
    const files = readdirSync(join(dir, 'achievements'))
    expect(files).toHaveLength(ids.length * 2)
    for (const name of files) expect(name).toMatch(/^[\w.-]{1,90}\.json(?:\.bak)?$/)
    // Another start of Obsidian reads them from the files.
    const later = new AchievementCache(dir)
    for (const id of ids) expect(await later.read(id)).toEqual({ gameId: id, total: 2, unlocked: 1, achievements: list })
    expect(await later.read('steam:481')).toBeNull()
  })

  it('writes each file whole, and replaces it', async () => {
    const cache = new AchievementCache(dir)
    cache.write(summarise('steam:480', list))
    cache.write(summarise('steam:480', [ach('a')]))
    // Beside it is only its spare copy, and no half-written file.
    expect(readdirSync(join(dir, 'achievements')).map((name) => name.replace(/^.*?\./, '.')).sort()).toEqual(['.json', '.json.bak'])
    expect((await new AchievementCache(dir).read('steam:480'))!.achievements).toEqual([ach('a')])
  })

  it('keeps both good copies when a replacement is too large to read', async () => {
    const cache = new AchievementCache(dir)
    cache.write(summarise('a', list))
    const file = cache.file('a')
    const good = readFileSync(file, 'utf8')
    const tooLarge = Array.from({ length: 4500 }, (_, i) => ach(String(i), { description: 'x'.repeat(2000) }))
    cache.write(summarise('a', tooLarge))
    expect(readFileSync(file, 'utf8')).toBe(good)
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(good)
    expect(await new AchievementCache(dir).read('a')).toMatchObject({ total: 2, unlocked: 1 })
  })

  it('goes on from memory when the file can not be written', async () => {
    writeFileSync(join(dir, 'achievements'), 'a file where the folder should be')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cache = new AchievementCache(dir)
    expect(() => cache.write(summarise('steam:480', list))).not.toThrow()
    expect(error).toHaveBeenCalledTimes(1)
    expect((await cache.read('steam:480'))!.total).toBe(2)
    expect(await new AchievementCache(dir).read('steam:480')).toBeNull()
  })

  it('takes a damaged file for no file', async () => {
    const cache = new AchievementCache(dir)
    cache.write(summarise('steam:480', list))
    const file = cache.file('steam:480')
    const good = readFileSync(file, 'utf8')
    const changed = (change: (data: any) => void): string => {
      const data = JSON.parse(good)
      change(data)
      return JSON.stringify(data)
    }
    expect(readEntry(good, 'steam:480')).toEqual(summarise('steam:480', list))
    rmSync(`${file}.bak`) // With neither readable copy, a store fetch is needed.
    const damaged = [
      '', 'not json', good.slice(0, good.length / 2), '[]', 'null', '{}',
      changed((d) => { d.version = 2 }),
      changed((d) => { d.gameId = 'steam:481' }),
      changed((d) => { d.achievements = 'many' }),
      changed((d) => { d.achievements[0] = null }),
      changed((d) => { delete d.achievements[0].id }),
      changed((d) => { d.achievements[0].unlocked = 'yes' }), // Would turn an unlocked one into news.
      changed((d) => { d.achievements[0].unlockedAt = 'then' }),
      changed((d) => { d.achievements[1].icon = 'http://cdn.example/b.png' }),
      changed((d) => { d.achievements[1].id = 'a' }),
      changed((d) => { d.achievements = Array.from({ length: ACHIEVEMENTS_MAX + 1 }, (_, i) => ({ id: `a${i}`, name: `a${i}`, unlocked: false })) })
    ]
    for (const text of damaged) {
      expect(readEntry(text, 'steam:480'), text.slice(0, 60)).toBeNull()
      writeFileSync(file, text)
      expect(await new AchievementCache(dir).read('steam:480')).toBeNull()
    }
    // A folder in the file's place, and a file far too big to be one of these.
    rmSync(file)
    mkdirSync(file)
    expect(await new AchievementCache(dir).read('steam:480')).toBeNull()
    rmSync(file, { recursive: true })
    writeFileSync(file, `${good}${' '.repeat(9 * 1024 * 1024)}`)
    expect(await new AchievementCache(dir).read('steam:480')).toBeNull()
  })
})

describe('keeping up with the games', () => {
  interface Fake extends Source {
    list: Achievement[] | null
    fails: string
    reads: number
    mark?: string
  }
  /** A store on the network when it has no mark, and files on this PC when it has one. */
  const fake = (store: Game['store'], mark?: string): Fake => {
    const source: Fake = {
      list: [], fails: '', reads: 0, mark,
      covers: (g) => g.store === store,
      read: async () => {
        source.reads++
        if (source.fails) throw new Error(source.fails)
        return source.list && source.list.map((a) => ({ ...a }))
      }
    }
    if (mark !== undefined) source.stamp = async () => source.mark!
    return source
  }
  const gog = game({ id: 'gog:1', store: 'gog', appId: '1', title: 'Gwent' })
  const steam = game()
  const setUp = (...sources: Source[]) => {
    const changes: { id: string; fresh: string[] }[] = []
    const games = [gog, steam, game({ id: 'manual:1', store: 'manual' })]
    const tracker = new AchievementTracker({
      cache: new AchievementCache(dir), sources, game: (id) => games.find((g) => g.id === id), language: () => 'en',
      onChange: (g, fresh) => void changes.push({ id: g.id, fresh: fresh.map((a) => a.id) })
    })
    /** Lets time pass, and then the reads it set off finish: those wait for the real file system. */
    const tick = async (ms: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms)
      await tracker.idle()
    }
    return { tracker, changes, tick }
  }
  const start = Date.UTC(2026, 0, 1, 20)
  beforeEach(() => void vi.useFakeTimers({ now: start }))

  it('never takes back what was unlocked, whatever the store says later', async () => {
    const store = fake('gog')
    store.list = [ach('a', { unlocked: true, unlockedAt: 5 }), ach('b', { unlocked: true }), ach('c')]
    const first = setUp(store)
    await first.tracker.get(gog)
    // The store forgets one, drops another and learns of a third.
    store.list = [ach('a'), ach('c', { unlocked: true, unlockedAt: start })]
    await first.tick(10 * 60_000)
    await first.tracker.get(gog)
    await first.tracker.idle()
    const kept = await new AchievementCache(dir).read('gog:1')
    expect(kept).toMatchObject({ total: 3, unlocked: 3 })
    expect(kept!.achievements.find((a) => a.id === 'a')).toMatchObject({ unlocked: true, unlockedAt: 5 })
  })

  it('follows a game to its new id, and counts what was unlocked under either', async () => {
    const cache = new AchievementCache(dir)
    cache.write(summarise('old', [ach('a', { unlocked: true, unlockedAt: 5 }), ach('b')]))
    cache.write(summarise('new', [ach('a'), ach('b', { unlocked: true, unlockedAt: 7 })]))
    const { tracker } = setUp(fake('gog'))
    await tracker.move('old', 'new')
    expect(await new AchievementCache(dir).read('new')).toMatchObject({ total: 2, unlocked: 2 })
    await tracker.move('old', 'third')
    await tracker.move('nothing', 'new')
    expect(await new AchievementCache(dir).read('third')).toMatchObject({ unlocked: 1 })
  })

  it('falls back on its copy when a file is damaged, and lists every game it knows', async () => {
    const cache = new AchievementCache(dir)
    cache.write(summarise('x', [ach('a', { unlocked: true })]))
    cache.write(summarise('x', [ach('a', { unlocked: true }), ach('b')]))
    cache.write(summarise('y', [ach('c')]))
    expect((await new AchievementCache(dir).all()).map((e) => e.gameId).sort()).toEqual(['x', 'y'])
    writeFileSync(cache.file('x'), '{"vers')
    const again = new AchievementCache(dir)
    expect(await again.read('x')).toMatchObject({ total: 2, unlocked: 1 })
    again.write(summarise('x', [ach('a', { unlocked: true }), ach('b', { unlocked: true })]))
    writeFileSync(cache.file('x'), 'damaged again') // The latest committed progress is still in the other copy.
    expect(await new AchievementCache(dir).read('x')).toMatchObject({ unlocked: 2 })
    expect((await new AchievementCache(dir).all()).map((e) => e.gameId).sort()).toEqual(['x', 'y'])
  })

  it('waits for the first read of a game, and after that shows what it has at once', async () => {
    const store = fake('gog')
    store.list = [ach('a'), ach('b', { unlocked: true, unlockedAt: 5 })]
    const { tracker, changes, tick } = setUp(store)
    expect(await tracker.get(gog)).toEqual({ gameId: 'gog:1', total: 2, unlocked: 1, achievements: store.list })
    expect(changes).toEqual([{ id: 'gog:1', fresh: [] }])
    // Opening the page again and again doesn't ask the store again and again.
    store.list = [ach('a', { unlocked: true, unlockedAt: start }), ach('b', { unlocked: true, unlockedAt: 5 })]
    expect((await tracker.get(gog))!.unlocked).toBe(1)
    await tick(4 * 60_000)
    expect((await tracker.get(gog))!.unlocked).toBe(1)
    expect(store.reads).toBe(1)
    // Later it does, out of sight, and says so when the list differs. Nothing is news for a closed game.
    await tick(60_000)
    expect((await tracker.get(gog))!.unlocked).toBe(1)
    await tick(0)
    expect(store.reads).toBe(2)
    expect(changes).toEqual([{ id: 'gog:1', fresh: [] }, { id: 'gog:1', fresh: [] }])
    expect((await tracker.get(gog))!.unlocked).toBe(2)
  })

  it('has nothing for a game no store answers for, or with nothing to unlock', async () => {
    const store = fake('gog')
    const { tracker, changes } = setUp(store)
    expect(await tracker.get(game({ id: 'manual:1', store: 'manual' }))).toBeNull()
    expect(await tracker.get(gog)).toEqual({ gameId: 'gog:1', total: 0, unlocked: 0, achievements: [] })
    store.list = null // The store can't tell now.
    expect(await tracker.get(steam)).toBeNull()
    expect(changes).toEqual([])
    expect(store.reads).toBe(1)
  })

  it('shows the last list when the store can not be reached, and logs the reason once', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = fake('gog')
    store.list = [ach('a', { unlocked: true, unlockedAt: 5 })]
    const first = setUp(store)
    await first.tracker.get(gog)
    // Obsidian starts again, offline.
    store.fails = "Obsidian couldn't reach GOG."
    const { tracker, changes, tick } = setUp(store)
    expect((await tracker.get(gog))!.unlocked).toBe(1)
    await tick(0)
    await tick(5 * 60_000)
    await tracker.get(gog)
    await tick(0)
    expect(store.reads).toBe(3)
    expect(changes).toEqual([])
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0]![0]).toBe("The achievements of Gwent could not be read: Obsidian couldn't reach GOG.")
    // A store that answers with nothing at all for a game that had some is not believed either.
    store.fails = ''
    store.list = []
    await tick(5 * 60_000)
    await tracker.get(gog)
    await tick(0)
    expect((await tracker.get(gog))!.total).toBe(1)
  })

  it('asks again at the next chance when a store could not tell, as while signed out', async () => {
    const store = fake('gog')
    store.list = null
    const { tracker, changes, tick } = setUp(store)
    expect(await tracker.get(gog)).toBeNull()
    store.list = [ach('a')] // Signed in meanwhile.
    expect((await tracker.get(gog))!.total).toBe(1)
    // The same for a game that is open: once the store can tell again, the very next look asks it.
    store.list = null
    tracker.follow(['gog:1'])
    await tick(3 * 60_000 + 1000)
    store.list = [ach('a'), ach('b')]
    await tick(LOOK_EVERY_MS)
    expect((await tracker.get(gog))!.total).toBe(2)
    expect(changes).toHaveLength(2)
    tracker.stop()
  })

  it('asks a store once a minute while its game is open, and once more after it closes', async () => {
    const store = fake('gog')
    store.list = [ach('a'), ach('b')]
    const { tracker, changes, tick } = setUp(store)
    tracker.follow(['gog:1', 'manual:1', 'gone:1'])
    await tick(0)
    expect(store.reads).toBe(1)
    expect(changes).toEqual([{ id: 'gog:1', fresh: [] }]) // The first look at this game ever: nothing is news.
    await tick(ASK_EVERY_MS - LOOK_EVERY_MS)
    expect(store.reads).toBe(1)
    store.list = [ach('a', { unlocked: true, unlockedAt: Date.now() }), ach('b')]
    await tick(2 * LOOK_EVERY_MS)
    expect(store.reads).toBe(2)
    expect(changes[1]).toEqual({ id: 'gog:1', fresh: ['a'] })
    tracker.follow(['gog:1']) // Another game opening or closing changes nothing for this one.
    await tick(0)
    expect(store.reads).toBe(2)
    await tick(10 * 60_000)
    expect(store.reads).toBe(12)
    expect(changes).toHaveLength(2)
    // Unlocked as the game closed.
    store.list = [ach('a', { unlocked: true, unlockedAt: start + 60_000 }), ach('b', { unlocked: true, unlockedAt: Date.now() })]
    tracker.follow([])
    await tick(LAST_LOOK_AFTER_MS - 1)
    expect(store.reads).toBe(12)
    await tick(1)
    expect(store.reads).toBe(13)
    expect(changes[2]).toEqual({ id: 'gog:1', fresh: ['b'] })
    // And then it is left alone.
    await tick(60 * 60_000)
    expect(store.reads).toBe(13)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads files only when they have changed', async () => {
    const files = fake('steam', 'one')
    files.list = [ach('a'), ach('b')]
    const { tracker, changes, tick } = setUp(files)
    await tracker.get(steam)
    expect(files.reads).toBe(1)
    tracker.follow(['steam:480'])
    await tick(10 * LOOK_EVERY_MS)
    expect(files.reads).toBe(1)
    files.mark = 'two'
    files.list = [ach('a', { unlocked: true, unlockedAt: Date.now() }), ach('b')]
    await tick(LOOK_EVERY_MS)
    expect(files.reads).toBe(2)
    expect(changes.at(-1)).toEqual({ id: 'steam:480', fresh: ['a'] })
    // A file caught half written is read again at the next look, and the list stays meanwhile.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    files.mark = 'three'
    files.fails = 'Steam is writing.'
    await tick(3 * LOOK_EVERY_MS)
    expect(files.reads).toBe(5)
    expect((await tracker.get(steam))!.unlocked).toBe(1)
    files.fails = ''
    files.list = [ach('a', { unlocked: true, unlockedAt: start }), ach('b', { unlocked: true, unlockedAt: Date.now() })]
    await tick(LOOK_EVERY_MS)
    expect(files.reads).toBe(6)
    expect(changes.at(-1)).toEqual({ id: 'steam:480', fresh: ['b'] })
    await tick(5 * LOOK_EVERY_MS)
    expect(files.reads).toBe(6)
    tracker.stop()
  })

  it("doesn't take what another PC unlocked long ago for news", async () => {
    const files = fake('steam', 'one')
    files.list = [ach('a'), ach('b'), ach('c')]
    const { tracker, changes, tick } = setUp(files)
    await tracker.get(steam)
    tracker.follow(['steam:480'])
    await tick(0)
    // Steam fetches the user's record as the game starts, and it holds last month's achievements.
    files.mark = 'two'
    files.list = [ach('a', { unlocked: true, unlockedAt: start - 30 * 86_400_000 }), ach('b', { unlocked: true, unlockedAt: start - 86_400_000 }), ach('c')]
    await tick(LOOK_EVERY_MS)
    expect(changes.at(-1)).toEqual({ id: 'steam:480', fresh: [] })
    expect((await tracker.get(steam))!.unlocked).toBe(2)
    tracker.stop()
  })

  it('reads one game once at a time, and each game from its own store', async () => {
    const store = fake('gog')
    const files = fake('steam', 'one')
    let release = (): void => {}
    let asked = (): void => {}
    const began = new Promise<void>((done) => { asked = done })
    store.list = [ach('a')]
    files.list = [ach('s')]
    const slow = store.read
    store.read = async (...args) => {
      asked()
      await new Promise<void>((done) => { release = done })
      return slow(...args)
    }
    const { tracker } = setUp(files, store)
    const both = [tracker.get(gog), tracker.get(gog)]
    // The other game isn't kept waiting by the slow store.
    expect((await tracker.get(steam))!.achievements[0]!.id).toBe('s')
    await began
    release()
    const [one, two] = await Promise.all(both)
    expect(one).toEqual(two)
    expect(one!.achievements[0]!.id).toBe('a')
    expect(store.reads).toBe(1)
  })
})

describe('telling the user', () => {
  const setUp = (extra: { popups?: boolean; visible?: boolean } = {}) => {
    const told: { title: string; body: string; icon?: unknown }[] = []
    const sent: AchievementsChange[] = []
    return {
      told, sent,
      to: { popups: () => extra.popups ?? true, visible: () => extra.visible ?? true, tell: (m: (typeof told)[number]) => void told.push(m), send: (c: AchievementsChange) => void sent.push(c) }
    }
  }
  const noFetch = vi.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch
  const gwent = game({ id: 'gog:1', store: 'gog', title: 'Gwent' })
  const fresh = [ach('a', { name: 'First Blood', description: 'Win a round.', unlocked: true }), ach('b', { name: 'Collector', unlocked: true })]

  it('says what was unlocked, each with the game and what it was for', () => {
    expect(achievementMessages('Gwent', fresh)).toEqual([
      { title: 'First Blood', body: 'Gwent · Win a round.' },
      { title: 'Collector', body: 'Gwent' }
    ])
    expect(achievementNotice('Gwent', fresh.slice(0, 1))).toBe('Achievement unlocked in Gwent: First Blood')
    expect(achievementNotice('Gwent', fresh)).toBe('2 achievements unlocked in Gwent')
    const long = achievementMessages('Gwent', [ach('a', { name: 'Long', description: 'x'.repeat(400) })])[0]!
    expect([...long.body]).toHaveLength(150)
    expect(long.body.endsWith('…')).toBe(true)
  })

  it('puts many at once into one message', () => {
    const many = Array.from({ length: 5 }, (_, i) => ach(`a${i}`, { name: `Name ${i}`, unlocked: true }))
    expect(achievementMessages('Gwent', many)).toEqual([
      { title: '5 achievements unlocked', body: 'Gwent · Name 0, Name 1, Name 2, Name 3, Name 4' }
    ])
    setLanguage('de', 'de-DE')
    expect(achievementMessages('Gwent', many)[0]!.title).toBe('5 Erfolge freigeschaltet')
    expect(achievementNotice('Gwent', many.slice(0, 1))).toBe('Erfolg in Gwent freigeschaltet: Name 0')
  })

  it('tells the page of every change, and the user only of what is new', async () => {
    const { to, told, sent } = setUp()
    await announce(to, gwent, [], noFetch)
    expect(sent).toEqual([{ gameId: 'gog:1' }])
    expect(told).toEqual([])
    await announce(to, gwent, fresh, noFetch)
    expect(sent[1]).toEqual({ gameId: 'gog:1', notice: '2 achievements unlocked in Gwent' })
    expect(told.map((m) => m.title)).toEqual(['First Blood', 'Collector'])
  })

  it('leaves the popup to Steam for Steam games, but mentions them in its own window', async () => {
    const { to, told, sent } = setUp()
    await announce(to, game(), fresh.slice(0, 1), noFetch)
    expect(told).toEqual([])
    expect(sent).toEqual([{ gameId: 'steam:480', notice: 'Achievement unlocked in Spacewar: First Blood' }])
    expect(noFetch).not.toHaveBeenCalled()
  })

  it('says nothing when that is switched off, and nothing in a window nobody sees', async () => {
    const off = setUp({ popups: false })
    await announce(off.to, gwent, fresh, noFetch)
    expect(off.sent).toEqual([{ gameId: 'gog:1' }])
    expect(off.told).toEqual([])
    const hidden = setUp({ visible: false })
    await announce(hidden.to, gwent, fresh, noFetch)
    expect(hidden.sent).toEqual([{ gameId: 'gog:1' }])
    expect(hidden.told).toHaveLength(2)
  })

  it("adds the achievement's picture when the store hands one over in time", async () => {
    const picture = Buffer.from('a real jpeg would be here')
    const asked: string[] = []
    const fetcher = (async (url: string) => {
      asked.push(url)
      if (url.includes('broken')) return new Response('oops', { status: 500 })
      return new Response(new Uint8Array(picture), { headers: { 'Content-Type': 'image/jpeg' } })
    }) as unknown as typeof fetch
    const { to, told } = setUp()
    await announce(to, gwent, [
      ach('a', { name: 'With', unlocked: true, icon: 'https://images.gog.com/a_gac_60.jpg' }),
      ach('b', { name: 'Broken', unlocked: true, icon: 'https://images.gog.com/broken.jpg' }),
      ach('c', { name: 'Elsewhere', unlocked: true, icon: 'https://cdn.example/c.jpg' })
    ], fetcher)
    expect(asked).toEqual(['https://images.gog.com/a_gac_60.jpg', 'https://images.gog.com/broken.jpg'])
    expect(told.map((m) => [m.title, !!m.icon])).toEqual([['With', true], ['Broken', false], ['Elsewhere', false]])
    expect(made.images).toEqual([picture])
  })

  it('fetches pictures only from the stores, only as pictures and only small ones', async () => {
    const answer = (body: Uint8Array | string, type: string, status = 200): typeof fetch =>
      (async () => new Response(typeof body === 'string' ? body : new Uint8Array(body), { status, headers: { 'Content-Type': type } })) as unknown as typeof fetch
    const jpeg = Buffer.from('jpeg')
    const never = vi.fn() as unknown as typeof fetch
    for (const address of [
      undefined, '', 'nonsense', 'http://images.gog.com/a.jpg', 'https://gog.com.evil.example/a.jpg', 'https://evilgog.com/a.jpg',
      'https://127.0.0.1/a.jpg', 'file:///C:/a.jpg'
    ]) expect(await fetchIcon(never, address)).toBeNull()
    expect(never).not.toHaveBeenCalled()
    const good = 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/480/a.jpg'
    expect(await fetchIcon(answer(jpeg, 'image/jpeg; charset=binary'), good)).toEqual(jpeg)
    expect(await fetchIcon(answer(jpeg, 'image/png'), 'https://shared-static-prod.epicgames.com/a.png')).toEqual(jpeg)
    expect(await fetchIcon(answer('<html>', 'text/html'), good)).toBeNull()
    expect(await fetchIcon(answer('<svg/>', 'image/svg+xml'), good)).toBeNull()
    expect(await fetchIcon(answer(jpeg, 'image/jpeg', 404), good)).toBeNull()
    expect(await fetchIcon(answer('', 'image/jpeg'), good)).toBeNull()
    expect(await fetchIcon(answer(Buffer.alloc(600 * 1024), 'image/jpeg'), good)).toBeNull()
  })

  it('asks stores without following them elsewhere, and stops an answer that goes on and on', async () => {
    const seen: RequestInit[] = []
    const endless = (async (_url: string, init: RequestInit) => {
      seen.push(init)
      let sent = 0
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
          sent += 65_536
          controller.enqueue(new Uint8Array(65_536))
        }
      })
      return Object.assign(new Response(body), { sentSoFar: () => sent })
    }) as unknown as typeof fetch
    await expect(ask(endless, 'https://store.example/a', { maxBytes: 1_000_000, headers: { A: 'b' } })).rejects.toThrow('far too long')
    expect(seen[0]).toMatchObject({ redirect: 'error', headers: { A: 'b' } })
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal)
    const lying = (async () => new Response('x', { headers: { 'Content-Length': '99999999' } })) as unknown as typeof fetch
    await expect(ask(lying, 'https://store.example/a')).rejects.toThrow('far too long')
  })
})

describe('the stores together', () => {
  it('asks each store for its own games, and tells of what is unlocked while one is open', async () => {
    const start = Date.UTC(2026, 0, 1, 20)
    vi.useFakeTimers({ now: start })
    const gwent = game({ id: 'gog:7', store: 'gog', appId: '7', title: 'Gwent' })
    const rocket = game({ id: 'epic:Sugar', store: 'epic', appId: 'Sugar', title: 'Rocket League' })
    const amazon = game({ id: 'amazon:1', store: 'amazon', appId: '1' })
    let unlockedAt: string | null = null
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      return new Response(JSON.stringify({ items: [{ achievement_id: '1', name: 'One', description: 'The first.', date_unlocked: unlockedAt }] }))
    })
    const told: { title: string; body: string }[] = []
    const sent: AchievementsChange[] = []
    const accounts: Record<string, string | null> = { gogdl: 'someone', legendary: 'someone' }
    const tracker = trackAchievements({
      cache: new AchievementCache(dir),
      helpers: {
        gog: { access: async () => ({ token: 'token', userId: '5' }) },
        epicAchievements: async (id: string) => ({ code: 0, stdout: JSON.stringify({ completed: [], uninitiated: [{ name: id, display_name: 'From Epic' }] }), stderr: '' })
      } as unknown as Parameters<typeof trackAchievements>[0]['helpers'],
      account: (id) => accounts[id] ?? null,
      game: (id) => [gwent, rocket, amazon].find((g) => g.id === id),
      popups: () => true,
      tell: (message) => void told.push(message),
      visible: () => true,
      send: (change) => void sent.push(change)
    })
    expect(await tracker.get(gwent)).toMatchObject({ total: 1, unlocked: 0 })
    expect(asked).toEqual(['https://gameplay.gog.com/clients/7/users/5/achievements'])
    expect((await tracker.get(rocket))!.achievements).toMatchObject([{ id: 'Sugar', name: 'From Epic', unlocked: false }])
    expect(await tracker.get(amazon)).toBeNull()
    // Signed out of Epic: what was read before still shows.
    accounts['legendary'] = null
    expect((await tracker.get(rocket))!.total).toBe(1)

    tracker.follow(['gog:7'])
    await tracker.idle()
    unlockedAt = new Date(start + 30_000).toISOString().replace('.000Z', '+0000')
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS + LOOK_EVERY_MS)
    await tracker.idle()
    await vi.advanceTimersByTimeAsync(0)
    expect(told).toEqual([{ title: 'One', body: 'Gwent · The first.' }])
    expect(sent.at(-1)).toEqual({ gameId: 'gog:7', notice: 'Achievement unlocked in Gwent: One' })
    expect((await tracker.get(gwent))!.unlocked).toBe(1)
    tracker.follow([])
    tracker.stop()
  })
})

describe('the setting', () => {
  it('is on or off, and nothing else', () => {
    expect(checkSettings({ achievementPopups: false })).toEqual({ achievementPopups: false })
    expect(checkSettings({ achievementPopups: true })).toEqual({ achievementPopups: true })
    for (const junk of ['yes', 1, null, {}]) expect(() => checkSettings({ achievementPopups: junk })).toThrow("Obsidian can't use that setting")
  })

  it('is read back from the data file only when it makes sense', () => {
    const defaults = { theme: 'obsidian' } as unknown as Parameters<typeof complete>[1]
    expect(complete({ settings: { achievementPopups: false } }, defaults).settings.achievementPopups).toBe(false)
    expect(complete({ settings: { achievementPopups: 'no' } }, defaults).settings.achievementPopups).toBeUndefined()
    expect(complete({}, defaults).settings.achievementPopups).toBeUndefined() // Which counts as on.
  })
})

describe("the list on a game's page", () => {
  const list = [
    ach('locked', { name: 'Not yet', description: 'Do the thing.', iconLocked: 'https://cdn.example/grey.jpg', icon: 'https://cdn.example/colour.jpg', rarity: 12.4 }),
    ach('old', { name: 'Old', unlocked: true, unlockedAt: Date.UTC(2024, 0, 1, 12), icon: 'https://cdn.example/old.jpg' }),
    ach('secret', { name: 'The butler did it', description: 'Finish the story.', hidden: true, icon: 'https://cdn.example/spoiler.jpg' }),
    ach('new', { name: 'New', unlocked: true, unlockedAt: Date.UTC(2025, 0, 1, 12) }),
    ach('undated', { name: 'Undated', unlocked: true, hidden: true, description: 'Was hidden once.' })
  ]
  const draw = (achievements: Achievement[]): string => renderToStaticMarkup(createElement(AchievementList, { found: summarise('x', achievements) }))

  it('has the unlocked ones first, newest at the top, then the locked ones', () => {
    expect(orderAchievements(list).map((a) => a.id)).toEqual(['new', 'old', 'undated', 'locked', 'secret'])
    expect(list.map((a) => a.id)).toEqual(['locked', 'old', 'secret', 'new', 'undated']) // The list itself is left as it was.
  })

  it('shows the picture of the state it is in, and none for a secret', () => {
    expect(pictureOf(list[0]!)).toBe('https://cdn.example/grey.jpg')
    expect(pictureOf(list[1]!)).toBe('https://cdn.example/old.jpg')
    expect(pictureOf(list[2]!)).toBeUndefined()
    expect(pictureOf(ach('a', { icon: 'https://cdn.example/only.jpg' }))).toBe('https://cdn.example/only.jpg')
    expect(pictureOf(ach('a', { unlocked: true, iconLocked: 'https://cdn.example/only.jpg' }))).toBe('https://cdn.example/only.jpg')
  })

  it('says how far along the game is, and what each achievement is', () => {
    const html = draw(list)
    expect(html).toContain('<h2>Achievements</h2>')
    expect(html).toContain('<span>3 of 5</span>')
    expect(html).toMatch(/<progress max="5" value="3" aria-label="Achievements"><\/progress>/)
    expect(html).toContain('<b>Not yet</b><span>Do the thing.</span><small class="when">Locked</small><small>12% of players have this</small>')
    // Without a picture of its own there is a cup, and never an empty box.
    expect(html).toMatch(/<li class="trophy unlocked"><span class="trophy-picture" aria-hidden="true"><span class="trophy-icon"><svg[^>]*icon-trophy.*?<\/svg><\/span><\/span><b>New<\/b><small class="when">Unlocked [^<]*2025[^<]*<\/small><\/li>/)
    expect(html).toContain('<b>Undated</b><span>Was hidden once.</span><small class="when">Unlocked</small>')
    expect(html.match(/<li class="trophy locked">/g)).toHaveLength(2)
    // Every picture has an alt text, which is empty as the name beside it says it all.
    expect(html.match(/<img /g)).toHaveLength(2)
    // A picture that was not on screen before waits unseen for its file, like a cover does.
    expect(html.match(/<img class="trophy-icon art-wait" src="https:\/\/cdn\.example\/(old|grey)\.jpg" alt=""/g)).toHaveLength(2)
    // A greyed one too, whose own opacity would otherwise win and show an empty box.
    const sheet = (name: string): string => readFileSync(new URL(`../src/renderer/src/${name}.css`, import.meta.url), 'utf8').replaceAll('\r\n', '\n') // As Windows checks it out.
    expect(sheet('style')).toMatch(/^img\.art-wait \{ opacity: 0; \}$/m)
    expect(sheet('kit')).toMatch(/^\.trophy\.locked \.trophy-icon \{[^}]*opacity: 0\.62; \}\n.*\n\.trophy\.locked img\.art-wait \{ opacity: 0; \}$/m)
    expect(html).not.toContain('Show all')
    // All of them, and each kind apart, with how many there are.
    expect([...html.matchAll(/<button aria-pressed="(true|false)">(\w+)<span class="count">(\d+)</g)].map((m) => m.slice(1))).toEqual([['true', 'All', '5'], ['false', 'Unlocked', '3'], ['false', 'Locked', '2']])
  })

  it('keeps a hidden achievement secret until it is unlocked', () => {
    const html = draw(list)
    expect(html).toContain('<b>Hidden achievement</b><span>Keep playing to find out what it is.</span><small class="when">Locked</small>')
    expect(html).toContain('icon-secret')
    expect(html).not.toContain('butler')
    expect(html).not.toContain('Finish the story')
    expect(html).not.toContain('spoiler')
  })

  it('never takes what a store wrote for HTML', () => {
    const html = draw([ach('x', { name: '<img src=x onerror=alert(1)>', description: '<script>alert(2)</script>' })])
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('starts with the first few and offers the rest', () => {
    const many = Array.from({ length: FIRST_CARDS + 3 }, (_, i) => ach(`a${i}`, { name: `Name ${i}` }))
    const html = draw(many)
    expect(html.match(/<li/g)).toHaveLength(FIRST_CARDS)
    expect(html).toContain(`<button class="btn" aria-expanded="false">Show all ${FIRST_CARDS + 3}</button>`)
    expect(draw(many.slice(0, FIRST_CARDS))).not.toContain('Show all')
  })

  it('picks the newest and the likeliest next ones for the overview, and gives no secret away', () => {
    const rare = [
      ...list, ach('common', { rarity: 80 }), ach('unknown'), ach('mid', { rarity: 40 })
    ]
    expect(highlights(rare, 2)).toMatchObject({ latest: [{ id: 'new' }, { id: 'old' }], next: [{ id: 'common' }, { id: 'mid' }] })
    expect(highlights(rare, 9).next.map((a) => a.id)).toEqual(['common', 'mid', 'locked', 'unknown'])
    // Without figures the store's order stays.
    expect(highlights([ach('b'), ach('a')], 5).next.map((a) => a.id)).toEqual(['b', 'a'])
    expect(filterAchievements(list, 'locked').map((a) => a.id)).toEqual(['locked', 'secret'])
    expect(filterAchievements(list, 'unlocked')).toHaveLength(3)
  })

  it('says 100 only for all of them and 0 only for none', () => {
    expect([share(0, 0), share(0, 9), share(1, 900), share(5, 49), share(899, 900), share(900, 900)]).toEqual([0, 0, 1, 10, 99, 100])
  })
})

it('writes nowhere in the data folder but its own folder', () => {
  const cache = new AchievementCache(dir)
  cache.write(summarise('steam:480', [ach('a')]))
  expect(readdirSync(dir)).toEqual(['achievements'])
  expect(existsSync(cache.file('steam:480'))).toBe(true)
})
