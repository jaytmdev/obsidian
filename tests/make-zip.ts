/** Builds .zip files for tests, byte by byte, so that they can also be wrong in exactly one way. */
import { crc32, deflateRawSync } from 'node:zlib'

export interface Made {
  name: string
  data?: string | Buffer
  /** Leave the bytes unpacked. */
  store?: boolean
  /** What the headers say, when that isn't the truth. */
  crc?: number
  size?: number
  packed?: number
  method?: number
  flags?: number
  /** A Unix mode, which also marks the archive as made on Unix. */
  mode?: number
  /** Windows attributes. */
  attributes?: number
  /** The name in the file's own header, when it differs from the list. */
  localName?: string
  /** Put the sizes and the place in a zip64 field. */
  wide?: boolean
  /** Use the bytes of the entry before, so that two files share them. */
  sameBytesAsLast?: boolean
}

export interface MadeOptions {
  comment?: Buffer
  /** Bytes before the first file. */
  before?: Buffer
  /** Also write the larger end record. */
  wideEnd?: boolean
  /** Changes the end record just before it is written. */
  end?: (end: Buffer) => void
}

const u16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }
const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const u64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }

export function makeZip(entries: Made[], options: MadeOptions = {}): Buffer {
  const parts: Buffer[] = [options.before ?? Buffer.alloc(0)]
  const listed: Buffer[] = []
  let at = parts[0]!.length
  let last = 0
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '')
    const method = e.method ?? (e.store || !raw.length ? 0 : 8)
    const bytes = method === 8 ? deflateRawSync(raw) : raw
    const name = Buffer.from(e.name)
    const crc = e.crc ?? crc32(raw)
    const size = e.size ?? raw.length
    const packed = e.packed ?? bytes.length
    const flags = e.flags ?? 0x0800
    const offset = e.sameBytesAsLast ? last : at
    const wide = e.wide ? Buffer.concat([u16(1), u16(24), u64(size), u64(packed), u64(offset)]) : Buffer.alloc(0)
    const small = (n: number): Buffer => u32(e.wide ? 0xffffffff : n)
    if (!e.sameBytesAsLast) {
      const localName = Buffer.from(e.localName ?? e.name)
      const local = Buffer.concat([
        u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(packed), u32(size),
        u16(localName.length), u16(0), localName, bytes
      ])
      parts.push(local)
      last = at
      at += local.length
    }
    listed.push(Buffer.concat([
      u32(0x02014b50), u16(e.mode === undefined ? 20 : 0x0314), u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc),
      small(packed), small(size), u16(name.length), u16(wide.length), u16(0), u16(0), u16(0),
      u32((((e.mode ?? 0) << 16) | (e.attributes ?? 0)) >>> 0), small(offset), name, wide
    ]))
  }
  const list = Buffer.concat(listed)
  const comment = options.comment ?? Buffer.alloc(0)
  const wideEnd = options.wideEnd
    ? Buffer.concat([
      u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(entries.length), u64(entries.length), u64(list.length), u64(at),
      u32(0x07064b50), u32(0), u64(at + list.length), u32(1)
    ])
    : Buffer.alloc(0)
  const end = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(list.length), u32(at), u16(comment.length), comment
  ])
  options.end?.(end)
  return Buffer.concat([...parts, list, wideEnd, end])
}
