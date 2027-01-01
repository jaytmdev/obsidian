/**
 * CHANGELOG.md, which is where a release's notes come from. Changes are written under "## Unreleased";
 * releasing moves them under the new version's own heading. See docs/RELEASING.md.
 *
 * scripts/release-notes.mjs runs this file as it is, so it imports nothing.
 */

/** "## 1.2.3", also written "## v1.2.3", "## [1.2.3]" or with a date after it. */
const VERSION = /^##\s+\[?v?(\d+\.\d+\.\d+[\w.+-]*)\]?(?:\s.*)?$/
const UNRELEASED = /^##\s+\[?unreleased\]?\s*$/i
/** Where a version's part ends: at the next heading of its own kind, or a larger one. */
const NEXT = /^##?\s/

interface Part {
  version: string
  /** The lines under the heading. */
  from: number
  to: number
}

function parts(lines: string[]): { released: Part[]; unreleased: Part | null } {
  const end = (from: number): number => {
    const next = lines.findIndex((line, i) => i >= from && NEXT.test(line))
    return next < 0 ? lines.length : next
  }
  const released: Part[] = []
  let unreleased: Part | null = null
  for (const [i, line] of lines.entries()) {
    const version = VERSION.exec(line)?.[1]
    if (version) released.push({ version, from: i + 1, to: end(i + 1) })
    else if (!unreleased && UNRELEASED.test(line)) unreleased = { version: '', from: i + 1, to: end(i + 1) }
  }
  return { released, unreleased }
}

const split = (changelog: string): string[] => changelog.split(/\r\n?|\n/)
const body = (lines: string[], part: Part): string => lines.slice(part.from, part.to).join('\n').trim()

/** The three numbers of a version. What comes after them, as in 1.2.3-beta, is left out of comparing. */
const numbers = (version: string): number[] => version.split(/[.+-]/).slice(0, 3).map((n) => Number(n) || 0)
/** Below zero when `a` is the older version. */
function compare(a: string, b: string): number {
  const [x, y] = [numbers(a), numbers(b)]
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!
}

/** What the changelog says about one version, or '' when it says nothing. */
export function notesFor(changelog: string, version: string): string {
  const lines = split(changelog)
  const part = parts(lines).released.find((p) => p.version === version)
  return part ? body(lines, part) : ''
}

/**
 * What is new in `version` for someone who last saw `seen`: every version in between, newest first and each
 * under its number. Just the one version when nothing else was missed, or when `seen` isn't a version.
 * '' when the changelog says nothing about any of them.
 */
export function notesSince(changelog: string, version: string, seen: string): string {
  const lines = split(changelog)
  const known = /^\d+\.\d+\.\d+/.test(seen)
  const missed = parts(lines).released
    .filter((p) => p.version === version || (known && compare(p.version, seen) > 0 && compare(p.version, version) < 0))
    .filter((p) => body(lines, p))
    .sort((a, b) => compare(b.version, a.version))
  // A single version that isn't the new one still says which it is about.
  if (missed.length === 1 && missed[0]!.version === version) return body(lines, missed[0]!)
  return missed.map((p) => `## ${p.version}\n\n${body(lines, p)}`).join('\n\n')
}

/**
 * The changelog as a release leaves it: what was under "Unreleased" is now under the version, and
 * "Unreleased" is empty again. Unchanged when there was nothing to move, or the version is already there.
 */
export function cutRelease(changelog: string, version: string): string {
  const lines = split(changelog)
  const { released, unreleased } = parts(lines)
  if (!unreleased || !body(lines, unreleased) || released.some((p) => p.version === version)) return changelog
  const newline = changelog.includes('\r\n') ? '\r\n' : '\n'
  const moved = body(lines, unreleased).split('\n')
  return [...lines.slice(0, unreleased.from), '', `## ${version}`, '', ...moved, '', ...lines.slice(unreleased.to)].join(newline)
}
