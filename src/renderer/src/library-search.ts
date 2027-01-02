import type { Game } from '../../shared/types'

type Test = (game: Game) => boolean
const flags: Record<string, Test> = {
  favorite: g => g.favorite,
  update: g => !!g.updateAvailable,
  missing: g => !!g.missing,
  setup: g => !!g.setupPending,
  notes: g => !!g.notes?.trim(),
  unrated: g => !g.rating,
  unplayed: g => !g.lastPlayed && !g.playtimeMin,
  installed: g => g.installed
}

const numbers: Record<string, (g: Game) => number | undefined> = {
  rating: g => g.rating || undefined,
  hours: g => g.playtimeMin / 60,
  gb: g => g.sizeBytes ? g.sizeBytes / 1024 ** 3 : undefined,
  year: g => g.releasedAt || (g.releasedAt === 0 && g.custom.includes('releasedAt'))
    ? new Date(g.releasedAt!).getUTCFullYear() : undefined
}

// A positive window spans calendar dates, including today. ">Nd" requires an actual
// date more than N calendar boundaries ago; unknown dates aren't "a very long time ago".
const relative = /^(played|added):(>?)([1-9]\d{0,3})d$/
const tokens = (query: string): string[] => query.match(/(?:[^"\s]|"[^"]*")+/g) ?? []

export function hasRelativeDate(query: string): boolean {
  return /(?:added|played):/i.test(query) && tokens(query).some(t => relative.test(t.replace(/^-/, '').toLowerCase()))
}

function rule(token: string, fold: (s: string) => string, now: number): Test | undefined {
  const date = relative.exec(token)
  if (date) {
    const older = date[2] === '>'
    const cutoff = new Date(now)
    cutoff.setHours(0, 0, 0, 0)
    // Change the local calendar date (not multiples of 24h), including across DST.
    cutoff.setDate(cutoff.getDate() - Number(date[3]) + (older ? 0 : 1))
    const since = cutoff.getTime()
    const key = date[1] === 'played' ? 'lastPlayed' : 'firstSeen'
    return g => {
      const at = g[key]
      return at > 0 && at <= now && (older ? at < since : at >= since)
    }
  }

  const flag = /^is:([a-z]+)$/.exec(token)?.[1]
  if (flag && Object.hasOwn(flags, flag)) return flags[flag]

  const range = /^(hours|rating|gb|year):(>=|<=|>|<|=)?(\d+(?:[.,]\d+)?)$/.exec(token)
  if (range) {
    const read = numbers[range[1]!]!
    const limit = Number(range[3]!.replace(',', '.'))
    return g => {
      const n = read(g)
      if (n === undefined || !Number.isFinite(n)) return false
      switch (range[2]) {
        case '>': return n > limit
        case '>=': return n >= limit
        case '<': return n < limit
        case '<=': return n <= limit
        default: return n === limit
      }
    }
  }

  const text = /^(dev|genre|collection|notes):(?:"([^"]+)"|([^"\s]+))$/.exec(token)
  if (!text) return
  const term = fold(text[2] ?? text[3]!)
  if (!term) return
  const contains = (s: string): boolean => fold(s).includes(term)
  switch (text[1]) {
    case 'dev': return g => contains(g.developer ?? '')
    case 'genre': return g => !!g.genres?.some(contains)
    case 'collection': return g => g.collections.some(contains)
    case 'notes': return g => contains(g.notes ?? '')
  }
}

/** Compile once per search. Unknown fields and ordinary punctuation stay in the title. */
export function librarySearch(query: string, fold: (s: string) => string, match: (title: string, q: string) => boolean, now = Date.now()) {
  const tests: Test[] = []
  const words: string[] = []
  for (const token of tokens(query)) {
    const negative = token.startsWith('-')
    const test = rule((negative ? token.slice(1) : token).toLowerCase(), fold, now)
    if (test) tests.push(negative ? g => !test(g) : test)
    else words.push(token)
  }
  const title = fold(words.join(' '))
  const accepts = (g: Game, name = title && fold(g.title)): boolean =>
    (!title || match(name, title)) && tests.every(test => test(g))
  return { title, accepts }
}
