/**
 * Obsidian's own updates, through electron-updater. A check downloads what it finds, but only the user
 * can start the installer. A build made without an update address reports 'unavailable'.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { plainNotes } from '../shared/release-notes'
import type { UpdateStatus } from '../shared/types'

/** A copy that stays open, or in the tray, looks for a new version again this often. */
export const CHECK_EVERY_MS = 4 * 60 * 60_000
/** How often it sees whether the time has come. */
export const CHECK_TRY_MS = 30 * 60_000

/** The part of electron-updater that Obsidian uses. */
export interface AutoUpdater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  disableWebInstaller: boolean
  logger: unknown
  requestHeaders: Record<string, string> | null
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
  /** The notes are a text, HTML, or a list with one entry for each version. */
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string; releaseNotes?: unknown } } | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

/** electron-updater is CommonJS and defines autoUpdater in a way that ESM only sees on the default export. */
async function loadAutoUpdater(): Promise<AutoUpdater> {
  const module = (await import('electron-updater')) as unknown as {
    default?: { autoUpdater: AutoUpdater }
    autoUpdater: AutoUpdater
  }
  return (module.default ?? module).autoUpdater
}

/**
 * Whether this copy can update itself: an installed build that was given somewhere to look.
 * electron-builder writes app-update.yml from its publish setting, and leaves it out without one.
 */
export function canUpdate(build: { packaged: boolean; resourcesPath: string; execPath: string }): boolean {
  if (!build.packaged) return false
  try {
    const config = readFileSync(join(build.resourcesPath, 'app-update.yml'), 'utf8')
    // The placeholder from docs/RELEASING.md is nobody's address.
    if (!/^provider:\s*\S/m.test(config) || /YOUR-GITHUB-/i.test(config)) return false
    // The update is an installer, so an unpacked copy would end up with a second Obsidian beside it.
    return readdirSync(dirname(build.execPath)).some((f) => /^Uninstall .+\.exe$/i.test(f))
  } catch {
    return false
  }
}

const EXPLAINED: [RegExp, string][] = [
  [/ERR_UPDATER_(NO_PUBLISHED_VERSIONS|LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND)/, "There's no published version of Obsidian to compare with yet. Try again later."],
  [/ERR_UPDATER_INVALID_SIGNATURE|ERR_CHECKSUM_MISMATCH|sha512 checksum mismatch/i, "The download didn't match the published update, so Obsidian didn't use it. Check for updates again."],
  [/net::ERR_|ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|timed out/i, "Obsidian couldn't reach the update server. Check your internet connection and try again."],
  [/ENOSPC/, "There isn't enough space to download the update. Free up some space and try again."]
]

export function updateError(err: unknown): string {
  const { code, message } = (err ?? {}) as { code?: string; message?: string }
  const text = `${code ?? ''} ${message ?? String(err)}`
  return EXPLAINED.find(([pattern]) => pattern.test(text))?.[1] ?? "The update didn't work. Try again later."
}

export interface UpdaterOptions {
  /** The answer from canUpdate. */
  available: boolean
  onChange(status: UpdateStatus): void
  /** False while a job is running or a game is open. Nothing is downloaded by itself then, either. */
  canInstall(): boolean
  load?(): Promise<AutoUpdater>
}

export class Updater {
  private current: UpdateStatus
  private updater: Promise<AutoUpdater> | null = null

  constructor(private readonly opts: UpdaterOptions) {
    this.current = { state: opts.available ? 'idle' : 'unavailable' }
  }

  get status(): UpdateStatus {
    return this.current
  }

  /** Looks for a new version and downloads it. Problems end up in `status`; this never rejects. */
  async check(): Promise<void> {
    if (['unavailable', 'checking', 'downloading', 'ready'].includes(this.current.state)) return
    this.set({ state: 'checking' })
    try {
      const updater = await this.load()
      const found = await updater.checkForUpdates()
      if (!found) return this.set({ state: 'unavailable' })
      if (!found.isUpdateAvailable) return this.set({ state: 'current' })
      const { version } = found.updateInfo
      const notes = plainNotes(found.updateInfo.releaseNotes)
      const update = notes ? { version, notes } : { version }
      this.set({ state: 'downloading', ...update, percent: 0 })
      await updater.downloadUpdate()
      this.set({ state: 'ready', ...update })
    } catch (err) {
      this.fail(err)
    }
  }

  /**
   * Looks again every few hours, for a copy that is left open for days. A look that failed is tried again
   * at the next half hour, once: after that it waits like any other, so a download that can't work isn't
   * fetched over and over. Never while a game is open or a job runs, as the download would slow them down.
   */
  watch(): void {
    if (this.current.state === 'unavailable') return
    let waited = 0
    let retried = false
    setInterval(() => {
      waited += CHECK_TRY_MS
      const failed = this.current.state === 'failed'
      if (waited < CHECK_EVERY_MS && (!failed || retried)) return
      if (!this.opts.canInstall()) return // The next try is in half an hour.
      waited = 0
      retried = failed
      void this.check()
    }, CHECK_TRY_MS)
  }

  /** Closes Obsidian, installs the downloaded update and opens the new version. */
  async install(): Promise<void> {
    if (this.current.state !== 'ready') throw new Error("There's no update ready to install.")
    if (!this.opts.canInstall()) {
      throw new Error('Close your game and wait for the current job, or pause it, before updating Obsidian.')
    }
    const updater = await this.load()
    if (!this.opts.canInstall()) throw new Error('Something started just now. Try the update again when it has finished.')
    updater.quitAndInstall(true, true)
  }

  private load(): Promise<AutoUpdater> {
    this.updater ??= (this.opts.load ?? loadAutoUpdater)().then(
      (updater) => {
        updater.autoDownload = false
        updater.autoInstallOnAppQuit = false // Installing is the user's decision.
        updater.disableWebInstaller = true
        updater.logger = null
        // It would otherwise send an id made for this PC with every check.
        updater.requestHeaders = { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' }
        updater.on('download-progress', ({ percent }) => this.progress(percent))
        updater.on('error', (err) => this.fail(err))
        return updater
      },
      (err: unknown) => {
        this.updater = null // So that another check can try again.
        throw err
      }
    )
    return this.updater
  }

  private progress(percent: number): void {
    if (this.current.state !== 'downloading') return
    const whole = Math.max(0, Math.min(100, Math.floor(percent)))
    // The page only shows whole numbers, so don't send it every step in between.
    if (whole !== this.current.percent) this.set({ ...this.current, percent: whole })
  }

  /** electron-updater reports most errors twice, as an event and a rejection. */
  private fail(err: unknown): void {
    if (this.current.state === 'failed') return
    console.error('Update failed:', err)
    this.set({ state: 'failed', error: updateError(err) })
  }

  private set(status: UpdateStatus): void {
    this.current = status
    this.opts.onChange(status)
  }
}
