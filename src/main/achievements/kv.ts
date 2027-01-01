/**
 * Valve's binary KeyValues, the format of the files Steam keeps in appcache/stats. Steam rewrites them
 * while games run, so a file that doesn't add up gives null: never an error, and never half a tree.
 * No file system here, so all of it is unit-tested.
 */

/** Keys are lower-cased, as Steam varies their case. Numbers too big for JavaScript come as text. */
export interface KvNode {
  [key: string]: string | number | KvNode
}

/** The files are a few hundred KB at most. */
export const KV_MAX_BYTES = 32 * 1024 * 1024
const MAX_DEPTH = 32
const MAX_VALUES = 500_000

const NODE = 0
const STRING = 1
const INT32 = 2
const FLOAT32 = 3
const POINTER = 4
const WIDE_STRING = 5
const COLOR = 6
const UINT64 = 7
const END = 8
const INT64 = 10
const END_ALT = 11

/** Reads a whole tree, or returns null when the bytes aren't one. */
export function readKv(buf: Buffer): KvNode | null {
  if (buf.length > KV_MAX_BYTES) return null
  let at = 0
  let values = 0
  /** Text up to the next zero byte, or null when there is none. */
  const text = (): string | null => {
    const end = buf.indexOf(0, at)
    if (end < 0) return null
    const value = buf.toString('utf8', at, end)
    at = end + 1
    return value
  }
  /** The same for two-byte characters, which end on two zero bytes. */
  const wideText = (): string | null => {
    for (let end = at; end + 1 < buf.length; end += 2) {
      if (buf[end] !== 0 || buf[end + 1] !== 0) continue
      const value = buf.toString('utf16le', at, end)
      at = end + 2
      return value
    }
    return null
  }
  const has = (bytes: number): boolean => at + bytes <= buf.length

  // Without a prototype, so a key such as "constructor" is only ever a key.
  const root = Object.create(null) as KvNode
  const stack: KvNode[] = [root]
  while (at < buf.length) {
    const type = buf[at++]!
    if (type === END || type === END_ALT) {
      stack.pop()
      if (!stack.length) return root // The end of the tree. What follows isn't part of it.
      continue
    }
    const name = text()
    if (name === null || ++values > MAX_VALUES) return null
    const key = name.toLowerCase()
    const top = stack[stack.length - 1]!
    if (type === NODE) {
      if (stack.length > MAX_DEPTH) return null
      const child = Object.create(null) as KvNode
      top[key] = child
      stack.push(child)
    } else if (type === STRING || type === WIDE_STRING) {
      const value = type === STRING ? text() : wideText()
      if (value === null) return null
      top[key] = value
    } else if (type === INT32 || type === POINTER || type === COLOR) {
      if (!has(4)) return null
      top[key] = buf.readInt32LE(at)
      at += 4
    } else if (type === FLOAT32) {
      if (!has(4)) return null
      top[key] = buf.readFloatLE(at)
      at += 4
    } else if (type === UINT64 || type === INT64) {
      if (!has(8)) return null
      top[key] = String(type === UINT64 ? buf.readBigUInt64LE(at) : buf.readBigInt64LE(at))
      at += 8
    } else return null
  }
  // Out of bytes. Some files leave out the last end mark, but one that stops inside a node was cut short.
  return stack.length === 1 && values > 0 ? root : null
}

/** The node at the end of a path of keys, if every step is a node. */
export function kvNode(from: KvNode | undefined, ...path: string[]): KvNode | undefined {
  let current: string | number | KvNode | undefined = from
  for (const key of path) {
    if (typeof current !== 'object') return undefined
    current = Object.hasOwn(current, key) ? current[key] : undefined
  }
  return typeof current === 'object' ? current : undefined
}

/** A value as text. Steam writes the same thing as text in one file and as a number in the next. */
export function kvText(from: KvNode | undefined, key: string): string | undefined {
  const value = from && Object.hasOwn(from, key) ? from[key] : undefined
  return value === undefined || typeof value === 'object' || value === '' ? undefined : String(value)
}

/** The same as a number, when it is one. */
export function kvNumber(from: KvNode | undefined, key: string): number | undefined {
  const value = kvText(from, key)
  const number = value === undefined || !value.trim() ? NaN : Number(value)
  return Number.isFinite(number) ? number : undefined
}
