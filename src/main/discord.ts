/**
 * Shows the game that is open on Discord. Discord's own app listens on a pipe on this PC, and shows the
 * user's friends what it is told there. Obsidian itself sends nothing over the internet for this.
 */
import { randomUUID } from 'node:crypto'
import { connect, type Socket } from 'node:net'
import { DISCORD_ASSET } from '../shared/discord'
import { formatNumber, t } from '../shared/i18n'
import { STORE_NAMES, type Game } from '../shared/types'

/** Discord's app takes the first of these that is free, so a second copy of it has a later one. */
const PIPES = 10
const windowsPipe = (n: number): string => `\\\\?\\pipe\\discord-ipc-${n}`

export const OP = { handshake: 0, frame: 1, close: 2, ping: 3, pong: 4 } as const

const HEADER = 8
/** Discord's messages are a few thousand bytes. Anything longer than this isn't one of them. */
const FRAME_MAX = 1024 * 1024

export interface Frame {
  op: number
  data: unknown
}

/** A message as it goes over the pipe: the kind and the length as two numbers, then JSON. */
export function encodeFrame(op: number, data: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(data ?? null), 'utf8')
  const frame = Buffer.alloc(HEADER + body.length)
  frame.writeInt32LE(op, 0)
  frame.writeInt32LE(body.length, 4)
  body.copy(frame, HEADER)
  return frame
}

/** Puts messages together from the pieces they arrive in. Throws when what arrives can't be Discord's. */
export class FrameReader {
  private kept: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): Frame[] {
    this.kept = this.kept.length ? Buffer.concat([this.kept, chunk]) : chunk
    const frames: Frame[] = []
    while (this.kept.length >= HEADER) {
      const length = this.kept.readInt32LE(4)
      if (length < 0 || length > FRAME_MAX) throw new Error(`A message of ${length} bytes isn't one of Discord's.`)
      if (this.kept.length < HEADER + length) break
      const text = this.kept.toString('utf8', HEADER, HEADER + length)
      frames.push({ op: this.kept.readInt32LE(0), data: text ? JSON.parse(text) : null })
      this.kept = this.kept.subarray(HEADER + length)
    }
    return frames
  }
}

/** What Discord shows. The names are Discord's. */
export interface PresenceActivity {
  /** 0 is "Playing". */
  type: 0
  details: string
  state?: string
  /** Discord counts up from here by itself. */
  timestamps: { start: number }
  assets: { large_image: string; large_text: string; small_image?: string; small_text?: string }
  instance: false
}

/** Discord takes texts of 2 to 128 characters, and refuses everything when one of them is shorter or longer. */
const TEXT_MIN = 2
const TEXT_MAX = 128
/** An address of an image may be this long. */
const IMAGE_MAX = 256
const APP_NAME = 'Obsidian Launcher'

function fit(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim().toWellFormed()
  let out = clean
  if (clean.length > TEXT_MAX) {
    out = ''
    // Letter by letter, so that no emoji is cut in half.
    for (const letter of clean) {
      if (out.length + letter.length >= TEXT_MAX) break
      out += letter
    }
    out += '…'
  }
  // Takes no room, and unlike a space it isn't trimmed away again.
  return out.padEnd(TEXT_MIN, '\u200B')
}

/** An image Discord can fetch by itself. A file on this PC is none of its business, and it couldn't read it. */
function coverFor({ cover, store, appId }: Pick<Game, 'cover' | 'store' | 'appId'>): string | undefined {
  if (cover?.startsWith('https://') && cover.length <= IMAGE_MAX && !/\s/.test(cover)) return cover
  // Steam has a cover by this name for most games, whatever is kept on this PC.
  if (store === 'steam' && /^\d{1,12}$/.test(appId)) {
    return `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`
  }
  return undefined
}

function playtime(minutes: number): string {
  if (!(minutes >= 1)) return ''
  const time = minutes < 60 ? t('playtime.minutes', { n: Math.floor(minutes) }) : t('playtime.hours', { n: formatNumber(minutes / 60, 1) })
  return t('discord.played', { time })
}

/**
 * What to tell Discord about a game that has been open since `since`. `playedSec` is its total with the time it
 * has been open this time, for the caller that knows it; without it the total is the one from before.
 */
export function presenceFor(
  game: Pick<Game, 'title' | 'store' | 'appId' | 'cover' | 'playtimeMin'>, since: number, opts: { showPlaytime: boolean; playedSec?: number }
): PresenceActivity {
  const title = fit(game.title.trim() || APP_NAME)
  const cover = coverFor(game)
  const state = [
    game.store !== 'manual' && t('discord.onStore', { store: STORE_NAMES[game.store] }), // That one isn't a store.
    opts.showPlaytime && playtime(opts.playedSec === undefined ? game.playtimeMin : opts.playedSec / 60)
  ].filter(Boolean).join(' · ')
  return {
    type: 0,
    details: title,
    ...(state ? { state: fit(state) } : {}),
    timestamps: { start: since },
    assets: cover
      ? { large_image: cover, large_text: title, small_image: DISCORD_ASSET, small_text: APP_NAME }
      : { large_image: DISCORD_ASSET, large_text: title },
    instance: false
  }
}

/** How long to wait before looking for Discord again. */
const RETRY_MS = 15_000
/** How long Discord has to answer once the pipe is open. */
const HELLO_MS = 10_000
/** Discord takes 5 changes in 20 seconds. A little more than that, as its clock isn't ours. */
const SENDS = 5
const SENDS_MS = 20_500
/** Nothing, as JSON. */
const NOTHING = 'null'

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'

export interface PresenceOptions {
  /** Where Discord's pipes are, for 0 to 9. Tests have their own. */
  pipe?: (n: number) => string
}

/**
 * Keeps Discord showing the last activity asked for. Discord is only looked for while there is
 * something to show, and it not being there is no error.
 */
export class DiscordPresence {
  private readonly pipe: (n: number) => string
  private wanted: { appId: string; activity: PresenceActivity } | null = null
  private socket: Socket | null = null
  /** The application the connection is for, or the last try for one was. */
  private appId = ''
  /** Discord has said it is listening. */
  private ready = false
  /** What Discord shows for this connection, as JSON. */
  private shown = NOTHING
  /** When the last few changes were sent. */
  private sends: number[] = []
  private retry: NodeJS.Timeout | undefined
  private later: NodeJS.Timeout | undefined
  private hello: NodeJS.Timeout | undefined
  private said = ''
  private closed = false

  constructor(opts: PresenceOptions = {}) {
    this.pipe = opts.pipe ?? windowsPipe
  }

  /** Shows an activity under an application's name, or nothing for null. Never throws. */
  set(appId: string, activity: PresenceActivity | null): void {
    if (this.closed) return
    this.wanted = appId && activity ? { appId, activity } : null
    try {
      this.sync()
    } catch (err) {
      console.error('Discord could not be told what is being played:', err)
    }
  }

  /** Takes down what Discord shows and lets go of it, before Obsidian closes. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.wanted = null
    clearTimeout(this.retry)
    this.drop()
  }

  private sync(): void {
    const { wanted } = this
    if (!wanted) {
      clearTimeout(this.retry) // Nothing to show, so Discord isn't looked for either.
      this.retry = undefined
      if (this.socket && !this.ready) this.drop()
      else this.flush()
      return
    }
    if (this.socket && this.appId !== wanted.appId) this.drop() // Discord takes one application for each connection.
    if (this.socket) return this.flush()
    // A try that failed a moment ago is not repeated for every change, but another application is news.
    if (this.retry && this.appId === wanted.appId) return
    clearTimeout(this.retry)
    this.retry = undefined
    this.look(wanted.appId)
  }

  /** Tries the pipes one after the other, from `n` on. */
  private look(appId: string, n = 0): void {
    this.appId = appId
    if (n >= PIPES) return this.lookLater()
    const socket = connect(this.pipe(n))
    socket.unref() // Obsidian doesn't stay open for Discord.
    this.socket = socket
    const reader = new FrameReader()
    socket.on('connect', () => {
      if (this.socket !== socket) return
      socket.write(encodeFrame(OP.handshake, { v: 1, client_id: appId }))
      this.hello = setTimeout(() => socket.destroy(), HELLO_MS)
      this.hello.unref()
    })
    socket.on('data', (chunk: Buffer) => {
      if (this.socket !== socket) return
      try {
        for (const frame of reader.push(chunk)) this.hear(socket, frame)
      } catch {
        socket.destroy() // Whatever is at the other end, it isn't Discord.
      }
    })
    socket.on('error', () => {}) // 'close' comes next, and does what there is to do.
    socket.on('close', () => {
      if (this.socket !== socket) return // Let go of on purpose.
      const wasReady = this.ready
      this.drop()
      if (!this.wanted || this.closed) return
      // Discord itself went away, which takes a while to change. Anything else may be another program's pipe.
      if (wasReady) this.lookLater()
      else this.look(appId, n + 1)
    })
  }

  private lookLater(): void {
    clearTimeout(this.retry)
    this.retry = setTimeout(() => {
      this.retry = undefined
      if (this.wanted && !this.socket && !this.closed) this.look(this.wanted.appId)
    }, RETRY_MS)
    this.retry.unref()
  }

  private hear(socket: Socket, { op, data }: Frame): void {
    if (op === OP.ping) return void socket.write(encodeFrame(OP.pong, data))
    if (op === OP.close) {
      this.say(data)
      return void socket.destroy()
    }
    if (op !== OP.frame || !isObject(data)) return
    if (data['evt'] === 'ERROR') return this.say(data['data'])
    if (data['cmd'] !== 'DISPATCH' || data['evt'] !== 'READY' || this.ready) return
    clearTimeout(this.hello)
    this.ready = true
    this.flush()
  }

  /** Logs why Discord refused something, once for each reason. A wrong application id shows up here. */
  private say(problem: unknown): void {
    const message = isObject(problem) && typeof problem['message'] === 'string' ? problem['message'].slice(0, 200) : 'no reason given'
    if (message === this.said) return
    this.said = message
    console.error(`Discord refused what Obsidian sent: ${message}`)
  }

  /** Sends what is wanted now, unless Discord shows just that, or has been sent enough for the moment. */
  private flush(): void {
    clearTimeout(this.later)
    this.later = undefined
    if (!this.socket || !this.ready) return
    const activity = this.wanted?.activity ?? null
    const text = JSON.stringify(activity)
    if (text === this.shown) return
    const now = Date.now()
    this.sends = this.sends.filter((at) => now - at < SENDS_MS && at <= now)
    if (this.sends.length >= SENDS) {
      // By then something else may be wanted, and only that is sent.
      this.later = setTimeout(() => this.flush(), this.sends[0]! + SENDS_MS - now)
      this.later.unref()
      return
    }
    this.sends.push(now)
    this.shown = text
    this.socket.write(this.activityFrame(activity))
  }

  private activityFrame(activity: PresenceActivity | null): Buffer {
    return encodeFrame(OP.frame, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: randomUUID() })
  }

  /** Lets go of the connection, taking down first what Discord shows for it. */
  private drop(): void {
    const { socket } = this
    const showing = this.ready && this.shown !== NOTHING
    this.socket = null
    this.ready = false
    this.shown = NOTHING
    clearTimeout(this.later)
    clearTimeout(this.hello)
    this.later = this.hello = undefined
    if (!socket) return
    // Once that has gone out, there is nothing to wait for from the other end.
    if (showing && !socket.destroyed) socket.end(this.activityFrame(null), () => socket.destroy())
    else socket.destroy()
  }
}
