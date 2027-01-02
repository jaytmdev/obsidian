import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AppState, Game, SaveBackup, SaveFolderInfo } from '../src/shared/types'
import { readSaveTarget, saveActions, Saves } from '../src/renderer/src/Saves'
import { SavesDialog } from '../src/renderer/src/SavesDialog'

const path = 'D:\\Games\\Alpha\\Saves'
const destination = 'E:\\Save Backups'
const folder: SaveFolderInfo = { path, detected: null, missing: false, files: 1, bytes: 34, tooBig: false }
const backup: SaveBackup = { id: 'prior', at: 1, files: 1, bytes: 32, beforeRestore: false }
const game = { id: 'a', title: 'Alpha', savePath: path, options: {} } as Game
const state = {
  settings: { saveBackupDir: destination }, running: {}, tidying: []
} as unknown as AppState
const noop = (): void => {}

describe('save backup readiness', () => {
  it('ignores results from a different game, source, destination, or refresh', () => {
    const key = 'alpha:original:external:0'
    const read = { target: key, result: { value: [backup] } }
    for (const other of ['beta:original:external:0', 'alpha:moved:external:0', 'alpha:original:internal:0', 'alpha:original:external:1']) {
      expect(readSaveTarget(read, other)).toBeNull()
    }
    expect(readSaveTarget(read, key)).toEqual({ value: [backup] })
    expect(readSaveTarget({ target: key, result: { error: 'Drive disconnected' } }, key)).toEqual({ error: 'Drive disconnected' })
  })

  it('requires a verified current save folder and a reachable backup destination', () => {
    expect(saveActions(path, destination, folder, [backup])).toEqual({ backUp: true, restore: true })
    expect(saveActions(path, destination, folder, [])).toEqual({ backUp: true, restore: false })
    expect(saveActions(path, destination, folder, null)).toEqual({ backUp: false, restore: false })
    expect(saveActions(path, destination, { ...folder, missing: true }, [backup])).toEqual({ backUp: false, restore: true })
    expect(saveActions(path, destination, { ...folder, path: 'other' }, [backup])).toEqual({ backUp: false, restore: false })
    expect(saveActions(path, destination, { ...folder, files: 0 }, [backup])).toEqual({ backUp: false, restore: true })
    expect(saveActions(undefined, destination, folder, [backup])).toEqual({ backUp: false, restore: false })
  })

  it('allows recovering a missing save folder from a verified backup, without offering to back it up', () => {
    const actions = saveActions(path, destination, { ...folder, missing: true, files: 0, bytes: 0 }, [backup])
    expect(actions.backUp).toBe(false)
    const html = renderToStaticMarkup(createElement(SavesDialog, {
      game, backups: [backup], loadError: '', locked: !actions.restore, onChanged: noop, onClose: noop
    }))
    expect(html).toMatch(/<button class="btn primary">Restore<\/button>/)
  })

  it('shows checking, not a false empty backup state or enabled backup actions', () => {
    const html = renderToStaticMarkup(createElement(Saves, { game, state, locked: false, onSettings: noop }))
    expect(html).toContain('role="status">Checking save and backup folders')
    expect(html).toContain(destination)
    expect(html).not.toContain('No backups found')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Back up saves/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Restore saves/)
  })

  it('distinguishes a failed inventory from a verified empty one in the restore dialog', () => {
    const draw = (backups: SaveBackup[] | null, loadError = '') =>
      renderToStaticMarkup(createElement(SavesDialog, { game, backups, loadError, locked: true, onChanged: noop, onClose: noop }))
    expect(draw(null)).toContain('role="status">Checking save and backup folders')
    const failed = draw(null, 'Drive disconnected')
    expect(failed).toContain('role="alert">Could not read the backup folder: Drive disconnected')
    expect(failed).not.toContain('There are no backups')
    expect(draw([])).toContain('There are no backups of this game yet.')
  })
})
