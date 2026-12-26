/** Just enough of protobuf's format to read the lists that stores' apps keep on this PC. */
export interface Field {
  number: number
  value?: number
  bytes?: Buffer
}

export const child = (from: Field[], number: number): Field[] =>
  readFields(from.find((f) => f.number === number)?.bytes ?? Buffer.alloc(0))
export const string = (from: Field[], number: number): string =>
  from.find((f) => f.number === number)?.bytes?.toString('utf8') ?? ''

export function readFields(buf: Buffer): Field[] {
  const out: Field[] = []
  let at = 0
  const varint = (): number => {
    let value = 0
    for (let shift = 0; shift < 70; shift += 7) {
      const byte = buf.readUInt8(at++)
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return value
    }
    throw new Error('Bad number in the list.')
  }
  while (at < buf.length) {
    const tag = varint()
    const number = Math.floor(tag / 8)
    const type = tag % 8
    if (type === 0) out.push({ number, value: varint() })
    else if (type === 1) at += 8
    else if (type === 5) at += 4
    else if (type === 2) {
      const length = varint()
      if (at + length > buf.length) throw new Error('The list ended early.')
      out.push({ number, bytes: buf.subarray(at, at + length) })
      at += length
    } else throw new Error('Unknown field in the list.')
  }
  return out
}
