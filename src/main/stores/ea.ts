/** Games installed by the EA app, or by Origin before it. */
import { readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { ScannedGame } from '../../shared/types'
import { regQuery } from '../exec'
import { parseRegQuery } from '../parse'
import {
  answers, cleanDir, cleanTitle, exists, isOtherStores, readText, uninstallEntries, xmlElements
} from './local'

const GAME_KEYS = [
  'HKLM\\SOFTWARE\\WOW6432Node\\EA Games',
  'HKLM\\SOFTWARE\\EA Games',
  'HKLM\\SOFTWARE\\WOW6432Node\\Electronic Arts',
  'HKLM\\SOFTWARE\\Electronic Arts'
]

/**
 * The EA app encrypts its own list, so games are found by the installerdata.xml that EA's
 * installer leaves in every game folder.
 */
export async function scanEa(): Promise<ScannedGame[]> {
  const [entries, keys, defaults] = await Promise.all([
    uninstallEntries(),
    Promise.all(GAME_KEYS.map((key) => regQuery(key))),
    defaultFolders()
  ])
  const dirs = new Map<string, { dir: string; title?: string; sizeBytes?: number }>()
  const add = (dir: string | undefined, title?: string, sizeBytes?: number): void => {
    if (!dir) return
    const known = dirs.get(dir.toLowerCase())
    dirs.set(dir.toLowerCase(), {
      dir,
      title: known?.title ?? title,
      sizeBytes: known?.sizeBytes ?? sizeBytes
    })
  }
  for (const e of entries) add(e.dir, e.title, e.sizeBytes)
  for (const v of keys.flatMap((text) => Object.values(parseRegQuery(text)))) {
    add(cleanDir(v['install dir']), v['displayname'])
  }
  for (const dir of defaults) add(dir)

  const games = new Map<string, ScannedGame>()
  for (const { dir, title, sizeBytes } of dirs.values()) {
    // The list holds every program on this PC, and any of them may be on a network.
    if (!(await answers(dir)) || (await isOtherStores(dir))) continue
    const xml = await readText(join(dir, '__Installer', 'installerdata.xml')).catch(() => null)
    const data = xml && parseInstallerData(xml)
    if (!data) continue
    const appId = data.ids[0]!
    if (games.has(appId)) continue
    const exe = await firstThere(
      data.programs.map((program) => resolve(dir, program)).filter((path) => isInside(dir, path))
    )
    games.set(appId, {
      id: `ea:${appId}`,
      store: 'ea',
      appId,
      aliases: data.ids.length > 1 ? data.ids.slice(1) : undefined,
      title: cleanTitle(data.title ?? title ?? basename(dir)),
      installed: true,
      installPath: dir,
      sizeBytes,
      // EA games open the EA app themselves when they need it, as their desktop shortcuts rely on.
      exe,
      launchUri: exe
        ? undefined
        : `origin2://game/launch?offerIds=${data.ids.map(encodeURIComponent).join(',')}`
    })
  }
  return [...games.values()]
}

async function firstThere(paths: string[]): Promise<string | undefined> {
  for (const path of paths) if (await exists(path)) return path
  return undefined
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '' && !isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..'
}

async function defaultFolders(): Promise<string[]> {
  const roots = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']].filter(
    (r): r is string => !!r
  )
  const parents = roots.flatMap((root) => [join(root, 'EA Games'), join(root, 'Origin Games')])
  const lists = await Promise.all(
    parents.map(async (parent) => (await readdir(parent).catch(() => [])).map((name) => join(parent, name)))
  )
  return lists.flat()
}

/** Reads the parts of installerdata.xml Obsidian needs. Null when it doesn't describe a game. */
export function parseInstallerData(xml: string): { ids: string[]; title?: string; programs: string[] } | null {
  const ids = xmlElements(xmlElements(xml, 'contentIDs')[0]?.inner ?? '', 'contentID')
    .map((e) => e.inner)
    .filter((id) => /^[\w.:-]+$/.test(id))
  if (ids.length === 0) return null

  // Older files put the title under <localeInfo>, newer ones under <gameTitles>.
  const english = (e: { attrs: Record<string, string> }): boolean => e.attrs['locale'] === 'en_US'
  const titles = xmlElements(xml, 'gameTitle')
  const locales = xmlElements(xml, 'localeInfo')
  const title =
    (titles.find(english) ?? titles[0])?.inner ??
    xmlElements((locales.find(english) ?? locales[0])?.inner ?? '', 'title')[0]?.inner

  const programs = xmlElements(xml, 'launcher')
    .filter((l) => xmlElements(l.inner, 'trial')[0]?.inner !== '1')
    .sort((a, b) => is64Bit(b.inner) - is64Bit(a.inner))
    .map((l) => xmlElements(l.inner, 'filePath')[0]?.inner)
    // "[HKEY_LOCAL_MACHINE\...\Install Dir]Game.exe", where the bracket means the game's folder.
    .map((path) => path?.replace(/^\[[^\]]*\]/, '').replace(/^[\\/]+/, ''))
    .filter((path): path is string => !!path && /\.exe$/i.test(path))
  return { ids, title: title || undefined, programs }
}

const is64Bit = (launcher: string): number =>
  xmlElements(launcher, 'requires64BitOS')[0]?.inner === '1' ? 1 : 0
