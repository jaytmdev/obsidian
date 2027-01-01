import { afterEach, describe, expect, it } from 'vitest'
import { commandName, commandsNow, paletteResults, readQuery, type Found } from '../src/renderer/src/commands'
import { setLanguage } from '../src/renderer/src/i18n'
import { PAGES } from '../src/renderer/src/shortcuts'
import type { Game } from '../src/shared/types'

const game = (title: string, extra: Partial<Game> = {}): Game => ({
  id: title, store: 'steam', appId: title, title, installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})
const games = [game('Control'), game('Download Dash'), game('Themes of War', { installed: false }), game('Secret', { hidden: true })]
const find = (query: string, list = games): Found[] => paletteResults(list, {}, commandsNow({ games: list, versionNotes: 'x' }, false), query)
const names = (query: string, list = games): string[] =>
  find(query, list).map((f) => (f.kind === 'game' ? f.game.title : `${f.kind} ${commandName(f)}`))

afterEach(() => void setLanguage('en', 'en-US'))

describe('quick launch', () => {
  it('shows only games until something is typed', () => {
    expect(names('').sort()).toEqual(['Control', 'Download Dash', 'Themes of War'])
  })

  it('keeps games first, however well a command matches', () => {
    expect(names('downloads')).toEqual(expect.arrayContaining(['page Downloads']))
    expect(names('download')[0]).toBe('Download Dash')
    expect(names('download')[1]).toBe('page Downloads')
    expect(names('theme').slice(0, 2)).toEqual(['Themes of War', 'setting Theme'])
  })

  it('shows only commands after >, and all of them when nothing follows', () => {
    expect(names('>download')).not.toContain('Download Dash')
    expect(names('> download')[0]).toBe('page Downloads')
    const all = find(' >')
    expect(all.every((f) => f.kind !== 'game')).toBe(true)
    expect(all.filter((f) => f.kind === 'page')).toHaveLength(PAGES.length)
    expect(all.filter((f) => f.kind === 'action')).toHaveLength(8)
  })

  it('finds the actions by other words too', () => {
    const first = (query: string): string => names(`>${query}`)[0]!
    expect(first('random game')).toBe('action Open a random game')
    expect(first('add game')).toBe('action Add a game')
    expect(first('refresh')).toBe('action Refresh')
    expect(first('rescan')).toBe('action Refresh')
    expect(first('check for updates')).toBe('action Check for updates')
    expect(first('fullscreen')).toBe('action Full screen')
    expect(first('console')).toBe('action Open console')
    expect(first('tray')).toMatch(/^setting Keep Obsidian running/)
  })

  it('names nothing twice', () => {
    const all = names('>')
    expect(new Set(all).size).toBe(all.length)
  })

  it('falls back to commands while there are no games', () => {
    expect(names('', [])[0]).toBe('action Add a game')
    expect(names('', [])).not.toContain('action Open a random game')
    expect(names('xyzzy', [])).toEqual([])
  })

  it('still understands the search words for games', () => {
    expect(names('is:installed').sort()).toEqual(['Control', 'Download Dash'])
  })

  it('offers the way out of full screen while in it', () => {
    const big = commandsNow({ games: [] }, true).find((c) => c.kind === 'action' && c.action === 'fullscreen')!
    expect(commandName(big)).toBe('Leave full screen')
    expect(big.keys).toBe('F11')
  })

  it('finds commands in the chosen language and in English', () => {
    setLanguage('de', 'de-DE')
    expect(names('>einstellungen')[0]).toBe('page Einstellungen')
    expect(names('>settings')[0]).toBe('page Einstellungen')
    expect(names('>zufalliges')).toEqual(['action Zufälliges Spiel öffnen'])
  })
})

it('reads the sign for commands only at the start', () => {
  expect(readQuery('> theme')).toEqual({ only: true, text: ' theme' })
  expect(readQuery('  >x')).toEqual({ only: true, text: 'x' })
  expect(readQuery('hours:>10')).toEqual({ only: false, text: 'hours:>10' })
  expect(readQuery('')).toEqual({ only: false, text: '' })
})
