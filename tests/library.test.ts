/** The library as a whole, with every store replaced by a stand-in. */
import { beforeEach, expect, it, vi } from 'vitest'
import type { ScannedGame } from '../src/shared/types'

const found = vi.hoisted(() => ({ games: [] as ScannedGame[], owned: [] as ScannedGame[] }))
const none = vi.hoisted(() => async () => [])
vi.mock('../src/main/stores/steam', () => ({ scanSteam: none }))
vi.mock('../src/main/stores/local', () => ({ scanEpicClient: none, scanGog: none, scanUbisoft: none, answers: async () => false }))
vi.mock('../src/main/stores/ubisoft-owned', () => ({ scanUbisoftOwned: none }))
vi.mock('../src/main/stores/ea', () => ({ scanEa: async () => found.games }))
vi.mock('../src/main/stores/battlenet', () => ({ scanBattlenet: none }))
vi.mock('../src/main/stores/xbox', () => ({ scanXbox: none }))

import type { DataStore } from '../src/main/data'
import { Library } from '../src/main/library'
import type { Helpers } from '../src/main/stores/helpers'

const game = (appId: string, title: string, installPath?: string): ScannedGame =>
  ({ id: `ea:${appId}`, store: 'ea', appId, title, installed: !!installPath, installPath })

const libraryWith = (manual: DataStore['data']['manual']): Library => {
  const data = { links: {}, meta: {} as Record<string, object>, manual }
  const store = { data, meta: (id: string) => (data.meta[id] ??= {}), save: () => {} } as unknown as DataStore
  return new Library(store, { scan: none } as unknown as Helpers, { owned: () => [] })
}

beforeEach(() => Object.assign(found, { games: [], owned: [] }))

it('says which games go on under another id, each time that happens', async () => {
  const moved: string[][] = []
  const metaMoves: string[][] = []
  const data = { links: {}, meta: {} as Record<string, object>, manual: [] }
  const store = {
    data, meta: (id: string) => (data.meta[id] ??= {}), save: () => {}, moveMeta: (...ids: string[]) => void metaMoves.push(ids)
  } as unknown as DataStore
  const library = new Library(store, { scan: none } as unknown as Helpers, { owned: () => found.owned }, (from, to) => void moved.push([from, to]))
  found.owned = [game('1', 'One'), game('2', 'Two'), game('3', 'Three')]
  await library.scan()
  expect(moved).toEqual([])
  found.games = [game('10', 'One', 'C:\\One'), game('20', 'Two', 'C:\\Two')]
  await library.scan()
  expect(moved).toEqual([['ea:1', 'ea:10'], ['ea:2', 'ea:20']])
  expect(metaMoves).toEqual(moved)
  await library.scan()
  expect(moved).toHaveLength(2)
})

it('keeps a game whose drive has gone, and marks it until another program is chosen', async () => {
  const library = libraryWith([{ id: 'manual:1', title: 'Mine', exe: 'Q:\\mine.exe', args: '' }])
  expect(library.get('manual:1').missing).toBeUndefined() // Not before anyone has looked.
  await library.scan()
  expect(library.get('manual:1')).toMatchObject({ installed: true, missing: true })
  expect(await library.hasProgram('manual:1')).toBe(false)
  expect(await library.hasProgram('steam:1')).toBe(true)
  // Chosen while a scan was still looking for the old one.
  const scan = library.scan()
  library.setManualExe('manual:1', 'R:\\mine.exe')
  await scan
  expect(library.get('manual:1').missing).toBeUndefined()
})

it('looks up one game without rebuilding unrelated games', async () => {
  const library = libraryWith([{ id: 'manual:1', title: 'Mine', exe: 'Q:\\mine.exe', args: '' }])
  found.games = Array.from({ length: 2_000 }, (_, i) => game(String(i), `Game ${i}`))
  await library.scan()
  const all = vi.spyOn(library, 'games')
  expect(library.find('ea:1999')).toMatchObject({ id: 'ea:1999', title: 'Game 1999', installed: false })
  expect(library.get('manual:1')).toMatchObject({ id: 'manual:1', title: 'Mine', missing: true })
  expect(library.find('ea:absent')).toBeUndefined()
  expect(() => library.get('ea:absent')).toThrow('no longer in your library')
  expect(all).not.toHaveBeenCalled()
  expect(library.games()).toHaveLength(2_001)
})
