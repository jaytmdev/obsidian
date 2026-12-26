import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScannedGame } from '../src/shared/types'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {}, session: {} }))
vi.mock('../src/main/exec', () => ({ regQuery: async () => '', run: vi.fn(), startDetached: vi.fn() }))

const { fourLetters, joinOwned, OWNED, SignedOut } = await import('../src/main/stores/owned')
const { parseUbisoftList, scanUbisoftOwned } = await import('../src/main/stores/ubisoft-owned')
const { readSaved, StoreAccounts } = await import('../src/main/accounts')
const { mergeScans, toGame } = await import('../src/main/library')

const game = (over: Partial<ScannedGame>): ScannedGame => ({
  id: 'ea:1', store: 'ea', appId: '1', title: 'A game', installed: false, ...over
})

describe('Battle.net', () => {
  const HOME = 'https://account.battle.net/overview'
  const web = (answers: Record<string, { url?: string; status?: number; text?: string }>) => ({
    page: async (url: string) => {
      const [, answer] = Object.entries(answers).find(([part]) => url.includes(part)) ?? []
      return { url, status: 200, text: '', ...answer }
    },
    post: async () => { throw new Error('Not used.') }
  })
  const owned = {
    gameAccounts: [
      { titleId: 5730135, localizedGameName: 'World of Warcraft®', gameAccountName: 'WoW1' },
      { titleId: 5730135, localizedGameName: 'World of Warcraft®', gameAccountName: 'WoW2' },
      { titleId: 17459, localizedGameName: 'Diablo® III' },
      { titleId: 1514493267, localizedGameName: 'Something new' },
      { titleId: 'x', localizedGameName: 'Broken' }
    ]
  }
  const classics = { classicGames: [{ localizedGameName: 'Diablo® II', cdKeys: ['SECRET-KEY'] }] }

  it('lists each game once, under the id its installed copy has', async () => {
    const games = await OWNED.battlenet(web({
      authorization: { url: HOME }, 'games-and-subs': { text: JSON.stringify(owned) }, classic: { text: JSON.stringify(classics) }
    }))
    expect(games.map((g) => [g.id, g.title, g.installUri])).toEqual([
      ['battlenet:wow', 'World of Warcraft', 'battlenet://WoW'],
      ['battlenet:diablo3', 'Diablo III', 'battlenet://D3'],
      ['battlenet:zeus', 'Something new', 'battlenet://ZEUS'],
      ['battlenet:classic-diablo-ii', 'Diablo II', undefined]
    ])
    expect(JSON.stringify(games)).not.toContain('SECRET')
  })

  it('knows when the sign-in has run out', async () => {
    const login = { url: 'https://eu.battle.net/login/en/' }
    await expect(OWNED.battlenet(web({ authorization: login }))).rejects.toBeInstanceOf(SignedOut)
    await expect(OWNED.battlenet(web({ authorization: { url: HOME }, 'games-and-subs': { status: 401 } }))).rejects.toBeInstanceOf(SignedOut)
  })

  it('reports an answer it does not understand rather than an empty library', async () => {
    for (const text of ['<html>', '{}', '']) {
      const err = await OWNED.battlenet(web({ authorization: { url: HOME }, 'games-and-subs': { text } })).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(SignedOut)
    }
  })

  it('keeps the other games when the list of old ones fails', async () => {
    const games = await OWNED.battlenet(web({
      authorization: { url: HOME }, 'games-and-subs': { text: JSON.stringify(owned) }, classic: { text: 'oops' }
    }))
    expect(games).toHaveLength(3)
  })

  it('turns numbers into codes', () => {
    expect(fourLetters(4613486)).toBe('Fen')
    for (const bad of [0, -1, 1.5, 2 ** 40, 0x01020304, '5730135', null]) expect(fourLetters(bad)).toBeNull()
  })
})

describe('EA', () => {
  const item = (offer: string, gameType = 'BASE_GAME') => ({ originOfferId: offer, product: { baseItem: { gameType } } })
  const asked: { url: string; headers: Record<string, string>; variables: Record<string, unknown> }[] = []
  beforeEach(() => { asked.length = 0 })
  const web = (pass: unknown, answer: (query: string, variables: Record<string, unknown>) => unknown, status = 200) => ({
    page: async (url: string) => ({ url, status: 200, text: JSON.stringify(pass) }),
    post: async (url: string, headers: Record<string, string>, body: unknown) => {
      const { query, variables } = body as { query: string; variables: Record<string, unknown> }
      asked.push({ url, headers, variables })
      return { status, text: JSON.stringify(answer(query, variables)) }
    }
  })
  const store = (query: string, variables: Record<string, unknown>): unknown => {
    if (query.startsWith('query owned')) {
      return { data: { me: { ownedGameProducts: variables['next']
        ? { next: null, items: [item('OFFER2'), { originOfferId: 'GONE', product: null }] }
        : { next: 'more', items: [item('OFFER1'), item('DLC', 'EXPANSION')] } } } }
    }
    return { data: {
      legacyOffers: [{ offerId: 'OFFER1', contentId: '194908' }, { offerId: 'OFFER2', contentId: null }, null],
      gameProducts: { items: [
        { originOfferId: 'OFFER1', baseItem: { title: 'Apex Legends™', packArt: { largestImage: { path: 'https://app-images.ea.com/a.jpg' } }, primaryLogo: { largestImage: null }, keyArt: { largestImage: { path: 'file:///c:/x.png' } } } },
        { originOfferId: 'OFFER2', baseItem: { title: 'Other' } }
      ] }
    } }
  }

  it('reads every page and leaves out add-ons', async () => {
    const games = await OWNED.ea(web({ access_token: 'pass' }, store))
    expect(games).toMatchObject([
      { id: 'ea:194908', aliases: ['OFFER1'], title: 'Apex Legends', cover: 'https://app-images.ea.com/a.jpg', hero: undefined, logo: undefined,
        installUri: 'origin2://game/launch?offerIds=194908&autoDownload=1' },
      { id: 'ea:OFFER2', title: 'Other' }
    ])
    expect(asked.map((a) => a.variables['next'] ?? a.variables['offers'])).toEqual([['OFFER1', 'OFFER2']].flatMap((o) => ['more', o]).toSpliced(0, 0, undefined as never))
    expect(asked.every((a) => a.headers['Authorization'] === 'Bearer pass' && a.url.startsWith('https://'))).toBe(true)
  })

  it('tells being signed out from being broken', async () => {
    await expect(OWNED.ea(web({ error: 'login_required' }, store))).rejects.toBeInstanceOf(SignedOut)
    await expect(OWNED.ea(web({ error: 'other' }, store))).rejects.toThrow("didn't let Obsidian in")
    await expect(OWNED.ea(web({ access_token: 'x' }, () => ({ errors: [{}] })))).rejects.toThrow("couldn't list")
    await expect(OWNED.ea(web({ access_token: 'x' }, store, 500))).rejects.toThrow('500')
  })
})

describe('Ubisoft', () => {
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))])
  const bytes = (n: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([n * 8 + 2, ...varint(body.length)]), body])
  const product = (id: number, installId: number, yaml: string): Buffer =>
    bytes(1, Buffer.concat([Buffer.from([8, ...varint(id), 16, ...varint(installId)]), bytes(3, Buffer.from(yaml))]))
  const page = (name: string, extra = ''): string =>
    `version: 2.0\nroot:\n  name: ${name}\n  thumb_image: THUMB\n  start_game:\n    online:\n      executables: []\n${extra}localizations:\n  default:\n    l1: "Anno 1800™"\n    THUMB: abc123.jpg\n`
  const list = Buffer.concat([
    product(900, 900, page('Season pass')), // Listed before the game that names it as an add-on.
    product(4553, 4554, page('l1', '  addons:\n    - id: 900\n')),
    product(5, 5, page('Steam copy', '  third_party_platform:\n    name: steam\n')),
    product(6, 6, page('Reward', '  is_ulc: true\n')),
    product(7, 7, 'root:\n  name: No program\n'),
    product(8, 8, 'root: [this is: not yaml'),
    product(9, 9, '')
  ])

  it('keeps only games the user can start', () => {
    expect(parseUbisoftList(list)).toMatchObject([{
      id: 'ubisoft:4553', aliases: ['4554'], title: 'Anno 1800', installed: false, installUri: 'uplay://install/4553',
      cover: 'https://ubistatic3-a.akamaihd.net/orbit/uplay_launcher_3_0/assets/abc123.jpg'
    }])
  })

  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'obsidian-owned-'))
    vi.stubEnv('LOCALAPPDATA', dir)
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })

  it('reads the file where Ubisoft Connect keeps it', async () => {
    expect(await scanUbisoftOwned()).toEqual([])
    const folder = join(dir, 'Ubisoft Game Launcher', 'cache', 'configuration')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'configurations'), list)
    expect(await scanUbisoftOwned()).toHaveLength(1)
    await writeFile(join(folder, 'configurations'), list.subarray(0, list.length - 1))
    await expect(scanUbisoftOwned()).rejects.toThrow('Open Ubisoft Connect once')
  })
})

describe('joining owned and installed copies', () => {
  const here = game({ id: 'ea:10', appId: '10', aliases: ['11'], title: 'Mass Effect™', installed: true, installPath: 'C:\\ME' })

  it('matches by id, by another id and by title', () => {
    for (const owned of [game({ id: 'ea:11', appId: '11' }), game({ id: 'ea:X', appId: 'X', aliases: ['10'] }), game({ id: 'ea:Y', appId: 'Y', title: 'mass effect' })]) {
      const { games, links, moves } = joinOwned([here, owned], {})
      expect(games.map((g) => g.id)).toEqual(['ea:10', 'ea:10'])
      expect(links).toEqual({ [owned.id]: 'ea:10' })
      expect(moves).toEqual([[owned.id, 'ea:10']])
      expect(mergeScans(games).get('ea:10')).toMatchObject({ installed: true, installPath: 'C:\\ME', title: 'Mass Effect™' })
    }
  })

  it('never joins games of different stores or titles', () => {
    const others = [game({ id: 'ea:2', appId: '2', title: 'Mass Effect 2' }), game({ id: 'ubisoft:11', store: 'ubisoft', appId: '11', title: 'Mass Effect' }), game({ id: 'steam:9', store: 'steam', appId: '9', title: 'Mass Effect' })]
    const { games, links } = joinOwned([here, ...others], {})
    expect(games.slice(1).map((g) => g.id)).toEqual(['ea:2', 'ubisoft:11', 'steam:9'])
    expect(links).toEqual({})
  })

  it('keeps the id once the game is uninstalled', () => {
    const { games, moves } = joinOwned([game({ id: 'ea:11', appId: '11' })], { 'ea:11': 'ea:10' })
    expect(games[0]!.id).toBe('ea:10')
    expect(moves).toEqual([])
  })

  it('keeps two games with one name apart', () => {
    const old = game({ id: 'ea:old', appId: 'old', title: 'Dead Space' })
    const remake = game({ id: 'ea:new', appId: 'new', title: 'Dead Space' })
    const installed = game({ id: 'ea:x', appId: 'x', title: 'Dead Space', installed: true, installPath: 'C:\\DS' })
    // Nothing says which of the two is installed.
    expect(joinOwned([installed, old, remake], {})).toMatchObject({ links: {}, moves: [] })
    // One is known by its id, so the other isn't it, whatever was thought before.
    const known = { ...installed, aliases: ['new'] }
    for (const before of [{}, { 'ea:old': 'ea:x' }] as Record<string, string>[]) {
      const { games, links } = joinOwned([known, old, remake], before)
      expect(games.map((g) => g.id)).toEqual(['ea:x', 'ea:old', 'ea:x'])
      expect(links).toEqual({ 'ea:new': 'ea:x' })
    }
    expect(joinOwned([known, old], {}).games[1]!.id).toBe('ea:x') // Only one of each.
  })

  it('takes the changes along when the installed id changes', () => {
    const owned = game({ id: 'battlenet:s2', store: 'battlenet', appId: 's2' })
    const german = game({ id: 'battlenet:s2_dede', store: 'battlenet', appId: 's2_dede', aliases: ['s2'], installed: true, installPath: 'C:\\SC2' })
    const { links, moves } = joinOwned([german, owned], { 'battlenet:s2': 'battlenet:s2_enus' })
    expect(links).toEqual({ 'battlenet:s2': 'battlenet:s2_dede' })
    expect(moves).toContainEqual(['battlenet:s2_enus', 'battlenet:s2_dede'])
  })

  it("doesn't show the page the other ids", () => {
    expect(toGame(here, {})).not.toHaveProperty('aliases')
  })
})

describe('saved accounts', () => {
  it('leaves out what makes no sense', () => {
    for (const text of [null, '', '[]', 'null', '{"accounts":5}']) expect(readSaved(text)).toEqual({ accounts: {} })
    const text = JSON.stringify({ accounts: { ea: { games: [game({}), game({ store: 'steam' }), null, 5] }, steam: { games: [] } } })
    expect(readSaved(text)).toEqual({ accounts: { ea: { games: [game({})] } } })
  })

  it('starts signed out, and refuses stores it does not know', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'obsidian-accounts-'))
    const accounts = await StoreAccounts.open(dir, () => null)
    expect(accounts.status()).toEqual([{ id: 'battlenet', status: 'out', count: 0 }, { id: 'ea', status: 'out', count: 0 }])
    await expect(accounts.signIn('steam' as never)).rejects.toThrow("doesn't know")
    await rm(dir, { recursive: true, force: true })
  })
})
