/**
 * Downloads the store tools, and the one that measures frames, from their official GitHub releases. A file only
 * gets the name Obsidian runs once it matches the SHA-256 that GitHub publishes for it, or the one written here.
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HelperId } from '../shared/types'

export type ToolId = HelperId | 'presentmon'

/** Both package lists for Windows, Scoop's main one and winget's, give this fingerprint for the file below. */
export const FRAME_TOOL = { version: 'v2.6.1', sha256: '809c339627136cb618b1c702a330045614d90bed42a9a4c74f0d817d8142845a' }

/** With `pinned`, only that version is used. It reads what Windows says about other programs, so it is never just the newest. */
const TOOLS: Record<ToolId, { repo: string; asset: string; pinned?: typeof FRAME_TOOL }> = {
  legendary: { repo: 'legendary-gl/legendary', asset: 'legendary_windows_x64.exe' },
  gogdl: { repo: 'Heroic-Games-Launcher/heroic-gogdl', asset: 'gogdl_windows_x86_64.exe' },
  nile: { repo: 'imLinguin/nile', asset: 'nile_windows_x86_64.exe' },
  presentmon: { repo: 'GameTechDev/PresentMon', asset: `PresentMon-${FRAME_TOOL.version.slice(1)}-x64.exe`, pinned: FRAME_TOOL }
}

const API_HOSTS = ['api.github.com']
/** github.com redirects each download to one of the others. */
const FILE_HOSTS = ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']

const MAX_BYTES = 100 * 1024 * 1024
const MAX_REDIRECTS = 5
const REDIRECTS = [301, 302, 303, 307, 308]
/** GitHub allows 60 questions an hour, so remember the answer for that long. */
const CHECK_EVERY_MS = 60 * 60_000

const OFFLINE = "Obsidian couldn't reach GitHub. Check your connection and try again."
const STALLED = 'The download stopped responding. Check your connection and try again.'

interface Release {
  version: string
  url: string
  /** Missing for a version that is written here, where the fingerprint says enough. */
  size?: number
  sha256: string
}

interface Installed {
  version: string
  sha256: string
}

export interface HelperInstallerDeps {
  /** Obsidian's data folder. Tools go in tools/<id> inside it. */
  dir: string
  fetch: typeof fetch
  /** Percent done, then null when the download has ended either way. */
  onProgress(id: ToolId, percent: number | null): void
  /** How long the connection may stay silent. */
  stallMs?: number
}

export class HelperInstaller {
  private readonly busy = new Set<ToolId>()
  private readonly checked = new Map<ToolId, { at: number; version: string }>()

  constructor(private readonly deps: HelperInstallerDeps) {}

  async install(id: ToolId): Promise<string> {
    const { asset } = tool(id)
    if (this.busy.has(id)) throw new Error(`Obsidian is already downloading ${id}.`)
    this.busy.add(id)
    const file = this.path(id, asset)
    const part = `${file}.part`
    try {
      this.deps.onProgress(id, 0)
      const release = await this.latest(id)
      await mkdir(this.path(id), { recursive: true })
      await this.download(id, release, part)
      await replace(part, file, id)
      const record: Installed = { version: release.version, sha256: release.sha256 }
      const recordPart = this.path(id, 'installed.json.part')
      await writeFile(recordPart, JSON.stringify(record))
      await rename(recordPart, this.path(id, 'installed.json'))
      return file
    } catch (err) {
      await rm(part, { force: true }).catch(() => {})
      throw plainError(err)
    } finally {
      this.busy.delete(id)
      this.deps.onProgress(id, null)
    }
  }

  installedPath(id: ToolId): string | null {
    const file = this.path(id, tool(id).asset)
    return statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null
  }

  /** Takes the tool away again. */
  async remove(id: ToolId): Promise<void> {
    await rm(this.path(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {
      throw new Error(`Windows wouldn't let Obsidian delete ${id}. Close any program that is using it, then try again.`)
    })
  }

  /** The latest version, if it is newer than the one Obsidian installed. Null if Obsidian installed none. */
  async newerVersion(id: ToolId): Promise<string | null> {
    if (!this.installedPath(id)) return null
    let latest = this.checked.get(id)
    if (!latest || Date.now() - latest.at > CHECK_EVERY_MS) {
      const { version } = await this.latest(id).catch((err: unknown) => {
        throw plainError(err)
      })
      latest = { at: Date.now(), version }
      this.checked.set(id, latest)
    }
    const installed = this.installedVersion(id)
    return !installed || isNewer(latest.version, installed) ? latest.version : null
  }

  private path(id: ToolId, ...rest: string[]): string {
    return join(this.deps.dir, 'tools', id, ...rest)
  }

  private installedVersion(id: ToolId): string | null {
    try {
      const { version } = JSON.parse(readFileSync(this.path(id, 'installed.json'), 'utf8')) as Partial<Installed>
      return typeof version === 'string' ? version : null
    } catch {
      return null
    }
  }

  private async latest(id: ToolId): Promise<Release> {
    const { repo, asset, pinned } = tool(id)
    if (pinned) return { ...pinned, url: `https://github.com/${repo}/releases/download/${pinned.version}/${asset}` }
    const watch = this.watch()
    let answer: { tag_name?: unknown; assets?: unknown }
    try {
      const url = `https://api.github.com/repos/${repo}/releases/latest`
      const response = await this.request(url, API_HOSTS, watch.signal)
      answer = ((await response.json()) ?? {}) as typeof answer
    } catch (err) {
      throw watch.signal.aborted ? new Error(OFFLINE) : err
    } finally {
      watch.stop()
    }
    const assets = (Array.isArray(answer.assets) ? answer.assets : []) as Record<string, unknown>[]
    const found = assets.find((a) => a?.['name'] === asset)
    if (!found || typeof answer.tag_name !== 'string') {
      throw new Error(`The latest ${id} release has no Windows version yet. Try again later.`)
    }
    const { browser_download_url: url, size, digest } = found
    const sha256 = typeof digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1] : undefined
    if (!sha256) {
      throw new Error(`GitHub gives no checksum for the latest ${id}, so Obsidian can't check the file and won't use it.`)
    }
    if (typeof url !== 'string' || !url.toLowerCase().startsWith(`https://github.com/${repo}/releases/download/`.toLowerCase())) {
      throw new Error(`The latest ${id} release points somewhere unexpected, so Obsidian didn't download it.`)
    }
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > MAX_BYTES) {
      throw new Error(`The latest ${id} release is an unexpected size, so Obsidian didn't download it.`)
    }
    return { version: answer.tag_name, url, size, sha256: sha256.toLowerCase() }
  }

  private async download(id: ToolId, release: Release, part: string): Promise<void> {
    const watch = this.watch()
    try {
      const response = await this.request(release.url, FILE_HOSTS, watch.signal)
      if (!response.body) throw new Error(OFFLINE)
      const size = release.size ?? Number(response.headers.get('content-length')) // Only to show how far along it is.
      const hash = createHash('sha256')
      const out = await open(part, 'w')
      let received = 0
      let shown = 0
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          watch.alive()
          received += chunk.byteLength
          if (received > (release.size ?? MAX_BYTES)) break
          hash.update(chunk)
          await out.writeFile(chunk) // Carries on from the last write, and never writes only part of a chunk.
          const percent = size ? Math.min(100, Math.floor((received / size) * 100)) : 0
          if (percent > shown) this.deps.onProgress(id, (shown = percent))
        }
        await out.sync()
      } finally {
        await out.close()
      }
      if ((release.size !== undefined && received !== release.size) || hash.digest('hex') !== release.sha256) {
        throw new Error(`The ${id} download didn't match its checksum, so Obsidian deleted it. Try again.`)
      }
    } catch (err) {
      throw watch.signal.aborted ? new Error(STALLED) : err
    } finally {
      watch.stop()
    }
  }

  /** Follows redirects by hand, so every address is checked before anything is asked of it. */
  private async request(start: string, hosts: string[], signal: AbortSignal): Promise<Response> {
    let url = start
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const { protocol, hostname, port } = new URL(url)
      if (protocol !== 'https:' || port || !hosts.includes(hostname)) {
        throw new Error("GitHub sent Obsidian to an address it doesn't trust, so the download was stopped.")
      }
      const response = await this.deps.fetch(url, {
        redirect: 'manual',
        signal,
        // Names the app only. GitHub refuses requests without one.
        headers: { 'User-Agent': 'Obsidian', ...(hosts === API_HOSTS && { Accept: 'application/vnd.github+json' }) }
      })
      if (response.ok) return response
      await response.body?.cancel().catch(() => {})
      const next = REDIRECTS.includes(response.status) && response.headers.get('location')
      if (!next) throw new Error(refusal(response))
      if (!URL.canParse(next, url)) throw new Error('GitHub sent an address Obsidian could not read. Try again later.')
      url = new URL(next, url).href
    }
    throw new Error('GitHub kept redirecting the download. Try again later.')
  }

  /** Gives up once nothing has arrived for a while. */
  private watch(): { signal: AbortSignal; alive(): void; stop(): void } {
    const controller = new AbortController()
    const start = (): NodeJS.Timeout => setTimeout(() => controller.abort(), this.deps.stallMs ?? 30_000)
    let timer = start()
    return {
      signal: controller.signal,
      alive: () => {
        clearTimeout(timer)
        timer = start()
      },
      stop: () => clearTimeout(timer)
    }
  }
}

function tool(id: ToolId): (typeof TOOLS)[ToolId] {
  if (!Object.hasOwn(TOOLS, id)) throw new Error("Obsidian doesn't know that store tool.")
  return TOOLS[id]
}

function refusal(response: Response): string {
  const { status, headers } = response
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    const reset = Number(headers.get('x-ratelimit-reset')) * 1000
    const when = reset > Date.now()
      ? `after ${new Date(reset).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      : 'in an hour'
    return `GitHub is limiting requests from your connection. Try again ${when}.`
  }
  return `GitHub couldn't provide the download (error ${status}). Try again later.`
}

/** Moves the new file into place. Antivirus often holds a new program for a moment, so try a few times. */
async function replace(from: string, to: string, id: ToolId): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
      if (attempt === 5) throw new Error(`${id} is in use. Wait for its downloads to finish, then try again.`)
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt))
    }
  }
}

/** Compares versions such as v1.2.0 and 1.10. Falls back to "different" for any other form. */
export function isNewer(latest: string, installed: string): boolean {
  const parts = (version: string): number[] | null =>
    /^v?\d+(\.\d+)*$/i.test(version) ? version.replace(/^v/i, '').split('.').map(Number) : null
  const a = parts(latest)
  const b = parts(installed)
  if (!a || !b) return latest !== installed
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0)
    if (difference) return difference > 0
  }
  return false
}

/** Turns network and disk errors into something the user can act on. */
function plainError(err: unknown): Error {
  const code = (err as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC') return new Error('The drive is full. Free some space and try again.')
  if (code === 'EACCES' || code === 'EPERM') return new Error("Windows didn't let Obsidian save the file. Check your antivirus.")
  // fetch reports every connection problem as a TypeError, and a cut-off answer as a SyntaxError.
  if (err instanceof TypeError || err instanceof SyntaxError) return new Error(OFFLINE)
  return err instanceof Error ? err : new Error(String(err))
}
