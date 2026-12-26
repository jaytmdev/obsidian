import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ScannedGame } from '../../shared/types'
import { run, startDetached } from '../exec'
import { systemTool } from '../windows'
import { cleanDir, cleanTitle, exists, uninstallEntries } from './local'
import { child, readFields, string } from './protobuf'

/** Battle.net's install name for each game, and the code its app starts it by. */
const LAUNCH_CODES: Record<string, string> = {
  wow: 'WoW', diablo3: 'D3', s2: 'S2', s1: 'S1', hs_beta: 'WTCG', heroes: 'Hero', prometheus: 'Pro',
  viper: 'VIPR', odin: 'ODIN', w3: 'W3', lazarus: 'LAZR', zeus: 'ZEUS', wlby: 'WLBY', osi: 'OSI',
  rtro: 'RTRO', fore: 'FORE', anbs: 'ANBS', auks: 'AUKS', fenris: 'Fen', w1r: 'W1R', w2r: 'W2R',
  aris: 'ARIS', scorpio: 'SCOR', arkansas: 'ARK', libra: 'LBRA', pinta: 'PNTA', aqua: 'AQUA'
}
/** Those codes, and the install name of the game each one starts. */
export const BNET_CODES = new Map(Object.entries(LAUNCH_CODES).map(([uid, code]) => [code, uid]))
/** Battle.net's own parts, listed beside the games. */
const NOT_GAMES = /^(agent|bna|battle\.net|bts|catalogs)/i
/** Some install names end in a language, such as s2_enus. */
const LOCALE = /_(enus|engb|eses|esmx|dede|frfr|itit|plpl|ptbr|ptpt|ruru|kokr|zhcn|zhtw|jajp|thth|trtr)$/i
/** Battle.net runs several copies of itself once its window is up. */
const READY_PROCESSES = 4

export interface BnetInstall {
  uid: string
  code: string
  path: string
  installed: boolean
}

export async function scanBattlenet(): Promise<ScannedGame[]> {
  const entries = await uninstallEntries()
  const programFiles = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const clientDir = entries.find((e) => e.key.toLowerCase() === 'battle.net')?.dir
  let clientExe: string | undefined
  for (const dir of [clientDir, join(programFiles, 'Battle.net')]) {
    const exe = dir && join(dir, 'Battle.net.exe')
    if (!clientExe && exe && (await exists(exe))) clientExe = exe
  }

  const programData = process.env['ProgramData'] ?? 'C:\\ProgramData'
  const db = await readFile(join(programData, 'Battle.net', 'Agent', 'product.db')).catch(() => null)
  let installs: BnetInstall[] = []
  let unreadable = false
  try {
    if (db) installs = parseProductDb(db)
  } catch {
    unreadable = true
  }

  const listed = new Map<string, (typeof entries)[number]>()
  for (const e of entries) {
    const uid = /Battle\.net.*--uid=([\w.-]+)/i.exec(e.command)?.[1]
    if (uid) listed.set(uid.toLowerCase(), e)
  }
  const games = new Map<string, ScannedGame>()
  const add = async (uid: string, code: string, path: string | undefined, installed: boolean): Promise<void> => {
    const key = uid.toLowerCase()
    if (!path || NOT_GAMES.test(uid) || games.has(key) || !(await exists(path))) return
    const entry = listed.get(key)
    games.set(key, {
      id: `battlenet:${key}`,
      store: 'battlenet',
      appId: key,
      aliases: LOCALE.test(key) ? [key.replace(LOCALE, '')] : undefined,
      title: cleanTitle(entry?.title ?? '') || basename(path),
      installed,
      installPath: path,
      sizeBytes: entry?.sizeBytes,
      ...(clientExe
        ? { exe: clientExe, baseArgs: launchArgs(uid, code, path) }
        : { launchUri: 'battlenet://' })
    })
  }
  for (const i of installs) await add(i.uid, i.code, i.path, i.installed)
  for (const [uid, e] of listed) await add(uid, uid.replace(LOCALE, ''), e.dir, true)
  if (unreadable && games.size === 0) {
    throw new Error("Obsidian couldn't read Battle.net's list of games. Open Battle.net once, then refresh.")
  }
  return [...games.values()]
}

/** Known games start straight away. For others Battle.net opens on the game, ready to play. */
function launchArgs(uid: string, code: string, path: string): string {
  const launch = LAUNCH_CODES[uid.toLowerCase().replace(LOCALE, '')]
  return launch ? `"--exec=launch ${launch}"` : `--game=${code} "--gamepath=${path}" --productcode=${code}`
}

/**
 * Battle.net ignores a request to start a game until its window has loaded, so open it first
 * and wait. Returns at once when it is already open.
 */
export async function openBattlenet(clientExe: string, timeoutMs = 60_000, pollMs = 1_000): Promise<void> {
  const ready = async (): Promise<boolean> => {
    const { stdout } = await run(systemTool('tasklist.exe'), ['/fi', 'IMAGENAME eq Battle.net.exe', '/fo', 'csv', '/nh'])
    return (stdout.match(/^"Battle\.net\.exe"/gim)?.length ?? 0) >= READY_PROCESSES
  }
  if (await ready()) return
  await startDetached(clientExe, [])
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    await wait(pollMs)
    if (!(await ready())) continue
    return wait(pollMs * 5) // The processes appear a little before it starts listening.
  }
  throw new Error('Battle.net took too long to open. Sign in to it, then start the game again.')
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** Reads the games out of Battle.net's product.db, which is a protobuf message. */
export function parseProductDb(buf: Buffer): BnetInstall[] {
  return readFields(buf)
    .filter((f) => f.number === 1 && f.bytes)
    .map(({ bytes }) => {
      const product = readFields(bytes!)
      const settings = child(product, 3)
      const state = child(child(product, 4), 1)
      return {
        uid: string(product, 1),
        code: string(product, 2),
        path: cleanDir(string(settings, 1)) ?? '',
        // Left out when false, so a missing value is a download that hasn't finished.
        installed: state.some((f) => f.number === 1 && f.value === 1)
      }
    })
    .filter((i) => /^[\w.-]+$/.test(i.uid) && /^[\w.-]+$/.test(i.code) && i.path)
}
