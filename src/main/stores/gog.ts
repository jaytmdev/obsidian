/**
 * GOG accounts. gogdl handles sign-in and downloads; the owned-games list, artwork and
 * update checks come from GOG's own web services. gogdl keeps no list of what it has
 * installed, so Obsidian records that itself in installed.json.
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, parse, resolve } from 'node:path'
import type { InstallOptions, InstallSize, ScannedGame, TaskKind } from '../../shared/types'
import { stepWorked, type SetupStep } from '../elevate'
import type { RunResult } from '../exec'
import { moveFolder } from '../move'
import { exists } from './local'
import { extractGogCode, finalError, lastErrorLine, lastJson, splitArgs } from '../parse'
import { GogSaves, isInside, windowsSaveFolders, type KeepSaves, type SaveFolders } from './gog-saves'
import {
  DEFAULT_LANGUAGE, installable, INTERPRETER, runtimeStep, sameLanguage, SCRIPT_NAME, scriptSteps, setupNeeds, topNames,
  unpackJson, type FileList, type GogManifest, type Runtime, type SetupChoices, type SetupNeeds
} from './gog-setup'

export const GOG_LOGIN_URL =
  'https://auth.gog.com/auth?' +
  new URLSearchParams({
    client_id: '46899977096215655', // Public, and the only one gogdl accepts a sign-in for.
    redirect_uri: 'https://embed.gog.com/on_login_success?origin=client',
    response_type: 'code',
    layout: 'galaxy'
  }).toString()

interface Token {
  access_token: string
  user_id: string
}

interface CachedGame {
  id: string
  title: string
  /** False for DLC, soundtracks and other things that can't be played by themselves. */
  playable: boolean
  developer?: string
  description?: string
  cover?: string
  hero?: string
  logo?: string
  /** Missing in lists saved before Obsidian kept genres, which are then fetched again. */
  genres?: string[]
  releasedAt?: number
}

interface InstalledGame {
  title: string
  path: string
  sizeBytes: number
  buildId: string
  latestBuildId?: string
  versionName?: string
  setup?: { steps: string[]; pending: boolean }
  /** Installed DLC, by id. */
  dlcs?: string[]
  /** A GOG language code. Missing for games installed before there was a choice, which are in English. */
  language?: string
  /** Taken over at a build GOG no longer lists, so files must be compared, not assumed. */
  unchecked?: boolean
  /**
   * What the game puts at the top of its folder. Only kept for a game that was taken over, as its
   * folder may hold other things too.
   */
  files?: string[]
}

interface Build {
  build_id: string
  /** Older games have this as well, and it is the one gogdl reports. */
  legacy_build_id?: number
  branch: string | null
  link: string
}

/** The file GOG puts in a game's folder, one for the game and one for each DLC. */
interface InfoFile {
  gameId?: string
  rootGameId?: string
  buildId?: string
  languages?: string[]
  /** Identifies the game to GOG's cloud. */
  clientId?: string
  playTasks?: PlayTask[]
}

/** Keyed by language, with '*' for files every language shares. */
type Sizes = Record<string, { download_size?: number; disk_size?: number }>

/** DLC sizes are extra to what the interface expects, so it can add them up. */
export interface GogInstallSize extends InstallSize {
  dlcs?: { id: string; title: string; downloadBytes?: number; diskBytes?: number }[]
}

interface GameInfo {
  folder_name: string
  buildId: string
  versionName?: string
  size?: Sizes
  languages?: string[]
  /** DLC the account owns. */
  dlcs?: { id: string; title: string; size?: Sizes }[]
}

interface PlayTask {
  isPrimary?: boolean
  type?: string
  path?: string
  arguments?: string
  workingDir?: string
}

export interface GogDeps {
  dir: string
  exec(args: string[], timeoutMs?: number): Promise<RunResult>
  fetch: typeof fetch
  /** Runs installers as administrator. Paths are relative to the first argument. */
  runSteps(base: string, steps: SetupStep[]): Promise<number[]>
  /** Where Windows keeps documents and app data. Only tests set this. */
  saveFolders?(): Promise<SaveFolders>
}

export class Gog {
  /** What an install in progress will become once it finishes. */
  private pending = new Map<string, InstalledGame>()

  private readonly saves: GogSaves

  constructor(private readonly deps: GogDeps) {
    this.saves = new GogSaves({
      dir: deps.dir,
      exec: (args, timeoutMs) => deps.exec([...this.authArgs(), ...args], timeoutMs),
      fetch: deps.fetch
    })
  }

  private file(name: string): string {
    return join(this.deps.dir, name)
  }

  private async read<T>(name: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(this.file(name), 'utf8')) as T
    } catch {
      return null
    }
  }

  private async write(name: string, value: unknown): Promise<void> {
    const tmp = this.file(`${name}.tmp`)
    await writeFile(tmp, JSON.stringify(value, null, 2))
    await rename(tmp, this.file(name))
  }

  private installed(): Promise<Record<string, InstalledGame>> {
    return this.read<Record<string, InstalledGame>>('installed.json').then((v) => v ?? {})
  }

  private authArgs(): string[] {
    return ['--auth-config-path', this.file('auth.json')]
  }

  async account(): Promise<string | null> {
    const tokens = await this.read<Record<string, unknown>>('auth.json')
    if (!tokens || !Object.keys(tokens).length) return null
    return (await this.read<{ username?: string }>('user.json'))?.username ?? 'Signed in'
  }

  async login(input: string): Promise<void> {
    const code = extractGogCode(input)
    if (!code) throw new Error('That address has no sign-in code. Copy the whole address after signing in.')
    const token = parseToken(await this.deps.exec([...this.authArgs(), 'auth', '--code', code]))
    if (!token) throw new Error('GOG did not accept that code. Codes expire quickly, so try a new one.')
    // The name is only for show, so failing to get it doesn't undo the sign-in.
    const user = await this.getJson<{ username?: string }>(`https://users.gog.com/users/${token.user_id}`, token).catch(
      () => null
    )
    await this.write('user.json', { username: user?.username })
  }

  /** Forgets the account. Installed games stay listed and playable. */
  async logout(): Promise<void> {
    await Promise.all(['auth.json', 'user.json', 'library.json'].map((f) => rm(this.file(f), { force: true })))
  }

  /** gogdl renews an expired token by itself and prints the current one. */
  private async token(): Promise<Token> {
    const token = parseToken(await this.deps.exec([...this.authArgs(), 'auth']))
    if (!token) throw new Error('Your GOG sign-in has expired. Sign out and in again on the Accounts page.')
    return token
  }

  /** The sign-in, for what Obsidian asks GOG beside the library, such as achievements. */
  async access(): Promise<{ token: string; userId: string }> {
    const { access_token: token, user_id: userId } = await this.token()
    return { token, userId: String(userId) }
  }

  private async getJson<T>(url: string, token?: Token, headers: Record<string, string> = {}): Promise<T> {
    const response = await this.deps.fetch(url, {
      headers: { ...headers, ...(token && { Authorization: `Bearer ${token.access_token}` }) },
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) throw new Error(`GOG answered with error ${response.status}.`)
    return (await response.json()) as T
  }

  async sync(): Promise<void> {
    const token = await this.token()
    const owned = new Map<string, string | undefined>()
    let page: string | undefined
    do {
      const url = new URL(`https://galaxy-library.gog.com/users/${token.user_id}/releases`)
      if (page) url.searchParams.set('page_token', page)
      const body: {
        items: { platform_id: string; external_id: string; certificate?: string }[]
        next_page_token?: string
      } = await this.getJson(url.href, token)
      for (const item of body.items) {
        if (item.platform_id === 'gog') owned.set(item.external_id, item.certificate)
      }
      // A repeated page token would otherwise loop forever.
      page = body.next_page_token === page ? undefined : body.next_page_token
    } while (page)

    const known = new Map((await this.read<CachedGame[]>('library.json'))?.map((g) => [g.id, g]))
    const library = await mapLimit([...owned], 8, async ([id, certificate]) => {
      const cached = known.get(id)
      if (cached?.genres) return cached
      // One title failing to load is left out and tried again on the next refresh.
      return this.describe(id, token, certificate).catch(() => cached ?? null)
    })
    const found = library.filter((g): g is CachedGame => g !== null)
    if (owned.size && !found.length) throw new Error("GOG's game details could not be loaded.")
    await this.write('library.json', found)
    await this.checkUpdates()
  }

  private async describe(id: string, token: Token, certificate?: string): Promise<CachedGame> {
    type Localised = Record<string, string | undefined>
    type Image = { url_format?: string } | null
    const data = await this.getJson<{
      type: string
      title?: Localised
      summary?: Localised
      first_release_date?: string | null
      game?: {
        title?: Localised
        visible_in_library?: boolean
        developers?: { name: string }[]
        genres?: { name?: Localised }[]
        first_release_date?: string | null
        vertical_cover?: Image
        background?: Image
      }
    }>(
      `https://gamesdb.gog.com/platforms/gog/external_releases/${id}`,
      token,
      certificate ? { 'X-GOG-Library-Cert': certificate } : {}
    )
    const image = (value: Image | undefined): string | undefined => {
      const url = value?.url_format?.replace('{formatter}', '').replace('{ext}', 'jpg')
      return url?.startsWith('https://') ? url : undefined
    }
    return {
      id,
      title: data.title?.['*'] ?? data.game?.title?.['*'] ?? id,
      playable: data.type === 'game' && data.game?.visible_in_library !== false,
      developer: data.game?.developers?.map((d) => d.name).join(', ') || undefined,
      description: data.summary?.['*'] || undefined,
      cover: image(data.game?.vertical_cover),
      hero: image(data.game?.background),
      genres: (data.game?.genres ?? []).map((g) => g.name?.['*']).filter((g): g is string => !!g),
      releasedAt: Date.parse(data.first_release_date ?? data.game?.first_release_date ?? '') || undefined
    }
  }

  private async checkUpdates(): Promise<void> {
    const latest = await mapLimit(Object.keys(await this.installed()), 4, async (id) => {
      const builds = await this.builds(id).catch(() => [])
      return [id, builds.find((b) => b.branch === null)] as const
    })
    // Read again: an install may have finished while GOG was answering.
    const installed = await this.installed()
    for (const [id, build] of latest) {
      const game = installed[id]
      if (!build || !game) continue
      // It may have been recorded under the other of the build's two ids.
      if (findBuild([build], String(game.buildId))) game.buildId = build.build_id
      game.latestBuildId = build.build_id
    }
    await this.write('installed.json', installed)
  }

  private async builds(id: string): Promise<Build[]> {
    const url = `https://content-system.gog.com/products/${id}/os/windows/builds?generation=2`
    return (await this.getJson<{ items: Build[] }>(url)).items
  }

  async scan(): Promise<ScannedGame[]> {
    const library = (await this.read<CachedGame[]>('library.json')) ?? []
    const installed = await this.installed()
    const listed = new Set(library.map((g) => g.id))
    const entries: CachedGame[] = [
      ...library.filter((g) => g.playable || installed[g.id]),
      // Still installed, but signed out.
      ...Object.entries(installed)
        .filter(([id]) => !listed.has(id))
        .map(([id, g]) => ({ id, title: g.title, playable: true }))
    ]
    return Promise.all(entries.map(async (g): Promise<ScannedGame> => {
      const local = installed[g.id]
      // Not existsSync, which would freeze Obsidian while a switched-off network drive fails to answer.
      const present = local && (await exists(local.path)) ? local : undefined
      return {
        id: `gog:${g.id}`,
        store: 'gog',
        appId: g.id,
        title: g.title,
        installed: !!present,
        helper: 'gogdl',
        installPath: present?.path,
        sizeBytes: present?.sizeBytes,
        updateAvailable: !!present?.latestBuildId && present.latestBuildId !== present.buildId,
        unchecked: present?.unchecked,
        setupSteps: present?.setup?.steps,
        setupPending: present?.setup?.pending,
        developer: g.developer,
        description: g.description,
        cover: g.cover,
        hero: g.hero,
        genres: g.genres?.length ? g.genres : undefined,
        releasedAt: g.releasedAt
      }
    }))
  }

  /** Command line for a download job, after asking GOG where the game will go. */
  async jobArgs(id: string, title: string, kind: TaskKind, target?: string, options?: InstallOptions): Promise<string[]> {
    // Left by a job that was given up. This one's result must not be recorded as that one's.
    this.pending.delete(id)
    const local = (await this.installed())[id]
    const command = (name: string, path: string, { language, dlcs }: SetupChoices, extra: string[] = []): string[] => [
      ...this.authArgs(), name, id, '--platform', 'windows', '--support', join(this.deps.dir, 'support', id),
      '--lang', language ?? DEFAULT_LANGUAGE,
      ...(dlcs?.length ? ['--with-dlcs', '--dlcs', dlcs.join(',')] : ['--skip-dlcs']),
      '--path', path, ...extra
    ]
    // Installing a game that is already here means adding DLC to it.
    if (kind === 'install' && !(local && existsSync(local.path))) {
      if (!target) throw new Error('No folder was chosen.')
      const info = await this.info(id)
      const path = resolve(target, info.folder_name)
      // The name comes from the network, so make sure it stays inside the chosen folder.
      if (!isInside(path, target)) throw new Error('GOG sent an unusable folder name.')
      const choices = choose(info, options)
      // With files gone but an old manifest left, gogdl would think there is nothing to download.
      if (!existsSync(join(path, `goggame-${id}.info`))) await rm(this.file(join('heroic_gogdl', 'manifests', id)), { force: true })
      this.pending.set(id, { title, path, ...choices, ...versionOf(info, choices) })
      return command('download', target, choices)
    }
    if (!local) throw new Error(`${title} isn't installed by Obsidian.`)
    if (kind !== 'install' && kind !== 'repair' && kind !== 'update') throw new Error(`Obsidian can't ${kind} ${title}.`)
    const info = kind !== 'repair' || options ? await this.info(id) : undefined
    const choices = info ? choose(info, options, local) : local
    const changed = !sameChoices(choices, local)
    if (local.unchecked) {
      if (changed) throw new Error(`Check and repair ${title} first, then change its language or DLC.`)
      // Its saved manifest is the newest build, so comparing against that repairs and updates.
      const build = local.latestBuildId ?? local.buildId
      this.pending.set(id, { ...local, buildId: build, unchecked: undefined })
      return command('repair', local.path, local, ['--build', build])
    }
    // A repair only knows the files that are meant to be there already, so new ones need an update.
    if (info && (kind !== 'repair' || changed)) {
      this.pending.set(id, { ...local, ...choices, ...versionOf(info, choices) })
      return command('update', local.path, choices)
    }
    return command('repair', local.path, local, ['--build', local.buildId])
  }

  /** For the language and DLC an installed game has, or what a new install gets by default. */
  async installSize(id: string): Promise<GogInstallSize> {
    const info = await this.info(id)
    const local = (await this.installed())[id]
    const choices = local ?? choose(info)
    return {
      ...sizeOf(info, choices),
      languages: (info.languages?.length ?? 0) > 1 ? [...info.languages!].sort() : undefined,
      dlcs: info.dlcs?.length
        ? info.dlcs.map((d) => ({ id: d.id, title: d.title, ...sumSizes(d.size, choices.language) }))
        : undefined
    }
  }

  private async info(id: string): Promise<GameInfo> {
    const result = await this.deps.exec([...this.authArgs(), 'info', id, '--platform', 'windows'])
    const info = lastJson<GameInfo & { builds?: { items?: Build[] } }>(result.stdout)
    if (info?.folder_name && info.buildId) {
      // For older games this is a number, and not the id that GOG's list of builds goes by.
      const buildId = String(info.buildId)
      return { ...info, buildId: findBuild(info.builds?.items ?? [], buildId)?.build_id ?? buildId }
    }
    if (/doesn't support content system/i.test(result.stderr)) {
      throw new Error('GOG only offers this game as an offline installer. Download it from gog.com, then add it to Obsidian.')
    }
    throw new Error(lastErrorLine(result.stderr) ?? 'GOG has no Windows download for this game.')
  }

  /** Takes over a game that is already on this PC. Nothing in its folder is changed. */
  async importGame(id: string, title: string, folder: string): Promise<void> {
    const path = resolve(folder)
    const readInfo = (file: string): Promise<InfoFile | null> => readInfoFile(path, file)
    const info = await readInfo(`goggame-${id}.info`)
    if (!info) throw new Error(`${title} isn't in that folder. Choose the one that holds goggame-${id}.info.`)
    const others = (await readdir(path)).filter((f) => /^goggame-\d+\.info$/.test(f) && f !== `goggame-${id}.info`)
    const dlcs = (await Promise.all(others.map(readInfo)))
      .filter((i) => i?.rootGameId === id && i.gameId && i.gameId !== id)
      .map((i) => i!.gameId!)

    // Also refuses games GOG only offers as an installer, which can't be repaired or updated.
    const latest = await this.info(id)
    const language = installedLanguage(info.languages, latest.languages)
    const buildId = info.buildId ?? (await readInfo(`goggame-${id}.id`))?.buildId ?? ''
    const builds = await this.builds(id)
    const exact = findBuild(builds, buildId)
    const newest = findBuild(builds, latest.buildId)
    const build = exact ?? newest
    if (!build) throw new Error('GOG no longer lists a version of this game that Obsidian can compare it with.')
    await this.saveManifest(id, build.link, dlcs, language)
    const files = await this.topNames(id)

    const steps = await this.setupNames(id, { language, dlcs })
    const installed = await this.installed()
    installed[id] = {
      title,
      path,
      sizeBytes: sizeOf(latest, { language, dlcs }).diskBytes ?? 0,
      buildId: exact?.build_id ?? (buildId || 'unknown'),
      latestBuildId: newest?.build_id ?? latest.buildId,
      versionName: latest.versionName,
      dlcs: dlcs.length ? dlcs : undefined,
      language,
      unchecked: exact ? undefined : true,
      files,
      // Whatever installed it has already done this, but it stays available.
      setup: steps.length ? { steps, pending: false } : undefined
    }
    await this.write('installed.json', installed)
  }

  /** gogdl compares files against the manifest it saved when it installed them, so make one. */
  private async saveManifest(id: string, link: string, dlcs: string[], language: string): Promise<void> {
    if (!link.startsWith('https://')) throw new Error('GOG sent an unusable address.')
    const response = await this.deps.fetch(link, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`GOG answered with error ${response.status}.`)
    const manifest = unpackJson<Record<string, unknown>>(Buffer.from(await response.arrayBuffer()))
    await mkdir(this.file(join('heroic_gogdl', 'manifests')), { recursive: true })
    await this.write(join('heroic_gogdl', 'manifests', id), {
      ...manifest,
      HGLPlatform: 'windows',
      HGLInstallLanguage: language,
      HGLdlcs: dlcs.map((dlc) => ({ id: dlc }))
    })
  }

  /** Reads the lists of files that the game's saved manifest points to. */
  private async topNames(id: string): Promise<string[]> {
    const manifest = await this.read<GogManifest>(join('heroic_gogdl', 'manifests', id))
    return topNames(manifest ?? {}, id, async (url) => {
      const response = await this.deps.fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error(`GOG answered with error ${response.status}.`)
      return unpackJson<FileList>(Buffer.from(await response.arrayBuffer()))
    })
  }

  async jobFinished(id: string, kind: TaskKind, output = ''): Promise<void> {
    const problem = finalError(output)
    if (problem) throw new Error(problem)
    const entry = this.pending.get(id)
    if (!entry || !['install', 'update', 'repair'].includes(kind)) return
    if (!existsSync(join(entry.path, `goggame-${id}.info`))) {
      throw new Error(lastErrorLine(output) ?? 'The download stopped before the game was complete.')
    }
    // An update can bring new ones. Failing to learn them only means uninstalling leaves them.
    const added = entry.files ? await this.topNames(id).catch(() => []) : []
    const steps = await this.setupNames(id, entry)
    const installed = await this.installed()
    installed[id] = {
      ...entry,
      files: entry.files && [...new Set([...entry.files, ...added])],
      latestBuildId: entry.buildId,
      setup: steps.length ? { steps, pending: true } : undefined
    }
    await this.write('installed.json', installed)
    this.pending.delete(id)
  }

  private async needs(id: string, choices: SetupChoices): Promise<SetupNeeds | null> {
    const manifest = await this.read<GogManifest>(join('heroic_gogdl', 'manifests', id))
    return manifest && setupNeeds(manifest, id, choices)
  }

  /** GOG's list of shared runtimes: what each is called, and how to install it silently. */
  private async runtimes(): Promise<Runtime[]> {
    const get = async <T>(url: string): Promise<T> => {
      const response = await this.deps.fetch(url, { signal: AbortSignal.timeout(20_000) })
      if (!response.ok) throw new Error(`GOG answered with error ${response.status}.`)
      return unpackJson<T>(Buffer.from(await response.arrayBuffer()))
    }
    const repository = await get<{ repository_manifest: string }>(
      'https://content-system.gog.com/dependencies/repository?generation=2'
    )
    if (!repository.repository_manifest.startsWith('https://')) throw new Error('GOG sent an unusable address.')
    return (await get<{ depots: Runtime[] }>(repository.repository_manifest)).depots
  }

  private async setupNames(id: string, choices: SetupChoices): Promise<string[]> {
    const needs = await this.needs(id, choices)
    if (!needs) return []
    // Without GOG's list the ids still tell the user something, and setup asks for it again.
    const names = await this.runtimes().then(
      (all) => installable(needs.runtimes, all).map((r) => r.readableName),
      () => needs.runtimes
    )
    return needs.interpreter || needs.programs.length ? [...names, SCRIPT_NAME] : names
  }

  async setup(id: string): Promise<void> {
    const local = (await this.installed())[id]
    const needs = local && (await this.needs(id, local))
    if (!local || !needs) throw new Error("This game's setup details are missing. Try Check and repair files.")

    const done = new Set((await this.read<string[]>('runtimes.json')) ?? [])
    const runtimes = installable(
      needs.runtimes.filter((r) => !done.has(r)),
      await this.runtimes()
    )
    const jobs = [
      ...runtimes.map((r) => ({ name: r.readableName, runtime: r.dependencyId, step: runtimeStep(r) })),
      ...scriptSteps(needs, {
        id,
        installPath: local.path,
        supportPath: join(this.deps.dir, 'support', id),
        buildId: local.buildId,
        versionName: local.versionName,
        language: local.language
      }).map((step) => ({ name: SCRIPT_NAME, runtime: undefined, step }))
    ]
    await this.fetchRuntimes([...runtimes.map((r) => r.dependencyId), ...(needs.interpreter ? [INTERPRETER] : [])])
    for (const { name, step } of jobs) {
      const path = resolve(this.deps.dir, step.file)
      // These run as administrator, and the names come from the network.
      if (!isInside(path, this.deps.dir)) throw new Error('GOG sent an unusable setup file name.')
      if (!existsSync(path)) throw new Error(`The files for "${name}" are missing. Try Check and repair files.`)
    }

    const codes = jobs.length ? await this.deps.runSteps(this.deps.dir, jobs.map((j) => j.step)) : []
    const failed: string[] = []
    jobs.forEach(({ name, runtime }, i) => {
      const code = codes[i] ?? -1
      if (!stepWorked(code)) failed.push(`${name} (code ${code})`)
      else if (runtime) done.add(runtime)
    })
    // Keep what worked, so another try only repeats what didn't.
    await this.write('runtimes.json', [...done])
    if (failed.length) throw new Error(`These did not install: ${failed.join(', ')}.`)

    const installed = await this.installed()
    if (installed[id]?.setup) installed[id].setup.pending = false
    await this.write('installed.json', installed)
  }

  private async fetchRuntimes(ids: string[]): Promise<void> {
    if (!ids.length) return
    const result = await this.deps.exec(
      [...this.authArgs(), 'redist', '--ids', ids.join(','), '--path', join(this.deps.dir, 'redist')],
      60 * 60_000
    )
    if (result.code !== 0) throw new Error(lastErrorLine(result.stderr) ?? 'The runtimes could not be downloaded.')
  }

  async move(id: string, target: string, signal?: AbortSignal): Promise<void> {
    const local = (await this.installed())[id]
    if (!local) throw new Error("Obsidian didn't install this game, so it won't move it.")
    // GOG puts this file in every game folder. Without it, the folder may be something else now.
    if (!existsSync(join(local.path, `goggame-${id}.info`))) {
      throw new Error(`${local.path} doesn't look like this game any more, so it wasn't moved. Try Check and repair files.`)
    }
    const path = await moveFolder(local.path, target, async (to) => {
      const installed = await this.installed()
      const entry = installed[id]
      if (!entry) throw new Error('The game was removed from Obsidian during the move.')
      entry.path = to
      // The game's own setup tells Windows where the game is, so it has to run again.
      if (entry.setup?.steps.includes(SCRIPT_NAME)) entry.setup.pending = true
      await this.write('installed.json', installed)
    }, signal)
    await this.saves.moved(id, local.path, path)
  }

  /** Syncs cloud saves. `keep` picks a side when both have changed, which otherwise is an error. */
  async syncSaves(id: string, keep?: KeepSaves): Promise<void> {
    const local = (await this.installed())[id]
    if (!local || !existsSync(local.path)) throw new Error('Install this game with Obsidian before syncing its saves.')
    if (!(await this.account())) throw new Error('Sign in to GOG on the Accounts page to sync saves.')
    const manifest = await this.read<{ clientId?: string }>(join('heroic_gogdl', 'manifests', id))
    const clientId = manifest?.clientId ?? (await readInfoFile(local.path, `goggame-${id}.info`))?.clientId
    const folders = await (this.deps.saveFolders ?? windowsSaveFolders)()
    const locations = await this.saves.locate(clientId, folders, local.path)
    const { user_id: user } = await this.token()
    await this.saves.sync(id, user, locations, keep)
  }

  /** Deletes a game Obsidian installed, and nothing else. */
  async uninstall(id: string): Promise<void> {
    // Folders are deleted by this name.
    if (!/^\d+$/.test(id)) throw new Error("That isn't a GOG game.")
    const installed = await this.installed()
    const local = installed[id]
    if (!local) throw new Error("Obsidian didn't install this game, so it won't delete it.")
    if (existsSync(local.path)) {
      const safe = isAbsolute(local.path) && resolve(local.path) !== parse(local.path).root
      // GOG puts this file in every game folder. Without it, the folder may be something else now.
      if (!safe || !existsSync(join(local.path, `goggame-${id}.info`))) {
        throw new Error(`${local.path} doesn't look like this game any more. Delete it yourself if you're sure.`)
      }
      // Setup may have registered the game with Windows. Its own uninstaller undoes that.
      if (existsSync(join(local.path, 'unins000.exe'))) {
        const [code = -1] = await this.deps.runSteps(local.path, [
          { file: 'unins000.exe', args: `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /ProductId=${id} /galaxyclient /KEEPSAVES`, alone: true }
        ])
        if (!stepWorked(code)) throw new Error(`The game's uninstaller failed (code ${code}). Its files are still there.`)
      }
      if (local.files) await removeOwnFiles(local.path, [id, ...(local.dlcs ?? [])], local.files)
      else await rm(local.path, { recursive: true, force: true, maxRetries: 3 })
    }
    delete installed[id]
    await this.write('installed.json', installed)
    await this.saves.removed(id, local.path)
    await rm(join(this.deps.dir, 'support', id), { recursive: true, force: true })
    await rm(join(this.deps.dir, 'heroic_gogdl', 'manifests', id), { force: true })
  }
}

/** Deletes what belongs to a game, and the folder itself if nothing else is in it. */
async function removeOwnFiles(folder: string, ids: string[], files: string[]): Promise<void> {
  const present = await readdir(folder)
  const marks = present.filter((f) => ids.includes(/^goggame-(\d+)\./i.exec(f)?.[1] ?? ''))
  const own = new Set(files.map((f) => f.toLowerCase()))
  // The uninstaller, which has done its work by now, isn't in GOG's lists.
  const rest = present.filter((f) => !marks.includes(f) && (own.has(f.toLowerCase()) || /^unins000\./i.test(f)))
  // The files that identify the game go last, so an attempt that fails can be repeated.
  for (const name of [...rest, ...marks]) await rm(join(folder, name), { recursive: true, force: true, maxRetries: 3 })
  if (!(await readdir(folder)).length) await rmdir(folder)
}

/** Finds a build by either of its ids. */
function findBuild(builds: Build[], id: string): Build | undefined {
  return builds.find((b) => b.build_id === id) ?? builds.find((b) => String(b.legacy_build_id) === id)
}

async function readInfoFile(folder: string, file: string): Promise<InfoFile | null> {
  try {
    return JSON.parse((await readFile(join(folder, file), 'utf8')).replace(/^\uFEFF/, '')) as InfoFile
  } catch {
    return null
  }
}

/** Settles language and DLC: what was asked for, then what is installed, then English. */
function choose(info: GameInfo, options?: InstallOptions, local?: InstalledGame): { language: string; dlcs?: string[] } {
  const offered = info.languages ?? []
  const find = (wanted: string): string | undefined => offered.find((l) => sameLanguage(l, wanted))
  let language = local && (local.language ?? DEFAULT_LANGUAGE)
  if (options?.language) {
    language = find(options.language)
    if (!language) throw new Error('GOG no longer offers this game in that language. Choose another one.')
  }
  language ??= find(DEFAULT_LANGUAGE) ?? offered[0] ?? DEFAULT_LANGUAGE

  const wanted = options?.dlcs ?? []
  if (wanted.some((id) => !info.dlcs?.some((d) => d.id === id))) {
    throw new Error("Your GOG account doesn't own that DLC, or GOG has no Windows download for it.")
  }
  // Added to what is there. Leaving one out would make gogdl delete it.
  const dlcs = [...new Set([...(local?.dlcs ?? []), ...wanted])]
  return { language, dlcs: dlcs.length ? dlcs : undefined }
}

function sameChoices(a: SetupChoices, b: SetupChoices): boolean {
  return (
    (a.language ?? DEFAULT_LANGUAGE) === (b.language ?? DEFAULT_LANGUAGE) &&
    (a.dlcs ?? []).join() === (b.dlcs ?? []).join()
  )
}

/** Works out which of GOG's languages a copy already on this PC is in. */
function installedLanguage(found: string[] | undefined, offered: string[] | undefined): string {
  // Nothing to tell apart: the copy doesn't say, or every language shares the same files.
  if (!found?.length || !offered?.length) return DEFAULT_LANGUAGE
  const matches = offered.filter((l) => found.some((f) => sameLanguage(l, f)))
  const language = matches.find((l) => sameLanguage(l, DEFAULT_LANGUAGE)) ?? matches[0]
  if (!language) throw new Error(`GOG no longer offers this game in the language of this copy (${found.join(', ')}).`)
  return language
}

function versionOf(info: GameInfo, choices: SetupChoices): Pick<InstalledGame, 'sizeBytes' | 'buildId' | 'versionName'> {
  return { sizeBytes: sizeOf(info, choices).diskBytes ?? 0, buildId: info.buildId, versionName: info.versionName }
}

type Bytes = Pick<InstallSize, 'downloadBytes' | 'diskBytes'>

function sizeOf(info: GameInfo, { language, dlcs }: SetupChoices): Bytes {
  const parts = [info.size, ...(info.dlcs ?? []).filter((d) => dlcs?.includes(d.id)).map((d) => d.size)]
  const sizes = parts.map((p) => sumSizes(p, language))
  const total = (key: keyof Bytes): number | undefined => sizes.reduce((sum, s) => sum + (s[key] ?? 0), 0) || undefined
  return { downloadBytes: total('downloadBytes'), diskBytes: total('diskBytes') }
}

/** Shared files plus one language's own. */
function sumSizes(sizes: Sizes | undefined, language = DEFAULT_LANGUAGE): Bytes {
  const parts = Object.entries(sizes ?? {})
    .filter(([key]) => key === '*' || sameLanguage(key, language))
    .map(([, size]) => size)
  const total = (key: 'download_size' | 'disk_size'): number | undefined =>
    parts.reduce((sum, p) => sum + (p[key] ?? 0), 0) || undefined
  return { downloadBytes: total('download_size'), diskBytes: total('disk_size') }
}

/** Reads GOG's own launch file to find the program that starts the game. */
export async function gogLaunchTarget(
  installPath: string,
  id: string
): Promise<{ exe: string; args: string[]; cwd: string }> {
  let tasks: PlayTask[]
  try {
    const text = await readFile(join(installPath, `goggame-${id}.info`), 'utf8')
    tasks = (JSON.parse(text.replace(/^\uFEFF/, '')) as InfoFile).playTasks ?? []
  } catch {
    throw new Error("This game's launch file is missing. Try Check and repair files.")
  }
  const files = tasks.filter((t) => t.path && t.type !== 'URLTask')
  const task = files.find((t) => t.isPrimary) ?? files[0]
  if (!task?.path) throw new Error("GOG doesn't list a program that starts this game.")
  const exe = resolve(installPath, task.path)
  const cwd = resolve(installPath, task.workingDir ?? '')
  if (!isInside(exe, installPath)) throw new Error('The launch file points outside the game folder.')
  return { exe, args: splitArgs(task.arguments ?? ''), cwd: existsSync(cwd) ? cwd : installPath }
}

/** Null when GOG turned the sign-in down. Throws when gogdl never got an answer. */
function parseToken({ code, stdout, stderr }: RunResult): Token | null {
  const token = lastJson<Partial<Token>>(stdout)
  if (token?.access_token && token.user_id) return token as Token
  // Its answer is the same in both cases, and only what it logs tells them apart.
  if (code !== 0 || /Failed to (refresh credentials|reach GOG)/i.test(stderr)) {
    throw new Error("Obsidian couldn't reach GOG. Check your connection and try again.")
  }
  return null
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}
