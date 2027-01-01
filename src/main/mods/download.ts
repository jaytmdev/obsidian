/**
 * Fetches mods and the lists of them. Only over https, only from the hosts a source names as its
 * own, and never more or for longer than the caller allows. A file only counts once it has the
 * size, and the checksum where the source gives one, that the source said it would have.
 */
import { createHash } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { hostIn } from '../shop-policy'
import { ModError } from './paths'

const MAX_REDIRECTS = 5
const REDIRECTS = [301, 302, 303, 307, 308]
const STALL_MS = 30_000

export interface Source {
  /** As the user knows it, for messages. */
  name: string
  /** '*.example.com' covers example.com and everything under it. Anything else is an exact host. */
  hosts: string[]
  /** Sent with every request. Sources ask to be told which program is calling. */
  headers: Record<string, string>
}

export interface Limits {
  maxBytes: number
  /** For the whole answer. */
  timeoutMs: number
  /** How long the connection may stay silent. */
  stallMs?: number
}

export interface Expected {
  /** The exact size, when the source gives it. */
  size?: number
  hash?: { algorithm: 'sha1' | 'sha256' | 'sha512' | 'md5'; hex: string }
}

export type Fetch = typeof fetch

/** Gives up once nothing has arrived for a while, or the whole thing has taken too long. */
function watch(limits: Limits): { signal: AbortSignal; alive(): void; stop(): void } {
  const controller = new AbortController()
  const stall = (): NodeJS.Timeout => setTimeout(() => controller.abort(), limits.stallMs ?? STALL_MS)
  let timer = stall()
  const whole = setTimeout(() => controller.abort(), limits.timeoutMs)
  return {
    signal: controller.signal,
    alive: () => {
      clearTimeout(timer)
      timer = stall()
    },
    stop: () => {
      clearTimeout(timer)
      clearTimeout(whole)
    }
  }
}

/** Follows redirects by hand, so every address is checked before anything is asked of it. */
async function request(fetchIt: Fetch, source: Source, start: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
  let url = start
  const asked = URL.canParse(start) ? new URL(start).hostname : ''
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!hostIn(source.hosts, url)) {
      throw new ModError(`${source.name} sent Obsidian to an address that isn't its own, so nothing was downloaded.`)
    }
    // What is sent for this one request, such as a key, stays with the host it was meant for.
    const own = new URL(url).hostname === asked ? headers : {}
    const response = await fetchIt(url, { redirect: 'manual', signal, headers: { ...source.headers, ...own } })
    if (response.ok) return response
    await response.body?.cancel().catch(() => {})
    const next = REDIRECTS.includes(response.status) && response.headers.get('location')
    if (!next) throw new ModError(refusal(source, response.status))
    if (!URL.canParse(next, url)) throw new ModError(`${source.name} sent an address Obsidian could not read. Try again later.`)
    url = new URL(next, url).href
  }
  throw new ModError(`${source.name} kept redirecting. Try again later.`)
}

function refusal(source: Source, status: number): string {
  if (status === 429) return `${source.name} is limiting requests from your connection. Try again in a few minutes.`
  if (status === 401 || status === 403) return `${source.name} refused the request (error ${status}).`
  if (status === 404) return `${source.name} no longer has that.`
  return `${source.name} couldn't answer (error ${status}). Try again later.`
}

/** Network trouble in words that help. Everything else is passed on as it is. */
function plain(err: unknown, source: Source, timedOut: boolean): Error {
  if (err instanceof ModError) return err
  if (timedOut) return new ModError(`${source.name} stopped answering. Check your connection and try again.`)
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOSPC') return new ModError('The drive is full. Free some space and try again.')
  // fetch reports every connection problem as a TypeError.
  if (err instanceof TypeError) return new ModError(`Obsidian couldn't reach ${source.name}. Check your connection and try again.`)
  return err instanceof Error ? err : new Error(String(err))
}

/** Hands over an answer piece by piece, and stops when it is longer than allowed. */
export async function fetchChunks(
  fetchIt: Fetch, source: Source, url: string, limits: Limits, take: (chunk: Uint8Array) => void | Promise<void>,
  headers?: Record<string, string>
): Promise<number> {
  const watcher = watch(limits)
  try {
    const response = await request(fetchIt, source, url, watcher.signal, headers)
    let received = 0
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      watcher.alive()
      received += chunk.byteLength
      if (received > limits.maxBytes) throw new ModError(`${source.name} sent more than Obsidian takes, so it stopped.`)
      await take(chunk)
    }
    return received
  } catch (err) {
    throw plain(err, source, watcher.signal.aborted)
  } finally {
    watcher.stop()
  }
}

/** A small answer in JSON. */
export async function fetchJson(fetchIt: Fetch, source: Source, url: string, limits: Limits, headers?: Record<string, string>): Promise<unknown> {
  const parts: Uint8Array[] = []
  await fetchChunks(fetchIt, source, url, limits, (chunk) => void parts.push(chunk), { Accept: 'application/json', ...headers })
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new ModError(`${source.name} sent an answer Obsidian could not read. Try again later.`)
  }
}

/**
 * Downloads a file to `to`, which must not exist yet. When it isn't exactly what was expected, it is
 * deleted again and this throws.
 */
export async function download(fetchIt: Fetch, source: Source, url: string, to: string, limits: Limits, expected: Expected): Promise<number> {
  if (expected.size !== undefined && expected.size > limits.maxBytes) throw new ModError('That file is larger than Obsidian downloads.')
  const out = await open(to, 'wx')
  try {
    const hash = expected.hash && createHash(expected.hash.algorithm)
    const most = expected.size ?? limits.maxBytes
    const size = await fetchChunks(fetchIt, source, url, { ...limits, maxBytes: most }, async (chunk) => {
      hash?.update(chunk)
      await out.writeFile(chunk) // Carries on from the last write, and never writes only part of a chunk.
    })
    await out.sync()
    await out.close()
    if ((expected.size !== undefined && size !== expected.size) || (hash && hash.digest('hex') !== expected.hash!.hex.toLowerCase())) {
      throw new ModError(`The download didn't match what ${source.name} said it would be, so Obsidian deleted it. Try again.`)
    }
    return size
  } catch (err) {
    await out.close().catch(() => {})
    await rm(to, { force: true }).catch(() => {})
    throw err
  }
}
