/** Discord's pipe, with a stand-in for Discord at the other end. */
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkSettings, isSetting } from '../src/main/data'
import { DiscordPresence, encodeFrame, FrameReader, OP, presenceFor, type PresenceActivity } from '../src/main/discord'
import { DISCORD_ASSET, isDiscordAppId } from '../src/shared/discord'
import { setLanguage, t } from '../src/shared/i18n'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { Game, Settings } from '../src/shared/types'

const APP = '123456789012345678'
const OTHER = '876543210987654321'
const READY = { cmd: 'DISPATCH', evt: 'READY', data: { v: 1, config: {}, user: { id: '1', username: 'someone' } }, nonce: null }

/** Only what Discord is told matters here, so other branches may add details of a game without this having to follow. */
const game = (extra: Partial<Game> = {}): Game => ({
  id: 'x', store: 'gog', appId: 'x', title: 'X-COM', installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, ...extra
} as Game)
const playing = (title: string): PresenceActivity => presenceFor(game({ title }), 1_700_000_000_000, { showPlaytime: false })

/** Works whether or not the clock is a pretend one, as the pipe itself is always real. */
const until = async (check: () => unknown): Promise<void> => {
  for (const end = process.hrtime.bigint() + 5_000_000_000n; !check(); await new Promise((turn) => setImmediate(turn))) {
    if (process.hrtime.bigint() > end) throw new Error('That never happened.')
  }
}
/** Long enough for anything that was going to be sent to have arrived. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 50; turn++) await new Promise((next) => setImmediate(next))
}

interface Heard {
  op: number
  data: any
}

/** One program that has opened the pipe. */
class Caller {
  heard: Heard[] = []
  gone = false
  private kept = Buffer.alloc(0)

  constructor(readonly socket: Socket, discord: FakeDiscord) {
    socket.on('error', () => {})
    socket.on('close', () => { this.gone = true })
    socket.on('data', (chunk: Buffer) => {
      this.kept = Buffer.concat([this.kept, chunk])
      while (this.kept.length >= 8 && this.kept.length >= 8 + this.kept.readUInt32LE(4)) {
        const length = this.kept.readUInt32LE(4)
        const message = { op: this.kept.readUInt32LE(0), data: JSON.parse(this.kept.toString('utf8', 8, 8 + length)) }
        this.kept = this.kept.subarray(8 + length)
        this.heard.push(message)
        if (message.op === OP.handshake && discord.answers) this.send(OP.frame, READY)
      }
    })
  }

  send(op: number, data: unknown): void {
    this.socket.write(encodeFrame(op, data))
  }

  /** The application it said it is. */
  get client(): unknown {
    return this.heard.find((m) => m.op === OP.handshake)?.data
  }

  /** Every activity it asked for, in order. */
  get activities(): (PresenceActivity | null)[] {
    return this.heard.filter((m) => m.op === OP.frame && m.data.cmd === 'SET_ACTIVITY').map((m) => m.data.args.activity)
  }
}

class FakeDiscord {
  callers: Caller[] = []
  /** Says READY after the handshake, as Discord does. */
  answers = true
  private server: Server | null = null

  constructor(private readonly path: string) {}

  open(): Promise<void> {
    const server = (this.server = createServer((socket) => void this.callers.push(new Caller(socket, this))))
    return new Promise((done) => server.listen(this.path, done))
  }

  /** As when Discord is closed: every pipe goes with it. */
  async shut(): Promise<void> {
    const { server } = this
    this.server = null
    for (const caller of this.callers) caller.socket.destroy()
    if (server) await new Promise((done) => server.close(done))
  }

  get last(): Caller {
    return this.callers.at(-1)!
  }
}

let dir = ''
let asked: number[] = []
let made: { close(): void | Promise<void> }[] = []

/** Windows has pipes by name only, and everything else has them as files. */
const pipePath = (n: number): string =>
  process.platform === 'win32' ? `\\\\?\\pipe\\obsidian-test-${process.pid}-${dir.slice(-6)}-${n}` : join(dir, `discord-ipc-${n}`)
const pipe = (n: number): string => {
  asked.push(n)
  return pipePath(n)
}
const discordAt = async (n = 0): Promise<FakeDiscord> => {
  const discord = new FakeDiscord(pipePath(n))
  made.push({ close: () => discord.shut() })
  await discord.open()
  return discord
}
const presence = (): DiscordPresence => {
  const made_ = new DiscordPresence({ pipe })
  made.push(made_)
  return made_
}
/** A clock to move by hand. The pipe and setImmediate stay real. */
const pretendClock = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-discord-'))
  asked = []
  made = []
  setLanguage('en', 'en-US')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const one of made.reverse()) await one.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

describe('messages on the pipe', () => {
  it('start with the kind and the length, lowest byte first', () => {
    const frame = encodeFrame(OP.frame, { a: 'é' })
    expect([...frame.subarray(0, 8)]).toEqual([1, 0, 0, 0, 10, 0, 0, 0]) // The length is in bytes, not letters.
    expect(frame.subarray(8).toString('utf8')).toBe('{"a":"é"}')
    expect(new FrameReader().push(frame)).toEqual([{ op: 1, data: { a: 'é' } }])
  })

  it('are put together from any pieces', () => {
    const first = encodeFrame(OP.frame, { cmd: 'DISPATCH', text: 'Pokémon 🎮' })
    const second = encodeFrame(OP.ping, { n: 2 })
    const both = Buffer.concat([first, second])
    const wanted = [{ op: 1, data: { cmd: 'DISPATCH', text: 'Pokémon 🎮' } }, { op: 3, data: { n: 2 } }]
    expect(new FrameReader().push(both)).toEqual(wanted)
    for (const size of [1, 3, 7, 8, 9, first.length - 1, first.length + 1]) {
      const reader = new FrameReader()
      const got = []
      for (let at = 0; at < both.length; at += size) got.push(...reader.push(both.subarray(at, at + size)))
      expect(got, `in pieces of ${size}`).toEqual(wanted)
    }
  })

  it('may be empty, and of a kind Obsidian does not know', () => {
    const empty = Buffer.alloc(8)
    empty.writeInt32LE(9, 0)
    expect(new FrameReader().push(empty)).toEqual([{ op: 9, data: null }])
  })

  it('are refused when they are longer than Discord ever sends, or not JSON', () => {
    const header = (length: number): Buffer => {
      const bytes = Buffer.alloc(8)
      bytes.writeInt32LE(1, 0)
      bytes.writeInt32LE(length, 4)
      return bytes
    }
    expect(() => new FrameReader().push(header(1024 * 1024 + 1))).toThrow(/Discord/)
    expect(() => new FrameReader().push(header(-1))).toThrow(/Discord/)
    expect(() => new FrameReader().push(Buffer.concat([header(3), Buffer.from('{{{')]))).toThrow()
    expect(new FrameReader().push(header(1024 * 1024))).toEqual([]) // Still waiting for the rest.
  })
})

describe('telling Discord', () => {
  it('says which application it is, waits for Discord to be ready, then sends the activity', async () => {
    const discord = await discordAt()
    discord.answers = false
    const activity = playing('Outer Wilds')
    presence().set(APP, activity)
    await until(() => discord.last?.client)
    expect(discord.last.heard).toEqual([{ op: OP.handshake, data: { v: 1, client_id: APP } }])
    await settle()
    expect(discord.last.activities).toEqual([])
    discord.last.send(OP.frame, READY)
    await until(() => discord.last.activities.length)
    const sent = discord.last.heard[1]!
    expect(sent.op).toBe(OP.frame)
    expect(sent.data).toEqual({ cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: expect.stringMatching(/^[\da-f-]{36}$/) })
    expect(discord.callers).toHaveLength(1)
  })

  it('does not look for Discord while there is nothing to show', async () => {
    const discord = await discordAt()
    const shown = presence()
    shown.set(APP, null)
    shown.set('', playing('Outer Wilds')) // No application to show it under.
    await settle()
    expect(asked).toEqual([])
    expect(discord.callers).toEqual([])
  })

  it('takes the activity down again, and sends nothing that Discord already shows', async () => {
    const discord = await discordAt()
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    shown.set(APP, playing('Outer Wilds')) // The same, though not the same object.
    shown.set(APP, playing('Outer Wilds'))
    await settle()
    expect(discord.last.activities).toHaveLength(1)
    shown.set(APP, null)
    shown.set(APP, null)
    shown.set('', null)
    await until(() => discord.last.activities.length > 1)
    await settle()
    expect(discord.last.activities).toEqual([playing('Outer Wilds'), null])
    expect(new Set(discord.last.heard.slice(1).map((m) => m.data.nonce)).size).toBe(2)
    // The pipe is kept for the next game.
    shown.set(APP, playing('Tunic'))
    await until(() => discord.last.activities.length > 2)
    expect(discord.callers).toHaveLength(1)
  })

  it('gives up a pipe that is still being opened when there is nothing to show any more', async () => {
    const discord = await discordAt()
    discord.answers = false
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.client)
    shown.set(APP, null)
    await until(() => discord.last.gone)
    expect(discord.last.activities).toEqual([])
  })

  it('sends no more than five changes in twenty seconds, and then only the newest', async () => {
    pretendClock()
    const discord = await discordAt()
    const shown = presence()
    for (let n = 1; n <= 8; n++) shown.set(APP, playing(`Game ${n}`))
    await until(() => discord.last?.activities.length)
    expect(discord.last.activities).toEqual([playing('Game 8')]) // The others were never sent, as Discord wasn't ready yet.
    for (let n = 1; n <= 7; n++) shown.set(APP, playing(`Level ${n}`))
    await until(() => discord.last.activities.length >= 5)
    await settle()
    expect(discord.last.activities.map((a) => a?.details)).toEqual(['Game 8', 'Level 1', 'Level 2', 'Level 3', 'Level 4'])
    vi.advanceTimersByTime(19_000)
    shown.set(APP, playing('Level 8'))
    await settle()
    expect(discord.last.activities).toHaveLength(5)
    vi.advanceTimersByTime(2_000)
    await until(() => discord.last.activities.length > 5)
    await settle()
    expect(discord.last.activities.map((a) => a?.details).slice(5)).toEqual(['Level 8'])
    // What is wanted by then may be what Discord shows already.
    for (let n = 1; n <= 4; n++) shown.set(APP, playing(`Boss ${n}`))
    shown.set(APP, playing('Boss 5'))
    shown.set(APP, playing('Boss 4'))
    vi.advanceTimersByTime(60_000)
    await settle()
    expect(discord.last.activities.map((a) => a?.details).slice(6)).toEqual(['Boss 1', 'Boss 2', 'Boss 3', 'Boss 4'])
  })

  it('answers when Discord asks whether it is still there', async () => {
    const discord = await discordAt()
    presence().set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    discord.last.send(OP.ping, { seq: 7, text: 'é' })
    await until(() => discord.last.heard.some((m) => m.op === OP.pong))
    expect(discord.last.heard.at(-1)).toEqual({ op: OP.pong, data: { seq: 7, text: 'é' } })
  })

  it('takes everything down and lets go when Obsidian closes', async () => {
    pretendClock()
    const discord = await discordAt()
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    shown.close()
    await until(() => discord.last.gone)
    expect(discord.last.activities).toEqual([playing('Outer Wilds'), null])
    shown.set(APP, playing('Tunic'))
    shown.close()
    vi.advanceTimersByTime(60_000)
    await settle()
    expect(discord.callers).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('finding Discord', () => {
  it('tries every pipe in turn, and uses the first that answers', async () => {
    const discord = await discordAt(3)
    presence().set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    expect(asked).toEqual([0, 1, 2, 3])
  })

  it('looks again every fifteen seconds while Discord is not running, and stops when nothing is to be shown', async () => {
    pretendClock()
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => asked.length === 10)
    await settle()
    expect(asked).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    shown.set(APP, playing('Tunic')) // A change alone is no reason to look again.
    await settle()
    vi.advanceTimersByTime(14_000)
    await settle()
    expect(asked).toHaveLength(10)
    const discord = await discordAt()
    vi.advanceTimersByTime(1_000)
    await until(() => discord.last?.activities.length)
    expect(discord.last.activities).toEqual([playing('Tunic')])
    expect(asked).toHaveLength(11)
    expect(console.error).not.toHaveBeenCalled()

    await discord.shut()
    await settle()
    expect(vi.getTimerCount()).toBe(1)
    shown.set(APP, null)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    await settle()
    expect(asked).toHaveLength(11)
  })

  it('finds Discord again after it was closed, and shows the activity again', async () => {
    pretendClock()
    const discord = await discordAt()
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    await discord.shut()
    await settle()
    const again = await discordAt()
    shown.set(APP, playing('Tunic'))
    vi.advanceTimersByTime(14_000)
    await settle()
    expect(again.callers).toEqual([])
    vi.advanceTimersByTime(1_000)
    await until(() => again.last?.activities.length)
    expect(again.last.client).toEqual({ v: 1, client_id: APP })
    expect(again.last.activities).toEqual([playing('Tunic')])
  })

  it('opens the pipe anew for another application', async () => {
    const discord = await discordAt()
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    shown.set(OTHER, playing('Outer Wilds'))
    await until(() => discord.callers.length === 2 && discord.last.activities.length)
    const [before, after] = discord.callers as [Caller, Caller]
    await until(() => before.gone)
    expect(before.activities).toEqual([playing('Outer Wilds'), null])
    expect(after.client).toEqual({ v: 1, client_id: OTHER })
    expect(after.activities).toEqual([playing('Outer Wilds')])
  })

  it('logs once why Discord refuses an application, and keeps trying quietly', async () => {
    pretendClock()
    const discord = await discordAt()
    discord.answers = false
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    for (let tries = 1; tries <= 3; tries++) {
      await until(() => discord.callers.length === tries && discord.last.client)
      discord.last.send(OP.close, { code: 4000, message: 'Invalid Client ID' })
      await until(() => discord.last.gone && asked.length === tries * 10)
      await settle()
      vi.advanceTimersByTime(15_000)
    }
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Invalid Client ID'))
  })

  it('logs an activity Discord does not take, without sending it again', async () => {
    const discord = await discordAt()
    const shown = presence()
    shown.set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.activities.length)
    discord.last.send(OP.frame, { cmd: 'SET_ACTIVITY', evt: 'ERROR', data: { code: 4000, message: 'child "activity" fails' }, nonce: 'x' })
    discord.last.send(OP.frame, { cmd: 'SET_ACTIVITY', evt: 'ERROR', data: { code: 4000, message: 'child "activity" fails' }, nonce: 'y' })
    discord.last.send(OP.frame, { cmd: 'SET_ACTIVITY', evt: null, data: {}, nonce: 'z' })
    discord.last.send(OP.frame, READY)
    await until(() => vi.mocked(console.error).mock.calls.length)
    await settle()
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(discord.last.activities).toHaveLength(1)
    expect(discord.last.gone).toBe(false)
  })

  it('leaves a pipe that does not talk like Discord', async () => {
    const discord = await discordAt()
    discord.answers = false
    presence().set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.client)
    discord.last.socket.write(Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n'))
    await until(() => discord.last.gone)
    await until(() => asked.length === 10) // The other pipes may have the real one.
  })

  it('gives a pipe ten seconds to answer', async () => {
    pretendClock()
    const discord = await discordAt()
    discord.answers = false
    presence().set(APP, playing('Outer Wilds'))
    await until(() => discord.last?.client)
    vi.advanceTimersByTime(9_000)
    await settle()
    expect(discord.last.gone).toBe(false)
    vi.advanceTimersByTime(1_000)
    await until(() => discord.last.gone)
  })

  it('never throws at whoever asked', () => {
    const shown = new DiscordPresence({ pipe: () => { throw new Error('no pipes here') } })
    expect(() => shown.set(APP, playing('Outer Wilds'))).not.toThrow()
    expect(console.error).toHaveBeenCalledTimes(1)
    shown.close()
  })
})

describe('what Discord is told about a game', () => {
  const told = (extra: Partial<Game>, showPlaytime = false): PresenceActivity => presenceFor(game(extra), 1234, { showPlaytime })

  it('has the title, the store, the start and a cover Discord can fetch', () => {
    const cover = 'https://images.gog-statics.com/abc.jpg'
    expect(told({ cover })).toEqual({
      type: 0,
      details: 'X-COM',
      state: 'on GOG',
      timestamps: { start: 1234 },
      assets: { large_image: cover, large_text: 'X-COM', small_image: DISCORD_ASSET, small_text: 'Obsidian Launcher' },
      instance: false
    })
  })

  it('never names a file on this PC, and uses its own image instead', () => {
    const own = { large_image: 'obsidian', large_text: 'X-COM' }
    for (const cover of [
      'C:\\Users\\me\\AppData\\Roaming\\Obsidian Launcher\\covers\\1.png', '\\\\nas\\art\\1.png', '/home/me/1.png',
      'obsidian-art://art/x/cover?v=1', 'http://example.com/1.png', 'file:///C:/1.png', 'HTTPS://example.com/1.png',
      'https://example.com/a b.png', `https://example.com/${'a'.repeat(240)}.png`, '', undefined
    ]) {
      expect(told({ cover }).assets, String(cover)).toEqual(own)
      expect(JSON.stringify(told({ cover, store: 'manual' })), String(cover)).not.toMatch(/Users|nas|obsidian-art|example|png/)
    }
    expect(told({ cover: `https://example.com/${'a'.repeat(232)}.png` }).assets.large_image).toHaveLength(256)
  })

  it("uses Steam's own cover for a Steam game without one", () => {
    const steam = 'https://cdn.cloudflare.steamstatic.com/steam/apps/620/library_600x900.jpg'
    expect(told({ store: 'steam', appId: '620', cover: 'C:\\Steam\\appcache\\librarycache\\620\\library_600x900.jpg' }).assets)
      .toEqual({ large_image: steam, large_text: 'X-COM', small_image: 'obsidian', small_text: 'Obsidian Launcher' })
    expect(told({ store: 'steam', appId: '620' }).assets.large_image).toBe(steam)
    expect(told({ store: 'steam', appId: '620', cover: 'https://example.com/620.jpg' }).assets.large_image).toBe('https://example.com/620.jpg')
    for (const appId of ['', 'abc', '620/../1', '6 20']) expect(told({ store: 'steam', appId }).assets.large_image, appId).toBe('obsidian')
    expect(told({ store: 'epic', appId: '620' }).assets.large_image).toBe('obsidian')
  })

  it('keeps every text within what Discord takes', () => {
    const long = told({ title: 'Long '.repeat(40) })
    expect(long.details).toHaveLength(128)
    expect(long.details.endsWith(' Long Lo…')).toBe(true)
    expect(long.assets.large_text).toBe(long.details)
    // Never half an emoji.
    const emoji = told({ title: `${'a'.repeat(126)}🎮🎮` }).details
    expect(emoji).toBe(`${'a'.repeat(126)}…`)
    expect(told({ title: `${'a'.repeat(126)}🎮` }).details).toBe(`${'a'.repeat(126)}🎮`)
    expect(told({ title: 'a'.repeat(128) }).details).toBe('a'.repeat(128))
    expect(told({ title: `${'a'.repeat(120)}\ud83c` }).details.isWellFormed()).toBe(true)
    // At least two characters, without showing anything that isn't in the title.
    const short = told({ title: ' Z ' })
    expect(short.details).toBe('Z\u200B')
    expect(short.assets.large_text).toHaveLength(2)
    expect(told({ title: 'Go\n  West' }).details).toBe('Go West')
    expect(told({ title: '  ' }).details).toBe('Obsidian Launcher')
  })

  it('adds the total playtime only when that is wanted and there is some', () => {
    expect(told({ playtimeMin: 750 }).state).toBe('on GOG')
    expect(told({ playtimeMin: 750 }, true).state).toBe('on GOG · 12.5 h played')
    expect(told({ playtimeMin: 6000 }, true).state).toBe('on GOG · 100.0 h played')
    expect(told({ playtimeMin: 45.7 }, true).state).toBe('on GOG · 45 min played')
    expect(told({ playtimeMin: 0 }, true).state).toBe('on GOG')
    expect(told({ playtimeMin: NaN }, true).state).toBe('on GOG')
    // With the time it has been open this time, where that is known.
    const withSession = (playedSec: number): string | undefined => presenceFor(game({ playtimeMin: 750 }), 1234, { showPlaytime: true, playedSec }).state
    expect(withSession(46_800)).toBe('on GOG · 13.0 h played')
    expect(withSession(3_599)).toBe('on GOG · 59 min played')
    expect(withSession(59)).toBe('on GOG')
    expect(presenceFor(game({ playtimeMin: 750 }), 1234, { showPlaytime: false, playedSec: 46_800 }).state).toBe('on GOG')
    expect(told({ store: 'battlenet' }).state).toBe('on Battle.net')
  })

  it('names no store for a game added by hand', () => {
    expect(told({ store: 'manual' })).not.toHaveProperty('state')
    expect(told({ store: 'manual', playtimeMin: 90 }, true).state).toBe('1.5 h played')
  })

  it('is in the language Obsidian is in', () => {
    setLanguage('de', 'de-DE')
    expect(told({ store: 'steam', playtimeMin: 750 }, true).state).toBe('auf Steam · 12,5 Std. gespielt')
  })
})

describe('the application id', () => {
  it('is empty or a number of 17 to 20 digits', () => {
    for (const good of ['', '12345678901234567', APP, '12345678901234567890']) {
      expect(isDiscordAppId(good), good).toBe(true)
      expect(isSetting('discordAppId', good), good).toBe(true)
    }
    for (const bad of ['1234567890123456', '123456789012345678901', ' 123456789012345678', '12345678901234567x', '1234567890123456\n7', '１２３４５６７８９０１２３４５６７８', 123456789012345678, null, undefined, [APP]]) {
      expect(isDiscordAppId(bad), String(bad)).toBe(false)
      expect(isSetting('discordAppId', bad), String(bad)).toBe(false)
    }
  })

  it('is checked with the other settings', () => {
    expect(checkSettings({ discordPresence: true, discordAppId: APP, discordShowPlaytime: true }))
      .toEqual({ discordPresence: true, discordAppId: APP, discordShowPlaytime: true })
    for (const bad of [{ discordPresence: 'yes' }, { discordAppId: 'obsidian' }, { discordShowPlaytime: 1 }, { discordAppId: 5 }]) {
      expect(() => checkSettings(bad), JSON.stringify(bad)).toThrow(/setting/)
    }
  })
})

describe('the Discord settings', () => {
  const settings: Settings = {
    theme: 'obsidian', coverSize: 168, installDir: 'C:\\Games', minimizeOnLaunch: true, closeToTray: false, startWithWindows: false,
    notifications: true, language: 'system', helperPaths: {}, saveBackupDir: '', pauseWhilePlaying: false, keepAwake: true, autoUpdate: false,
    welcomed: true, globalShortcut: '', uiScale: 1, startFullScreen: false, library: DEFAULT_VIEW, savedFilters: [], showOneCopy: false,
    discordPresence: false, discordAppId: '', discordShowPlaytime: false, seenVersion: ''
  }
  /** The group as it is drawn, with or without an application of Obsidian's own. */
  const drawn = async (extra: Partial<Settings>, ownId = ''): Promise<string> => {
    vi.resetModules()
    vi.doMock('../src/shared/discord', async (original) => ({ ...(await original<object>()), DISCORD_APP_ID: ownId }))
    const { DiscordSettings } = await import('../src/renderer/src/DiscordSettings')
    return renderToStaticMarkup(createElement(DiscordSettings, { settings: { ...settings, ...extra }, set: () => {} }))
  }
  afterEach(() => vi.doUnmock('../src/shared/discord'))

  it('asks for an application id while Obsidian has none of its own', async () => {
    const off = await drawn({})
    expect(off.match(/type="checkbox"/g)).toHaveLength(2)
    expect(off).not.toContain('checked')
    expect(off).toContain(`<label for="setting-discordAppId">${t('settings.discordAppId')}</label>`)
    expect(off).toContain('<input id="setting-discordAppId"')
    expect(off).toContain('<code>obsidian</code>')
    expect(off).not.toContain(t('settings.discordNeedsId'))
    expect(await drawn({ discordPresence: true })).toContain(t('settings.discordNeedsId'))
    const on = await drawn({ discordPresence: true, discordAppId: APP, discordShowPlaytime: true })
    expect(on.match(/checked=""/g)).toHaveLength(2)
    expect(on).toContain(`value="${APP}"`)
    expect(on).toContain('aria-invalid="false"')
    expect(on).not.toContain(t('settings.discordNeedsId'))
    expect(on).not.toContain(t('settings.discordAppIdBad'))
  })

  it('asks for none when Obsidian has its own', async () => {
    const own = await drawn({ discordPresence: true }, OTHER)
    expect(own.match(/<input/g)).toHaveLength(2)
    expect(own).not.toContain(t('settings.discordAppId'))
    expect(own).not.toContain(t('settings.discordNeedsId'))
  })
})
