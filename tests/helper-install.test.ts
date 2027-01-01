import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HelperInstaller, isNewer } from '../src/main/helper-install'

const API = 'https://api.github.com/repos/imLinguin/nile/releases/latest'
const FILE = 'https://github.com/imLinguin/nile/releases/download/v1.2.0/nile_windows_x86_64.exe'
const CDN = 'https://release-assets.githubusercontent.com/file?token=1'
const NEW = 'the new program'

let dir: string
let asked: string[]
let progress: (number | null)[]
let answers: Record<string, () => Response | Promise<Response>>
let installer: HelperInstaller

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
const redirect = (location: string) => (): Response => new Response(null, { status: 302, headers: { location } })

function release(change: Record<string, unknown> = {}, tag = 'v1.2.0'): () => Response {
  const asset = {
    name: 'nile_windows_x86_64.exe', size: NEW.length, digest: `sha256:${sha(NEW)}`, browser_download_url: FILE, ...change
  }
  return () => Response.json({ tag_name: tag, assets: [{ name: 'nile_linux_x86_64' }, asset] })
}

function folder(): string[] {
  const path = join(dir, 'tools', 'nile')
  return existsSync(path) ? readdirSync(path).sort() : []
}

function putOld(version = 'v1.0.0'): string {
  const file = join(dir, 'tools', 'nile', 'nile_windows_x86_64.exe')
  mkdirSync(join(dir, 'tools', 'nile'), { recursive: true })
  writeFileSync(file, 'old')
  writeFileSync(join(dir, 'tools', 'nile', 'installed.json'), JSON.stringify({ version }))
  return file
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-tools-'))
  asked = []
  progress = []
  answers = { [API]: release(), [FILE]: redirect(CDN), [CDN]: () => new Response(NEW) }
  installer = new HelperInstaller({
    dir,
    stallMs: 1500,
    onProgress: (_id, percent) => progress.push(percent),
    fetch: async (url, init) => {
      asked.push(String(url))
      expect(init?.redirect).toBe('manual')
      const answer = answers[String(url)]
      if (!answer) throw new Error(`Unexpected request: ${String(url)}`)
      return answer()
    }
  })
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('installing a store tool', () => {
  it('saves the verified file and its version', async () => {
    const path = await installer.install('nile')
    expect(path).toBe(join(dir, 'tools', 'nile', 'nile_windows_x86_64.exe'))
    expect(readFileSync(path, 'utf8')).toBe(NEW)
    expect(asked).toEqual([API, FILE, CDN])
    expect(installer.installedPath('nile')).toBe(path)
    expect(folder()).toEqual(['installed.json', 'nile_windows_x86_64.exe'])
    expect(progress).toEqual([0, 100, null])
    expect(await installer.newerVersion('nile')).toBeNull()
  })

  it('takes only the version of the frame tool that is written here, and asks nobody for another', async () => {
    const url = 'https://github.com/GameTechDev/PresentMon/releases/download/v2.6.1/PresentMon-2.6.1-x64.exe'
    answers[url] = () => new Response('not the real one')
    await expect(installer.install('presentmon')).rejects.toThrow(/didn't match its checksum/)
    expect(asked).toEqual([url])
    expect(installer.installedPath('presentmon')).toBeNull()
    expect(readdirSync(join(dir, 'tools', 'presentmon'))).toEqual([])
    await installer.remove('presentmon')
    expect(existsSync(join(dir, 'tools', 'presentmon'))).toBe(false)
  })

  it('writes a file that arrives in pieces in order', async () => {
    answers[CDN] = () => new Response(new Blob([NEW]).stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        for (const byte of chunk) out.enqueue(Uint8Array.of(byte))
      }
    })))
    expect(readFileSync(await installer.install('nile'), 'utf8')).toBe(NEW)
    expect(progress.length).toBe(NEW.length + 2)
  })

  it.each([
    ['altered', () => 'x'.repeat(NEW.length)],
    ['too long', () => `${NEW}!`],
    ['cut short', () => NEW.slice(0, -1)]
  ])('keeps the old version when the download is %s', async (_name, body) => {
    const file = putOld()
    answers[CDN] = () => new Response(body())
    await expect(installer.install('nile')).rejects.toThrow("didn't match")
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(folder()).toEqual(['installed.json', 'nile_windows_x86_64.exe'])
    expect(progress.at(-1)).toBeNull()
  })

  it.each([
    ['has no digest', { digest: undefined }, 'no checksum'],
    ['has a weaker digest', { digest: 'md5:abc' }, 'no checksum'],
    ['has another name', { name: 'nile_windows_x86_64.exe.zip' }, 'no Windows version'],
    ['is hosted elsewhere', { browser_download_url: 'https://github.com/someone/nile/releases/download/x.exe' }, 'unexpected'],
    ['is huge', { size: 2 ** 40 }, 'unexpected size']
  ])('downloads nothing when the asset %s', async (_name, change, message) => {
    answers[API] = release(change)
    await expect(installer.install('nile')).rejects.toThrow(message)
    expect(asked).toEqual([API])
  })

  it.each(['https://example.com/x.exe', 'http://github.com/x.exe', 'https://github.com.example.com/x', 'https://github.com:8443/x'])(
    'does not follow a redirect to %s',
    async (url) => {
      answers[FILE] = redirect(url)
      await expect(installer.install('nile')).rejects.toThrow("doesn't trust")
      expect(asked).not.toContain(url)
    }
  )

  it('gives up on endless redirects', async () => {
    answers[FILE] = redirect(FILE)
    await expect(installer.install('nile')).rejects.toThrow('kept redirecting')
  })

  it('refuses a second download of the same tool, then allows another later', async () => {
    const first = installer.install('nile')
    await expect(installer.install('nile')).rejects.toThrow('already downloading')
    await first
    await expect(installer.install('nile')).resolves.toBeTruthy()
  })

  it('explains rate limits, being offline and a stalled connection', async () => {
    answers[API] = () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
    await expect(installer.install('nile')).rejects.toThrow('limiting requests')
    answers[API] = () => Promise.reject(new TypeError('fetch failed'))
    await expect(installer.install('nile')).rejects.toThrow("couldn't reach GitHub")

    const stalled = new HelperInstaller({
      dir,
      stallMs: 30,
      onProgress: () => {},
      fetch: async (url, init) => {
        if (String(url) === API) return release()()
        return new Response(new ReadableStream({
          start: (out) => init!.signal!.addEventListener('abort', () => out.error(new Error('aborted')))
        }))
      }
    })
    await expect(stalled.install('nile')).rejects.toThrow('stopped responding')
    expect(folder()).toEqual([])
  })

  it('rejects ids it does not know', async () => {
    await expect(installer.install('../evil' as 'nile')).rejects.toThrow("doesn't know")
    await expect(installer.install('constructor' as 'nile')).rejects.toThrow("doesn't know")
    expect(asked).toEqual([])
  })
})

describe('newer versions', () => {
  it('offers a newer release, and asks GitHub only once an hour', async () => {
    putOld()
    expect(await installer.newerVersion('nile')).toBe('v1.2.0')
    expect(await installer.newerVersion('nile')).toBe('v1.2.0')
    expect(asked).toEqual([API])
  })

  it('does not ask about tools Obsidian did not install', async () => {
    expect(await installer.newerVersion('nile')).toBeNull()
    expect(asked).toEqual([])
  })

  it('compares numbers, not text', () => {
    expect(isNewer('0.21.1', '0.9.9')).toBe(true)
    expect(isNewer('v1.2.0', '1.2')).toBe(false)
    expect(isNewer('1.1.9', '1.2.0')).toBe(false)
    expect(isNewer('nightly-2', 'nightly-1')).toBe(true)
  })
})
