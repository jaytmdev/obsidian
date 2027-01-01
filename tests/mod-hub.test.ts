import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  browsable, droppedArchive, findMods, gamesForFile, hasSource, isLocked, modCounts, toUpdate, updateMods, type GameMods
} from '../src/renderer/src/mod-hub'
import { ChooseGame, GameModsPanel, ModdableGames } from '../src/renderer/src/ModsPage'
import type { GameModList, InstalledMod, ModBatch } from '../src/shared/mods'
import type { Game } from '../src/shared/types'

const game = (id: string, title: string, extra: Partial<Game> = {}): Game =>
  ({ id, store: 'steam', title, installed: true, installPath: 'C:\\x', lastPlayed: 0, ...extra }) as Game
const mod = (id: string, extra: Partial<InstalledMod> = {}): InstalledMod => ({
  id, name: `Mod ${id}`, version: '1.0.0', source: 'thunderstore', ref: `O-${id}`, enabled: true, files: 2, bytes: 10, installedAt: 1,
  unfinished: false, replaced: 0, changed: 0, ...extra
})
const games = [game('v', 'Valheim'), game('l', 'Lethal Company')]
const library = new Map(games.map((g) => [g.id, g]))
const lists: GameModList[] = [
  { gameId: 'v', mods: [mod('1'), mod('2', { enabled: false })] }, { gameId: 'l', mods: [mod('3', { changed: 1, name: 'More Company' })] },
  { gameId: 'gone', mods: [mod('4')] }
]
const updates = { v: { 1: '1.1.0', 2: '2.0.0' } }
const found = (...args: Parameters<typeof findMods> extends [any, any, any, ...infer R] ? R : never): string[] =>
  findMods(lists, library, updates, ...args).map((l) => `${l.gameId}:${l.mods.map((m) => m.id).join()}`)

describe('the list', () => {
  it('has every game that is in the library, by name', () => {
    expect(found('', 'all')).toEqual(['l:3', 'v:1,2'])
  })
  it('finds by the name of a game or a mod, and by state', () => {
    expect(found('valheim', 'all')).toEqual(['v:1,2'])
    expect(found('mod 2', 'all')).toEqual(['v:2'])
    expect(found('', 'updates')).toEqual(['v:1,2'])
    expect(found('', 'off')).toEqual(['v:2'])
    expect(found('', 'attention')).toEqual(['l:3'])
    expect(found('nothing', 'all')).toEqual([])
  })
  it('shows a game whose list cannot be read', () => {
    const broken: GameModList[] = [{ gameId: 'v', mods: [], problem: 'No.' }]
    expect(findMods(broken, library, {}, '', 'all')).toHaveLength(1)
    expect(findMods(broken, library, {}, '', 'updates')).toEqual([])
    expect(findMods(broken, library, {}, 'lethal', 'all')).toEqual([])
  })
  it('counts', () => {
    expect(modCounts(lists, updates)).toEqual({ all: 4, updates: 2, off: 1, attention: 1 })
    expect([hasSource(lists[0]!.mods, 'thunderstore'), hasSource(lists[0]!.mods, 'modrinth')]).toEqual([true, false])
  })
})

describe('updating all', () => {
  it('leaves out mods that are off, half installed or have no source', () => {
    const all = [mod('1'), mod('2', { enabled: false }), mod('3', { unfinished: true }), mod('4', { ref: undefined }), mod('5')]
    expect(toUpdate(all, { 1: 'x', 2: 'x', 3: 'x', 4: 'x' }).map((m) => m.id)).toEqual(['1'])
    expect(toUpdate(all)).toEqual([])
  })
  it('goes one after the other, and past one that fails', async () => {
    let under = 0
    const batch = (name: string): ModBatch => ({ installed: [name], backedUp: 1, changed: [`${name}.cfg`], kept: null })
    const result = await updateMods([mod('1'), mod('2'), mod('3')], async (m) => {
      expect(++under).toBe(1)
      await Promise.resolve()
      under--
      if (m.id === '2') throw new Error('offline')
      return { ...batch(m.name), ...(m.id === '3' && { kept: 'C:\\kept' }) }
    }, (err) => (err as Error).message)
    expect(result).toEqual({
      installed: ['Mod 1', 'Mod 3'], failed: [{ name: 'Mod 2', error: 'offline' }], backedUp: 2, changed: ['Mod 1.cfg', 'Mod 3.cfg'], kept: 'C:\\kept'
    })
  })
})

it('knows when the files of a game are off limits', () => {
  const state = { running: { a: 'running' as const }, tidying: ['b'] }
  const tasks = [{ gameId: 'c', status: 'queued' as const }, { gameId: 'd', status: 'done' as const }, { gameId: 'e', status: 'failed' as const }]
  expect(['a', 'b', 'c', 'd', 'e'].filter((id) => isLocked(id, state, tasks))).toEqual(['a', 'b', 'c'])
})

it('offers installed games for a file, the last played first', () => {
  const all = [game('x', 'X', { lastPlayed: 1 }), game('y', 'Y', { lastPlayed: 5 }), game('z', 'Z', { installed: false }), game('w', 'W', { installPath: undefined })]
  expect(gamesForFile(all, '').map((g) => g.id)).toEqual(['y', 'x'])
  expect(gamesForFile(all, 'x').map((g) => g.id)).toEqual(['x'])
  expect(gamesForFile(all, '', 1)).toHaveLength(1)
})

it('takes the first .zip of what was dropped', () => {
  expect(droppedArchive([{ name: 'a.txt' }, { name: 'B.ZIP' }, { name: 'c.zip' }])).toEqual({ name: 'B.ZIP' })
  expect(droppedArchive([{ name: 'a.7z' }])).toBeUndefined()
  expect(droppedArchive([])).toBeUndefined()
})

describe('what is drawn', () => {
  const nothing = (): void => {}
  const panel = (list: GameMods, extra: object = {}): string => renderToStaticMarkup(createElement(GameModsPanel, {
    list, all: list.mods, updates: updates.v, busy: false, locked: false, onOpen: nothing, onUpdate: nothing, onToggle: nothing, onRemove: nothing, ...extra
  }))
  it('a game with its mods, which are off limits while it is open', () => {
    const list = { ...lists[0]!, game: games[0]! }
    const html = panel(list)
    expect(html).toContain('1 of 2 on')
    expect(html).toContain('Update all (1)')
    expect(html).toContain('Update to 2.0.0') // Also offered for the one that is off.
    expect(html).not.toContain('disabled')
    const locked = panel(list, { locked: true })
    expect(locked.match(/<(?:button|input)[^>]*disabled=""/g)).toHaveLength(7)
    expect(locked).toContain('Close the game')
  })
  it('the games to browse for, and those that need another program', () => {
    const entries = browsable([{ gameId: 'v', site: 'thunderstore', unsupported: 'loader' }, { gameId: 'l', site: 'thunderstore' }, { gameId: 'gone', site: 'modrinth' }], library)
    expect(entries.map((e) => e.gameId)).toEqual(['l', 'v'])
    const html = renderToStaticMarkup(createElement(ModdableGames, { found: entries, disabled: false, onBrowse: nothing, onOpen: nothing }))
    expect(html.match(/Browse mods…</g)).toHaveLength(1)
    expect(html).toContain('Needs a mod manager')
  })
  it('the question which game a file is for', () => {
    const html = renderToStaticMarkup(createElement(ChooseGame, { file: 'C:\\Users\\me\\Cool.zip', games, onChosen: nothing, onClose: nothing }))
    expect(html).toContain('>Cool.zip<')
    expect(html).not.toContain('Users')
    expect(html).toContain('Lethal Company')
  })
})
