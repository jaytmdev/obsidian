import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { setLanguage, t } from '../src/renderer/src/i18n'
import { findSettings, groupAt, GROUP_IDS, settingName, settingOf, SETTINGS, settingsNow, type SettingId } from '../src/renderer/src/settings-list'
import { SettingsPage } from '../src/renderer/src/SettingsPage'
import { LANGUAGES } from '../src/shared/languages'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { AppState, Settings } from '../src/shared/types'

const settings: Settings = {
  theme: 'obsidian', coverSize: 168, installDir: 'C:\\Games', minimizeOnLaunch: true, closeToTray: false, startWithWindows: false,
  notifications: true, language: 'system', helperPaths: {}, saveBackupDir: '', pauseWhilePlaying: false, keepAwake: true, autoUpdate: false,
  welcomed: true, globalShortcut: '', uiScale: 1, startFullScreen: false, library: DEFAULT_VIEW, savedFilters: [], showOneCopy: false,
  discordPresence: false, discordAppId: '', discordShowPlaytime: false, seenVersion: ''
}
const state = { settings, version: '1.0.0', versionNotes: 'x', systemLanguage: 'en-US', update: { state: 'idle' } } as unknown as AppState
const nothing = (): void => {}
const draw = (extra: Partial<Settings> = {}): string => renderToStaticMarkup(createElement(SettingsPage, {
  state: { ...state, settings: { ...settings, ...extra } }, big: false, onBig: nothing, onKeys: nothing, onWelcome: nothing, fromConsole: false,
  onConsole: nothing, onUpdateCheck: nothing, onNotes: nothing, goal: null, onGoal: nothing
}))
const ids = (query: string): SettingId[] => findSettings({ versionNotes: 'x' }, query).map((s) => s.id)

afterEach(() => void setLanguage('en', 'en-US'))

describe('the settings page', () => {
  it('shows every setting once, in the order of the list and under its group', () => {
    const html = draw()
    expect([...html.matchAll(/data-setting="(\w+)"/g)].map((m) => m[1])).toEqual(SETTINGS.map((s) => s.id))
    const groups = html.split('class="settings-group"').slice(1)
    expect(groups).toHaveLength(GROUP_IDS.length)
    for (const { id, group } of SETTINGS) expect(groups[GROUP_IDS.indexOf(group)], id).toContain(`data-setting="${id}"`)
  })

  it('can change every setting there is, except those kept elsewhere', () => {
    const elsewhere = ['helperPaths', 'welcomed', 'library', 'savedFilters', 'seenVersion'] // Accounts, and what Obsidian remembers by itself.
    const all = [...Object.keys(settings), 'accent', 'ambient', 'achievementPopups', 'customTheme', 'overlay', 'overlayCorner', 'overlaySize', 'overlayOpacity', 'overlayReadings', 'overlayShortcut', 'liveReadings']
    expect(SETTINGS.flatMap((s) => s.saves ?? []).sort()).toEqual(all.filter((key) => !elsewhere.includes(key)).sort())
  })

  it('draws switches as checkboxes that their name is the label of', () => {
    const html = draw({ closeToTray: true })
    const switches = [...html.matchAll(/<input type="checkbox" class="switch" id="([\w-]+)"/g)].map((m) => m[1]!)
    expect(switches).toHaveLength(15)
    expect(html.match(/type="checkbox"/g)).toHaveLength(15)
    for (const id of switches) expect(html).toContain(`<label for="${id}">${settingName(id.replace('setting-', '') as SettingId)}</label>`)
    expect(html).toMatch(/id="setting-tray"[^>]*checked=""/)
    // What is described by something has to find it.
    for (const [, id] of html.matchAll(/aria-describedby="(setting-[\w-]+)"/g)) expect(html).toContain(`id="${id}"`)
  })

  it('has no glow to switch on in the black theme', () => {
    expect(draw({ theme: 'blackout' })).toMatch(/id="setting-ambient"[^>]*disabled=""/)
  })
})

describe('finding a setting', () => {
  it.each(LANGUAGES.map((l) => l.code))('finds every one by its own name in %s, before any other', (code) => {
    setLanguage(code, 'en-US')
    for (const { id } of SETTINGS) expect(ids(settingName(id))[0], settingName(id)).toBe(id)
  })

  it('goes by the name first, then other words, then the hint', () => {
    expect(ids('accent')).toEqual(['accent'])
    expect(ids('dark')[0]).toBe('theme')
    expect(ids('hotkey')).toEqual(expect.arrayContaining(['globalKey', 'keys']))
    expect(ids('data limit')).toEqual(['autoUpdate'])
    expect(ids('notifications')[0]).toBe('notifications')
  })

  it('takes words in any order, parts of them and words that run on', () => {
    expect(ids('tray close')).toEqual(['tray'])
    expect(ids('fullscreen')).toEqual(expect.arrayContaining(['startFullScreen', 'fullScreen']))
    expect(ids('ONEDRIVE')).toEqual(['saveBackup'])
  })

  it('finds them in the chosen language without its accents, and in English', () => {
    setLanguage('fr', 'fr-FR')
    expect(ids('thème')[0]).toBe('theme')
    expect(ids('theme')[0]).toBe('theme')
    expect(ids('telechargement')).toContain('pauseWhilePlaying')
    expect(ids('tray')[0]).toBe('tray')
    setLanguage('en', 'en-US')
    expect(ids('reduire')).toEqual([])
  })

  it('finds nothing for nothing, or for what is not there', () => {
    for (const query of ['', '  ', '!?', 'xyzzy', 'theme xyzzy']) expect(ids(query)).toEqual([])
  })

  it('leaves out what the page does not show', () => {
    expect(settingsNow({ versionNotes: 'x' }).map((s) => s.id)).toContain('discordAppId')
    expect(settingsNow({ versionNotes: 'x' }, '123').map((s) => s.id)).not.toContain('discordAppId')
    expect(findSettings({}, t('banner.thisVersion')).map((s) => s.id)).not.toContain('notes')
  })
})

it('knows which setting a change belongs to', () => {
  expect(settingOf({ closeToTray: true })).toBe('tray')
  expect(settingOf({ achievementPopups: false })).toBe('achievementPopups')
  expect(settingOf({ theme: 'obsidian' })).toBe('theme')
  expect(settingOf({ theme: 'obsidian', accent: 'auto', ambient: true })).toBe('resetLook')
  expect(settingOf({ seenVersion: '1' })).toBeUndefined()
  expect(settingOf({})).toBeUndefined()
})

it('knows which group is being read', () => {
  expect(groupAt([80, 500, 900], 200, false)).toBe(0)
  expect(groupAt([300, 500, 900], 200, false)).toBe(0) // Above the first one.
  expect(groupAt([-400, 150, 600], 200, false)).toBe(1)
  expect(groupAt([-400, 150, 600], 200, true)).toBe(2) // Too short to get to the top.
})
