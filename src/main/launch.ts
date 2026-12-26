import { shell } from 'electron'
import { join } from 'node:path'
import { optionSupport, parseEnv } from '../shared/launch-support'
import { STORE_NAMES, type Game } from '../shared/types'
import { startElevated, startToolElevated } from './elevate'
import { startDetached, startTool, ToolError } from './exec'
import { splitArgs } from './parse'
import { openBattlenet } from './stores/battlenet'
import { gogLaunchTarget } from './stores/gog'
import type { Helpers } from './stores/helpers'

export async function launchGame(game: Game, helpers: Helpers): Promise<void> {
  const env = checkLaunch(game)
  const extra = splitArgs(game.args)

  if (game.helper === 'gogdl') {
    const { exe, args, cwd } = await gogLaunchTarget(game.installPath!, game.appId)
    return startProgram(game, exe, [...args, ...extra], env, cwd)
  }
  if (game.helper) {
    const tool = await helpers.locate(game.helper)
    if (!tool) throw new Error(`Obsidian can't find ${game.helper}.exe. Set it up on the Accounts page.`)
    const all = { ...env, ...helpers.env(game.helper) } as Record<string, string>
    // After "--" the tool passes everything on, even what looks like one of its own switches.
    const forGame = extra.length ? ['--', ...extra] : []
    const start = (...own: string[]): Promise<void> =>
      (game.options.runAsAdmin ? startToolElevated : startTool)(
        tool,
        ['launch', game.appId, ...own, ...forGame],
        game.helper === 'legendary' ? { env: all, watchMs: EPIC_WATCH_MS } : { env: all }
      )
    return start().catch((err: unknown) => {
      if (game.helper === 'legendary' && err instanceof ToolError && cutOff(err.said)) return start('--offline')
      throw err
    })
  }
  if (game.store === 'steam') {
    if (!game.exe) throw new Error("Obsidian can't find Steam. Install it, then refresh.")
    return startDetached(game.exe, ['-applaunch', game.appId, ...extra]).catch(missing("Steam's program", game.exe))
  }
  if (game.launchUri) return openLaunchUri(game, game.launchUri)
  if (game.store === 'battlenet') await openBattlenet(game.exe!)
  return startProgram(game, game.exe!, [...splitArgs(game.baseArgs ?? ''), ...extra], env)
}

/** legendary exits once the game has started, and may first wait 10 seconds for each server that is down. */
const EPIC_WATCH_MS = 60_000

/**
 * Whether legendary stopped because it couldn't reach Epic. Its other network warnings don't count,
 * as it carries on after those and may have stopped for something else, such as an old version.
 */
export function cutOff(said: string): boolean {
  return said.split(/\r?\n/).some(
    (line) =>
      /HTTP request for login failed|^requests\.exceptions\.\w+:/.test(line) &&
      /(Connection|SSL|Proxy)Error|Timeout|\b5\d\d Server Error/.test(line)
  )
}

/** Everything that can be checked before anything runs. Returns the game's extra environment. */
export function checkLaunch(game: Game): Record<string, string> {
  if (!game.installed) throw new Error(`${game.title} isn't installed.`)
  if (!game.helper && game.store !== 'steam') {
    if (!game.launchUri && !game.exe) throw new Error(`Obsidian doesn't know how to start ${game.title}.`)
    if (game.launchUri && !isStoreApp(game.launchUri) && !isStoreUri(game.launchUri)) {
      throw new Error(`Obsidian doesn't trust the address it was given to start ${game.title}. Start it from its store's app.`)
    }
  }
  const env = parseEnv(game.options.env ?? '')
  const can = optionSupport(game)
  const refused = [
    ...(Object.keys(env).length && !can.env ? ['set environment variables'] : []),
    ...(game.options.runAsAdmin && !can.runAsAdmin ? ['run it as administrator'] : [])
  ]
  if (refused.length) {
    const by = game.store === 'manual' ? 'Another app' : STORE_NAMES[game.store]
    throw new Error(`${by} starts ${game.title} itself, so Obsidian can't ${refused.join(' or ')}. Clear that in the game's options.`)
  }
  return env
}

async function startProgram(
  game: Game,
  exe: string,
  args: string[],
  env: Record<string, string>,
  cwd?: string
): Promise<void> {
  if (game.options.runAsAdmin) return startElevated(exe, args, { cwd, env })
  try {
    await startDetached(exe, args, { cwd, env })
  } catch (err) {
    // The program itself asks for administrator rights, so let Windows ask the user.
    if ((err as NodeJS.ErrnoException).code === 'EACCES') return startElevated(exe, args, { cwd, env })
    missing("The game's program", exe)(err)
  }
}

const missing = (what: string, file: string) => (err: unknown): never => {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${what} is missing: ${file}`)
  throw new Error(`Windows couldn't run ${file} (${(err as Error).message}).`)
}

/** Xbox and Microsoft Store apps start by package family name and app id. */
const isStoreApp = (uri: string): boolean =>
  /^shell:AppsFolder\\[a-z0-9][a-z0-9.-]{1,60}_[a-z0-9]{13}![a-z0-9._-]{1,64}$/i.test(uri)

const STORE_SCHEMES = new Set([
  'steam', 'com.epicgames.launcher', 'uplay', 'origin', 'origin2', 'link2ea', 'battlenet',
  'goggalaxy', 'amazon-games', 'xbox', 'msxbox', 'msgamelaunch', 'ms-windows-store'
])

/** Store records come from files and the registry, so only let them open the stores' own apps. */
export function isStoreUri(uri: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase()
  if (!scheme || uri.length > 2_000 || !/^[!#-;=?-_a-z~]+$/.test(uri)) return false
  return STORE_SCHEMES.has(scheme) || /^ms-xbl-[a-z0-9]+$/.test(scheme)
}

async function openLaunchUri(game: Game, uri: string): Promise<void> {
  if (isStoreApp(uri)) {
    return startDetached(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'explorer.exe'), [uri])
  }
  await openStoreUri(game, uri)
}

/** Windows' own error here is only a number. */
async function openStoreUri(game: Game, uri: string): Promise<void> {
  try {
    await shell.openExternal(uri)
  } catch {
    throw new Error(`Windows couldn't open ${STORE_NAMES[game.store]}. Check that its app is installed.`)
  }
}

export function storePage(game: Game): string | null {
  const title = encodeURIComponent(game.title)
  switch (game.store) {
    case 'steam': return `https://store.steampowered.com/app/${encodeURIComponent(game.appId)}`
    case 'epic': return `https://store.epicgames.com/browse?q=${title}`
    case 'gog': return `https://www.gog.com/games?query=${title}`
    case 'ubisoft': return `https://store.ubisoft.com/search?q=${title}`
    case 'xbox': return `https://www.xbox.com/search?q=${title}`
    // Neither has a search address that works without signing in.
    case 'ea': return 'https://www.ea.com/games/library'
    case 'battlenet': return 'https://shop.battle.net/'
    default: return null
  }
}

/** Removal for games Obsidian doesn't manage: open the place that does. */
export function uninstallUri(game: Game): string {
  switch (game.store) {
    case 'steam': return `steam://uninstall/${encodeURIComponent(game.appId)}`
    case 'epic': return 'com.epicgames.launcher://library'
    case 'ubisoft': return `uplay://uninstall/${encodeURIComponent(game.appId)}`
    case 'xbox': return `ms-windows-store://pdp/?PFN=${encodeURIComponent(game.appId)}`
    // These all list their games with Windows, which hands removal back to them.
    case 'ea':
    case 'battlenet':
    default: return 'ms-settings:appsfeatures'
  }
}

/** The address that asks a store's app to install a game, if there is one Obsidian trusts. */
export function installUri(game: Game): string | null {
  return game.installUri && isStoreUri(game.installUri) ? game.installUri : null
}
