/** Serves Obsidian's own page. Unlike a file:// page, it can't read any other file on the PC. */
import { protocol } from 'electron'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'

export const PAGE_SCHEME = 'obsidian-app'
export const PAGE_URL = `${PAGE_SCHEME}://ui/index.html`
/** A host of its own, as Chromium keeps the text size for each host, and changing one page's would change the other's. */
export const OVERLAY_URL = `${PAGE_SCHEME}://overlay/overlay.html`
const HOSTS = ['ui', 'overlay']

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
}

/** The file an address stands for, or null when it isn't part of the page. */
export function pageFile(folder: string, address: string): string | null {
  try {
    const url = new URL(address)
    const file = join(folder, decodeURIComponent(url.pathname))
    const way = relative(folder, file)
    const inside = way !== '' && !isAbsolute(way) && !way.startsWith('..')
    return HOSTS.includes(url.host) && inside && TYPES[extname(file).toLowerCase()] ? file : null
  } catch {
    return null
  }
}

export function servePage(folder: string): void {
  protocol.handle(PAGE_SCHEME, async (request) => {
    const file = pageFile(folder, request.url)
    const body = file && (await readFile(file).catch(() => null))
    if (!file || !body) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(body), {
      headers: { 'Content-Type': TYPES[extname(file).toLowerCase()]!, 'X-Content-Type-Options': 'nosniff' }
    })
  })
}
