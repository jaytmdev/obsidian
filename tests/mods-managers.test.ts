import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { isMinecraft } from '../src/main/mods/ipc'
import { CATALOGUE, managerPage, managersFor } from '../src/main/mods/managers'
import { plainTitle } from '../src/main/mods/thunderstore'
import { ManagerList } from '../src/renderer/src/ModManagers'
import { t } from '../src/shared/i18n'

const game = (title: string, store = 'manual', appId = 'x') => ({ title, store, appId })
const ids = (g: ReturnType<typeof game>, unsupported = false): string[] => managersFor(g, unsupported).managers.map((m) => m.id)
const { managers, games } = CATALOGUE

/** The makers' own sites, and the sites where makers have pages of their own. */
const HOSTS = [
  'github.com', 'www.nexusmods.com', 'thunderstore.io', 'store.steampowered.com', 'steamcommunity.com', 'www.modorganizer.org', 'smapi.io',
  'docs.ficsit.app', 'prismlauncher.org', 'modrinth.com', 'www.curseforge.com', 'me3tweaks.com', '7thheaven.rocks', 'everestapi.github.io',
  'outerwildsmods.com', 'geode-sdk.org', 'acstuff.club', 'mods.factorio.com', 'www.beamng.com', 'www.farming-simulator.com', 'mods.paradoxplaza.com'
]

describe('the catalogue', () => {
  it.each(Object.entries(managers))('has a plain https page of its makers for %s', (_id, { url, name, maker }) => {
    const { protocol, hostname, username, port, search, hash } = new URL(url)
    expect(protocol).toBe('https:')
    expect(HOSTS).toContain(hostname)
    expect([username, port, search, hash].join('')).toBe('')
    if (hostname === 'github.com') expect(url).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w-]+(\/releases)?$/)
    expect(name && maker).toBeTruthy()
  })

  it('has each address, name, store id and title once', () => {
    const once = (list: unknown[]): void => expect(list.filter((x, i) => list.indexOf(x) !== i)).toEqual([])
    once(Object.values(managers).map((m) => m.url))
    once(Object.values(managers).map((m) => m.name))
    once(games.flatMap((g) => g.steam))
    once(games.flatMap((g) => g.gog ?? []))
    once(games.flatMap((g) => [g.title, ...(g.also ?? [])]).map(plainTitle))
  })

  it('has a manager that exists for every game, a game for every manager, and ids that could be one', () => {
    for (const g of games) {
      expect(g.managers.length, g.title).toBeGreaterThan(0)
      expect(new Set(g.managers).size, g.title).toBe(g.managers.length)
      for (const id of g.managers) expect(Object.hasOwn(managers, id), `${g.title}: ${id}`).toBe(true)
      for (const id of g.steam) expect(Number.isSafeInteger(id) && id > 0, g.title).toBe(true)
      for (const id of g.gog ?? []) expect(id, g.title).toMatch(/^\d+$/)
      expect(plainTitle(g.title), g.title).not.toBe('')
      if (g.managers.includes('workshop')) expect(g.steam.length, g.title).toBeGreaterThan(0)
    }
    expect(new Set(games.flatMap((g) => g.managers))).toEqual(new Set(Object.keys(managers)))
    expect(games.length).toBeGreaterThan(200)
  })
})

describe('the managers of a game', () => {
  it('finds a game by its id on Steam or GOG, whatever it is called there', () => {
    expect(ids(game('スターデューバレー', 'steam', '413150'))).toEqual(['smapi', 'stardrop', 'vortex'])
    expect(ids(game('Something else', 'gog', '1453375253'))).toEqual(['smapi', 'stardrop', 'vortex'])
    expect(ids(game('Something else', 'epic', '413150'))).toEqual([])
  })

  it('finds a game from elsewhere by a title that is the same but for signs, accents and capitals', () => {
    expect(ids(game('CYBERPUNK 2077®', 'epic'))).toEqual(['vortex', 'mo2'])
    expect(ids(game('The Witcher 3: Wild Hunt - Complete Edition', 'epic'))).toEqual(['vortex', 'mo2'])
    for (const near of ['Cyberpunk', 'Cyberpunk 2077 Demo', 'Fallout', 'Fallout 76', '', '™', '原神']) expect(ids(game(near)), near).toEqual([])
  })

  it('does not take another game for one with the same name', () => {
    expect(ids(game('Resident Evil 2', 'steam', '883710'))).toEqual(['fluffy', 'vortex'])
    expect(ids(game('Resident Evil 2', 'gog', '5'))).toEqual([])
    expect(ids(game('Mass Effect', 'steam', '5'))).toEqual([])
    expect(ids(game('Starsector'))).toEqual(['trios'])
  })

  it('knows Minecraft by every name Obsidian does', () => {
    for (const name of ['Minecraft', 'Minecraft Launcher', 'Minecraft: Java Edition', 'Minecraft Java Edition']) {
      expect(isMinecraft({ title: name }), name).toBe(true)
      expect(ids(game(name)), name).toEqual(['prism', 'modrinth', 'curseforge'])
    }
  })

  it('offers r2modman where Thunderstore has mods that Obsidian cannot install, but not for playing against others', () => {
    expect(ids(game('Something New'), true)).toEqual(['r2modman'])
    expect(ids(game('Something New'))).toEqual([])
    expect(ids(game('Titanfall 2', 'steam', '1237970'), true)).toEqual(['flightcore', 'r2modman', 'gale'])
    expect(ids(game('Gorilla Tag', 'steam', '1533390'), true)).toEqual([])
  })

  it("sends Steam's copy of a game to its own Workshop, and no other copy", () => {
    const rimworld = game('RimWorld', 'steam', '294100')
    expect(ids(rimworld)).toEqual(['rimsort', 'workshop'])
    expect(managerPage(rimworld, 'workshop')).toBe('https://steamcommunity.com/app/294100/workshop/')
    expect(ids(game('RimWorld', 'gog', '1'))).toEqual(['rimsort'])
    expect(managerPage(game('RimWorld', 'gog', '1'), 'workshop')).toBeNull()
  })

  it('has a page only for what it recommends', () => {
    const stardew = game('Stardew Valley', 'steam', '413150')
    expect(managerPage(stardew, 'smapi')).toBe('https://smapi.io/')
    for (const id of ['bg3mm', 'toString', '__proto__', 'https://smapi.io/', 3, null, undefined, ['smapi']]) expect(managerPage(stardew, id)).toBeNull()
  })
})

it('shows who makes a manager, what it is and a button named after it, and warns about using two at once', () => {
  const draw = (g: ReturnType<typeof game>): string => renderToStaticMarkup(createElement(ManagerList, { found: managersFor(g, false), onOpen: () => {} }))
  const stardew = draw(game('Stardew Valley'))
  expect(stardew).toContain('Mod managers for this game')
  expect(stardew).toContain('SMAPI<small>By Pathoschild · open source</small>')
  expect(stardew).toContain('<small>Loads mods into the game.')
  expect(stardew).toContain('aria-label="Official page: SMAPI"')
  expect(stardew.match(/<button/g)).toHaveLength(3)
  expect(stardew).toContain('not both')
  expect(stardew).not.toContain('class="warn"')
  expect(stardew).not.toContain('http')
  expect(draw(game('ELDEN RING'))).toContain(`<p class="warn">${t('mods.managers.offline')}</p>`)
  expect(draw(game('Resident Evil Village'))).not.toContain('open source')
  for (const { kind } of Object.values(managers)) expect(t(`mods.managers.${kind}`)).not.toContain('mods.managers')
})
