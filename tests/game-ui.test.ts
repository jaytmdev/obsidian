import { expect, it } from 'vitest'
import type { Game, Task } from '../src/shared/types'
import { formatReleased, primaryAction, primaryLocked, savesConflict, uninstallLabel, type PrimaryAction } from '../src/renderer/src/Detail'
import { canPause } from '../src/renderer/src/pages'
import { cleanOptions, envProblem, takesArgs } from '../src/renderer/src/GameOptions'
import { defaultLanguage, installOptions, languageName, parentFolder, totalSize } from '../src/renderer/src/InstallDialog'

const game = (extra: Partial<Game> = {}): Game => ({
  id: 'x', store: 'steam', appId: 'x', title: 'X', installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, firstSeen: 0, lastPlayed: 0, playtimeMin: 0, ...extra
})

it('starts with the interface language, then a close relative, then English', () => {
  expect(defaultLanguage(['en-US', 'de-DE', 'fr-FR'], 'de')).toBe('de-DE')
  expect(defaultLanguage(['en-US', 'pt-PT', 'pt-BR'], 'pt-BR')).toBe('pt-BR')
  expect(defaultLanguage(['en-US', 'es-ES'], 'es-MX')).toBe('es-ES')
  expect(defaultLanguage(['de-DE', 'en_US'], 'ja')).toBe('en_US')
  expect(defaultLanguage(['de-DE', 'pl-PL'], 'ja')).toBe('de-DE')
  expect(defaultLanguage([], 'ja')).toBeUndefined()
})

it('does not mix up Traditional and Simplified Chinese', () => {
  expect(defaultLanguage(['zh-Hans', 'zh-Hant'], 'zh-TW')).toBe('zh-Hant')
  expect(defaultLanguage(['zh-Hant', 'zh-Hans'], 'zh-CN')).toBe('zh-Hans')
  // Hong Kong has no entry of its own here, so only the script can decide.
  expect(defaultLanguage(['zh-CN', 'zh-TW'], 'zh-HK')).toBe('zh-TW')
})

it('copes with codes that are not language codes', () => {
  expect(defaultLanguage(['not a code!', 'en-US'], 'also bad!')).toBe('en-US')
  expect(languageName('not a code!', 'en')).toBe('not a code!')
  expect(languageName('de', 'en')).toBe('German')
  expect(languageName('de', 'fr')).toBe('allemand')
  expect(languageName('pt_BR', 'en')).toMatch(/Portuguese.*Brazil/)
})

it('sends only the choices the store offered', () => {
  expect(installOptions({}, undefined, [])).toBeUndefined()
  expect(installOptions({ languages: ['en-US', 'de-DE'] }, 'de-DE', [])).toEqual({ language: 'de-DE' })
  // Unticking everything has to be said, or the store tool would fall back to its own default.
  expect(installOptions({ dlcs: [{ id: '1', title: 'One' }] }, undefined, [])).toEqual({ dlcs: [] })
})

it('adds the chosen DLC to the size, and says when it cannot', () => {
  const dlcs = [{ id: '1', title: 'One', downloadBytes: 5, diskBytes: 7 }, { id: '2', title: 'Two' }]
  const size = { downloadBytes: 100, diskBytes: 200, dlcs }
  expect(totalSize(size, [])).toEqual({ downloadBytes: 100, diskBytes: 200, exact: true })
  expect(totalSize(size, ['1'])).toEqual({ downloadBytes: 105, diskBytes: 207, exact: true })
  expect(totalSize(size, ['1', '2'])).toEqual({ downloadBytes: 105, diskBytes: 207, exact: false })
  expect(totalSize({ downloadBytes: 100 }, []).diskBytes).toBeUndefined()
})

it('finds the folder that holds a game', () => {
  expect(parentFolder('D:\\Games\\Red Harbor')).toBe('D:\\Games')
  expect(parentFolder('D:\\Games\\Red Harbor\\')).toBe('D:\\Games')
  expect(parentFolder('D:\\Red Harbor')).toBe('D:\\')
})

it('names the line that is not a variable', () => {
  expect(envProblem('A=1\r\n\r\n  B=x=y  \nC=')).toBeNull()
  expect(envProblem('A=1\nnonsense')).toContain('"nonsense"')
  expect(envProblem('=1')).toContain('"=1"')
})

it('stores only the options that were set', () => {
  const all = { env: true, runAsAdmin: true }
  expect(cleanOptions({ env: '  \n', before: undefined, runAsAdmin: false, autoSync: false }, all)).toEqual({})
  expect(cleanOptions({ env: ' A=1\n', before: 'C:\\a.bat', after: 'C:\\b.bat', runAsAdmin: true, autoSync: true }, all)).toEqual({
    env: 'A=1', before: 'C:\\a.bat', after: 'C:\\b.bat', runAsAdmin: true, autoSync: true
  })
})

it('clears options that would stop the game from starting', () => {
  const none = { env: false, runAsAdmin: false }
  expect(cleanOptions({ env: 'A=1', runAsAdmin: true, before: 'C:\\a.bat' }, none)).toEqual({ before: 'C:\\a.bat' })
})

it('offers a choice of saves only for a GOG conflict', () => {
  const task = { id: 't', gameId: 'gog:1', title: 'G', kind: 'sync' as const, status: 'failed' as const }
  expect(savesConflict({ ...task, error: "Your saves on this PC and in GOG's cloud are both new, so neither was changed." })).toBe(true)
  expect(savesConflict({ ...task, error: 'This game has no cloud saves.' })).toBe(false)
  expect(savesConflict(undefined)).toBe(false)
})

it('offers the right main button', () => {
  expect(primaryAction(game())).toBe('play')
  expect(primaryAction(game({ setupPending: true }))).toBe('setup')
  expect(primaryAction(game({ installed: false, helper: 'nile', installUri: 'x://' }))).toBe('install')
  expect(primaryAction(game({ installed: false, installUri: 'steam://install/1' }))).toBe('store-install')
  expect(primaryAction(game({ installed: false, store: 'xbox' }))).toBe('none')
})

it('lets a game be played while its job is queued or paused, but starts no second job', () => {
  const task = (status: Task['status']): Task => ({ id: 't', gameId: 'x', title: 'X', kind: 'repair', status })
  const locked = (action: PrimaryAction, open = false): Task['status'][] =>
    (['queued', 'running', 'paused', 'done', 'failed'] as const).filter((s) => primaryLocked(action, open, task(s)))
  expect(locked('play')).toEqual(['running'])
  expect(locked('install')).toEqual(['queued', 'running', 'paused'])
  expect(locked('setup')).toEqual(['queued', 'running', 'paused'])
  expect(locked('play', true)).toHaveLength(5)
  expect(primaryLocked('play', false, undefined)).toBe(false)
})

it('offers Pause only for jobs the queue can stop', () => {
  const kinds = ['install', 'update', 'repair', 'uninstall', 'move', 'sync', 'setup', 'import'] as const
  expect(kinds.filter((kind) => canPause({ kind, status: 'running' }))).toEqual(['install', 'update', 'repair', 'move'])
  expect(kinds.filter((kind) => canPause({ kind, status: 'queued' }))).toEqual(kinds)
  expect(canPause({ kind: 'install', status: 'paused' })).toBe(false)
})

it('says where a game will be uninstalled', () => {
  expect(uninstallLabel(game({ store: 'manual' }))).toBe('Remove from Obsidian')
  expect(uninstallLabel(game({ store: 'gog', helper: 'gogdl' }))).toBe('Uninstall')
  expect(uninstallLabel(game())).toBe('Uninstall in store app')
  for (const store of ['ea', 'battlenet', 'xbox', 'gog'] as const) {
    expect(uninstallLabel(game({ store }))).toBe('Uninstall in Windows Settings')
  }
})

it('offers extra arguments only where they can be passed on', () => {
  expect(takesArgs(game({ store: 'xbox', launchUri: 'shell:x' }))).toBe(false)
  expect(takesArgs(game({ store: 'epic', launchUri: 'x:', helper: 'legendary' }))).toBe(true)
})

it('shows a release day without shifting it, and nothing when unknown', () => {
  const start = formatReleased(Date.UTC(2020, 11, 10))
  expect(start).toBe(formatReleased(Date.UTC(2020, 11, 10, 23, 59)))
  expect(start).toBe('Dec 10, 2020')
  expect(formatReleased(undefined)).toBeNull()
  expect(formatReleased(0)).toBeNull()
})
