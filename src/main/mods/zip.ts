/**
 * A small, strict reader for .zip files, which come from strangers. It reads the list at the end of
 * the file and trusts nothing else: every name is checked, every size is capped, and a file only
 * counts as unpacked once its length and checksum match the list.
 *
 * Read: stored and deflated files, zip64 sizes. Refused: passwords, other packing methods, archives
 * in several parts, links, and anything before or after the zip itself.
 */
import { createHash } from 'node:crypto'
import { open, rm, type FileHandle } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'
import { entryPath, ModError, pathKey } from './paths'

export interface ZipLimits {
  /** Files and folders together. */
  entries: number
  fileBytes: number
  totalBytes: number
  /** How many times larger than its packed size a file may be. Only asked of files over RATIO_FROM. */
  ratio: number
}

export const ZIP_LIMITS: ZipLimits = { entries: 50_000, fileBytes: 4 * 1024 ** 3, totalBytes: 16 * 1024 ** 3, ratio: 200 }
/** Small files of all the same byte pack tighter than any limit, and are too small to matter. */
const RATIO_FROM = 1024 ** 2
const LIST_BYTES_MAX = 64 * 1024 ** 2

const END = 0x06054b50
const END_64 = 0x06064b50
const LOCATOR_64 = 0x07064b50
const LISTED = 0x02014b50
const LOCAL = 0x04034b50
const END_BYTES = 22
const END_64_BYTES = 56
const LOCATOR_BYTES = 20
const LISTED_BYTES = 46
const LOCAL_BYTES = 30
const STORED = 0
const DEFLATED = 8
/** Password, patch data, strong encryption, hidden headers. */
const REFUSED_FLAGS = 0x0001 | 0x0020 | 0x0040 | 0x2000
/** The kind of file in a Unix mode. */
const KIND = 0o170000
const KIND_FILE = 0o100000
const KIND_FOLDER = 0o040000
/** What Windows calls a link or junction. */
const REPARSE_POINT = 0x400

export interface ZipEntry {
  /** Checked, with forward slashes. */
  path: string
  folder: boolean
  size: number
  packed: number
  crc: number
  method: number
  /** Where its own header starts. */
  offset: number
  /** The name as it is written in the file. */
  rawName: Buffer
  /** Nothing of this entry may be read from here on. */
  limit: number
}

/** Names are UTF-8 or plain ASCII. Anything else is guesswork, and a wrong guess is a wrong file name. */
const NAMES = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const damaged = (why: string): ModError => new ModError(`That isn't a zip file Obsidian can read: ${why}.`)

/** Numbers past 2^53 can't be told apart, and no real archive has them. */
function big(buffer: Buffer, at: number): number {
  const value = buffer.readBigUInt64LE(at)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged('it gives a size no file can have')
  return Number(value)
}

async function readAt(file: FileHandle, at: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await file.read(buffer, 0, length, at)
  if (bytesRead !== length) throw damaged('it ends too early')
  return buffer
}

export class Zip {
  private constructor(private readonly file: FileHandle, readonly entries: ZipEntry[]) {}

  /** Reads and checks the list of files. Nothing is unpacked yet. */
  static async open(path: string, limits: ZipLimits = ZIP_LIMITS): Promise<Zip> {
    const file = await open(path, 'r')
    try {
      return new Zip(file, await readList(file, limits))
    } catch (err) {
      await file.close()
      throw err
    }
  }

  close(): Promise<void> {
    return this.file.close()
  }

  /** The files, without the folders. */
  get files(): ZipEntry[] {
    return this.entries.filter((e) => !e.folder)
  }

  /**
   * Unpacks one file to `to`, which must not exist yet, or nowhere when only its checksum is wanted.
   * Throws when it isn't exactly what the list says, and leaves no file behind then.
   */
  async unpack(entry: ZipEntry, to: string | null): Promise<{ size: number; sha256: string }> {
    const out = to === null ? null : await open(to, 'wx')
    try {
      const sha256 = await this.pour(entry, async (chunk) => void (await out?.writeFile(chunk)))
      await out?.sync()
      await out?.close()
      return { size: entry.size, sha256 }
    } catch (err) {
      await out?.close().catch(() => {})
      if (to !== null) await rm(to, { force: true }).catch(() => {})
      throw err
    }
  }

  /** A small file as text, such as a list of what a mod needs. */
  async read(entry: ZipEntry, maxBytes: number): Promise<Buffer> {
    if (entry.size > maxBytes) throw new ModError(`${entry.path} is too large to be what it says.`)
    const parts: Buffer[] = []
    await this.pour(entry, async (chunk) => void parts.push(Buffer.from(chunk)))
    return Buffer.concat(parts)
  }

  /** Hands over the unpacked bytes in order and returns their SHA-256. */
  private async pour(entry: ZipEntry, take: (chunk: Buffer) => Promise<void>): Promise<string> {
    if (entry.folder) throw new ModError(`${entry.path} is a folder.`)
    const start = await this.dataStart(entry)
    const hash = createHash('sha256')
    let size = 0
    let crc = 0
    const sink = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        size += chunk.length
        // Stops a file that unpacks to more than it said, before the drive is full.
        if (size > entry.size) return done(damaged(`${entry.path} is larger than it says`))
        crc = crc32(chunk, crc)
        hash.update(chunk)
        take(chunk).then(() => done(), done)
      }
    })
    if (entry.packed > 0) {
      const packed = this.file.createReadStream({ start, end: start + entry.packed - 1, autoClose: false })
      try {
        if (entry.method === DEFLATED) await pipeline(packed, createInflateRaw(), sink)
        else await pipeline(packed, sink)
      } catch (err) {
        if (err instanceof ModError) throw err
        const code = (err as NodeJS.ErrnoException).code ?? ''
        if (!code.startsWith('Z_') && code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err // The drive, not the archive.
        throw damaged(`${entry.path} is damaged`)
      }
    }
    if (size !== entry.size || crc !== entry.crc) throw damaged(`${entry.path} is damaged`)
    return hash.digest('hex')
  }

  /** Checks a file's own header against the list, and returns where its bytes begin. */
  private async dataStart(entry: ZipEntry): Promise<number> {
    const head = await readAt(this.file, entry.offset, LOCAL_BYTES)
    const nameBytes = head.readUInt16LE(26)
    const start = entry.offset + LOCAL_BYTES + nameBytes + head.readUInt16LE(28)
    const name = nameBytes === entry.rawName.length ? await readAt(this.file, entry.offset + LOCAL_BYTES, nameBytes) : null
    if (
      head.readUInt32LE(0) !== LOCAL || head.readUInt16LE(6) & REFUSED_FLAGS || head.readUInt16LE(8) !== entry.method ||
      !name?.equals(entry.rawName) || start + entry.packed > entry.limit
    ) {
      throw damaged(`${entry.path} is described in two different ways`)
    }
    return start
  }
}

async function readList(file: FileHandle, limits: ZipLimits): Promise<ZipEntry[]> {
  const { size: fileSize } = await file.stat()
  const end = await findEnd(file, fileSize)
  let { count, listSize, listAt } = end
  let listEnd = end.at
  let parts = end.parts
  // Larger archives keep their real figures in a second record, just before the first.
  const locator = end.at >= LOCATOR_BYTES ? await readAt(file, end.at - LOCATOR_BYTES, LOCATOR_BYTES) : null
  if (locator?.readUInt32LE(0) === LOCATOR_64) {
    const at = big(locator, 8)
    if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) > 1) throw damaged('it is in several parts')
    if (at + END_64_BYTES > end.at - LOCATOR_BYTES) throw damaged('its end is damaged')
    const record = await readAt(file, at, END_64_BYTES)
    // Nothing may sit between this record and the pointer to it.
    if (record.readUInt32LE(0) !== END_64 || at + 12 + big(record, 4) !== end.at - LOCATOR_BYTES) throw damaged('its end is damaged')
    parts = record.readUInt32LE(16) !== 0 || record.readUInt32LE(20) !== 0 || big(record, 24) !== big(record, 32)
    const real = { count: big(record, 32), listSize: big(record, 40), listAt: big(record, 48) }
    // The short record either says the same, or that it has no room to say it.
    if ((count !== 0xffff && count !== real.count) || (listSize !== 0xffffffff && listSize !== real.listSize) || (listAt !== 0xffffffff && listAt !== real.listAt)) {
      throw damaged('its end says two different things')
    }
    ;({ count, listSize, listAt } = real)
    listEnd = at
  }
  if (parts) throw damaged('it is in several parts')
  if (count > limits.entries) throw new ModError(`That archive holds more than ${limits.entries.toLocaleString('en')} files, which is more than Obsidian unpacks.`)
  if (listSize > LIST_BYTES_MAX) throw damaged('its list of files is too long')
  // Anything before, between or after the parts of a zip is something a second reader could take for files.
  if (listAt + listSize !== listEnd) throw damaged('it has something else attached to it')

  const list = await readAt(file, listAt, listSize)
  const entries: ZipEntry[] = []
  let at = 0
  let total = 0
  for (let i = 0; i < count; i++) {
    if (at + LISTED_BYTES > list.length || list.readUInt32LE(at) !== LISTED) throw damaged('its list of files is damaged')
    const madeBy = list.readUInt16LE(at + 4)
    const flags = list.readUInt16LE(at + 8)
    const method = list.readUInt16LE(at + 10)
    const crc = list.readUInt32LE(at + 16)
    let packed = list.readUInt32LE(at + 20)
    let size = list.readUInt32LE(at + 24)
    const nameBytes = list.readUInt16LE(at + 28)
    const extraBytes = list.readUInt16LE(at + 30)
    const commentBytes = list.readUInt16LE(at + 32)
    let disk = list.readUInt16LE(at + 34)
    const attributes = list.readUInt32LE(at + 38)
    let offset = list.readUInt32LE(at + 42)
    const next = at + LISTED_BYTES + nameBytes + extraBytes + commentBytes
    if (next > list.length) throw damaged('its list of files is damaged')
    const rawName = Buffer.from(list.subarray(at + LISTED_BYTES, at + LISTED_BYTES + nameBytes))
    const extra = list.subarray(at + LISTED_BYTES + nameBytes, at + LISTED_BYTES + nameBytes + extraBytes)
    at = next

    // Figures too large for their place are in an extra field, in this order.
    const wide = extraField(extra, 0x0001)
    let w = 0
    const take = (): number => {
      if (!wide || w + 8 > wide.length) throw damaged('its list of files is damaged')
      return big(wide, (w += 8) - 8)
    }
    if (size === 0xffffffff) size = take()
    if (packed === 0xffffffff) packed = take()
    if (offset === 0xffffffff) offset = take()
    if (disk === 0xffff) disk = wide && w + 4 <= wide.length ? wide.readUInt32LE(w) : 1

    let name: string
    try {
      name = NAMES.decode(rawName)
    } catch {
      throw new ModError("That archive has file names in an old encoding that Obsidian can't read safely. Unpack it and zip it again, then try once more.")
    }
    const path = entryPath(name)
    const folder = /[\\/]$/.test(name)
    if (flags & 0x0001) throw new ModError("That archive is protected with a password, so Obsidian can't unpack it.")
    if (flags & REFUSED_FLAGS) throw damaged(`${path} is stored in a way Obsidian doesn't read`)
    if (disk !== 0) throw damaged('it is in several parts')
    const kind = (attributes >>> 16) & KIND
    // Only Unix writes a mode, but a link is refused whoever claims to have made the archive.
    if ((kind && kind !== KIND_FILE && kind !== KIND_FOLDER) || (madeBy >>> 8 !== 3 && attributes & REPARSE_POINT)) {
      throw new ModError(`That archive has a link or a device in it (${path}), which Obsidian doesn't unpack.`)
    }
    if (folder ? size !== 0 : method !== STORED && method !== DEFLATED) {
      throw folder ? damaged(`the folder ${path} has contents`) : new ModError(`${path} is packed in a way Obsidian doesn't read. Unpack the archive and zip it again as a plain .zip.`)
    }
    if (!folder && method === STORED && packed !== size) throw damaged(`${path} is damaged`)
    if (size > limits.fileBytes) throw new ModError(`${path} is larger than Obsidian unpacks.`)
    if (size > RATIO_FROM && size > packed * limits.ratio) {
      throw new ModError(`${path} unpacks to far more than its packed size, which archives made to fill a drive do. Nothing was unpacked.`)
    }
    if ((total += size) > limits.totalBytes) throw new ModError('That archive unpacks to more than Obsidian allows.')
    entries.push({ path, folder, size, packed, crc, method, offset, rawName, limit: listAt })
  }
  if (at !== list.length) throw damaged('its list of files is damaged')

  // Files that share bytes are how a tiny archive unpacks to thousands of copies.
  const inOrder = [...entries].sort((a, b) => a.offset - b.offset)
  for (const [i, entry] of inOrder.entries()) {
    entry.limit = inOrder[i + 1]?.offset ?? listAt
    if (entry.offset + LOCAL_BYTES + entry.rawName.length + entry.packed > entry.limit) throw damaged('its files overlap')
  }
  checkNames(entries)
  return entries
}

/** Finds the record a zip ends with. Its comment has to end where the file does. */
async function findEnd(
  file: FileHandle, fileSize: number
): Promise<{ at: number; parts: boolean; count: number; listSize: number; listAt: number }> {
  if (fileSize < END_BYTES) throw damaged('it is too short')
  const tailAt = Math.max(0, fileSize - END_BYTES - 0xffff)
  const tail = await readAt(file, tailAt, fileSize - tailAt)
  for (let i = tail.length - END_BYTES; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== END || i + END_BYTES + tail.readUInt16LE(i + 20) !== tail.length) continue
    const parts = tail.readUInt16LE(i + 4) !== 0 || tail.readUInt16LE(i + 6) !== 0 || tail.readUInt16LE(i + 8) !== tail.readUInt16LE(i + 10)
    return { at: tailAt + i, parts, count: tail.readUInt16LE(i + 10), listSize: tail.readUInt32LE(i + 12), listAt: tail.readUInt32LE(i + 16) }
  }
  throw damaged('it is incomplete or not a zip file at all')
}

function extraField(extra: Buffer, id: number): Buffer | null {
  for (let at = 0; at + 4 <= extra.length; ) {
    const length = extra.readUInt16LE(at + 2)
    if (extra.readUInt16LE(at) === id) return at + 4 + length <= extra.length ? extra.subarray(at + 4, at + 4 + length) : null
    at += 4 + length
  }
  return null
}

/** Two entries for one place would let the second quietly replace the first, which was the one looked at. */
function checkNames(entries: ZipEntry[]): void {
  const files = new Set<string>()
  const folders = new Set<string>()
  for (const entry of entries) {
    const key = pathKey(entry.path)
    const parts = key.split('/')
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
    if (entry.folder) folders.add(key)
    else if (files.has(key)) throw new ModError(`That archive has two files named ${entry.path}, so Obsidian can't tell which one is meant.`)
    else files.add(key)
  }
  for (const key of files) {
    if (folders.has(key)) throw new ModError(`That archive has both a file and a folder named ${key}.`)
  }
}
