import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { entryPath } from '../src/main/mods/paths'
import { Zip, ZIP_LIMITS, type ZipLimits } from '../src/main/mods/zip'
import { makeZip, type Made, type MadeOptions } from './make-zip'

let dir: string
let count = 0
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'obsidian-zip-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const save = (bytes: Buffer): string => {
  const file = join(dir, `${count++}.zip`)
  writeFileSync(file, bytes)
  return file
}
const open = (entries: Made[], options?: MadeOptions, limits?: Partial<ZipLimits>): Promise<Zip> =>
  Zip.open(save(makeZip(entries, options)), { ...ZIP_LIMITS, ...limits })
/** Opens an archive and unpacks every file, closing it whatever happens. */
const unpackAll = async (bytes: Buffer, limits?: Partial<ZipLimits>): Promise<Record<string, string>> => {
  const zip = await Zip.open(save(bytes), { ...ZIP_LIMITS, ...limits })
  try {
    const out: Record<string, string> = {}
    for (const entry of zip.files) out[entry.path] = (await zip.read(entry, 1 << 20)).toString()
    return out
  } finally {
    await zip.close()
  }
}
const refused = (entries: Made[], options?: MadeOptions, limits?: Partial<ZipLimits>): Promise<unknown> =>
  expect(unpackAll(makeZip(entries, options), limits)).rejects.toThrow()

describe('a good archive', () => {
  const entries: Made[] = [
    { name: 'BepInEx/' }, { name: 'BepInEx/plugins/Mod.dll', data: 'x'.repeat(5000) }, { name: 'readme.txt', data: 'stored', store: true },
    { name: 'empty.cfg' }, { name: 'Ünï/çödé 名前.txt', data: 'ja' }
  ]

  it('lists its files and folders, and unpacks them as they were packed', async () => {
    const zip = await open(entries, { comment: Buffer.from('made for a test') })
    expect(zip.entries.map((e) => [e.path, e.folder, e.size])).toEqual([
      ['BepInEx', true, 0], ['BepInEx/plugins/Mod.dll', false, 5000], ['readme.txt', false, 6], ['empty.cfg', false, 0], ['Ünï/çödé 名前.txt', false, 2]
    ])
    expect(zip.files).toHaveLength(4)
    const to = join(dir, 'Mod.dll')
    const { size, sha256 } = await zip.unpack(zip.entries[1]!, to)
    expect(readFileSync(to, 'utf8')).toBe('x'.repeat(5000))
    expect(size).toBe(5000)
    expect(sha256).toMatch(/^[0-9a-f]{64}$/)
    expect((await zip.unpack(zip.entries[1]!, null)).sha256).toBe(sha256) // Nowhere, for the checksum alone.
    expect((await zip.read(zip.entries[2]!, 100)).toString()).toBe('stored')
    expect((await zip.read(zip.entries[3]!, 100)).length).toBe(0)
    await zip.close()
  })

  it('reads the larger records that big archives use', async () => {
    const wide = entries.map((e) => ({ ...e, wide: true }))
    expect(await unpackAll(makeZip(wide, { wideEnd: true }))).toEqual(await unpackAll(makeZip(entries)))
    expect(Object.keys(await unpackAll(makeZip(entries, { wideEnd: true })))).toHaveLength(4)
  })

  it('takes backslashes for the separators they are on Windows', async () => {
    expect(Object.keys(await unpackAll(makeZip([{ name: 'Mods\\Cool\\a.txt', data: 'a' }])))).toEqual(['Mods/Cool/a.txt'])
  })

  it('never writes over a file that is already there', async () => {
    const zip = await open([{ name: 'a.txt', data: 'new' }])
    const to = join(dir, 'a.txt')
    writeFileSync(to, 'old')
    await expect(zip.unpack(zip.files[0]!, to)).rejects.toThrow(/EEXIST/)
    expect(readFileSync(to, 'utf8')).toBe('old')
    await zip.close()
  })

  it('reads a small file only when it is as small as expected', async () => {
    const zip = await open([{ name: 'manifest.json', data: '{}'.repeat(100) }])
    await expect(zip.read(zip.files[0]!, 100)).rejects.toThrow(/too large/)
    await zip.close()
  })
})

describe('an archive that is not what it says', () => {
  const good = makeZip([{ name: 'a.txt', data: 'hello '.repeat(200) }, { name: 'b/c.txt', data: 'second' }])

  it('is refused wherever it is cut off', async () => {
    for (const length of [0, 1, 21, 22, 30, 60, good.length - 40, good.length - 22, good.length - 1]) {
      await expect(unpackAll(good.subarray(0, length)), `cut at ${length}`).rejects.toThrow(/isn't a zip file Obsidian can read/)
    }
  })

  it('is refused when it is something else', async () => {
    await expect(unpackAll(Buffer.from('MZ'.repeat(500)))).rejects.toThrow(/not a zip file at all/)
    await expect(unpackAll(Buffer.concat([good, Buffer.from('more')]))).rejects.toThrow(/not a zip file at all/)
    // A program with a zip at its end, which some tools unpack and others run.
    await expect(unpackAll(Buffer.concat([Buffer.from('MZ program'), good]))).rejects.toThrow(/something else attached/)
  })

  it('is refused with anything between its files and its list', async () => {
    await refused([{ name: 'a.txt', data: 'a' }], { end: (end) => end.writeUInt32LE(end.readUInt32LE(16) - 1, 16) })
    await refused([{ name: 'a.txt', data: 'a' }], { end: (end) => end.writeUInt32LE(end.readUInt32LE(12) - 1, 12) })
  })

  it('is refused when its list is shorter or longer than it says', async () => {
    await refused([{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }], { end: (end) => end.writeUInt16LE(1, 10) })
    await refused([{ name: 'a.txt', data: 'a' }], { end: (end) => end.writeUInt16LE(2, 10) })
  })

  it('is refused when a file does not match its checksum, and leaves nothing behind', async () => {
    const zip = await open([{ name: 'a.txt', data: 'hello', crc: 12345 }])
    const to = join(dir, 'out.txt')
    await expect(zip.unpack(zip.files[0]!, to)).rejects.toThrow(/a\.txt is damaged/)
    expect(existsSync(to)).toBe(false)
    await zip.close()
  })

  it('is refused when a file is longer or shorter than it says', async () => {
    const zip = await open([{ name: 'long.bin', data: 'y'.repeat(100_000), size: 10 }, { name: 'short.bin', data: 'y'.repeat(10), size: 11 }])
    const to = join(dir, 'out.bin')
    await expect(zip.unpack(zip.files[0]!, to)).rejects.toThrow(/larger than it says/)
    await expect(zip.unpack(zip.files[1]!, to)).rejects.toThrow(/damaged/)
    expect(readdirSync(dir).filter((name) => !name.endsWith('.zip'))).toEqual([])
    await zip.close()
  })

  it('is refused when its packed bytes are not what unpacks', async () => {
    const bytes = makeZip([{ name: 'a.txt', data: 'hello '.repeat(200) }])
    bytes.fill(0xff, 40, 50)
    await expect(unpackAll(bytes)).rejects.toThrow(/a\.txt is damaged/)
    await refused([{ name: 'a.txt', data: 'plain', store: true, size: 4 }])
  })

  it('is refused when a file has one name in the list and another in its own header', async () => {
    await expect(unpackAll(makeZip([{ name: 'readme.txt', localName: 'evil.exe..', data: 'x' }]))).rejects.toThrow(/two different ways/)
  })

  it('is refused when two files share the same bytes', async () => {
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x'.repeat(100) }, { name: 'b.txt', data: 'x'.repeat(100), sameBytesAsLast: true }])))
      .rejects.toThrow(/overlap/)
  })

  it('is refused when it is protected, in parts, or packed another way', async () => {
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x', flags: 0x0801 }]))).rejects.toThrow(/password/)
    await refused([{ name: 'a.txt', data: 'x', flags: 0x0840 }])
    await refused([{ name: 'a.txt', data: 'x', flags: 0x2800 }])
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x', method: 12 }]))).rejects.toThrow(/packed in a way/)
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x', method: 9 }]))).rejects.toThrow(/packed in a way/)
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x' }], { end: (end) => end.writeUInt16LE(1, 4) }))).rejects.toThrow(/several parts/)
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x' }], { end: (end) => end.writeUInt16LE(1, 6) }))).rejects.toThrow(/several parts/)
  })

  it('is refused when its two end records disagree', async () => {
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: 'x' }, { name: 'b.txt', data: 'y' }], { wideEnd: true, end: (end) => end.writeUInt16LE(1, 10) })))
      .rejects.toThrow(/two different things/)
  })

  it('is refused when it holds a link or a device', async () => {
    await expect(unpackAll(makeZip([{ name: 'link', data: '../../etc/passwd', mode: 0o120777 }]))).rejects.toThrow(/link/)
    await expect(unpackAll(makeZip([{ name: 'pipe', mode: 0o010644 }]))).rejects.toThrow(/link or a device/)
    await expect(unpackAll(makeZip([{ name: 'junction', attributes: 0x410 }]))).rejects.toThrow(/link/)
    expect(await unpackAll(makeZip([{ name: 'file', data: 'x', mode: 0o100755 }, { name: 'dir/', mode: 0o040755 }, { name: 'hidden', data: 'y', attributes: 0x22 }])))
      .toEqual({ file: 'x', hidden: 'y' })
  })

  it('is refused when two entries would land in one place', async () => {
    await expect(unpackAll(makeZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }]))).rejects.toThrow(/two files named/)
    await expect(unpackAll(makeZip([{ name: 'Mods/A.txt', data: '1' }, { name: 'mods/a.TXT', data: '2' }]))).rejects.toThrow(/two files named/)
    await expect(unpackAll(makeZip([{ name: 'a', data: '1' }, { name: 'A/b.txt', data: '2' }]))).rejects.toThrow(/both a file and a folder/)
    await expect(unpackAll(makeZip([{ name: 'a/' , data: 'x', store: true }]))).rejects.toThrow(/folder a has contents/)
  })

  it('is refused when its names are not text', async () => {
    const bytes = makeZip([{ name: 'caf\u00e9.txt', data: 'x', flags: 0 }])
    const latin = Buffer.from(bytes.toString('latin1').replaceAll('caf\u00c3\u00a9', 'caf\u00e9\u0000').replaceAll('\u0000.txt', '.txtx'), 'latin1')
    await expect(unpackAll(latin)).rejects.toThrow(/old encoding/)
  })

  it('is refused past each limit, before anything is unpacked', async () => {
    const three: Made[] = [{ name: 'a', data: 'aaaa' }, { name: 'b', data: 'bbbb' }, { name: 'c', data: 'cccc' }]
    await expect(open(three, {}, { entries: 2 })).rejects.toThrow(/more than 2 files/)
    await expect(open(three, {}, { fileBytes: 3 })).rejects.toThrow(/larger than Obsidian unpacks/)
    await expect(open(three, {}, { totalBytes: 11 })).rejects.toThrow(/unpacks to more than Obsidian allows/)
    expect((await unpackAll(makeZip(three), { entries: 3, fileBytes: 4, totalBytes: 12 }))['c']).toBe('cccc')
    // Two megabytes of nothing pack to a couple of thousand bytes.
    const bomb: Made[] = [{ name: 'zeros.bin', data: Buffer.alloc(2 * 1024 ** 2) }]
    await expect(open(bomb)).rejects.toThrow(/far more than its packed size/)
    const fine = await open(bomb, {}, { ratio: 2000 })
    await fine.close()
    // The same lie told by the headers alone: a small file that says it is huge.
    await expect(open([{ name: 'a', data: 'tiny', size: 3 * 1024 ** 3, store: true }])).rejects.toThrow()
  })
})

describe('the names of files in an archive', () => {
  it.each([
    ['BepInEx/plugins/Cool Mod/Cool.dll', 'BepInEx/plugins/Cool Mod/Cool.dll'], ['a\\b\\c.txt', 'a/b/c.txt'], ['folder/', 'folder'],
    ['.hidden/..config', '.hidden/..config'], ['Ünï/名前.txt', 'Ünï/名前.txt'], ['console.log', 'console.log'], ['com10.txt', 'com10.txt']
  ])('takes %j', (name, path) => {
    expect(entryPath(name)).toBe(path)
  })

  it.each([
    ['/etc/passwd'], ['\\Windows\\System32\\evil.dll'], ['C:/Windows/evil.dll'], ['C:evil.dll'], ['\\\\server\\share\\evil.dll'],
    ['../evil.dll'], ['..\\..\\evil.dll'], ['a/../../evil.dll'], ['a/..'], ['./a'], ['a//b'], ['a/./b'], [''], ['/'],
    ['readme.txt:evil.exe'], ['a/file.txt::$DATA'], ['CON'], ['nul.txt'], ['Mods/aux'], ['COM1.dll'], ['lpt9.tar.gz'], ['prn /x'], ['CONIN$'],
    ['com\u00b9'], ['trailing.'], ['trailing '], ['mid. /x'], ['a<b'], ['a>b'], ['a"b'], ['a|b'], ['a?b'], ['a*b'], ['a\u0000b'], ['a\nb'],
    ['a\u001fb'], ['x'.repeat(256)], [`${'a/'.repeat(600)}b`], ['bad\ud800surrogate']
  ])('refuses %j', (name) => {
    expect(() => entryPath(name)).toThrow(/The archive has a file named/)
  })

  it('refuses them in an archive too, whatever else is in it', async () => {
    for (const name of ['../../evil.dll', '/abs.txt', 'C:\\x.txt', 'a.txt:stream', 'NUL', 'dir/../../x']) {
      await expect(unpackAll(makeZip([{ name: 'fine.txt', data: 'ok' }, { name, data: 'bad' }])), name).rejects.toThrow(/The archive has a file named/)
    }
  })
})
