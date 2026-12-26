/** Rules about launch options that the page and the main process share. No Node here. */
import type { Game } from './types'

type Startable = Pick<Game, 'store' | 'helper' | 'launchUri' | 'exe'>

/**
 * Which options can reach a game. When Obsidian starts the program or its store tool, both can. When
 * Steam or another store's app starts it, that app decides the environment and rights.
 */
export function optionSupport(game: Startable): { env: boolean; runAsAdmin: boolean } {
  // The exe of a Steam or Battle.net game is the store's own app.
  const viaStore = game.store === 'steam' || game.store === 'battlenet' || !!game.launchUri
  const direct = !!game.helper || (!viaStore && !!game.exe)
  return { env: direct, runAsAdmin: direct }
}

/** Only these tools can sync saves. Other stores' own apps do it themselves. */
export const canSyncSaves = (game: Pick<Game, 'helper'>): boolean =>
  game.helper === 'legendary' || game.helper === 'gogdl'

/** Obsidian points the store tools at its own sign-ins with these. */
const RESERVED = /^(LEGENDARY|GOGDL|NILE)_CONFIG_PATH$/i

/** Reads one KEY=VALUE per line, skipping blanks and # comments. Throws an error naming a bad line. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const seen = new Set<string>()
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const fail = (why: string): never => {
      throw new Error(`Environment variables, line ${i + 1} ("${line.slice(0, 60)}"): ${why}`)
    }
    const at = line.indexOf('=')
    if (at < 0) return fail('write it as NAME=value.')
    const key = line.slice(0, at).trim()
    const value = line.slice(at + 1).trim()
    if (!/^[A-Za-z_][\w.()-]*$/.test(key)) {
      return fail('a name can only have letters, digits and _ . - ( ), and must start with a letter or _.')
    }
    if (value.includes('\0')) return fail("the value has a character Windows doesn't allow.")
    if (RESERVED.test(key)) return fail(`Obsidian needs ${key} for itself. Remove this line.`)
    // Windows ignores case in names.
    if (seen.has(key.toUpperCase())) return fail(`${key} is already set on an earlier line.`)
    seen.add(key.toUpperCase())
    out[key] = value
  })
  return out
}
