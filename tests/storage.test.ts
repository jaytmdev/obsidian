import { expect, it } from 'vitest'
import type { Game } from '../src/shared/types'
import { driveOf, storageRows, storageSummary } from '../src/renderer/src/storage'

const now = Date.UTC(2026, 11, 1)
const game = (extra: Partial<Game> = {}): Game => ({
  installed: true, lastPlayed: 0, sizeBytes: 100, installPath: 'd:/Games', ...extra
} as Game)

it('combines drive and inactivity without changing the input order', () => {
  const old = game({ lastPlayed: now - 181 * 86400000 })
  const never = game()
  const games = [old, game({ lastPlayed: now }), game({ installPath: 'C:/Games' }), never]
  expect(storageRows(games, 'D:', true, now)).toEqual([old, never])
  expect(storageRows(games, '', false, now)).toEqual(games)
  expect(storageRows(games, 'E:', false, now)).toEqual([])
})

it('uses the executable as fallback and never guesses a drive for network shares', () => {
  expect(driveOf(game({ installPath: undefined, exe: 'c:\\Games\\play.exe' }))).toBe('C:')
  expect(driveOf(game({ installPath: '//server/share' }))).toBe('')
})

it('reports partial totals and excludes missing and uninstalled games', () => {
  const games = [game(), game({ sizeBytes: 0 }), game({ sizeBytes: undefined }), game({ missing: true }), game({ installed: false })]
  expect(storageSummary(games)).toEqual({ bytes: 100, measured: 1, unknown: 2 })
  expect(storageRows(games, '', false, now)).toHaveLength(3)
})
