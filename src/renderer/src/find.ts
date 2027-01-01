/** Finding settings and commands by what they are called, in the chosen language and in English. Pure functions only. */
import { currentLanguage, LOCALES, type Key } from './i18n'
import { fold, runsOn } from './view'

/** The texts of one thing that can be found. What matches its name comes before the rest. */
export interface Findable {
  name: Key
  /** Other words for it. */
  words: Key[]
  hint?: Key
  /** What it is part of. This finds the whole of that, so it counts least. */
  place?: Key[]
}

/** English too, as that is what most advice on the internet is written in. */
function textsOf(keys: Key[]): string[][] {
  const locales = new Set([LOCALES[currentLanguage()], LOCALES.en])
  return [...locales].flatMap((locale) => keys.map((key) => {
    const text = locale[key]
    return fold((typeof text === 'string' ? text : text.other).replace(/\{\w+\}/g, ' ')).split(' ')
  }))
}

/** How well it matches a query that was folded: 0 is best, and null is not at all. Every word has to be somewhere. */
function rate({ name, words, hint, place = [] }: Findable, query: string): number | null {
  const names = textsOf([name])
  const whole = names.map((n) => n.join(' '))
  if (whole.includes(query)) return 0
  if (whole.some((n) => n.startsWith(query))) return 1
  const others = textsOf(words)
  const hints = hint ? textsOf([hint]) : []
  const places = textsOf(place)
  let worst = 2
  for (const word of query.split(' ')) {
    const begins = (texts: string[][]): boolean => texts.some((text) => runsOn(text, word))
    // Inside a word only in names, which are short. German puts several words into one.
    const tier = begins(names) ? 2
      : word.length > 1 && whole.some((n) => n.includes(word)) ? 3
      : begins(others) ? 4 : begins(hints) ? 5 : begins(places) ? 6 : null
    if (tier === null) return null
    worst = Math.max(worst, tier)
  }
  return worst
}

/** Those that match, best first. Equal ones stay in the order they came in, and an empty query matches nothing. */
export function findBest<T extends Findable>(list: readonly T[], query: string): T[] {
  const q = fold(query)
  if (!q) return []
  return list
    .flatMap((item) => {
      const rating = rate(item, q)
      return rating === null ? [] : [{ item, rating }]
    })
    .sort((a, b) => a.rating - b.rating)
    .map(({ item }) => item)
}
