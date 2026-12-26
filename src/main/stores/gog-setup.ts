/** Works out what a GOG game needs after its files are in place. Nothing here runs anything. */
import { join } from 'node:path'
import { gunzipSync, inflateSync } from 'node:zlib'
import type { SetupStep } from '../elevate'

/** The parts of the manifest gogdl saves that matter for setup. */
export interface GogManifest {
  version?: number
  // Current format
  dependencies?: string[]
  scriptInterpreter?: boolean
  products?: { productId: string; temp_executable?: string }[]
  depots?: { manifest?: string }[]
  offlineDepot?: { manifest?: string }
  // Older format
  product?: {
    timestamp?: number
    depots?: { redist?: string; manifest?: string; gameIDs?: string[] }[]
    support_commands?: { gameID: string; executable: string; languages?: string[] }[]
  }
}

interface ListedFile {
  path?: string
  directory?: string
  support?: boolean
  flags?: string[]
}

/** One of the lists of files a manifest points to. The older format calls them files. */
export interface FileList {
  depot: { items?: ListedFile[]; files?: ListedFile[] }
}

/** One entry in GOG's list of shared runtimes. */
export interface Runtime {
  dependencyId: string
  readableName: string
  executable?: { path?: string; arguments?: string }
}

export interface SetupNeeds {
  /** Ids from the manifest. Some are bundled with the game and need no installer. */
  runtimes: string[]
  /** GOG's shared script runner does this game's setup. */
  interpreter: boolean
  /** The game, then each installed DLC. */
  products: string[]
  /** The game brings its own setup programs. Paths are inside its support folder. */
  programs: { productId: string; path: string }[]
}

export const INTERPRETER = 'ISI'
export const SCRIPT_NAME = "The game's own setup"

export interface SetupChoices {
  language?: string
  /** Installed DLC. Setup for any other product in the manifest is skipped. */
  dlcs?: string[]
}

export function setupNeeds(manifest: GogManifest, id: string, { language, dlcs = [] }: SetupChoices = {}): SetupNeeds {
  const old = manifest.version === 1
  const listed = old
    ? (manifest.product?.depots ?? []).map((d) => d.redist).filter((r): r is string => !!r)
    : (manifest.dependencies ?? [])
  const interpreter = !old && manifest.scriptInterpreter === true
  const products = [id, ...dlcs]
  const spoken = (languages: string[] | undefined): boolean =>
    !languages?.length || languages.some((l) => /^neutral$/i.test(l) || sameLanguage(l, language ?? DEFAULT_LANGUAGE))
  const programs = old
    ? (manifest.product?.support_commands ?? [])
        .filter((c) => c.executable && spoken(c.languages) && products.includes(String(c.gameID)))
        .map((c) => ({ productId: String(c.gameID), path: join(String(c.gameID), c.executable) }))
    : interpreter
      ? []
      : (manifest.products ?? [])
          .filter((p) => products.includes(p.productId) && p.temp_executable)
          .map((p) => ({ productId: p.productId, path: join(p.productId, p.temp_executable!) }))
  return { runtimes: [...new Set(listed)].filter((r) => r !== INTERPRETER), interpreter, products, programs }
}

export const DEFAULT_LANGUAGE = 'en-US'

/** Languages GOG lists apart from their parent language. */
const VARIANTS: [string, RegExp][] = [
  ['en-gb', /^(en-gb|british english)$/],
  ['es-mx', /^(es-mx|latin american spanish)$/],
  ['pt-br', /^(pt-br|br|portuguese \(brazilian\))$/],
  ['zh-hans', /^(zh-hans|zh-cn|zh|cn|chinese \(simplified\))$/],
  ['zh-hant', /^(zh-hant|zh-tw|chinese \(traditional\))$/]
]
/** Country codes that older games use in place of a language code. */
const OLD_CODES: Record<string, string> = { cz: 'cs', jp: 'ja', gk: 'el', sb: 'sr', no: 'nb', bl: 'bg' }

const englishNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })

/** The language in English, without its region, as GOG's setup programs expect it. */
function languageName(code: string): string | undefined {
  const base = code.toLowerCase().replace('_', '-').split('-')[0]!
  const known = OLD_CODES[base] ?? base
  if (known === 'nb') return 'Norwegian'
  return /^[a-z]{2,3}$/.test(known) ? englishNames.of(known) : undefined
}

/** GOG names a language in several ways: de-DE, de or German. */
export function sameLanguage(a: string, b: string): boolean {
  const plain = (value: string): string => {
    const text = value.trim().toLowerCase().replace('_', '-')
    const variant = VARIANTS.find(([, pattern]) => pattern.test(text))
    if (variant) return variant[0]
    return /^[a-z]{2,3}(-[a-z0-9]+)?$/.test(text) ? (languageName(text)?.toLowerCase() ?? text) : text
  }
  return plain(a) === plain(b)
}

/** Runtimes with an installer of their own. The rest, such as DOSBox, sit in the game's folder. */
export function installable(ids: string[], repository: Runtime[]): Runtime[] {
  return ids
    .map((id) => repository.find((r) => r.dependencyId === id))
    .filter((r): r is Runtime => !!r?.executable?.path?.startsWith('__redist/'))
}

export function runtimeStep(runtime: Runtime): SetupStep {
  return { file: join('redist', runtime.executable!.path!), args: runtime.executable!.arguments ?? '' }
}

export interface ScriptContext {
  id: string
  installPath: string
  supportPath: string
  buildId: string
  versionName?: string
  language?: string
}

export function scriptSteps(needs: SetupNeeds, game: ScriptContext): SetupStep[] {
  const code = /^[\w-]+$/.exec(game.language ?? '')?.[0] ?? DEFAULT_LANGUAGE
  const language = languageName(code) ?? 'English'
  const args = (productId: string, extra: string[] = []): string =>
    [
      '/VERYSILENT',
      `/DIR=${quote(game.installPath)}`,
      `/Language=${language}`,
      `/LANG=${language}`,
      `/lang-code=${code}`,
      `/ProductId=${quote(productId)}`,
      '/galaxyclient',
      `/buildId=${quote(game.buildId)}`,
      `/versionName=${quote(game.versionName ?? '')}`,
      ...extra,
      '/nodesktopshortcut'
    ].join(' ')
  if (needs.interpreter) {
    return needs.products.map((product) => ({
      file: join('redist', '__redist', 'ISI', 'scriptinterpreter.exe'),
      args: args(product, [`/supportDir=${quote(game.supportPath)}`])
    }))
  }
  return needs.programs.map((p) => ({ file: join('support', game.id, p.path), args: args(p.productId) }))
}

/** A quoted value can't hold a quote, and a trailing backslash would escape the closing one. */
function quote(value: string): string {
  return `"${value.replaceAll('"', '').replace(/\\+$/, '')}"`
}

/** Everything a game puts at the top of its folder, by the lists of files its manifest points to. */
export async function topNames(
  manifest: GogManifest,
  id: string,
  getList: (url: string) => Promise<FileList>
): Promise<string[]> {
  const cdn = 'https://gog-cdn-fastly.gog.com/content-system'
  const { product, depots = [], offlineDepot } = manifest
  const urls =
    manifest.version === 1
      ? (product?.depots ?? [])
          .filter((d) => d.manifest)
          .map((d) => `${cdn}/v1/manifests/${d.gameIDs?.[0] ?? id}/windows/${product!.timestamp}/${d.manifest}`)
      : [...depots, offlineDepot]
          .flatMap((d) => d?.manifest ?? [])
          .map((hash) => `${cdn}/v2/meta/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`)
  const names = new Set<string>()
  for (const { depot } of await Promise.all(urls.map(getList))) {
    for (const file of depot.items ?? depot.files ?? []) {
      if (file.support || file.flags?.includes('support')) continue // Kept in Obsidian's own folder.
      const name = (file.path ?? file.directory ?? '').split(/[\\/]/).find(Boolean)
      // Uninstalling deletes these, and they come from the network.
      if (name && !/^[. ]+$|:/.test(name)) names.add(name)
    }
  }
  return [...names]
}

/** GOG serves these files as plain, gzip or zlib JSON. */
export function unpackJson<T>(data: Buffer): T {
  const plain = data[0] === 0x1f ? gunzipSync(data) : data[0] === 0x78 ? inflateSync(data) : data
  return JSON.parse(plain.toString('utf8')) as T
}
