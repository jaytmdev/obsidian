import { mkdir, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Registry keys the fake reg.exe answers for, by a part of the key. */
const registry = new Map<string, string>()
const run = vi.fn()
const startDetached = vi.fn()
vi.mock('../src/main/exec', () => ({
  regQuery: async (key: string) => {
    if (registry.get(key) === FAILS) throw new Error('Windows took too long to answer.')
    return registry.get(key) ?? ''
  },
  run: (...args: unknown[]) => run(...args),
  startDetached: (...args: unknown[]) => startDetached(...args)
}))
const FAILS = 'fails'

/** A network folder whose PC is switched off. Asking about it takes far longer than anyone will wait. */
const DEAD = '\\\\dead-nas\\games'
const isDead = (path: unknown): boolean => String(path).startsWith(DEAD)
const askedDead = vi.fn()
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    existsSync: (path: string) => {
      if (isDead(path)) throw new Error('This would freeze all of Obsidian.')
      return fs.existsSync(path)
    }
  }
})
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const wrap = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => (...args: A): Promise<R> => {
    if (!isDead(args[0])) return fn(...args)
    askedDead(args[0])
    return new Promise<R>(() => {})
  }
  return {
    ...fs,
    stat: wrap(fs.stat as (path: string) => Promise<unknown>),
    access: wrap(fs.access),
    readFile: wrap(fs.readFile as (path: string, how?: unknown) => Promise<unknown>),
    readdir: wrap(fs.readdir as (path: string, how?: unknown) => Promise<unknown>)
  }
})

const { splitArgs } = await import('../src/main/parse')
const { openBattlenet, parseProductDb, scanBattlenet } = await import('../src/main/stores/battlenet')
const { parseInstallerData, scanEa } = await import('../src/main/stores/ea')
const { scanEpicClient, scanGog, scanUbisoft, xmlElements } = await import('../src/main/stores/local')
const { ownedApps, parsePackageInfo, readAppInfoFile, scanSteam, scanSteamFolder } = await import('../src/main/stores/steam')
const { scanXbox } = await import('../src/main/stores/xbox')

const UNINSTALL = 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const UBISOFT = 'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs'
const EA_KEY = 'HKLM\\SOFTWARE\\WOW6432Node\\EA Games'
const PACKAGES =
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'obsidian-stores-'))
  // Nothing here may look at the real PC.
  vi.stubEnv('ProgramData', join(root, 'ProgramData'))
  vi.stubEnv('ProgramFiles', join(root, 'ProgramFiles'))
  vi.stubEnv('ProgramFiles(x86)', join(root, 'ProgramFiles86'))
})
afterEach(async () => {
  registry.clear()
  run.mockReset()
  startDetached.mockReset()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function put(path: string, data: string | Buffer = ''): Promise<string> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, data)
  return file
}

function addKeys(under: string, keys: Record<string, Record<string, string>>): void {
  const text = Object.entries(keys).map(
    ([key, values]) =>
      `${under.replace('HKLM', 'HKEY_LOCAL_MACHINE').replace('HKCU', 'HKEY_CURRENT_USER')}\\${key}\r\n` +
      Object.entries(values).map(([n, v]) => `    ${n}    ${v.startsWith('0x') ? 'REG_DWORD' : 'REG_SZ'}    ${v}\r\n`).join('')
  )
  registry.set(under, `\r\n${text.join('\r\n')}`)
}

type Kv = { [key: string]: string | number | Kv }
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}

/** Writes Valve's binary KeyValues, with keys inline or as numbers into `strings`. */
function kv(tree: Kv, strings?: string[]): Buffer {
  const key = (k: string): Buffer => {
    if (!strings) return Buffer.from(`${k}\0`)
    if (!strings.includes(k)) strings.push(k)
    return u32(strings.indexOf(k))
  }
  const parts = Object.entries(tree).flatMap(([k, v]) =>
    typeof v === 'object' ? [Buffer.from([0]), key(k), kv(v, strings)]
    : typeof v === 'number' ? [Buffer.from([2]), key(k), u32(v)]
    : [Buffer.from([1]), key(k), Buffer.from(`${v}\0`)]
  )
  return Buffer.concat([...parts, Buffer.from([8])])
}

const app = (id: number, common: Kv, extended: Kv = {}): Kv => ({
  appinfo: { appid: id, common: { oslist: 'windows', ...common }, extended }
})

/** `extra` pads the first index record, as Steam does for some apps. */
function shard(apps: Kv[], extra = 4): Buffer {
  const strings: string[] = []
  const data: Buffer[] = []
  const index: Buffer[] = []
  let offset = 0
  apps.forEach((a, i) => {
    const body = Buffer.concat([Buffer.alloc(20, 7), kv(a, strings)])
    const rest = 64 + (i === 0 ? extra : 0)
    index.push(u32((a['appinfo'] as Kv)['appid'] as number), u32(offset), u32(body.length), u32(rest), Buffer.alloc(rest))
    offset += body.length
    data.push(body)
  })
  const table = Buffer.from(strings.map((s) => `${s}\0`).join(''))
  const records = Buffer.concat(index)
  const header = [0x0756442a, 1, 0, 256, apps.length, records.length, strings.length, table.length, offset, 0, 0]
  return Buffer.concat([...header.map(u32), records, table, ...data])
}

function singleFile(version: 0x28 | 0x29, apps: Kv[]): Buffer {
  const strings: string[] | undefined = version === 0x29 ? [] : undefined
  const body = Buffer.concat([
    ...apps.flatMap((a) => {
      const data = kv(a, strings)
      return [u32((a['appinfo'] as Kv)['appid'] as number), u32(60 + data.length), Buffer.alloc(60), data]
    }),
    u32(0)
  ])
  const start = [u32(0x07564400 + version), u32(1)]
  if (!strings) return Buffer.concat([...start, body])
  const table = Buffer.concat([u32(strings.length), Buffer.from(strings.map((s) => `${s}\0`).join(''))])
  return Buffer.concat([...start, u32(16 + body.length), u32(0), body, table])
}

const packageInfo = (packages: Kv[]): Buffer =>
  Buffer.concat([
    u32(0x06565528), u32(1),
    ...packages.flatMap((p) => [u32(p['packageid'] as number), Buffer.alloc(32), kv({ [String(p['packageid'])]: p })]),
    u32(0xffffffff)
  ])

describe('steam', () => {
  const GAME = { type: 'Game', releasestate: 'released' }
  const APPS = [
    app(10, { ...GAME, name: 'Installed', genres: { 0: 1, 1: 23, 2: 999 }, steam_release_date: 1_500_000_000 }, { developer: 'Dev' }),
    app(20, {
      ...GAME, type: 'game', name: 'Owned',
      library_assets_full: { library_capsule: { image: { english: 'abc123/library_600x900.jpg' } } }
    }),
    app(30, { ...GAME, type: 'DLC', name: 'Extra' }),
    app(40, { ...GAME, type: 'Tool', name: 'Server' }),
    app(50, { ...GAME, type: 'Demo', name: 'Owned Demo' }),
    app(60, { ...GAME, type: 'Music', name: 'Owned Soundtrack' }),
    app(70, { ...GAME, name: 'Mac only', oslist: 'macos' }),
    app(80, { ...GAME, name: 'Not out yet', releasestate: 'prerelease' }),
    app(90, { ...GAME, name: 'Seen but not owned' }),
    app(91, { ...GAME, name: 'Free weekend' }),
    app(92, { ...GAME, name: 'In every account' })
  ]
  const PACKAGE_LIST: Kv[] = [
    { packageid: 0, appids: { 0: 92 } },
    { packageid: 5, appids: { 0: 10, 1: 20, 2: 30, 3: 40, 4: 50, 5: 60, 6: 70, 7: 80 } },
    { packageid: 6, extended: { freeweekend: 1 }, appids: { 0: 91 } }
  ]

  async function steam(accounts = 1): Promise<string> {
    const users = Array.from({ length: accounts }, (_, i) => `"${i}" { "AccountName" "x" }`).join('\n')
    await put('Steam/config/loginusers.vdf', `"users"\n{\n${users}\n}`)
    await put('Steam/steamapps/libraryfolders.vdf', `"libraryfolders" { "0" { "path" "${join(root, 'Steam').replaceAll('\\', '\\\\')}" } }`)
    await put('Steam/steamapps/appmanifest_10.acf', '"AppState" { "appid" "10" "name" "Installed" "StateFlags" "4" "installdir" "Installed" }')
    await put('Steam/appcache/packageinfo.vdf', packageInfo(PACKAGE_LIST))
    return join(root, 'Steam')
  }

  it('lists owned games that are not installed, and nothing else', async () => {
    const dir = await steam()
    await put('Steam/appcache/appinfo/appinfo_00.vdf', shard(APPS.slice(0, 4)))
    await put('Steam/appcache/appinfo/appinfo_01.vdf', shard(APPS.slice(4)))
    const games = await scanSteamFolder(dir)
    expect(games.map((g) => [g.id, g.installed])).toEqual([['steam:10', true], ['steam:20', false]])
    expect(games[0]).toMatchObject({ genres: ['Action', 'Indie'], releasedAt: 1_500_000_000_000, developer: 'Dev' })
    expect(games[0]!.installUri).toBeUndefined()
    expect(games[1]).toMatchObject({
      title: 'Owned',
      installUri: 'steam://install/20',
      cover: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/20/abc123/library_600x900.jpg'
    })
  })

  it('prefers art already on this PC', async () => {
    const dir = await steam()
    await put('Steam/appcache/appinfo/appinfo_00.vdf', shard(APPS))
    const art = await put('Steam/appcache/librarycache/20/hash/library_600x900.jpg')
    expect((await scanSteamFolder(dir)).find((g) => g.appId === '20')!.cover).toBe(art)
  })

  it('still lists installed games when the caches are damaged or missing', async () => {
    const dir = await steam()
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
    await put('Steam/appcache/packageinfo.vdf', Buffer.from('nonsense'))
    await put('Steam/appcache/appinfo/appinfo_00.vdf', shard(APPS).subarray(0, 300))
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
  })

  it('reads one good file when another is damaged', async () => {
    const dir = await steam()
    await put('Steam/appcache/appinfo/appinfo_00.vdf', Buffer.from('nonsense'))
    await put('Steam/appcache/appinfo/appinfo_01.vdf', shard(APPS))
    expect(await scanSteamFolder(dir)).toHaveLength(2)
  })

  it('only claims games this account has used when several accounts share the PC', async () => {
    const dir = await steam(2)
    await put('Steam/appcache/appinfo/appinfo_00.vdf', shard(APPS))
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
    await put(
      'Steam/userdata/7/config/localconfig.vdf',
      '"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "20" { "Playtime" "42" } } } } } }'
    )
    expect((await scanSteamFolder(dir)).find((g) => g.appId === '20')).toMatchObject({ storePlaytimeMin: 42 })
  })

  it.each([0x28, 0x29] as const)('reads the single app cache, version %i, through a small window', async (version) => {
    const file = await open(await put('appinfo.vdf', singleFile(version, APPS)))
    const found = new Map()
    await readAppInfoFile(file, new Set([20, 92, 12345]), found, 64)
    await file.close()
    expect([...found.keys()]).toEqual([20, 92])
    expect(found.get(20).common.name).toBe('Owned')
  })

  it('falls back to the single app cache', async () => {
    const dir = await steam()
    await put('Steam/appcache/appinfo.vdf', singleFile(0x29, APPS))
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10', 'steam:20'])
  })

  it('still lists games when the playtime file cannot be read', async () => {
    const dir = await steam()
    // One value this long overflows the parser's regular expression.
    await put('Steam/userdata/7/config/localconfig.vdf', `"UserLocalConfigStore" { "x" "${'a'.repeat(9_000_000)}" }`)
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
    await rm(join(dir, 'userdata'), { recursive: true })
    await mkdir(join(dir, 'userdata', '7', 'config', 'localconfig.vdf'), { recursive: true }) // Opening a folder fails.
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
  })

  it('looks in its own folder when Steam has no list of libraries', async () => {
    const dir = await steam()
    await rm(join(dir, 'steamapps', 'libraryfolders.vdf'))
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
  })

  it('leaves out installed items that are not games, but keeps ones it knows nothing about', async () => {
    const dir = await steam()
    for (const id of [40, 60, 93, 50, 777]) {
      await put(`Steam/steamapps/appmanifest_${id}.acf`, `"AppState" { "appid" "${id}" "name" "App ${id}" "StateFlags" "4" }`)
    }
    const apps = [...APPS, app(93, { ...GAME, type: 'Application', name: 'Wallpapers' })]
    await put('Steam/appcache/appinfo/appinfo_00.vdf', shard(apps))
    const installed = (await scanSteamFolder(dir)).filter((g) => g.installed)
    expect(installed.map((g) => g.id).sort()).toEqual(['steam:10', 'steam:50', 'steam:777'])
  })

  it('does not wait for a library on a PC that is switched off', async () => {
    const dir = await steam()
    const paths = [dir, DEAD].map((p, i) => `"${i}" { "path" "${p.replaceAll('\\', '\\\\')}" }`)
    await put('Steam/steamapps/libraryfolders.vdf', `"libraryfolders" { ${paths.join(' ')} }`)
    expect((await scanSteamFolder(dir)).map((g) => g.id)).toEqual(['steam:10'])
  })

  it('finds Steam in its usual folder when Windows does not answer, and says so when it cannot', async () => {
    registry.set('HKCU\\Software\\Valve\\Steam', FAILS)
    await expect(scanSteam()).rejects.toThrow(/too long/)
    const dir = await steam()
    await mkdir(join(root, 'ProgramFiles86'))
    await symlink(dir, join(root, 'ProgramFiles86', 'Steam'), 'junction')
    await put('Steam/steam.exe')
    expect((await scanSteam()).map((g) => g.id)).toEqual(['steam:10'])
  })

  it('ignores packages that run out', () => {
    expect([...ownedApps(parsePackageInfo(packageInfo(PACKAGE_LIST)))]).not.toContain(91)
    expect([...ownedApps([{ packageid: 9, extended: { mastersubscriptionappid: 1 }, appids: { 0: 1 } }])]).toEqual([])
  })
})

describe('ea', () => {
  const XML = `<?xml version="1.0"?><DiPManifest version="4.0">
    <contentIDs><contentID>111</contentID><contentID>222</contentID></contentIDs>
    <gameTitles><gameTitle locale="de_DE">Spiel</gameTitle><gameTitle locale="en_US">Rock &amp; Roll\u2122</gameTitle></gameTitles>
    <runtime>
      <launcher uid="1"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Install Dir]Trial.exe</filePath><trial>1</trial></launcher>
      <launcher uid="2"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Install Dir]bin\\Game32.exe</filePath><trial>0</trial></launcher>
      <launcher uid="3"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Install Dir]bin\\Game.exe</filePath><requires64BitOS>1</requires64BitOS><trial>0</trial></launcher>
    </runtime></DiPManifest>`

  it('finds a game, its title and the program to start', async () => {
    await put('EA/Rock/__Installer/installerdata.xml', Buffer.from(`\ufeff${XML}`, 'utf16le'))
    const exe = await put('EA/Rock/bin/Game.exe')
    addKeys(EA_KEY, { Rock: { 'Install Dir': `${join(root, 'EA', 'Rock')}\\` } })
    const games = await scanEa()
    expect(games).toEqual([
      expect.objectContaining({ id: 'ea:111', title: 'Rock & Roll', installed: true, installPath: join(root, 'EA', 'Rock'), exe })
    ])
    expect(games[0]!.launchUri).toBeUndefined()
  })

  it('asks the EA app when the program is missing or outside the game folder', async () => {
    await put('EA/Evil.exe')
    await put(
      'ProgramFiles/EA Games/Rock/__Installer/installerdata.xml',
      XML.replaceAll('bin\\Game.exe', `${'..'}\\..\\..\\EA\\Evil.exe`)
    )
    const [game] = await scanEa()
    expect(game!.exe).toBeUndefined()
    expect(game!.launchUri).toBe('origin2://game/launch?offerIds=111,222')
  })

  it('leaves copies bought on Steam and Epic to those stores', async () => {
    await put('steamapps/common/Rock/__Installer/installerdata.xml', XML)
    await put('Epic/Rock/__Installer/installerdata.xml', XML)
    await put('Epic/Rock/.egstore/x')
    addKeys(EA_KEY, {
      A: { 'Install Dir': join(root, 'steamapps', 'common', 'Rock') },
      B: { 'Install Dir': join(root, 'Epic', 'Rock') }
    })
    expect(await scanEa()).toEqual([])
  })

  it('reads the older file layout, and refuses one with no ids', () => {
    expect(
      parseInstallerData(
        '<game><contentIDs><contentID>9</contentID></contentIDs><metadata><localeInfo locale="en_US"><title>Old</title></localeInfo></metadata></game>'
      )
    ).toEqual({ ids: ['9'], title: 'Old', programs: [] })
    expect(parseInstallerData('<game/>')).toBeNull()
  })
})

describe('battle.net', () => {
  const field = (number: number, data: Buffer | string | number): Buffer => {
    if (typeof data === 'number') return Buffer.from([number * 8, data])
    const bytes = Buffer.from(data)
    const length = bytes.length < 128 ? [bytes.length] : [(bytes.length & 127) | 128, bytes.length >> 7]
    return Buffer.concat([Buffer.from([number * 8 + 2, ...length]), bytes])
  }
  const product = (uid: string, code: string, path: string, installed: boolean): Buffer =>
    field(1, Buffer.concat([
      field(1, uid), field(2, code), field(3, field(1, path.replaceAll('\\', '/'))),
      field(4, field(1, installed ? Buffer.concat([field(1, 1), field(2, 1)]) : field(2, 0)))
    ]))

  it('reads games, unfinished installs and launch codes', async () => {
    for (const name of ['Hearthstone', 'New Game', 'Agent', 'Diablo IV']) await mkdir(join(root, name))
    await put('ProgramData/Battle.net/Agent/product.db', Buffer.concat([
      product('hs_beta', 'hsb', join(root, 'Hearthstone'), true),
      product('newgame', 'ng', join(root, 'New Game'), true),
      product('fenris', 'fenris', join(root, 'Diablo IV'), false),
      product('agent', 'agent', join(root, 'Agent'), true),
      product('gone', 'gone', join(root, 'Deleted'), true),
      field(5, 1)
    ]))
    const client = await put('ProgramFiles86/Battle.net/Battle.net.exe')
    addKeys(UNINSTALL, {
      Hearthstone: {
        DisplayName: 'Hearthstone\u00ae', EstimatedSize: '0x10',
        UninstallString: '"C:\\ProgramData\\Battle.net\\Agent\\Blizzard Uninstaller.exe" --lang=enUS --uid=hs_beta --displayname="Hearthstone"'
      }
    })
    const games = await scanBattlenet()
    expect(games.map((g) => [g.id, g.title, g.installed])).toEqual([
      ['battlenet:hs_beta', 'Hearthstone', true],
      ['battlenet:newgame', 'New Game', true],
      ['battlenet:fenris', 'Diablo IV', false]
    ])
    expect(games[0]).toMatchObject({ exe: client, sizeBytes: 16 * 1024 })
    expect(splitArgs(games[0]!.baseArgs!)).toEqual(['--exec=launch WTCG'])
    expect(splitArgs(games[1]!.baseArgs!)).toEqual(['--game=ng', `--gamepath=${join(root, 'New Game')}`, '--productcode=ng'])
  })

  it('uses the Windows list when product.db is missing', async () => {
    await mkdir(join(root, 'StarCraft II'))
    addKeys(UNINSTALL, {
      'StarCraft II': {
        DisplayName: 'StarCraft II', InstallLocation: join(root, 'StarCraft II'),
        UninstallString: '"C:\\ProgramData\\Battle.net\\Agent\\Blizzard Uninstaller.exe" --uid=s2_enus --displayname="StarCraft II"'
      }
    })
    await put('ProgramFiles86/Battle.net/Battle.net.exe')
    const [game] = await scanBattlenet()
    expect(game).toMatchObject({ id: 'battlenet:s2_enus', installed: true })
    expect(splitArgs(game!.baseArgs!)).toEqual(['--exec=launch S2'])
  })

  it('is empty without Battle.net, and says so when its list is damaged', async () => {
    expect(await scanBattlenet()).toEqual([])
    await put('ProgramData/Battle.net/Agent/product.db', Buffer.from([0x0a, 0x50, 1]))
    await expect(scanBattlenet()).rejects.toThrow(/Open Battle\.net once/)
    expect(() => parseProductDb(Buffer.from([0x0a, 0x50, 1]))).toThrow()
  })

  it('waits for Battle.net to load before returning', async () => {
    const line = '"Battle.net.exe","1","Console","1","9 K"\r\n'
    run.mockResolvedValueOnce({ stdout: 'INFO: No tasks are running' })
      .mockResolvedValueOnce({ stdout: line })
      .mockResolvedValue({ stdout: line.repeat(5) })
    await openBattlenet('C:\\B\\Battle.net.exe', 2_000, 1)
    expect(startDetached).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledTimes(3)
    await openBattlenet('C:\\B\\Battle.net.exe', 2_000, 1)
    expect(startDetached).toHaveBeenCalledOnce()
    run.mockResolvedValue({ stdout: '' })
    await expect(openBattlenet('C:\\B\\Battle.net.exe', 20, 1)).rejects.toThrow(/too long/)
  })
})

describe('xbox', () => {
  const config = (list: string, name = 'My &amp; Game'): string =>
    `<Game configVersion="1"><Identity Name="Studio.Game"/><!-- <Executable Name="old.exe" Id="Old"/> -->
     <ShellVisuals DefaultDisplayName="${name}" SplashScreenImage="art\\splash.png" Square480x480Logo="${'..'}\\x.png"/>
     <ExecutableList>${list}</ExecutableList></Game>`
  const manifest = '<Package><Properties><DisplayName>ms-resource:Name</DisplayName></Properties><Applications><Application Id="Game" Executable="GameLaunchHelper.exe"></Application></Applications></Package>'
  const EXE = '<Executable Name="dev.exe" Id="Dev" IsDevOnly="true"/><Executable Name="game.exe" Id="Fallback" />'

  it('finds games among ordinary apps, at their real folder', async () => {
    await put('XboxGames/My Game/Content/MicrosoftGame.config', config(EXE))
    await put('XboxGames/My Game/Content/AppxManifest.xml', manifest)
    await mkdir(join(root, 'apps'))
    const real = join(root, 'XboxGames', 'My Game', 'Content')
    await symlink(real, join(root, 'apps', 'game'), 'junction')
    await put('apps/calculator/AppxManifest.xml', manifest)
    await put('apps/dlc/MicrosoftGame.config', config(''))
    addKeys(PACKAGES, {
      'Studio.Game_1.0.0.0_x64__abcdefgh12345': { PackageRootFolder: join(root, 'apps', 'game') },
      'Studio.Calc_1.0.0.0_x64__abcdefgh12345': { PackageRootFolder: join(root, 'apps', 'calculator') },
      'Studio.Dlc_1.0.0.0_x64__abcdefgh12345': { PackageRootFolder: join(root, 'apps', 'dlc') }
    })
    const games = await scanXbox()
    expect(games).toHaveLength(1)
    expect(games[0]).toMatchObject({
      id: 'xbox:Studio.Game_abcdefgh12345',
      title: 'My & Game',
      launchUri: 'shell:AppsFolder\\Studio.Game_abcdefgh12345!Game'
    })
    expect(games[0]!.installPath!.toLowerCase()).toMatch(/\\xboxgames\\my game\\content$/)
    expect(games[0]!.hero).toMatch(/splash\.png$/)
    expect(games[0]!.cover).toBeUndefined()
  })

  it('names a game after its folder when the title is only a reference', async () => {
    await put('XboxGames/Folder Name/Content/MicrosoftGame.config', config(EXE, 'ms-resource:Title'))
    addKeys(PACKAGES, {
      'Studio.Game_1.0.0.0_x64__abcdefgh12345': { PackageRootFolder: join(root, 'XboxGames', 'Folder Name', 'Content') }
    })
    expect((await scanXbox())[0]).toMatchObject({
      title: 'Folder Name',
      launchUri: 'shell:AppsFolder\\Studio.Game_abcdefgh12345!Fallback'
    })
  })

  it('is empty when Windows lists no packages', async () => {
    expect(await scanXbox()).toEqual([])
  })
})

describe('ubisoft', () => {
  it('takes the title Windows lists, and skips folders that are gone', async () => {
    for (const name of ['folder-one', 'Folder Two']) await mkdir(join(root, name))
    addKeys(UBISOFT, {
      '101': { InstallDir: `${join(root, 'folder-one').replaceAll('\\', '/')}/`, Language: 'en-US' },
      '102': { InstallDir: join(root, 'Folder Two') },
      '103': { InstallDir: join(root, 'Deleted') }
    })
    addKeys(UNINSTALL, { 'Uplay Install 101': { DisplayName: 'Game One\u00ae', EstimatedSize: '0x2' } })
    expect(await scanUbisoft()).toEqual([
      {
        id: 'ubisoft:101', store: 'ubisoft', appId: '101', title: 'Game One', installed: true,
        installPath: join(root, 'folder-one'), sizeBytes: 2048, launchUri: 'uplay://launch/101/0'
      },
      expect.objectContaining({ id: 'ubisoft:102', title: 'Folder Two' })
    ])
  })
})

it('leaves Ubisoft copies bought on Steam and Epic to those stores', async () => {
  await mkdir(join(root, 'steamapps', 'common', 'Siege'), { recursive: true })
  await put('Epic/Siege/.egstore/x')
  addKeys(UBISOFT, {
    '635': { InstallDir: `${join(root, 'steamapps', 'common', 'Siege').replaceAll('\\', '/')}/` },
    '636': { InstallDir: join(root, 'Epic', 'Siege') }
  })
  expect(await scanUbisoft()).toEqual([])
})

it('neither freezes nor waits long for folders on a PC that is switched off', async () => {
  askedDead.mockClear()
  const Folder = join(root, 'Local')
  await mkdir(Folder)
  const uninstaller = '"C:\\ProgramData\\Battle.net\\Agent\\Blizzard Uninstaller.exe" --uid='
  addKeys(UNINSTALL, {
    'Battle.net': { InstallLocation: `${DEAD}\\Battle.net` },
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Program ${i}`, { InstallLocation: `${DEAD}\\${i}` }])),
    wow: { InstallLocation: `${DEAD}\\WoW`, UninstallString: `${uninstaller}wow` },
    s2: { InstallLocation: Folder, UninstallString: `${uninstaller}s2` }
  })
  addKeys(UBISOFT, { '1': { InstallDir: `${DEAD}\\U` }, '2': { InstallDir: Folder } })
  addKeys('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', {
    '1': { gameID: '1', gameName: 'Away', path: DEAD }, // The share itself has no slash at the end.
    '2': { gameID: '2', gameName: 'Here', path: Folder }
  })
  const item = (AppName: string, InstallLocation: string): Promise<string> =>
    put(`ProgramData/Epic/EpicGamesLauncher/Data/Manifests/${AppName}.item`, JSON.stringify({ AppName, InstallLocation }))
  await item('Away', `${DEAD}\\E`)
  await item('Here', Folder)

  const started = Date.now()
  const lists = await Promise.all([scanBattlenet(), scanUbisoft(), scanGog(), scanEpicClient(), scanEa()])
  expect(lists.map((l) => l.map((g) => g.id))).toEqual([['battlenet:s2'], ['ubisoft:2'], ['gog:2'], ['epic:Here'], []])
  expect(Date.now() - started).toBeLessThan(4_500)
  // Each unanswered question ties up one of the few threads that all file work shares.
  expect(askedDead.mock.calls.length).toBeLessThanOrEqual(1)
}, 15_000)

describe('epic client', () => {
  it('lists games but not add-ons, other software, leftovers or broken files', async () => {
    const InstallLocation = join(root, 'Game')
    await mkdir(InstallLocation)
    const item = (name: string, data: unknown): Promise<string> =>
      put(`ProgramData/Epic/EpicGamesLauncher/Data/Manifests/${name}.item`, JSON.stringify(data))
    const base = { InstallLocation, AppCategories: ['public', 'games', 'applications'], CatalogNamespace: 'ns', CatalogItemId: 'item' }
    await item('1', { ...base, AppName: 'One', DisplayName: 'Game One', MainGameAppName: 'One', InstallSize: 5 })
    await item('2', { ...base, AppName: 'Two', DisplayName: 'Game Two', bIsIncompleteInstall: true })
    await item('3', { ...base, AppName: 'Dlc', DisplayName: 'Add-on', MainGameAppName: 'One' })
    await item('4', { ...base, AppName: 'Engine', DisplayName: 'Engine', AppCategories: ['public', 'engines'] })
    await item('5', { ...base, AppName: 'Gone', DisplayName: 'Gone', InstallLocation: join(root, 'Deleted') })
    await item('6', null)
    await item('7', { DisplayName: 'Half written' })
    await put('ProgramData/Epic/EpicGamesLauncher/Data/Manifests/8.item', '{"AppName":')
    const games = await scanEpicClient()
    expect(games.map((g) => [g.id, g.installed])).toEqual([['epic:One', true], ['epic:Two', false]])
    expect(games[0]!.launchUri).toBe(
      'com.epicgames.launcher://apps/ns%3Aitem%3AOne?action=launch&silent=true'
    )
  })
})

it('reads attributes that hold a closing bracket, and ignores longer element names', () => {
  expect(xmlElements('<AList><A x="1>2" y=\'b\'/></AList><n:A>&#65;&lt;</n:A>', 'A')).toEqual([
    { attrs: { x: '1>2', y: 'b' }, inner: '' },
    { attrs: {}, inner: 'A<' }
  ])
})
