/** Every game on the Ubisoft account, from the list Ubisoft Connect keeps on this PC. */
import { load } from 'js-yaml'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ScannedGame } from '../../shared/types'
import { regQuery } from '../exec'
import { parseRegQuery } from '../parse'
import { cleanDir, cleanTitle } from './local'
import { readFields, string } from './protobuf'

const LIST = join('cache', 'configuration', 'configurations')
const ART = 'https://ubistatic3-a.akamaihd.net/orbit/uplay_launcher_3_0/assets/'

export async function scanUbisoftOwned(): Promise<ScannedGame[]> {
  const list = await findList()
  if (!list) return [] // Ubisoft Connect isn't here, or was never signed in to.
  try {
    return parseUbisoftList(list)
  } catch {
    throw new Error("Obsidian couldn't read Ubisoft Connect's list of games. Open Ubisoft Connect once, then refresh.")
  }
}

async function findList(): Promise<Buffer | null> {
  const local = process.env['LOCALAPPDATA']
  const newer = local && (await readFile(join(local, 'Ubisoft Game Launcher', LIST)).catch(() => null))
  if (newer) return newer
  // Older versions keep it beside the program.
  const keys = parseRegQuery(await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher'))
  const dir = Object.values(keys).map((v) => cleanDir(v['installdir'])).find(Boolean)
  return dir ? readFile(join(dir, LIST)).catch(() => null) : null
}

type Yaml = Record<string, unknown>
const object = (value: unknown): Yaml =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Yaml) : {}

/** The list is protobuf: per product an id, an install id and a page of YAML describing it. */
export function parseUbisoftList(buf: Buffer): ScannedGame[] {
  const products = readFields(buf).filter((f) => f.number === 1 && f.bytes).flatMap(({ bytes }) => {
    const fields = readFields(bytes!)
    const number = (n: number): number => fields.find((f) => f.number === n)?.value ?? 0
    const page = describe(string(fields, 3))
    return page ? [{ id: number(1), installId: number(2), ...page }] : []
  })
  // An add-on can come before the game it belongs to, so gather them all first.
  const addons = new Set(products.flatMap(({ root }) =>
    Array.isArray(root['addons']) ? root['addons'].map((a) => Number(object(a)['id'])) : []))

  return products.flatMap(({ id, installId, root, text }): ScannedGame[] => {
    // Copies bought on Steam or Epic are listed as well, but belong to those stores.
    if (!id || addons.has(id) || root['is_ulc'] || root['third_party_platform'] || !root['start_game']) return []
    const title = cleanTitle(text('name') ?? '')
    if (!title) return []
    const art = (key: string): string | undefined => {
      const file = text(key)
      return file && /^[\w.-]+$/.test(file) ? ART + file : undefined
    }
    return [{
      id: `ubisoft:${id}`,
      store: 'ubisoft',
      appId: String(id),
      aliases: installId && installId !== id ? [String(installId)] : undefined,
      title,
      installed: false,
      installUri: `uplay://install/${id}`,
      cover: art('thumb_image'),
      hero: art('background_image')
    }]
  })
}

/** One product's page. A few are empty or not quite YAML, and those aren't games. */
function describe(yaml: string): { root: Yaml; text: (key: string) => string | undefined } | null {
  if (!yaml.trim()) return null
  let page: Yaml
  try {
    page = object(load(yaml, { json: true })) // "json" lets a key appear twice.
  } catch {
    return null
  }
  const root = object(page['root'])
  const words = object(object(page['localizations'])['default'])
  // Many values are only a key, such as "l1", for the text in the localizations.
  const text = (key: string): string | undefined => {
    const value = root[key]
    if (typeof value !== 'string' || !value) return undefined
    const word = Object.hasOwn(words, value) ? words[value] : value
    return typeof word === 'string' ? word : undefined
  }
  return { root, text }
}
