/**
 * Epic, GOG and Amazon accounts, through the open-source command-line tools legendary,
 * gogdl and nile. GOG needs more than its tool offers, so most of it is in gog.ts.
 * Obsidian keeps each tool's config in its own data folder, so it never touches another
 * launcher's sign-in.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  HelperId, HelperStatus, InstallOptions, InstallSize, ScannedGame, StoreId, TaskKind
} from '../../shared/types'
import { runSteps } from '../elevate'
import { regQuery, run, type RunResult } from '../exec'
import { moveFolder } from '../move'
import {
  extractAmazonCode, extractEpicCode, finalError, lastErrorLine, lastJson, parseProgress, parseRegQuery
} from '../parse'
import type { Command, InProcessJob, JobControl } from '../tasks'
import { systemTool } from '../windows'
import { Gog, GOG_LOGIN_URL } from './gog'

export const HELPER_DOWNLOADS: Record<HelperId, string> = {
  legendary: 'https://github.com/legendary-gl/legendary/releases/latest',
  gogdl: 'https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/latest',
  nile: 'https://github.com/imLinguin/nile/releases/latest'
}

export const HELPER_STORE: Record<HelperId, StoreId> = { legendary: 'epic', gogdl: 'gog', nile: 'amazon' }

const CONFIG_ENV: Record<HelperId, string> = {
  legendary: 'LEGENDARY_CONFIG_PATH',
  gogdl: 'GOGDL_CONFIG_PATH',
  nile: 'NILE_CONFIG_PATH'
}

/** The id is the one Epic gives its own launcher, which legendary signs in as. */
const EPIC_LOGIN_URL =
  'https://www.epicgames.com/id/login?redirectUrl=' +
  encodeURIComponent('https://www.epicgames.com/id/api/redirect?clientId=34a02cf8f4414e29b15921876da36f9a&responseType=code')

/** What each tool's program is called, under its plain name and as its makers release it. */
const TOOL_FILES: Record<HelperId, string[]> = {
  legendary: ['legendary.exe', 'legendary_windows_x64.exe', 'legendary_windows_arm64.exe'],
  gogdl: ['gogdl.exe', 'gogdl_windows_x86_64.exe', 'gogdl_windows_arm64.exe'],
  nile: ['nile.exe', 'nile_windows_x86_64.exe']
}

/** Amazon updates, each with the installed version it was found for. */
const NILE_UPDATES = 'obsidian-updates.json'

/** Amazon games with files that didn't download, which nile itself records as complete. */
const NILE_INCOMPLETE = 'obsidian-incomplete.json'

/** Copies of replaced saves to keep for each game. */
const KEPT_BACKUPS = 10

/** legendary changes its records for one command at a time. */
const EPIC_BUSY = "Saves can't be synced during an Epic download. Pause it, or sync again once it is done."

const HOUR = 3_600_000

interface NileInstalled {
  id: string
  path: string
  /** Missing for games that were imported. */
  size?: number
  version: string
}

interface EpicItem {
  app_name: string
  app_title?: string
  metadata?: {
    title?: string
    description?: string
    developer?: string
    /** Only DLC has this. */
    mainGameItem?: { releaseInfo?: { appId?: string }[] }
    dlcItemList?: { releaseInfo?: { appId?: string }[] }[]
    keyImages?: { type: string; url: string }[]
    categories?: { path: string }[]
    customAttributes?: Record<string, { value?: string } | undefined>
  }
}

interface EpicInstalled {
  version: string
  install_path: string
  install_size: number
  is_dlc?: boolean
  needs_verification?: boolean
}

/** What both sides had when saves were last synced. Times are in milliseconds. */
interface SyncRecord {
  local: number | null
  cloud: number | null
  /** The Epic account they were synced with. Missing in records made before Obsidian kept it. */
  account?: string
}

/** The folders Epic's save locations are written in terms of. */
export interface SaveFolders {
  profile: string
  documents: string
  savedGames: string
  localAppData: string
}

interface HelperDeps {
  /** Runs one command of a longer job, and stops it when the job is paused. */
  step(command: Command, job: JobControl): Promise<string>
  saveFolders(): Promise<SaveFolders>
}

interface NileLogin {
  url: string
  code_verifier: string
  serial: string
  client_id: string
}

export class Helpers {
  private nileLogin: NileLogin | null = null
  /** Settles when Obsidian has finished its last sync or move, so two never change Epic's records at once. */
  private epicBusy: Promise<unknown> = Promise.resolve()
  /** True during an Epic job, so that no sync takes legendary's lock between two of its steps. */
  private epicJobRunning = false
  readonly gog: Gog

  constructor(
    private readonly dataDir: string,
    private readonly customPath: (id: HelperId) => string | undefined,
    private readonly runTool: typeof run = run,
    private readonly deps: HelperDeps = { step: runStep, saveFolders: windowsSaveFolders }
  ) {
    this.gog = new Gog({
      dir: this.configDir('gogdl'),
      exec: (args, timeoutMs) => this.exec('gogdl', args, timeoutMs),
      fetch: (...args) => fetch(...args),
      runSteps
    })
  }

  configDir(id: HelperId): string {
    const dir = join(this.dataDir, id)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  /** Where the tool puts its files. nile adds a folder of its own to the path it is given. */
  private filesDir(id: HelperId): string {
    return id === 'nile' ? join(this.configDir(id), 'nile') : this.configDir(id)
  }

  env(id: HelperId): NodeJS.ProcessEnv {
    return { [CONFIG_ENV[id]]: this.configDir(id) }
  }

  async locate(id: HelperId): Promise<string | null> {
    const custom = this.customPath(id)
    if (custom && (await isFile(custom))) return custom
    const onPath = (process.env['PATH'] ?? '').split(';').map((dir) => dir.trim().replace(/^"|"$/g, ''))
    // One-click setup puts its copy in the first folder. A relative PATH entry could be anywhere.
    for (const dir of [join(this.dataDir, 'tools', id), ...onPath.filter((d) => isAbsolute(d))]) {
      for (const name of TOOL_FILES[id]) {
        const file = join(dir, name)
        if (await isFile(file)) return file
      }
    }
    return null
  }

  async status(id: HelperId): Promise<HelperStatus> {
    const path = await this.locate(id)
    if (id === 'gogdl') return { id, path, account: await this.gog.account() }
    const user = await this.readJson<Record<string, unknown>>(id, id === 'nile' ? 'current_user.json' : 'user.json')
    let account: string | null = null
    if (user && Object.keys(user).length) {
      const name = user[id === 'nile' ? 'name' : 'displayName']
      account = typeof name === 'string' && name ? name : 'Signed in'
    }
    return { id, path, account }
  }

  private async readJson<T>(id: HelperId, file: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(join(this.filesDir(id), file), 'utf8')) as T
    } catch {
      return null
    }
  }

  private async exec(id: HelperId, args: string[], timeoutMs = 120_000): Promise<RunResult> {
    const path = await this.locate(id)
    if (!path) throw new Error(`Obsidian can't find ${id}.exe. Set it up on the Accounts page.`)
    return this.runTool(path, args, { env: this.env(id), timeoutMs })
  }

  async beginLogin(id: HelperId): Promise<string> {
    if (id === 'legendary') return EPIC_LOGIN_URL
    if (id === 'gogdl') return GOG_LOGIN_URL
    const result = await this.exec('nile', ['auth', '--login', '--non-interactive'])
    try {
      this.nileLogin = JSON.parse(result.stdout) as NileLogin
    } catch {
      throw new Error(lastErrorLine(result.stderr) ?? 'nile did not return a sign-in page.')
    }
    return this.nileLogin.url
  }

  async finishLogin(id: HelperId, input: string): Promise<void> {
    if (id === 'gogdl') return this.gog.login(input)
    let result: RunResult
    if (id === 'legendary') {
      const code = extractEpicCode(input)
      if (!code) throw new Error("That doesn't look like an Epic code. Copy the authorizationCode value.")
      result = await this.exec(id, ['auth', '--code', code])
    } else {
      const login = this.nileLogin
      if (!login) throw new Error('Open the Amazon sign-in page first.')
      const code = extractAmazonCode(input)
      if (!code) throw new Error("That address has no sign-in code. Copy the whole address after signing in.")
      // nile only asks for what is new since this date, which may be another account's.
      await rm(join(this.filesDir(id), 'syncpoint.raw'), { force: true })
      result = await this.exec(id, [
        'register', '--code', code, '--code-verifier', login.code_verifier,
        '--serial', login.serial, '--client-id', login.client_id
      ])
    }
    if (!(await this.status(id)).account) {
      throw new Error(lastErrorLine(result.stderr) ?? 'Sign-in failed. Codes expire quickly, so try a new one.')
    }
    this.nileLogin = null
  }

  async logout(id: HelperId): Promise<void> {
    if (id === 'gogdl') return this.gog.logout()
    const result = await this.exec(id, ['auth', id === 'legendary' ? '--delete' : '--logout'])
    if (result.code !== 0) throw new Error(lastErrorLine(result.stderr) ?? 'Sign-out failed.')
    if (id === 'nile') await this.forgetAmazonUser()
    await this.forgetOwned(id)
  }

  /** Leaves only installed games in the tool's list, as it keeps the others after signing out. */
  private async forgetOwned(id: 'legendary' | 'nile'): Promise<void> {
    if (id === 'nile') {
      const library = await this.readJson<{ product: { id: string } }[]>('nile', 'library.json')
      const installed = (await this.amazonInstalled()).map((game) => game.id)
      if (library) await writeRecord(join(this.filesDir('nile'), 'library.json'), library.filter((g) => installed.includes(g.product.id)))
      return
    }
    const folder = join(this.filesDir('legendary'), 'metadata')
    const installed = await this.epicInstalled()
    for (const file of await readdir(folder).catch(() => [])) {
      if (file.endsWith('.json') && !installed[file.slice(0, -5)]) await rm(join(folder, file), { force: true })
    }
  }

  /** When Amazon has already ended the session, nile stays signed in without a word, so finish the job. */
  private async forgetAmazonUser(): Promise<void> {
    const user = await this.readJson<{ user_id?: string }>('nile', 'current_user.json')
    if (!user) return
    if (user.user_id) {
      // nile names the file with the account's tokens after its id.
      const tokens = `${createHash('md5').update(user.user_id).digest('hex')}.enc`
      await rm(join(this.filesDir('nile'), tokens), { force: true })
    }
    await rm(join(this.filesDir('nile'), 'current_user.json'), { force: true })
  }

  async syncLibrary(id: HelperId): Promise<void> {
    if (id === 'gogdl') return this.gog.sync()
    const args = id === 'legendary' ? ['list', '--third-party'] : ['library', 'sync']
    const result = await this.exec(id, args, 300_000)
    if (result.code !== 0) throw new Error(lastErrorLine(result.stderr) ?? 'Library sync failed.')
    if (id === 'nile') await this.checkAmazonUpdates()
  }

  /** nile's files don't say which games are out of date, so ask it and remember the answer. */
  private async checkAmazonUpdates(): Promise<Record<string, string>> {
    const installed = await this.amazonInstalled()
    if (!installed.length) return {}
    const result = await this.exec('nile', ['list-updates', '--json'])
    const ids = lastJson<string[]>(result.stdout)
    if (result.code !== 0 || !Array.isArray(ids)) {
      throw new Error(lastErrorLine(result.stderr) ?? 'The check for updates failed.')
    }
    const updates = Object.fromEntries(installed.filter((g) => ids.includes(g.id)).map((g) => [g.id, g.version]))
    await writeFile(join(this.filesDir('nile'), NILE_UPDATES), JSON.stringify(updates))
    return updates
  }

  scan(id: HelperId): Promise<ScannedGame[]> {
    if (id === 'gogdl') return this.gog.scan()
    return id === 'legendary' ? this.scanEpic() : this.scanAmazon()
  }

  /** Asks the store how big a game is, and which DLC there is still to install. */
  async installSize(game: ScannedGame): Promise<InstallSize> {
    if (!game.helper) throw new Error(`Obsidian can't install ${game.title}.`)
    if (game.helper === 'gogdl') return this.gog.installSize(game.appId)
    const epic = game.helper === 'legendary'
    const result = await this.exec(
      game.helper,
      epic ? ['info', game.appId, '--json'] : ['install', '--info', '--json', game.appId]
    )
    if (result.code !== 0) throw new Error(lastErrorLine(result.stderr) ?? 'The store did not answer.')
    interface Sizes {
      download_size?: number
      disk_size?: number
    }
    interface OwnedDlc {
      app_name?: string | null
      title?: string
      installable?: { appId?: string }[] | null
    }
    const answer = lastJson<Sizes & { manifest?: Sizes; game?: { owned_dlc?: OwnedDlc[] | null } }>(result.stdout)
    const sizes = epic ? answer?.manifest : answer
    const size: InstallSize = { downloadBytes: sizes?.download_size, diskBytes: sizes?.disk_size }
    if (!epic) return size

    const installed = await this.epicInstalled()
    const available = await this.epicVersions()
    // DLC without a download of its own comes with the game, so there is nothing to choose.
    const dlcs = (answer?.game?.owned_dlc ?? []).flatMap((dlc) => {
      const id = dlc.app_name ?? dlc.installable?.[0]?.appId
      return id && available.has(id) && !installed[id] ? [{ id, title: dlc.title || id }] : []
    })
    return dlcs.length ? { ...size, dlcs } : size
  }

  /** Works out how to do a queued job: a command to run, or work Obsidian does itself. */
  async prepareJob(
    scanned: ScannedGame, kind: TaskKind, target?: string, options?: InstallOptions
  ): Promise<Command | InProcessJob> {
    checkJob(scanned, kind, target, options)
    const game = forJob(scanned, kind)
    const helper = game.helper!
    if (helper === 'gogdl' && kind === 'sync' && (target === 'local' || target === 'cloud')) {
      return () => this.gog.syncSaves(game.appId, target) // The user chose which side to keep.
    }
    if (kind === 'sync') return () => this.syncSaves(game)
    if (helper === 'gogdl' && kind === 'move') return (job) => this.gog.move(game.appId, target!, job.signal)
    if (helper === 'gogdl' && kind === 'import') return () => this.gog.importGame(game.appId, game.title, target!)
    if (helper === 'gogdl' && kind === 'uninstall') return () => this.gog.uninstall(game.appId)
    if (helper === 'gogdl' && kind === 'setup') return () => this.gog.setup(game.appId)
    if (kind === 'move') return (job) => this.moveGame(game, target!, job.signal)
    const file = await this.locate(helper)
    if (!file) throw new Error(`Obsidian can't find ${helper}. Set it up on the Accounts page.`)
    const env = this.env(helper)
    if (helper === 'gogdl') {
      return { file, args: await this.gog.jobArgs(game.appId, game.title, kind, target, options), env }
    }
    // Run by Obsidian rather than the queue, which only sees the end of what a tool prints. Both tools
    // carry on after a failure, and can claim success long after mentioning it.
    const steps = helper === 'legendary' ? await this.epicSteps(game, kind, target, options) : null
    return async (job) => {
      const { signal } = job // Reading it is what makes the job pausable.
      const step = (args: string[]): Promise<string> => {
        signal.throwIfAborted()
        // Each download reports its own figures, so the last one's mustn't linger.
        job.progress({ percent: 0, downloadedMiB: undefined, totalMiB: undefined, speedMiB: undefined, eta: undefined })
        return this.deps.step({ file, args, env }, job)
      }
      if (steps) await this.runEpicJob(game, kind, steps, step)
      else await this.runAmazonJob(game, kind, step, target, options)
    }
  }

  private async runAmazonJob(
    game: ScannedGame, kind: TaskKind, step: Step, target?: string, options?: InstallOptions
  ): Promise<void> {
    const id = game.appId
    const installPath = async (): Promise<string | undefined> =>
      (await this.amazonInstalled()).find((g) => g.id === id)?.path
    // A failed job isn't followed by a scan, so what Obsidian last saw may be out of date.
    const argsFor = async (what: TaskKind): Promise<string[]> =>
      taskArgs({ ...game, installPath: (await installPath()) ?? game.installPath }, what, target, options)

    if (kind === 'import' || kind === 'uninstall') {
      await this.finishJob(game, kind, await step(await argsFor(kind)))
      if (kind === 'uninstall') await this.setIncomplete(id, false)
      return
    }
    // nile checks the old files but then records the new version's list of them. The update would
    // find nothing to download after that.
    if (kind === 'repair' && id in (await this.checkAmazonUpdates())) {
      throw new Error(`${game.title} has an update waiting. Update it first, then check its files.`)
    }

    // File times can trail the system clock. Compare files across steps instead of
    // comparing their timestamps with Date.now(). Reuse the result for a follow-up verify.
    let parts = await partFiles((await installPath()) ?? game.installPath)

    /** Returns whether every file arrived. nile says nothing when one doesn't. */
    const download = async (what: TaskKind): Promise<boolean> => {
      const output = await step(await argsFor(what))
      // After such an error nile goes on to say that the download is complete.
      const gaveUp = /^ERROR \[DOWNLOAD\]:\s*(.+)$/m.exec(output)?.[1]?.trim()
      if (gaveUp) throw new Error(explainNile(gaveUp, what))
      await this.finishJob(game, what, output)
      const before = parts
      parts = await partFiles((await installPath()) ?? game.installPath)
      if (/^Checksum error for /m.test(output)) return false
      for (const [path, file] of parts) {
        const old = before.get(path)
        if (!old || file.size !== old.size || file.modified > old.modified) return false
      }
      return true
    }

    if (kind !== 'repair' && !(await download(kind))) await this.setIncomplete(id, true)
    // nile takes a game it has recorded for complete, so only a check brings the rest.
    if (kind !== 'repair' && !(await this.incomplete()).includes(id)) return
    if (!(await download('repair'))) {
      await this.setIncomplete(id, true)
      throw new Error(`Some of ${game.title}'s files did not download properly. Check your connection, then try again.`)
    }
    await this.setIncomplete(id, false)
  }

  private async incomplete(): Promise<string[]> {
    return (await this.readJson<string[]>('nile', NILE_INCOMPLETE)) ?? []
  }

  private async setIncomplete(id: string, incomplete: boolean): Promise<void> {
    const ids = await this.incomplete()
    if (ids.includes(id) === incomplete) return
    const next = incomplete ? [...ids, id] : ids.filter((other) => other !== id)
    await writeRecord(join(this.filesDir('nile'), NILE_INCOMPLETE), next)
  }

  private async runEpicJob(game: ScannedGame, kind: TaskKind, steps: string[][], step: Step): Promise<void> {
    this.epicJobRunning = true // Keeps new syncs out while the one under way finishes.
    try {
      await this.epicBusy
      for (const args of steps) {
        const id = args[2]! // Always "-y <command> <id>".
        const folder = (await this.epicInstalled())[id]?.install_path
        // Left by a repair that was stopped. legendary would trust it instead of checking the files.
        await rm(join(this.filesDir('legendary'), 'tmp', `${id}.repair`), { force: true })
        const output = await step(args)
        await this.checkEpicStep(game, id, kind, output)
        if (kind === 'uninstall' && couldNotDelete(output) && folder && (await listNames(folder)).length) {
          throw new Error(
            `${game.title} was uninstalled, but some of its files could not be deleted. Delete this folder yourself: ${folder}`
          )
        }
      }
    } finally {
      this.epicJobRunning = false
    }
  }

  /** Looks through everything legendary said, as it records a game even when files are missing. */
  private async checkEpicStep(game: ScannedGame, id: string, kind: TaskKind, output: string): Promise<void> {
    // These end the job, but news of a legendary update can follow them.
    const stopped = /^\[cli\] CRITICAL: (.+)$/m.exec(output)?.[1]
    if (stopped) throw new Error(stopped.trim())
    const unwritten = /CRITICAL: Writing for .+ failed!/.test(output)
    const crashed =
      /Installation failed after /.test(output) ||
      (/Finished installation process/.test(output) && !/All done! Download manager quitting/.test(output))
    if (unwritten || crashed) {
      await this.markUnchecked(id) // Otherwise another try would find nothing to do.
      throw new Error(
        unwritten
          ? `Some of ${game.title}'s files could not be written. Close anything that may be using them, check that there is enough free space, then try again.`
          : `The download of ${game.title} stopped before it was complete. Try again.`
      )
    }
    await this.finishJob({ ...game, appId: id }, kind, output)
  }

  /** Has legendary check a game's files before it does anything else with it. */
  private async markUnchecked(id: string): Promise<void> {
    const installed = await this.epicInstalled()
    if (!installed[id]) return
    installed[id].needs_verification = true
    await writeRecord(join(this.filesDir('legendary'), 'installed.json'), installed)
  }

  /**
   * The commands for an Epic job: one for the game and one for each DLC. legendary can chain DLC
   * itself, but only all of it, and it forgets the DLC if it is paused after finishing the game.
   */
  private async epicSteps(
    game: ScannedGame, kind: TaskKind, target?: string, options?: InstallOptions
  ): Promise<string[][]> {
    const installed = await this.epicInstalled()
    const unchecked = (id: string): boolean => !!installed[id]?.needs_verification
    // A failed job isn't followed by a scan, so what Obsidian last saw may be out of date.
    const base = taskArgs({ ...game, unchecked: unchecked(game.appId) || game.unchecked }, kind, target, options)
    if (kind === 'install' && options?.dlcs?.length) {
      for (const id of options.dlcs) {
        if (!(await this.isDlcOf(id, game.appId))) {
          throw new Error(`Epic doesn't list that DLC for ${game.title}. Refresh your library and choose again.`)
        }
      }
      // What is recorded as installed was finished before a pause, or was there already.
      const dlcs = options.dlcs
        .filter((id) => !installed[id] || unchecked(id))
        .map((id) => ['-y', 'install', id, '--skip-dlcs', '--skip-sdl'])
      // With a target this began as a new install, so an unchecked game is one that didn't finish.
      return installed[game.appId] && !(target && unchecked(game.appId)) ? dlcs : [base, ...dlcs]
    }
    if (kind !== 'update' && kind !== 'repair') return [base]
    const steps = [base]
    for (const [id, entry] of Object.entries(installed)) {
      if (!entry.is_dlc || !(await this.isDlcOf(id, game.appId))) continue
      steps.push(taskArgs({ ...game, appId: id, unchecked: entry.needs_verification }, kind))
    }
    return steps
  }

  /** Checks that a job really did what it was asked, then records the result. */
  async finishJob(scanned: ScannedGame, kind: TaskKind, output: string, options?: InstallOptions): Promise<void> {
    const game = forJob(scanned, kind)
    if (game.helper === 'gogdl') return this.gog.jobFinished(game.appId, kind, output)
    if (!game.helper) return
    const epic = game.helper === 'legendary' ? await this.epicInstalled() : null
    const recorded = epic ? !!epic[game.appId] : (await this.amazonInstalled()).some((g) => g.id === game.appId)
    const problem =
      kind === 'install' || kind === 'import' ? !recorded
      : kind === 'uninstall' ? recorded
      : !!finalError(output)
    if (problem) throw new Error(lastErrorLine(output) ?? 'The store tool stopped without saying why.')
    if (kind === 'install' && epic && options?.dlcs?.some((id) => !epic[id])) {
      throw new Error(`${game.title} is installed, but some of its DLC isn't. Try the DLC again.`)
    }
  }

  /** nile can't move games and legendary can't change drives, so Obsidian moves them and corrects the record. */
  private async moveGame(game: ScannedGame, target: string, signal?: AbortSignal): Promise<void> {
    const epic = game.helper === 'legendary'
    const move = async (): Promise<void> => {
      const from = epic
        ? (await this.epicInstalled())[game.appId]?.install_path
        : (await this.amazonInstalled()).find((g) => g.id === game.appId)?.path
      if (!from) throw new Error(`${game.title} isn't installed by Obsidian.`)
      // If the record can't be changed, moveFolder undoes the move.
      await moveFolder(
        from, target,
        (path) => (epic ? this.recordEpicMove(from, path) : this.recordAmazonMove(game.appId, path)),
        signal
      )
    }
    return epic ? this.withEpic(move) : move()
  }

  private async recordAmazonMove(id: string, path: string): Promise<void> {
    const file = join(this.filesDir('nile'), 'installed.json')
    const installed = JSON.parse(await readFile(file, 'utf8')) as NileInstalled[]
    const entry = installed.find((g) => g.id === id)
    if (!entry) throw new Error('nile no longer lists this game, so it was not moved.')
    entry.path = path
    await writeRecord(file, installed)
  }

  /** DLC lives in the game's folder but has a record of its own, so every match is changed. */
  private async recordEpicMove(from: string, path: string): Promise<void> {
    const file = join(this.filesDir('legendary'), 'installed.json')
    const installed = JSON.parse(await readFile(file, 'utf8')) as Record<string, EpicInstalled>
    for (const entry of Object.values(installed)) {
      if (relative(entry.install_path, from) === '') entry.install_path = path
    }
    await writeRecord(file, installed)
  }

  private withEpic<T>(work: () => Promise<T>): Promise<T> {
    const result = this.epicBusy.then(work)
    this.epicBusy = result.catch(() => {})
    return result
  }

  /**
   * Asks legendary for a game's achievements, which it can from version 0.21. It waits its turn behind
   * a sync or a move, and gives null during a download, when legendary's records are spoken for.
   */
  async epicAchievements(id: string): Promise<RunResult | null> {
    if (this.epicJobRunning) return null
    // Saves sync in the same line when a game closes, so this mustn't hold it up for long.
    return this.withEpic(() => this.exec('legendary', ['achievements', id, '--json'], 45_000))
  }

  /** Syncs a game's saves both ways, without asking anything. */
  async syncSaves(game: ScannedGame): Promise<void> {
    if (game.helper === 'gogdl') return this.gog.syncSaves(game.appId)
    if (game.helper === 'legendary') {
      if (this.epicJobRunning) throw new Error(EPIC_BUSY)
      return this.withEpic(() => this.syncEpic(game))
    }
    throw new Error(`Obsidian can't sync saves for ${game.title}.`)
  }

  /**
   * The newer side wins, and a copy of what it replaces is kept in saves\epic\<game>\backups.
   * If only this PC's save changed since the last sync it wins whatever its date, as when the
   * user has put an old save back.
   *
   * legendary goes by the newest file of any kind in the save folder, and empties that folder
   * before it knows the download works. So it only ever sees a staging folder of Obsidian's own.
   */
  private async syncEpic(game: ScannedGame): Promise<void> {
    const id = game.appId
    const installPath = (await this.epicInstalled())[id]?.install_path
    if (!installPath) throw new Error(`${game.title} isn't installed by Obsidian.`)
    const attributes = (await this.epicItem(id))?.metadata?.customAttributes
    const template = attributes?.['CloudSaveFolder']?.value
    if (!template) throw new Error(`${game.title} doesn't have Epic cloud saves.`)
    const patterns = (name: string): string[] => (attributes?.[name]?.value ?? '').split(',').filter(Boolean)
    const [include, exclude] = [patterns('CloudIncludeList'), patterns('CloudExcludeList')]
    const readSaves = async (): Promise<SaveFile[]> =>
      (await listFiles(folder)).filter(
        (f) => (!include.length || matchesAny(f.path, include)) && !matchesAny(f.path, exclude)
      )

    const known = await this.deps.saveFolders()
    const user = await this.readJson<{ account_id?: string }>('legendary', 'user.json')
    const folder = saveFolder(template, installPath, user?.account_id, known) ?? ''
    // With no filter every file in the folder counts as a save, which can't be right for these.
    const shared = [installPath, ...Object.values(known)]
    if (!folder || (!include.length && shared.some((dir) => isInside(dir, folder)))) {
      throw new Error(`Obsidian can't tell where ${game.title} keeps its saves, so they were not synced.`)
    }

    const dir = join(this.dataDir, 'saves', 'epic', id.replace(/[^\w-]/g, '_'))
    const staging = join(dir, 'staging')
    const recordFile = join(dir, 'last-sync.json')
    const last = await readFile(recordFile, 'utf8').then((t) => JSON.parse(t) as SyncRecord).catch(() => null)
    const account = user?.account_id
    const otherAccount = !!last?.account && !!account && last.account !== account
    const synced = otherAccount ? null : last
    const files = await readSaves()
    const local = newestOf(files)
    // Where the folder has the account in its name, each account has saves of its own.
    if (otherAccount && local !== null && !/\{epicid\}/i.test(template)) {
      throw new Error(
        `The ${game.title} saves on this PC belong to another Epic account, so they were not synced. ` +
          `To use this account's saves, move the ones in ${folder} somewhere else, then sync again.`
      )
    }
    const cloud = await this.epicCloudDate(id, staging)
    const finish = async (record: SyncRecord): Promise<void> => {
      await writeRecord(recordFile, { ...record, account })
      await rm(staging, { recursive: true, force: true })
    }

    if (local === null && cloud === null) return finish({ local, cloud })
    if (synced?.local === local && synced.cloud === cloud) return finish(synced)
    // legendary, too, takes dates this close together to be the same save.
    if (!synced && local !== null && cloud !== null && Math.abs(local - cloud) < 60_000) return finish({ local, cloud })

    if (local !== null && (cloud === null || local > cloud || synced?.cloud === cloud)) {
      if (cloud !== null && synced?.cloud !== cloud) {
        // Made on another PC and never seen here, so keep a copy before it is superseded.
        const theirs = await this.downloadEpicSaves(id, staging)
        await backUp(dir, 'cloud', staging, theirs.map((f) => f.path))
      }
      await emptyFolder(staging)
      await copyFiles(folder, staging, files.map((f) => f.path))
      const today = Math.floor(Date.now() / 1000) * 1000
      // Epic serves the save with the latest date, so an older-looking one needs a new date.
      let sent = cloud !== null && local <= cloud ? today : local
      let fileDate = dateForLegendary(sent)
      if (fileDate === null) sent = fileDate = today
      if (fileDate !== local) {
        for (const f of files) await utimes(join(staging, f.path), fileDate / 1000, fileDate / 1000)
      }
      // The files have been filtered already.
      const output = await this.syncCommand(id, staging, '--force-upload', '--skip-download', '--disable-filters')
      // legendary doesn't notice a refused upload, so ask Epic what it has now.
      const stored = await this.epicCloudDate(id, staging)
      const gap = stored === null ? Infinity : Math.abs(stored - sent)
      // Its idea of past daylight saving can differ from Obsidian's by an hour.
      const arrived = gap <= 2000 || (stored !== cloud && Math.abs(gap - HOUR) <= 2000)
      if (!/Finished uploading/.test(output) || !arrived) {
        throw new Error('Epic did not confirm that your saves were uploaded. Sync them again.')
      }
      return finish({ local, cloud: stored })
    }

    const theirs = await this.downloadEpicSaves(id, staging)
    // If Obsidian is stopped halfway through, the next sync must not take the mixture for a synced save.
    await writeRecord(recordFile, { local: null, cloud: null, account } satisfies SyncRecord)
    await replaceSaves(dir, folder, staging, files.map((f) => f.path), theirs.map((f) => f.path))
    await finish({ local: newestOf(await readSaves()), cloud })
  }

  /** When the newest cloud save was made, or null when there is none. Changes nothing. */
  private async epicCloudDate(id: string, staging: string): Promise<number | null> {
    await emptyFolder(staging)
    // With no local saves to compare, legendary always states the date of the cloud save.
    const output = await this.syncCommand(id, staging, '--skip-upload', '--skip-download')
    const date = /Cloud save date: (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/.exec(output)
    if (date) return Date.parse(`${date[1]}T${date[2]}Z`)
    if (/No cloud or local savegame found/.test(output)) return null
    throw new Error(finalError(output) ?? 'Epic did not say whether there are cloud saves. Try again.')
  }

  private async downloadEpicSaves(id: string, staging: string): Promise<SaveFile[]> {
    await emptyFolder(staging)
    const output = await this.syncCommand(id, staging, '--force-download', '--skip-upload')
    const files = await listFiles(staging)
    // legendary claims success even when parts were missing.
    const incomplete = /\b(ERROR|CRITICAL|FATAL)\b|may be incomplete/.test(output)
    if (incomplete || !files.length || !/Successfully completed savegame download/.test(output)) {
      throw new Error('The cloud save did not download properly. Your saves on this PC were not changed.')
    }
    return files
  }

  private async syncCommand(id: string, staging: string, ...flags: string[]): Promise<string> {
    const result = await this.exec('legendary', ['-y', 'sync-saves', id, '--save-path', staging, ...flags], 600_000)
    const output = `${result.stdout}\n${result.stderr}`
    if (/Unable to lock install data/.test(output)) {
      throw new Error(EPIC_BUSY)
    }
    if (result.code !== 0) throw new Error(lastErrorLine(output) ?? 'Epic did not answer. Try again.')
    return output
  }

  private async amazonInstalled(): Promise<NileInstalled[]> {
    return (await this.readJson<NileInstalled[]>('nile', 'installed.json')) ?? []
  }

  private async epicInstalled(): Promise<Record<string, EpicInstalled>> {
    return (await this.readJson<Record<string, EpicInstalled>>('legendary', 'installed.json')) ?? {}
  }

  private async epicItem(id: string): Promise<EpicItem | null> {
    // Ids become file names here, so one that isn't plain can't be real.
    return /^[\w.-]+$/.test(id) ? this.readJson<EpicItem>('legendary', join('metadata', `${id}.json`)) : null
  }

  /** The newest version of every game and DLC the account can download. */
  private async epicVersions(): Promise<Map<string, string>> {
    const assets = await this.readJson<Record<string, { app_name: string; build_version: string }[]>>(
      'legendary', 'assets.json')
    return new Map((assets?.['Windows'] ?? []).map((a) => [a.app_name, a.build_version]))
  }

  private async isDlcOf(id: string, gameId: string): Promise<boolean> {
    if (parentOf(await this.epicItem(id)) === gameId) return true
    const listed = (await this.epicItem(gameId))?.metadata?.dlcItemList
    return !!listed?.some((dlc) => dlc.releaseInfo?.[0]?.appId === id)
  }

  private async scanEpic(): Promise<ScannedGame[]> {
    const files = await readdir(join(this.filesDir('legendary'), 'metadata')).catch(() => [])
    const installed = await this.epicInstalled()
    const latest = await this.epicVersions()
    const outdated = (id: string): boolean => {
      const newest = latest.get(id)
      return !!installed[id] && !!newest && newest !== installed[id].version
    }
    const items: EpicItem[] = []
    for (const file of files.filter((f) => f.endsWith('.json'))) {
      const item = await this.readJson<EpicItem>('legendary', join('metadata', file))
      if (item) items.push(item)
    }
    // Updating a game also updates its DLC, so either being behind counts.
    const withOldDlc = new Set(items.filter((item) => outdated(item.app_name)).map(parentOf))

    const games: ScannedGame[] = []
    for (const item of items) {
      const meta = item.metadata
      if (!meta || meta.mainGameItem) continue
      if (!meta.categories?.some((c) => c.path === 'games')) continue
      const image = (...types: string[]): string | undefined =>
        types.map((t) => meta.keyImages?.find((i) => i.type === t)?.url).find(isSecure)
      const local = installed[item.app_name]
      // Epic's library data has no genres, and no release date, only when its entry was made.
      games.push({
        id: `epic:${item.app_name}`,
        store: 'epic',
        appId: item.app_name,
        title: meta.title ?? item.app_title ?? item.app_name,
        installed: !!local,
        helper: 'legendary',
        installPath: local?.install_path,
        sizeBytes: local?.install_size,
        unchecked: local?.needs_verification,
        updateAvailable: outdated(item.app_name) || (!!local && withOldDlc.has(item.app_name)),
        developer: meta.developer,
        description: meta.description,
        cover: image('DieselGameBoxTall', 'OfferImageTall', 'DieselStoreFrontTall'),
        hero: image('DieselGameBox', 'OfferImageWide'),
        logo: image('DieselGameBoxLogo')
      })
    }
    return games
  }

  private async scanAmazon(): Promise<ScannedGame[]> {
    interface Entry {
      product: {
        id: string
        title?: string
        productDetail?: {
          iconUrl?: string
          details?: {
            shortDescription?: string
            developer?: string
            genres?: string[] | null
            releaseDate?: string | null
            backgroundUrl1?: string
            backgroundUrl2?: string
            logoUrl?: string
          }
        }
      }
    }
    const library = (await this.readJson<Entry[]>('nile', 'library.json')) ?? []
    const installed = await this.amazonInstalled()
    const updates = (await this.readJson<Record<string, string>>('nile', NILE_UPDATES)) ?? {}
    return library.map(({ product }) => {
      const local = installed.find((i) => i.id === product.id)
      const details = product.productDetail?.details
      const released = Date.parse(details?.releaseDate ?? '')
      return {
        id: `amazon:${product.id}`,
        store: 'amazon',
        appId: product.id,
        title: product.title ?? product.id,
        installed: !!local,
        // Once the game has been updated its version no longer matches, which clears the mark.
        updateAvailable: !!local && updates[product.id] === local.version,
        helper: 'nile',
        installPath: local?.path,
        sizeBytes: local?.size,
        developer: details?.developer,
        description: details?.shortDescription,
        genres: details?.genres?.length ? details.genres : undefined,
        releasedAt: Number.isNaN(released) ? undefined : released,
        cover: [product.productDetail?.iconUrl].find(isSecure),
        hero: [details?.backgroundUrl1, details?.backgroundUrl2].find(isSecure),
        logo: [details?.logoUrl].find(isSecure)
      }
    })
  }
}

/** A game being taken over isn't under a helper's control yet, but the job is that helper's. */
function forJob(game: ScannedGame, kind: TaskKind): ScannedGame {
  return kind === 'import' ? { ...game, helper: game.helper ?? game.adoptBy } : game
}

/** Throws when a store can't do a job, so it is refused before it joins the queue. */
export function checkJob(scanned: ScannedGame, kind: TaskKind, target?: string, options?: InstallOptions): void {
  const game = forJob(scanned, kind)
  if (!game.helper || (kind === 'sync' && game.helper === 'nile')) throw new Error(`Obsidian can't ${kind} ${game.title}.`)
  if (kind === 'move') return void need(target)
  if (kind === 'sync') return
  if (game.helper !== 'gogdl') return void taskArgs(game, kind, target, options)
  // New choices for an installed game leave it where it is.
  if (kind === 'import' || (kind === 'install' && !(game.installed && options))) need(target)
}

/** Command line for an Epic or Amazon job. Throws when the store can't do it. */
export function taskArgs(
  game: Pick<ScannedGame, 'helper' | 'appId' | 'installPath' | 'title' | 'unchecked'> & { installed?: boolean },
  kind: TaskKind,
  target?: string,
  options?: InstallOptions
): string[] {
  const id = game.appId
  if (options?.language) throw new Error(`${game.title} doesn't come with a choice of language.`)
  if (game.helper === 'legendary') {
    switch (kind) {
      case 'install': {
        // DLC goes into the folder the game is already in.
        const folder = game.installed && options?.dlcs?.length ? [] : ['--base-path', need(target)]
        return ['-y', 'install', id, ...folder, '--skip-dlcs', '--skip-sdl']
      }
      case 'import': return ['-y', 'import', id, need(target), '--skip-dlcs']
      case 'update':
      case 'repair':
        // Without --skip-dlcs, -y has legendary install every DLC the account owns.
        // It won't update files it hasn't checked, but can do both in one go.
        if (game.unchecked) return ['-y', 'repair', id, '--repair-and-update', '--skip-dlcs', '--skip-sdl']
        return ['-y', kind, id, '--skip-dlcs', '--skip-sdl']
      case 'uninstall': return ['-y', 'uninstall', id]
    }
  }
  if (game.helper === 'nile') {
    if (options?.dlcs?.length) throw new Error(`Amazon has no DLC to choose for ${game.title}.`)
    switch (kind) {
      case 'install': return ['install', '--base-path', need(target), id]
      case 'import': return ['import', id, '--path', need(target)]
      // nile doesn't find the installed folder by itself, and would start a new one elsewhere.
      case 'update': return ['update', '--path', need(game.installPath), id]
      case 'repair': return ['verify', '--path', need(game.installPath), id]
      case 'uninstall': return ['uninstall', id]
    }
  }
  throw new Error(`Obsidian can't ${kind} ${game.title}.`)
}

const isSecure = (url: string | undefined): url is string => !!url?.startsWith('https://')

function need(value: string | undefined): string {
  if (!value) throw new Error('No folder was chosen.')
  return value
}

function parentOf(item: EpicItem | null): string | undefined {
  return item?.metadata?.mainGameItem?.releaseInfo?.[0]?.appId
}

type Step = (args: string[]) => Promise<string>

/** Turns what nile says when it gives up into something the user can act on. */
function explainNile(error: string, kind: TaskKind): string {
  if (!/Not enough space/i.test(error)) return error
  return kind === 'repair'
    ? "There isn't enough free space. To check a game, Amazon's tool needs as much as the whole game takes up."
    : "There isn't enough free space on the game's drive. Free some up, then try again."
}

/** Whether legendary failed to delete files. Ones that were already gone don't count. */
function couldNotDelete(output: string): boolean {
  return /Failed deleting file .+ with (PermissionError|OSError)|Deleting failed with /.test(output)
}

/** Every name below a folder, or none if it can't be read. */
async function listNames(folder: string): Promise<string[]> {
  return readdir(folder, { recursive: true }).catch(() => [])
}

/** A game can ship its own .patch files. Only new or rewritten ones suggest a partial download. */
async function partFiles(folder: string | undefined): Promise<Map<string, { size: number; modified: number }>> {
  const files = new Map<string, { size: number; modified: number }>()
  if (!folder) return files
  for (const name of await listNames(folder)) {
    if (!name.endsWith('.patch')) continue
    const path = join(folder, name)
    const info = await stat(path).catch(() => null)
    if (info?.isFile()) files.set(path, { size: info.size, modified: info.mtimeMs })
  }
  return files
}

/** The lines that decide whether a job worked. They can come hours before the last one. */
const TELLING =
  /\bCRITICAL\b|ERROR \[DOWNLOAD\]|Checksum error for|! Failure:|Installation failed after|Finished installation|All done!|Failed deleting file|Deleting failed/

/** Drops the endless progress figures from a long output, but nothing that matters. */
function condense(output: string): string {
  const lines = output.split(/\r?\n|\r/)
  return [...lines.slice(0, -100).filter((l) => TELLING.test(l)).slice(0, 500), ...lines.slice(-100)].join('\n')
}

/** legendary lists its reasons first and ends with a line that has none. */
function whyItStopped(output: string): string | undefined {
  const reasons = [...output.matchAll(/^ ! Failure: (.+)$/gm)].map((m) => m[1]!.trim())
  return reasons.length ? reasons.join(' ') : lastErrorLine(output)
}

/** Runs a tool to its end, passing on its progress. Pausing stops the tool and its workers. */
export function runStep({ file, args, env }: Command, job: JobControl): Promise<string> {
  return new Promise((done, fail) => {
    const { signal } = job
    const child = spawn(file, args, { windowsHide: true, env: { ...process.env, ...env } })
    const stop = (): void => {
      run(systemTool('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'])
        .then(({ code }) => code === 0 || child.kill())
        .catch(() => child.kill())
    }
    signal.addEventListener('abort', stop, { once: true })
    let output = ''
    const read = (chunk: string): void => {
      output += chunk
      if (output.length > 100_000) output = condense(output)
      job.progress(parseProgress(chunk))
    }
    child.stdout.setEncoding('utf8').on('data', read)
    child.stderr.setEncoding('utf8').on('data', read)
    child.once('error', fail)
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (code === 0) done(output)
      else fail(new Error(whyItStopped(output) ??`The tool stopped with code ${code}.`))
    })
  })
}

async function isFile(path: string): Promise<boolean> {
  return !!(await stat(path).catch(() => null))?.isFile()
}

/** True when `path` is `parent` or somewhere below it. */
function isInside(path: string, parent: string): boolean {
  const way = relative(parent, path)
  return !isAbsolute(way) && way.split(/[\\/]/)[0] !== '..'
}

/** Replaces a JSON file in one go, so a crash can't leave half of it. */
async function writeRecord(file: string, value: unknown): Promise<void> {
  // The tools read these files in the system's own encoding, so keep to plain ASCII as they do.
  const text = JSON.stringify(value, null, 2).replace(
    /[^\0-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const temp = `${file}.obsidian-new`
  await writeFile(temp, text)
  await rename(temp, file)
}

interface SaveFile {
  /** Relative to the save folder, with forward slashes. */
  path: string
  modified: number
}

/** Where Windows keeps the folders games save to. Documents is often redirected to OneDrive. */
async function windowsSaveFolders(): Promise<SaveFolders> {
  const profile = homedir()
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'
  const values = Object.values(parseRegQuery(await regQuery(key, []).catch(() => '')))[0] ?? {}
  const find = async (name: string, usual: string): Promise<string> => {
    const path = values[name]?.replace(/%([^%]+)%/g, (all, variable: string) => process.env[variable] ?? all)
    // A name that isn't plain ASCII can come back garbled, so only trust a folder that exists.
    return path && isAbsolute(path) && (await stat(path).catch(() => null))?.isDirectory() ? path : usual
  }
  return {
    profile,
    documents: await find('personal', join(profile, 'Documents')),
    savedGames: await find('{4c5c32ff-bb9d-43b0-b5b4-2d72e54eaaa4}', join(profile, 'Saved Games')),
    localAppData: process.env['LOCALAPPDATA'] ?? join(profile, 'AppData', 'Local')
  }
}

/**
 * Turns Epic's description of a save folder into a path. Null if part of it is unknown, or if it lies
 * outside the places games keep saves, as the cloud's files are written there.
 */
export function saveFolder(
  template: string, installPath: string, accountId: string | undefined, known: SaveFolders
): string | null {
  const names: Record<string, string | undefined> = {
    '{installdir}': installPath,
    '{epicid}': accountId,
    '{appdata}': known.localAppData, // Epic means the local one.
    '{userdir}': known.documents,
    '{userprofile}': known.profile,
    '{usersavedgames}': known.savedGames
  }
  const parts = template.split(/[\\/]/)
  if (parts.some((part) => /[{}%]/.test(part) && !names[part.toLowerCase()])) return null
  const path = join(...parts.map((part) => names[part.toLowerCase()] ?? part))
  if (!isAbsolute(path) || !names[parts[0]!.toLowerCase()]) return null
  const folder = resolve(path)
  const allowed = [installPath, ...Object.values(known)].some((place) => isInside(folder, place))
  return allowed && !isInside(folder, join(known.profile, 'AppData', 'Roaming', 'Microsoft')) ? folder : null
}

/** Whether a name fits a pattern with * and ?, in either case. Stays quick however many * there are. */
export function fitsPattern(name: string, pattern: string): boolean {
  const [text, wild] = [name.toLowerCase(), pattern.toLowerCase()]
  let [at, step, star, resume] = [0, 0, -1, 0]
  while (at < text.length) {
    if (wild[step] === '*') {
      star = step++
      resume = at
    } else if (step < wild.length && (wild[step] === '?' || wild[step] === text[at])) {
      at++
      step++
    } else if (star >= 0) {
      step = star + 1
      at = ++resume
    } else return false
  }
  return /^\**$/.test(wild.slice(step))
}

/** Epic's file patterns: a folder ending in a slash, the end of a name, or one with wildcards. */
function matchesAny(file: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    if (pattern.endsWith('/') && file.startsWith(pattern)) return true
    if (file.endsWith(pattern)) return true
    return fitsPattern(file, pattern)
  })
}

/** Every file below a folder. Links are left out. A missing folder is simply empty. */
async function listFiles(root: string): Promise<SaveFile[]> {
  const files: SaveFile[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(join(root, dir), { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return []
      // Taking an unreadable folder for an empty one would let the cloud save replace it.
      throw new Error(`Obsidian can't read ${join(root, dir)}, so saves were not synced.`)
    })
    for (const entry of entries) {
      const path = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) files.push({ path, modified: (await stat(join(root, path))).mtimeMs })
    }
  }
  await walk('')
  return files
}

/** In whole seconds, which is as finely as Epic dates a save. */
function newestOf(files: SaveFile[]): number | null {
  if (!files.length) return null
  return Math.floor(files.reduce((newest, f) => Math.max(newest, f.modified), 0) / 1000) * 1000
}

/**
 * The date a file needs for legendary to read it as `time`. It converts every date with today's
 * offset, so one from the other side of a daylight-saving change comes out an hour wrong.
 * Null close to such a change, where no date will do.
 */
function dateForLegendary(time: number): number | null {
  const offset = (at: number): number => new Date(at).getTimezoneOffset() * 60_000
  const date = time + offset(time) - offset(Date.now())
  return offset(date) === offset(time) ? date : null
}

async function emptyFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true })
  await mkdir(folder, { recursive: true })
}

async function copyFiles(from: string, to: string, files: string[]): Promise<void> {
  for (const file of files) {
    const target = join(to, file)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(from, file), target)
    const { atime, mtime } = await stat(join(from, file))
    await utimes(target, atime, mtime)
  }
}

/** Copies saves that are about to be replaced, and returns the folder they are in. */
async function backUp(dir: string, side: 'cloud' | 'this-pc', from: string, files: string[]): Promise<string> {
  const backups = join(dir, 'backups')
  const folder = join(backups, `${new Date().toISOString().replace(/[:.]/g, '-')}-${side}`)
  await mkdir(folder, { recursive: true })
  await copyFiles(from, folder, files)
  for (const old of (await readdir(backups)).sort().slice(0, -KEPT_BACKUPS)) {
    await rm(join(backups, old), { recursive: true, force: true })
  }
  return folder
}

/** Puts downloaded saves in place of the local ones. If that fails, the local ones are put back. */
async function replaceSaves(
  dir: string, folder: string, staging: string, current: string[], incoming: string[]
): Promise<void> {
  const key = (file: string): string => file.toLowerCase()
  const arriving = new Set(incoming.map(key))
  // A file outside Epic's filters can still be in the way of the download, so it is copied too.
  const inTheWay = (await listFiles(folder)).map((f) => f.path).filter((f) => arriving.has(key(f)))
  const before = [...new Set([...current, ...inTheWay])]
  const backup = before.length ? await backUp(dir, 'this-pc', folder, before) : null
  try {
    await copyFiles(staging, folder, incoming)
    // A leftover from the old save could mix with the new one. Its copy is in the backup.
    for (const file of current) if (!arriving.has(key(file))) await rm(join(folder, file))
  } catch (err) {
    const had = new Set(before.map(key))
    for (const file of incoming) {
      if (!had.has(key(file))) await rm(join(folder, file), { force: true }).catch(() => {})
    }
    if (backup) {
      await copyFiles(backup, folder, before).catch(() => {
        throw new Error(`The cloud save could not be put in place. Your own saves are safe in ${backup}.`)
      })
    }
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`The cloud save could not be put in place, so your own saves were kept. ${reason}`)
  }
}
