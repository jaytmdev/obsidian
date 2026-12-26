/** Pure text parsers. No file system or process access, so all of it is unit-tested. */

export interface VdfNode {
  [key: string]: string | VdfNode
}

/** Parses Valve's text KeyValues format. Keys are lower-cased, as Steam varies their case. */
export function parseVdf(text: string): VdfNode {
  const root: VdfNode = {}
  const stack: VdfNode[] = [root]
  let key: string | null = null
  const token = /"((?:\\.|[^"\\])*)"|([{}])|\/\/[^\n]*/g
  for (const m of text.matchAll(token)) {
    const top = stack[stack.length - 1]!
    if (m[2] === '{') {
      if (key === null) continue
      const child: VdfNode = {}
      top[key] = child
      stack.push(child)
      key = null
    } else if (m[2] === '}') {
      if (stack.length > 1) stack.pop()
      key = null
    } else if (m[1] !== undefined) {
      const value = m[1].replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
      if (key === null) key = value.toLowerCase()
      else {
        top[key] = value
        key = null
      }
    }
  }
  return root
}

export function vdfNode(node: VdfNode | undefined, ...path: string[]): VdfNode | undefined {
  let current: string | VdfNode | undefined = node
  for (const part of path) {
    if (typeof current !== 'object') return undefined
    current = current[part.toLowerCase()]
  }
  return typeof current === 'object' ? current : undefined
}

export function vdfString(node: VdfNode | undefined, key: string): string | undefined {
  const value = node?.[key.toLowerCase()]
  return typeof value === 'string' ? value : undefined
}

/** Parses `reg query <key> /s` output into { subkey: { valueName: data } }. */
export function parseRegQuery(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  let current: Record<string, string> | null = null
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) {
      current = out[line.trim()] = {}
      continue
    }
    const m = /^\s{4}(.+?)\s{4}(REG_\w+)(?:\s{4}(.*))?$/.exec(line)
    if (m && current) current[m[1]!.toLowerCase()] = m[3] ?? ''
  }
  return out
}

/** Splits an argument string the way a person expects: spaces separate, double quotes group. */
export function splitArgs(input: string): string[] {
  const out: string[] = []
  let current = ''
  let quoted = false
  let started = false
  for (const ch of input) {
    if (ch === '"') {
      quoted = !quoted
      started = true
    } else if (/\s/.test(ch) && !quoted) {
      if (started) out.push(current)
      current = ''
      started = false
    } else {
      current += ch
      started = true
    }
  }
  if (started) out.push(current)
  return out
}

export interface Progress {
  percent?: number
  eta?: string
  downloadedMiB?: number
  totalMiB?: number
  speedMiB?: number
}

/** Reads whatever progress figures one chunk of a helper tool's output carries. */
export function parseProgress(chunk: string): Progress {
  const last = (re: RegExp): string | undefined => [...chunk.matchAll(re)].at(-1)?.[1]
  const num = (re: RegExp): number | undefined => {
    const value = last(re)
    return value === undefined ? undefined : Number(value)
  }
  const found: Progress = {
    percent: num(/Progress: (\d+(?:\.\d+)?)/g),
    eta: last(/ETA: (\d+:\d\d:\d\d)/g),
    downloadedMiB: num(/Downloaded: (\d+(?:\.\d+)?) MiB/g),
    totalMiB: num(/Download size: (\d+(?:\.\d+)?) MiB/g),
    speedMiB: num(/Download\s+- (\d+(?:\.\d+)?) MiB/g)
  }
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined))
}

/** Accepts a bare Epic code, or the whole JSON page the user copied. */
export function extractEpicCode(input: string): string | null {
  const fromJson = /"authorizationCode"\s*:\s*"([^"]+)"/.exec(input)?.[1]
  const code = fromJson ?? input.trim().replace(/^"|"$/g, '')
  return /^[A-Za-z0-9_-]{16,}$/.test(code) ? code : null
}

/** Accepts the address Amazon lands on after sign-in, or the bare code. */
export function extractAmazonCode(input: string): string | null {
  const text = input.trim()
  try {
    return new URL(text).searchParams.get('openid.oa2.authorization_code')
  } catch {
    return /^[A-Za-z0-9_-]{8,}$/.test(text) ? text : null
  }
}

/** Accepts the address GOG lands on after sign-in, or the bare code. */
export function extractGogCode(input: string): string | null {
  const text = input.trim()
  let code: string | null = text
  try {
    code = new URL(text).searchParams.get('code')
  } catch {
    // Not an address, so treat it as the code.
  }
  return code && /^[A-Za-z0-9_][A-Za-z0-9_-]{15,}$/.test(code) ? code : null
}

/** Reads a tool's JSON answer: one line, sometimes after other text. */
export function lastJson<T>(stdout: string): T | null {
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    try {
      const value: unknown = JSON.parse(line)
      if (value && typeof value === 'object') return value as T
    } catch {
      // Not this line.
    }
  }
  return null
}

/**
 * The error a tool stopped on, if it did. legendary and nile exit with code 0 even when a
 * job fails, but what they say last gives it away. Earlier errors may have been dealt with.
 */
export function finalError(output: string): string | undefined {
  const last = output.trim().split(/\r?\n/).at(-1) ?? ''
  return /\b(ERROR|CRITICAL|FATAL)\b/.test(last) ? lastErrorLine(last) : undefined
}

/** Failures whose own wording wouldn't tell anyone what to do. */
const EXPLAINED: [RegExp, string][] = [
  [/authorization_code_not_found|authorization code .*expired/i, 'That sign-in code has expired or was already used. Open the sign-in page again for a new one.'],
  [/No saved credentials/i, "You're signed out of this store. Sign in again on the Accounts page."]
]

/** Pulls the useful line out of a failed tool run. */
export function lastErrorLine(output: string): string | undefined {
  const known = EXPLAINED.find(([pattern]) => pattern.test(output))
  if (known) return known[1]
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    // The tools are packaged Python, which signs off a crash with a line that says nothing.
    .filter((l) => l && !/^\[PYI-\d+:ERROR\]/.test(l))
  const line = lines.findLast((l) => /error|critical/i.test(l)) ?? lines.at(-1)
  return line?.replace(/^\[[^\]]+\]\s*/, '').replace(/^(ERROR|CRITICAL):\s*/, '').slice(0, 300)
}
