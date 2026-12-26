import { readdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { ScanCandidate } from '../shared/types'

const SKIP = /^(unins\d+|uninst.*|vc_?redist.*|dxsetup.*|dxwebsetup|dotnet.*|UnityCrashHandler\d*|CrashReportClient|CrashHandler.*|CrashSender.*|ue\d*prereq.*|setup|install.*|7za?|createdump|notification_helper|updater)$/i
const ENGINE_DIRS = /^(bin|engine|_commonredist|commonredist|redist|__installer|directx|support|mono|dotnet)$/i

export async function scanFolder(root: string): Promise<ScanCandidate[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const dirs = entries.filter((e) => e.isDirectory())

  // Root has no subdirectories: treat it as a single game folder.
  if (!dirs.length) {
    const result = await scanGameFolder(root, basename(root))
    return result ? [result] : []
  }

  // Root itself has executables: it is one game, not a parent of several.
  const rootExes = await shallowExes(root)
  if (rootExes.length) {
    const result = buildCandidate(rootExes, root, basename(root))
    if (result) return [result]
  }

  // Each subdirectory may be a game.
  const candidates: ScanCandidate[] = []
  for (const dir of dirs) {
    const folder = join(root, dir.name)
    const result = await scanGameFolder(folder, dir.name)
    if (result) candidates.push(result)
  }
  return candidates
}

async function scanGameFolder(folder: string, name: string): Promise<ScanCandidate | null> {
  return buildCandidate(await findExes(folder, 3), folder, name)
}

function buildCandidate(exes: string[], folder: string, name: string): ScanCandidate | null {
  const ranked = rankExes(exes, name)
  const main = ranked[0]
  if (!main) return null
  return { title: cleanTitle(name), exe: main, folder, otherExes: ranked.slice(1) }
}

async function shallowExes(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isFile() && extname(e.name).toLowerCase() === '.exe' && !SKIP.test(basename(e.name, '.exe')))
    .map((e) => join(folder, e.name))
}

async function findExes(folder: string, depth: number): Promise<string[]> {
  if (depth <= 0) return []
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const exes: string[] = []
  for (const entry of entries) {
    const path = join(folder, entry.name)
    if (entry.isFile() && extname(entry.name).toLowerCase() === '.exe') {
      if (!SKIP.test(basename(entry.name, '.exe'))) exes.push(path)
    } else if (entry.isDirectory() && !ENGINE_DIRS.test(entry.name)) {
      exes.push(...await findExes(path, depth - 1))
    }
  }
  return exes
}

/** Puts the exe most likely to be the game first. */
function rankExes(exes: string[], folderName: string): string[] {
  const folder = folderName.toLowerCase().replace(/[._-]/g, ' ')
  return [...exes].sort((a, b) => {
    const aName = basename(a, '.exe').toLowerCase()
    const bName = basename(b, '.exe').toLowerCase()
    // Name matching the folder wins.
    const aMatch = aName === folder || folder.includes(aName) ? 1 : 0
    const bMatch = bName === folder || folder.includes(bName) ? 1 : 0
    if (aMatch !== bMatch) return bMatch - aMatch
    // Shallower path wins.
    return a.split(/[\\/]/).length - b.split(/[\\/]/).length
  })
}

function cleanTitle(name: string): string {
  return name.replace(/[._-]/g, ' ').replace(/\s+/g, ' ').trim()
}
