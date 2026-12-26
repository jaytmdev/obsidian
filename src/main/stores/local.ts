/** Stores whose installed games can be read straight from this PC, with no account. */
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, parse } from 'node:path'
import type { ScannedGame } from '../../shared/types'
import { regQuery } from '../exec'
import { parseRegQuery } from '../parse'

/** What an installer told Windows about itself. */
export interface UninstallEntry {
  /** The last part of the registry key. */
  key: string
  title?: string
  dir?: string
  command: string
  sizeBytes?: number
}

export async function uninstallEntries(): Promise<UninstallEntry[]> {
  const roots = ['HKLM\\SOFTWARE\\WOW6432Node', 'HKLM\\SOFTWARE', 'HKCU\\SOFTWARE']
  const lists = await Promise.all(
    roots.map((root) => regQuery(`${root}\\Microsoft\\Windows\\CurrentVersion\\Uninstall`))
  )
  return lists.flatMap((list) =>
    Object.entries(parseRegQuery(list)).map(([key, v]) => ({
      key: key.split('\\').at(-1)!,
      title: v['displayname'] || undefined,
      dir: cleanDir(v['installlocation']),
      command: v['uninstallstring'] ?? '',
      sizeBytes: Number(v['estimatedsize'] ?? 0) * 1024 || undefined
    }))
  )
}

/** Stores write folders with either slash, stray quotes and a trailing slash. */
export function cleanDir(path: string | undefined): string | undefined {
  const dir = path?.trim().replaceAll('"', '').replaceAll('/', '\\').replace(/\\+$/, '')
  return dir && isAbsolute(dir) ? dir : undefined
}

/** Enough for a server that is on. A drive letter may be a hard disk that has to spin up first. */
const ANSWER_MS = { network: 3_000, drive: 10_000 }
const asking = new Map<string, Promise<boolean>>()

/**
 * Whether a folder's drive or network share answers in reasonable time. Windows can take 20 s to
 * give up on a PC that is switched off, tying up one of the few threads all file work shares, so
 * each place is asked once, and nothing else is asked of it until it has replied.
 */
export function answers(path: string): Promise<boolean> {
  const { root } = parse(path)
  const key = root.toLowerCase().replaceAll('/', '\\').replace(/\\+$/, '') // However it was written.
  const pending = asking.get(key)
  if (pending) return pending
  const answer = new Promise<boolean>((done) => {
    const limit = /^[\\/]{2}/.test(root) ? ANSWER_MS.network : ANSWER_MS.drive
    const timer = setTimeout(() => done(false), limit)
    const settle = (ok: boolean): void => {
      clearTimeout(timer)
      asking.delete(key)
      done(ok)
    }
    stat(root).then(
      () => settle(true),
      // Being refused is an answer too: a folder further down may still be open to us.
      (err: NodeJS.ErrnoException) => settle(err.code === 'EPERM' || err.code === 'EACCES')
    )
  })
  asking.set(key, answer)
  return answer
}

/** Like existsSync, but a folder on a PC that is switched off can't freeze Obsidian. */
export async function exists(path: string): Promise<boolean> {
  return (await answers(path)) && access(path).then(() => true, () => false)
}

/** Steam and Epic copies of a publisher's games leave the same traces, but belong to those stores. */
export async function isOtherStores(dir: string): Promise<boolean> {
  return /\\steamapps\\common\\/i.test(dir) || exists(join(dir, '.egstore'))
}

export const cleanTitle = (title: string): string =>
  title.replace(/[\u2122\u00ae\u00a9]/g, '').replace(/\s+/g, ' ').trim()

/** Reads a small text file in whichever encoding its first bytes announce. */
export async function readText(file: string): Promise<string> {
  const buf = await readFile(file)
  return new TextDecoder(buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(buf)
}

/** Not by a pattern, which takes ever longer on a file full of comments that never end. */
function withoutComments(xml: string): string {
  let text = ''
  for (let at = 0; ; ) {
    const start = xml.indexOf('<!--', at)
    const end = start < 0 ? -1 : xml.indexOf('-->', start + 4)
    if (end < 0) return text + xml.slice(at)
    text += xml.slice(at, start)
    at = end + 3
  }
}

/** Every element with this name, as its attributes and inner text. Enough for store manifests. */
export function xmlElements(xml: string, name: string): { attrs: Record<string, string>; inner: string }[] {
  const element = new RegExp(
    `<(?:\\w+:)?${name}(\\s(?:"[^"]*"|'[^']*'|[^'">])*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}\\s*>)`,
    'g'
  )
  return [...withoutComments(xml).matchAll(element)].map((m) => ({
    attrs: Object.fromEntries(
      [...(m[1] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [
        a[1]!,
        xmlDecode(a[2] ?? a[3] ?? '')
      ])
    ),
    inner: xmlDecode((m[2] ?? '').trim())
  }))
}

const XML_NAMES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function xmlDecode(value: string): string {
  // Markup is left alone, so an element's children can still be read from its inner text.
  if (value.includes('<')) return value
  return value.replace(
    /&(?:#x([0-9a-f]{1,4})|#(\d{1,4})|(\w+));/gi,
    (all, hex?: string, dec?: string, name?: string) =>
      name ? (XML_NAMES[name] ?? all) : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))
  )
}

interface EpicManifest {
  AppName?: string
  DisplayName?: string
  InstallLocation?: string
  InstallSize?: number
  CatalogNamespace?: string
  CatalogItemId?: string
  MainGameAppName?: string
  AppCategories?: string[]
  bIsIncompleteInstall?: boolean
}

/** Games installed by the official Epic client. */
export async function scanEpicClient(): Promise<ScannedGame[]> {
  const root = process.env['ProgramData'] ?? 'C:\\ProgramData'
  const dir = join(root, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')
  const files = await readdir(dir).catch(() => [])
  const games: ScannedGame[] = []
  for (const file of files.filter((f) => f.endsWith('.item'))) {
    let m: EpicManifest | null
    try {
      m = JSON.parse(await readFile(join(dir, file), 'utf8')) as EpicManifest | null
    } catch {
      continue // Epic rewrites these files while installing.
    }
    if (!m?.AppName || !m.InstallLocation) continue
    const isAddon = m.MainGameAppName && m.MainGameAppName !== m.AppName
    if (isAddon || (m.AppCategories && !m.AppCategories.includes('games'))) continue
    if (!(await exists(m.InstallLocation))) continue // Removed without telling the Epic app.
    const target = [m.CatalogNamespace, m.CatalogItemId, m.AppName].filter(Boolean).join(':')
    games.push({
      id: `epic:${m.AppName}`,
      store: 'epic',
      appId: m.AppName,
      title: m.DisplayName || basename(m.InstallLocation),
      installed: !m.bIsIncompleteInstall,
      installPath: m.InstallLocation,
      sizeBytes: m.InstallSize,
      launchUri: `com.epicgames.launcher://apps/${encodeURIComponent(target)}?action=launch&silent=true`
    })
  }
  return games
}

export async function scanGog(): Promise<ScannedGame[]> {
  const keys = parseRegQuery(await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games'))
  const games: ScannedGame[] = []
  for (const v of Object.values(keys)) {
    const appId = v['gameid']
    if (!appId || !v['gamename'] || v['dependson']) continue // dependsOn marks DLC
    if (!v['path'] || !(await exists(v['path']))) continue // Left behind by a game that is gone.
    games.push({
      id: `gog:${appId}`,
      store: 'gog',
      appId,
      title: v['gamename'],
      installed: true,
      installPath: v['path'],
      exe: v['exe'],
      baseArgs: v['launchparam']
    })
  }
  return games
}

export async function scanUbisoft(): Promise<ScannedGame[]> {
  const keys = parseRegQuery(
    await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs')
  )
  if (Object.keys(keys).length === 0) return []
  // Those keys have no title, but Windows' own list of programs does.
  const listed = new Map((await uninstallEntries()).map((e) => [e.key.toLowerCase(), e]))
  const games: ScannedGame[] = []
  for (const [key, v] of Object.entries(keys)) {
    const appId = key.split('\\').at(-1)!
    const dir = cleanDir(v['installdir'])
    if (!/^\d+$/.test(appId) || !dir || !(await exists(dir)) || (await isOtherStores(dir))) continue
    const entry = listed.get(`uplay install ${appId}`)
    games.push({
      id: `ubisoft:${appId}`,
      store: 'ubisoft',
      appId,
      title: cleanTitle(entry?.title ?? '') || basename(dir), // The folder is named after the game.
      installed: true,
      installPath: dir,
      sizeBytes: entry?.sizeBytes,
      launchUri: `uplay://launch/${appId}/0`
    })
  }
  return games
}
