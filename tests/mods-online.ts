/** A stand-in for the web, for tests of the mod sources: answers by address, and a note of what was asked. */
export interface Answer {
  status?: number
  body?: string | Uint8Array
  /** Sent in pieces of this size. */
  pieces?: number
  headers?: Record<string, string>
  /** Never finishes, as a connection that went quiet. */
  hang?: boolean
}

export interface FakeWeb {
  fetch: typeof fetch
  asked: { url: string; headers: Record<string, string> }[]
  pages: Map<string, Answer | (() => Answer)>
}

export function fakeWeb(pages: Record<string, Answer | (() => Answer)> = {}): FakeWeb {
  const web: FakeWeb = {
    asked: [],
    pages: new Map(Object.entries(pages)),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      web.asked.push({ url, headers: { ...(init?.headers as Record<string, string>) } })
      const page = web.pages.get(url)
      if (!page) throw new TypeError('fetch failed')
      const answer = typeof page === 'function' ? page() : page
      const bytes = typeof answer.body === 'string' ? Buffer.from(answer.body) : (answer.body ?? new Uint8Array())
      const size = answer.pieces ?? 64 * 1024
      const signal = init?.signal
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () => controller.error(signal.reason))
        },
        pull(controller) {
          if (answer.hang) return new Promise<void>(() => {})
          const at = (this as unknown as { at?: number }).at ?? 0
          if (at >= bytes.length) return controller.close()
          controller.enqueue(bytes.subarray(at, at + size))
          ;(this as unknown as { at: number }).at = at + size
        }
      })
      const status = answer.status ?? 200
      return new Response(status === 204 || status === 304 || (status >= 300 && status < 400) ? null : body, { status, headers: answer.headers })
    }) as typeof fetch
  }
  return web
}

export const json = (value: unknown): Answer => ({ body: JSON.stringify(value), headers: { 'content-type': 'application/json' } })
export const redirect = (to: string, status = 302): Answer => ({ status, headers: { location: to } })
