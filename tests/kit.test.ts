/** The parts pages are made of: what they say to a keyboard and a screen reader. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Detail, releaseYear } from '../src/renderer/src/Detail'
import { EmptyState, Panel, Segmented, StatusPill, SwitchRow, TabPart, Tabs } from '../src/renderer/src/kit'
import { keepTab, lastTab, tabsFor } from '../src/renderer/src/tabs'
import type { AppState, Game } from '../src/shared/types'

it('has only the tabs a game has something in', () => {
  expect(tabsFor({ installed: false }, 0)).toEqual(['overview', 'manage'])
  expect(tabsFor({ installed: true }, 0)).toEqual(['overview', 'saves', 'manage'])
  expect(tabsFor({ installed: true, installPath: 'C:\\x' }, 3)).toEqual(['overview', 'achievements', 'mods', 'saves', 'manage'])
})

it('remembers where each page was left', () => {
  expect(lastTab('a')).toBe('overview')
  keepTab('a', 'saves')
  expect([lastTab('a'), lastTab('b')]).toEqual(['saves', 'overview'])
})

it('has one tab in the Tab order and ties each to its part', () => {
  const tabs = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two', count: '3' }] as const
  const html = renderToStaticMarkup(createElement(Tabs<'one' | 'two'>, { of: 'x', label: 'Parts', tabs: [...tabs], current: 'two', onChoose: () => {} }))
  expect(html).toContain('role="tablist" aria-label="Parts"')
  expect(html).toContain('<button id="x-tab-one" class="tab" role="tab" aria-selected="false" aria-controls="x-part-one" tabindex="-1">One</button>')
  expect(html).toContain('<button id="x-tab-two" class="tab" role="tab" aria-selected="true" aria-controls="x-part-two" tabindex="0">Two<span class="count">3</span></button>')
  const part = (id: 'one' | 'two'): string => renderToStaticMarkup(createElement(TabPart<'one' | 'two'>, { of: 'x', id, current: 'two', children: 'text' }))
  expect(part('one')).toBe('<div id="x-part-one" class="part " role="tabpanel" aria-labelledby="x-tab-one" hidden="">text</div>')
  expect(part('two')).not.toContain('hidden')
})

it('says in words what its looks say', () => {
  expect(renderToStaticMarkup(createElement(Segmented<'a' | 'b'>, { label: 'Show', current: 'a', onChoose: () => {}, choices: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', count: 2 }] })))
    .toBe('<div class="segmented" role="group" aria-label="Show"><button aria-pressed="true">A</button><button aria-pressed="false">B<span class="count">2</span></button></div>')
  expect(renderToStaticMarkup(createElement(StatusPill, { tone: 'good', children: 'Ready' }))).toBe('<span class="pill" data-tone="good">Ready</span>')
  const row = renderToStaticMarkup(createElement(SwitchRow, { name: 'Glow', hint: 'Light', on: true, onChange: () => {} }))
  const id = row.match(/<label for="([^"]+)">Glow</)![1]!
  expect(row).toContain(`id="${id}"`)
  expect(row).toContain(`aria-describedby="${id}-hint"`)
  expect(renderToStaticMarkup(createElement(Panel, { title: 'Mods', rows: true }))).toContain('<section class="card rows ">')
  expect(renderToStaticMarkup(createElement(EmptyState, { icon: '!', children: 'Nothing' }))).toBe('<div class="empty-state"><span aria-hidden="true">!</span><p>Nothing</p></div>')
})

const game = (extra: Partial<Game> = {}): Game => ({
  id: 'x', store: 'gog', appId: 'x', title: 'X', installed: true, favorite: false, hidden: false, collections: [], args: '', options: {}, custom: [],
  firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, installPath: 'D:\\Games\\X', helper: 'gogdl', ...extra
})
const state = { running: {}, tidying: [], games: [], helpers: [], drives: [], settings: { theme: 'obsidian', savedFilters: [], saveBackupDir: '' } } as unknown as AppState
const page = (g: Game): string => renderToStaticMarkup(createElement(Detail, { game: g, state, collections: [], copies: new Map(), onOpen: () => {}, onBack: () => {}, onSettings: () => {} }))

it('keeps everything that can be done with a game on its page', () => {
  const html = page(game({ setupSteps: ['a'], updateAvailable: true }))
  for (const label of ['Play', 'Update', 'More actions', 'Open folder', 'Launch options', 'Cover, banner and logo', 'Edit details', 'Check and repair files', 'Run setup again', 'Add DLC', 'Move', 'Uninstall', 'Choose folder', 'Back up saves', 'Restore saves']) {
    expect(html, label).toContain(label)
  }
  // The parts out of sight are there, as what is typed in them must not be lost.
  expect(html.match(/role="tabpanel"[^>]*hidden=""/g)).toHaveLength(3)
  expect(page(game({ store: 'steam', helper: undefined, adoptBy: 'legendary' }))).toContain('Manage with Obsidian')
  expect(page(game({ store: 'manual', helper: undefined }))).toMatch(/Change program.*Remove from Obsidian/)
})

it('shows the cover of a game that has no banner', () => {
  expect(page(game({ cover: 'c.jpg' }))).toContain('hero-picture of-cover')
  expect(page(game({ cover: 'c.jpg', hero: 'h.jpg' }))).not.toContain('hero-cover')
  expect(page(game())).not.toContain('of-cover')
})

it('gives the year a game came out, unless nobody knows', () => {
  expect(releaseYear({ releasedAt: Date.UTC(2016, 1, 26), custom: [] })).toBe('2016')
  expect(releaseYear({ releasedAt: 0, custom: [] })).toBeNull()
  expect(releaseYear({ releasedAt: 0, custom: ['releasedAt'] })).toBe('1970')
})
