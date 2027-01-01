import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { download, fetchJson, type Source } from '../src/main/mods/download'
import { fakeWeb, json, redirect } from './mods-online'

const source: Source = { name: 'Modsite', hosts: ['modsite.example', '*.cdn.example'], headers: { 'User-Agent': 'Obsidian-Launcher/1' } }
const limits = { maxBytes: 1000, timeoutMs: 5000 }
const file = Buffer.from('a mod'.repeat(20))
const sha256 = createHash('sha256').update(file).digest('hex')
let dir: string
let to: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obsidian-download-'))
  to = join(dir, 'mod.zip')
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

it('downloads a file that is what the source said, following it to its other hosts', async () => {
  const web = fakeWeb({
    'https://modsite.example/get/1': redirect('https://files.cdn.example/1.zip'),
    'https://files.cdn.example/1.zip': { body: file, pieces: 7 }
  })
  expect(await download(web.fetch, source, 'https://modsite.example/get/1', to, limits, { size: file.length, hash: { algorithm: 'sha256', hex: sha256.toUpperCase() } })).toBe(100)
  expect(readFileSync(to)).toEqual(file)
  expect(web.asked.map((a) => a.headers['User-Agent'])).toEqual(['Obsidian-Launcher/1', 'Obsidian-Launcher/1'])
})

it('asks nothing of an address that is not secure or not one of the hosts', async () => {
  for (const url of [
    'http://modsite.example/1.zip', 'https://modsite.example.evil.test/1.zip', 'https://evil.test/1.zip', 'https://modsite.example:8443/1.zip',
    'https://user:pass@modsite.example/1.zip', 'https://cdn.example.evil.test/1.zip', 'file:///C:/Windows/win.ini', 'not an address'
  ]) {
    const web = fakeWeb({ [url]: { body: file } })
    await expect(download(web.fetch, source, url, to, limits, {}), url).rejects.toThrow(/isn't its own/)
    expect(web.asked).toEqual([])
    expect(existsSync(to)).toBe(false)
  }
})

it('stops when it is sent on to somewhere else, or round in circles', async () => {
  const away = fakeWeb({ 'https://modsite.example/1': redirect('https://evil.test/1.zip'), 'https://evil.test/1.zip': { body: file } })
  await expect(download(away.fetch, source, 'https://modsite.example/1', to, limits, {})).rejects.toThrow(/isn't its own/)
  expect(away.asked.map((a) => a.url)).toEqual(['https://modsite.example/1'])
  const insecure = fakeWeb({ 'https://modsite.example/1': redirect('http://modsite.example/1.zip') })
  await expect(download(insecure.fetch, source, 'https://modsite.example/1', to, limits, {})).rejects.toThrow(/isn't its own/)
  const circle = fakeWeb({ 'https://modsite.example/1': redirect('/1') })
  await expect(download(circle.fetch, source, 'https://modsite.example/1', to, limits, {})).rejects.toThrow(/kept redirecting/)
  expect(circle.asked).toHaveLength(6)
  expect(existsSync(to)).toBe(false)
})

it('keeps a key for the host it was meant for', async () => {
  const web = fakeWeb({
    'https://modsite.example/api/file': redirect('https://files.cdn.example/list.json'),
    'https://files.cdn.example/list.json': json({ ok: true })
  })
  expect(await fetchJson(web.fetch, source, 'https://modsite.example/api/file', limits, { apikey: 'secret' })).toEqual({ ok: true })
  expect(web.asked[0]!.headers['apikey']).toBe('secret')
  expect(web.asked[1]!.headers).not.toHaveProperty('apikey')
  expect(web.asked[1]!.headers['User-Agent']).toBe('Obsidian-Launcher/1')
})

it('deletes a file that is not the size or has not the checksum it should have', async () => {
  const web = fakeWeb({ 'https://modsite.example/1.zip': { body: file, pieces: 30 } })
  const get = (expected: Parameters<typeof download>[5], most = 1000): Promise<number> =>
    download(web.fetch, source, 'https://modsite.example/1.zip', to, { ...limits, maxBytes: most }, expected)
  await expect(get({ size: 99 })).rejects.toThrow(/more than Obsidian takes/)
  await expect(get({ size: 101 })).rejects.toThrow(/didn't match what Modsite said/)
  await expect(get({ hash: { algorithm: 'sha256', hex: 'a'.repeat(64) } })).rejects.toThrow(/didn't match what Modsite said/)
  await expect(get({ size: 100, hash: { algorithm: 'sha512', hex: sha256 } })).rejects.toThrow(/didn't match/)
  await expect(get({}, 99)).rejects.toThrow(/more than Obsidian takes/)
  await expect(get({ size: 5000 })).rejects.toThrow(/larger than Obsidian downloads/)
  expect(existsSync(to)).toBe(false)
  expect(await get({})).toBe(100)
})

it('never writes over a file that is there', async () => {
  const web = fakeWeb({ 'https://modsite.example/1.zip': { body: file } })
  writeFileSync(to, 'mine')
  await expect(download(web.fetch, source, 'https://modsite.example/1.zip', to, limits, {})).rejects.toThrow(/EEXIST/)
  expect(readFileSync(to, 'utf8')).toBe('mine')
})

it('gives up on a connection that goes quiet or takes too long', async () => {
  const web = fakeWeb({ 'https://modsite.example/1.zip': { body: file, hang: true } })
  await expect(download(web.fetch, source, 'https://modsite.example/1.zip', to, { ...limits, stallMs: 30 }, {})).rejects.toThrow(/stopped answering/)
  await expect(download(web.fetch, source, 'https://modsite.example/1.zip', to, { ...limits, timeoutMs: 30 }, {})).rejects.toThrow(/stopped answering/)
  expect(existsSync(to)).toBe(false)
})

it('says what went wrong in words', async () => {
  const web = fakeWeb({
    'https://modsite.example/429': { status: 429 }, 'https://modsite.example/403': { status: 403 }, 'https://modsite.example/404': { status: 404 },
    'https://modsite.example/500': { status: 500 }, 'https://modsite.example/html': { body: '<html>' }, 'https://modsite.example/big': { body: 'x'.repeat(2000) }
  })
  const ask = (path: string): Promise<unknown> => fetchJson(web.fetch, source, `https://modsite.example/${path}`, limits)
  await expect(ask('429')).rejects.toThrow(/limiting requests/)
  await expect(ask('403')).rejects.toThrow(/refused the request \(error 403\)/)
  await expect(ask('404')).rejects.toThrow(/no longer has that/)
  await expect(ask('500')).rejects.toThrow(/error 500/)
  await expect(ask('html')).rejects.toThrow(/could not read/)
  await expect(ask('big')).rejects.toThrow(/more than Obsidian takes/)
  await expect(ask('offline')).rejects.toThrow(/couldn't reach Modsite/)
})
