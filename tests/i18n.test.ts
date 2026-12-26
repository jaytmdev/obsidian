import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { formatNumber, formatPercent, formatTag, LOCALES, matchLanguage, perLanguage, rich, setLanguage, storeName, t } from '../src/renderer/src/i18n'
import { LANGUAGES, type LanguageCode } from '../src/renderer/src/languages'
import { en, type Locale } from '../src/renderer/src/locales/en'

const PLACEHOLDER = /\{(\w+)\}/g
const names = (text: string): string[] => [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))].sort()
const main = (text: Locale[keyof Locale]): string => (typeof text === 'string' ? text : text.other)
const forms = (text: Locale[keyof Locale]): string[] => (typeof text === 'string' ? [text] : Object.values(text))
const keys = Object.keys(en) as (keyof Locale)[]

afterEach(() => void setLanguage('en', 'en-US'))

describe.each(LANGUAGES.map((l) => l.code))('%s', (code) => {
  const locale: Locale = LOCALES[code]

  it('has exactly the texts English has, none of them empty', () => {
    expect(Object.keys(locale).sort()).toEqual([...keys].sort())
    expect(keys.filter((k) => forms(locale[k]).some((f) => !f.trim()))).toEqual([])
  })

  it('has the same placeholders in every text', () => {
    for (const k of keys) {
      const wanted = names(main(en[k]))
      expect(names(main(locale[k])), k).toEqual(wanted)
      for (const form of forms(locale[k])) {
        // A form for one may spell the number out, but may not ask for something Obsidian doesn't give.
        expect(wanted, k).toEqual(expect.arrayContaining(names(form)))
        expect(form.replace(PLACEHOLDER, ''), k).not.toMatch(/[{}]/)
      }
    }
  })

  it('has every plural form the language uses', () => {
    const wanted = new Intl.PluralRules(code).resolvedOptions().pluralCategories.toSorted()
    for (const k of keys) {
      expect(typeof locale[k], k).toBe(typeof en[k])
      if (typeof locale[k] !== 'string') expect(Object.keys(locale[k]).sort(), k).toEqual(wanted)
    }
  })
})

it('finds the closest language', () => {
  expect(matchLanguage('fr')).toBe('fr')
  expect(matchLanguage('de-AT')).toBe('de')
  expect(matchLanguage('PT-br')).toBe('pt-BR')
  expect(matchLanguage('pt-PT')).toBe('pt-BR')
  expect(matchLanguage('ja')).toBeUndefined()
  expect(matchLanguage('')).toBeUndefined()
})

it('follows Windows unless a language is chosen, and falls back to English', () => {
  const use = (chosen: string, system: string): [LanguageCode, string] => [setLanguage(chosen, system), formatTag()]
  expect(use('system', 'de-AT')).toEqual(['de', 'de-AT'])
  expect(use('it', 'de-AT')).toEqual(['it', 'it'])
  expect(use('en', 'en-GB')).toEqual(['en', 'en-GB'])
  expect(use('system', 'ja')).toEqual(['en', 'en'])
  expect(use('xx', 'de')).toEqual(['en', 'en'])
  // A damaged code must not stop the page from being drawn.
  expect(use('system', 'en_US')).toEqual(['en', 'en'])
  expect(use('system', '')).toEqual(['en', 'en'])
})

it('uses a new language at once', () => {
  const tag = perLanguage((l) => l)
  expect(tag()).toBe('en-US')
  setLanguage('fr', 'en-US')
  expect(tag()).toBe('fr')
  expect(t('common.cancel')).toBe(LOCALES.fr['common.cancel'])
})

it('fills in values as they are', () => {
  expect(t('game.uninstallTitle', { title: "$& {title} $'" })).toBe("Uninstall $& {title} $'?")
  expect(t('accounts.newer', { tool: 'nile', version: '1.2' })).toBe('nile 1.2 is available.')
})

it('picks the plural form and writes the number', () => {
  expect(t('accounts.gameCount', { count: 0 })).toBe('0 games')
  expect(t('accounts.gameCount', { count: 1 })).toBe('1 game')
  expect(t('accounts.gameCount', { count: 1234 })).toBe('1,234 games')
})

it('writes numbers the way the language does', () => {
  setLanguage('de', 'en-US')
  expect(formatNumber(1234)).toBe('1.234')
  expect(formatNumber(2, 1)).toBe('2,0')
  expect(formatPercent(45.4)).toMatch(/^45\s%$/)
})

it('puts elements inside a sentence', () => {
  const link = createElement('b', null, 'Pick & choose')
  expect(renderToStaticMarkup(rich('install.existing', { link }))).toBe(
    'Already have it on this PC? <b>Pick &amp; choose</b> and Obsidian will use those files.'
  )
})

it('translates only the store that is not a store', () => {
  expect(storeName('gog')).toBe('GOG')
  expect(storeName('manual')).toBe(en['store.manual'])
})
