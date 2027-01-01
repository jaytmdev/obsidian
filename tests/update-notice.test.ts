import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { setLanguage } from '../src/renderer/src/i18n'
import { UpdateBanner } from '../src/renderer/src/UpdateBanner'
import { bannerVersion, restartBlock, versionNews } from '../src/renderer/src/update-notice'
import type { Task, UpdateStatus } from '../src/shared/types'

afterEach(() => void setLanguage('en', 'en-US'))

describe('the banner for a new version of Obsidian', () => {
  const ready = (version: string): UpdateStatus => ({ state: 'ready', version })

  it('is only for a version that is downloaded', () => {
    const others: UpdateStatus[] = [
      { state: 'unavailable' }, { state: 'idle' }, { state: 'checking' }, { state: 'current' },
      { state: 'downloading', version: '1.2.0', percent: 99 }, { state: 'failed', error: 'no' }
    ]
    expect(others.map((update) => bannerVersion(update, null))).toEqual(others.map(() => null))
    expect(bannerVersion(ready('1.2.0'), null)).toBe('1.2.0')
    expect(bannerVersion({ state: 'ready', version: '1.2.0', notes: '- New' }, null)).toBe('1.2.0')
  })

  it('stays away after Later, until the next version or until the user looks for updates', () => {
    let later: string | null = null
    expect(bannerVersion(ready('1.2.0'), later)).toBe('1.2.0')
    later = '1.2.0' // Later.
    expect(bannerVersion(ready('1.2.0'), later)).toBeNull()
    expect(bannerVersion({ state: 'failed', error: 'no' }, later)).toBeNull()
    expect(bannerVersion(ready('1.2.0'), later)).toBeNull() // Found again by itself.
    expect(bannerVersion(ready('1.2.1'), later)).toBe('1.2.1')
    later = null // "Check for updates" in Settings.
    expect(bannerVersion(ready('1.2.0'), later)).toBe('1.2.0')
  })

  it('says why Obsidian can not restart yet', () => {
    const task = (status: Task['status']): Task => ({ id: status, gameId: 'a', title: 'A', kind: 'update', status })
    const free = { running: {}, tidying: [] }
    expect(restartBlock(free, [])).toBeNull()
    expect(restartBlock(free, [task('queued'), task('paused'), task('done'), task('failed')])).toBeNull()
    expect(restartBlock(free, [task('queued'), task('running')])).toBe('job')
    expect(restartBlock({ running: { a: 'starting' }, tidying: [] }, [])).toBe('game')
    expect(restartBlock({ running: {}, tidying: ['a'] }, [])).toBe('game') // Its saves are still being looked after.
    expect(restartBlock({ running: { a: 'running' }, tidying: [] }, [task('running')])).toBe('game')
  })

  it('offers the notes only when there are some, and keeps the button from being pressed in vain', () => {
    const draw = (block: 'game' | 'job' | null, onNotes?: () => void): string =>
      renderToStaticMarkup(createElement(UpdateBanner, { version: '1.2.0', block, onNotes, onLater: () => {} }))
    const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]!)
    expect(draw(null)).toContain('Obsidian 1.2.0 is ready to install.')
    expect(buttons(draw(null))).toEqual(['Later', 'Restart to update'])
    expect(buttons(draw(null, () => {}))).toEqual(['What&#x27;s new', 'Later', 'Restart to update'])
    expect(draw(null)).not.toMatch(/disabled|update-banner-wait/)
    expect(draw('game')).toMatch(/<span id="update-banner-wait" class="hint">Close your game first\.<\/span>/)
    expect(draw('game')).toMatch(/<button class="btn small primary" disabled="" aria-describedby="update-banner-wait">Restart to update<\/button>/)
    expect(draw('job')).toContain('Wait for the running job to finish, or pause it.')
    setLanguage('de', 'de-DE')
    expect(buttons(draw(null, () => {}))).toEqual(['Neuigkeiten', 'Später', 'Neu starten und aktualisieren'])
  })
})

describe('what is new after an update', () => {
  const at = (seenVersion: string, versionNotes: string | undefined, welcomed = true) =>
    versionNews({ version: '1.2.0', versionNotes, settings: { seenVersion, welcomed } })

  it('is shown once', () => {
    expect(at('1.1.3', '- New')).toBe('show')
    expect(at('', '- New')).toBe('show') // Data from before Obsidian kept this.
    expect(at('1.2.0', '- New')).toBeNull()
  })

  it('is only remembered when the version says nothing about itself', () => {
    expect(at('1.1.3', undefined)).toBe('remember')
    expect(at('1.1.3', '')).toBe('remember')
    expect(at('1.2.0', undefined)).toBeNull()
  })

  it('gives way to the welcome', () => {
    expect(at('1.1.3', '- New', false)).toBe('remember')
    expect(at('1.2.0', '- New', false)).toBeNull() // A new user, for whom nothing is new.
  })
})
