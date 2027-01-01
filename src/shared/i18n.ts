/**
 * Texts, numbers and dates in the chosen language, for the page and for what Windows shows: the tray menu,
 * notifications and message boxes. The texts themselves are in locales/.
 */
import { LANGUAGES, type LanguageCode } from './languages'
import { de } from './locales/de'
import { en, type Locale } from './locales/en'
import { es } from './locales/es'
import { fr } from './locales/fr'
import { it } from './locales/it'
import { ptBR } from './locales/pt-BR'
import { STORE_NAMES, type StoreId } from './types'

export const LOCALES: Record<LanguageCode, Locale> = { en, de, fr, es, 'pt-BR': ptBR, it }

export type Key = keyof typeof en
/** The names in {braces} in a text. */
type Names<S> = S extends `${string}{${infer N}}${infer Rest}` ? N | Names<Rest> : never
type Text<M> = M extends { other: infer S } ? S : M
export type NamesIn<K extends Key> = Names<Text<(typeof en)[K]>>
type Values<K extends Key> = { [N in NamesIn<K>]: N extends 'count' ? number : string | number }
/** Values are asked for exactly when the text has placeholders. */
type Given<K extends Key> = [NamesIn<K>] extends [never] ? [] : [values: Values<K>]

let language: LanguageCode = 'en'
let tag = 'en'

const base = (code: string): string => code.toLowerCase().split(/[-_]/)[0]!

/** The language Obsidian has for a code: the very same, or else another region's. Undefined when it has none. */
export function matchLanguage(code: string): LanguageCode | undefined {
  const found =
    LANGUAGES.find((l) => l.code.toLowerCase() === code.toLowerCase()) ?? LANGUAGES.find((l) => base(l.code) === base(code))
  return found?.code
}

const isTag = (code: string): boolean => {
  try {
    return Intl.getCanonicalLocales(code).length > 0
  } catch {
    return false
  }
}

/**
 * Picks the language for everything drawn from now on, so call it before drawing.
 * Returns the language in use, which is English when Obsidian doesn't have the one asked for.
 */
export function setLanguage(chosen: string, system: string): LanguageCode {
  language = matchLanguage(chosen === 'system' ? system : chosen) ?? 'en'
  // Windows may know the region too: an English PC in Britain writes dates differently from one in the US.
  tag = matchLanguage(system) === language && isTag(system) ? system : language
  return language
}

/** The language the texts are in now. */
export const currentLanguage = (): LanguageCode => language

/** The language tag for dates and numbers, such as en-GB. */
export const formatTag = (): string => tag

/** Intl objects are slow to make and lists use thousands of them, so each is kept until the language changes. */
export function perLanguage<T>(make: (tag: string) => T): () => T {
  let made: { tag: string; value: T } | undefined
  return () => {
    if (made?.tag !== tag) made = { tag, value: make(tag) }
    return made.value
  }
}

const whole = perLanguage((l) => new Intl.NumberFormat(l, { maximumFractionDigits: 0 }))
const oneDecimal = perLanguage((l) => new Intl.NumberFormat(l, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))
const percentage = perLanguage((l) => new Intl.NumberFormat(l, { style: 'percent', maximumFractionDigits: 0 }))

export const formatNumber = (n: number, decimals: 0 | 1 = 0): string => (decimals ? oneDecimal() : whole()).format(n)
/** From a figure between 0 and 100. */
export const formatPercent = (n: number): string => percentage().format(n / 100)

const dateTime = perLanguage((l) => new Intl.DateTimeFormat(l, { dateStyle: 'medium', timeStyle: 'short' }))
/** The day and time of something Obsidian made, such as a backup. */
export const formatDateTime = (time: number): string => dateTime().format(time)

const rules = new Map<LanguageCode, Intl.PluralRules>()

/** The form follows the text's own language, not the region numbers are written for. */
function pluralForm(count: number): Intl.LDMLPluralRule {
  let found = rules.get(language)
  if (!found) rules.set(language, (found = new Intl.PluralRules(language)))
  return found.select(count)
}

/** A text with its placeholders still in it. */
export function find(key: Key, values: Partial<Record<string, unknown>> | undefined): string {
  const text = LOCALES[language][key]
  return typeof text === 'string' ? text : (text[pluralForm(Number(values?.['count']))] ?? text.other)
}

const show = (value: unknown): string => (typeof value === 'number' ? formatNumber(value) : String(value))

/** A text in the chosen language. Numbers given to it are written the way that language does. */
export function t<K extends Key>(key: K, ...given: Given<K>): string {
  const values = given[0] as Record<string, string | number> | undefined
  const text = find(key, values)
  return values ? text.replace(/\{(\w+)\}/g, (_, name: string) => show(values[name])) : text
}

/** Store names are the same everywhere, except for the one that isn't a store. */
export const storeName = (store: StoreId): string => (store === 'manual' ? t('store.manual') : STORE_NAMES[store])
