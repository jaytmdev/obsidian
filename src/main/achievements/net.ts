/** Asking a store something small: it gets a few seconds and a few MB, and is never followed elsewhere. */

export interface Answer {
  status: number
  type: string
  bytes: Buffer
}

export interface AskOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  maxBytes?: number
}

const TIMEOUT_MS = 15_000
const MAX_BYTES = 4 * 1024 * 1024

/** Says why in plain words, whatever went wrong underneath. */
const unreachable = (): Error => new Error("The store couldn't be reached, or took too long to answer.")
const tooLong = (): Error => new Error('The answer was far too long.')

/** Throws when the store can't be reached, takes too long, sends too much or points somewhere else. */
export async function ask(fetcher: typeof fetch, url: string, options: AskOptions = {}): Promise<Answer> {
  const maxBytes = options.maxBytes ?? MAX_BYTES
  const response = await fetcher(url, {
    headers: options.headers,
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS)
  }).catch(() => {
    throw unreachable()
  })
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw tooLong()
  }
  // The length isn't always given, and needn't be true, so count what really arrives.
  const parts: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  const next = async (): Promise<Uint8Array | null> => {
    const part = await reader?.read().catch(() => {
      throw unreachable() // The time can run out in the middle of an answer too.
    })
    return part && !part.done ? part.value : null
  }
  for (let part = await next(); part; part = await next()) {
    size += part.byteLength
    if (size > maxBytes) {
      await reader?.cancel().catch(() => {})
      throw tooLong()
    }
    parts.push(part)
  }
  return { status: response.status, type, bytes: Buffer.concat(parts) }
}

/** The answer as JSON, or null when it isn't. */
export function jsonOf(answer: Answer): unknown {
  try {
    return JSON.parse(answer.bytes.toString('utf8')) as unknown
  } catch {
    return null
  }
}

/** Where the stores keep the pictures of their achievements. Obsidian itself fetches from nowhere else. */
const ICON_HOSTS = ['steamstatic.com', 'gog.com', 'gog-statics.com', 'epicgames.com', 'unrealengine.com']
const ICON_MAX_BYTES = 512 * 1024
const ICON_TIMEOUT_MS = 4000

/** A picture for a notification, which Windows only takes from this PC. Null when there is none to be had. */
export async function fetchIcon(fetcher: typeof fetch, address: string | undefined): Promise<Buffer | null> {
  if (!address || !URL.canParse(address)) return null
  const { protocol, hostname } = new URL(address)
  if (protocol !== 'https:' || !ICON_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`))) return null
  try {
    const answer = await ask(fetcher, address, { maxBytes: ICON_MAX_BYTES, timeoutMs: ICON_TIMEOUT_MS })
    return answer.status === 200 && /^image\/(jpeg|png)$/.test(answer.type) && answer.bytes.length ? answer.bytes : null
  } catch {
    return null // The notification is worth showing without it.
  }
}
