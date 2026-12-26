export type StoreId =
  | 'steam' | 'epic' | 'gog' | 'amazon' | 'ubisoft' | 'ea' | 'battlenet' | 'xbox' | 'manual'
export type HelperId = 'legendary' | 'gogdl' | 'nile'
/** Stores Obsidian can list owned games from, with a sign-in but without a helper program. */
export type StoreAccountId = 'battlenet' | 'ea'

export const STORE_NAMES: Record<StoreId, string> = {
  steam: 'Steam',
  epic: 'Epic',
  gog: 'GOG',
  amazon: 'Amazon',
  ubisoft: 'Ubisoft',
  ea: 'EA',
  battlenet: 'Battle.net',
  xbox: 'Xbox',
  manual: 'Added by you'
}

export interface ScannedGame {
  id: string
  store: StoreId
  appId: string
  /** Other ids the store has for the same game. */
  aliases?: string[]
  title: string
  installed: boolean
  /** Set when Obsidian itself manages the install through a helper tool. */
  helper?: HelperId
  /** Installed by the store's own app, but owned on an account Obsidian is signed in to. */
  adoptBy?: HelperId
  /** The files were never checked against the store's list, so check them before updating. */
  unchecked?: boolean
  installPath?: string
  exe?: string
  /** Arguments the store itself says the game needs. */
  baseArgs?: string
  /** URI that asks the store's own client to start the game. */
  launchUri?: string
  sizeBytes?: number
  updatedAt?: number
  updateAvailable?: boolean
  /** Names of the installers this game comes with, for games Obsidian sets up itself. */
  setupSteps?: string[]
  /** Setup has not been run since the last install or update. */
  setupPending?: boolean
  /** Playtime reported by the store. Takes the place of Obsidian's own tracking. */
  storePlaytimeMin?: number
  storeLastPlayed?: number
  developer?: string
  description?: string
  genres?: string[]
  releasedAt?: number
  /** URI that asks the store's own client to install the game. */
  installUri?: string
  /** Absolute file path or https URL. */
  cover?: string
  hero?: string
  logo?: string
}

/** Per-game launch behaviour the user has chosen. */
export interface GameOptions {
  /** One KEY=VALUE per line. */
  env?: string
  /** Program or script to run, and wait for, before the game starts. */
  before?: string
  /** Program or script to run once the game has closed. */
  after?: string
  runAsAdmin?: boolean
  /** Sync cloud saves before starting and after closing. */
  autoSync?: boolean
  /** Back up save files before starting and after closing. */
  autoBackupSaves?: boolean
}

/** What the user has said or done about a game. */
export interface GameMeta {
  options?: GameOptions
  favorite?: boolean
  hidden?: boolean
  collections?: string[]
  title?: string
  cover?: string
  args?: string
  /** User-set folder where this game keeps its saves. */
  savePath?: string
  firstSeen?: number
  /** When Obsidian last installed or updated it, for stores that don't say. */
  updatedAt?: number
  lastPlayed?: number
  playtimeMin?: number
}

/** The merged record the interface shows. */
export interface Game extends Omit<ScannedGame, 'storePlaytimeMin' | 'storeLastPlayed' | 'aliases'> {
  favorite: boolean
  hidden: boolean
  collections: string[]
  args: string
  options: GameOptions
  savePath?: string
  firstSeen: number
  lastPlayed: number
  playtimeMin: number
}

export type TaskKind = 'install' | 'update' | 'repair' | 'uninstall' | 'move' | 'sync' | 'setup' | 'import'
export type TaskStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed'

/** Choices made on the install screen. */
export interface InstallOptions {
  /** A code from InstallSize.languages. */
  language?: string
  /** Ids from InstallSize.dlcs. */
  dlcs?: string[]
}

export interface Task {
  options?: InstallOptions
  /** Room the game will take up, so later installs can allow for it. */
  needsBytes?: number
  id: string
  gameId: string
  title: string
  kind: TaskKind
  status: TaskStatus
  target?: string
  percent?: number
  downloadedMiB?: number
  totalMiB?: number
  speedMiB?: number
  eta?: string
  error?: string
}

export type ThemeId = 'obsidian' | 'daylight' | 'blackout'

export interface Settings {
  theme: ThemeId
  coverSize: number
  installDir: string
  minimizeOnLaunch: boolean
  closeToTray: boolean
  startWithWindows: boolean
  notifications: boolean
  /** Interface language code, or 'system'. */
  language: string
  helperPaths: Partial<Record<HelperId, string>>
  /** Folder where save backups are kept. Empty means disabled. */
  saveBackupDir: string
}

export interface HelperStatus {
  id: HelperId
  path: string | null
  account: string | null
}

export interface StoreAccount {
  id: StoreAccountId
  /** 'expired' means the store wants the user to sign in again. The last list is still shown. */
  status: 'out' | 'in' | 'expired'
  count: number
}

export interface Drive {
  root: string
  totalBytes: number
  freeBytes: number
}

/** What a store says an install will take. Stores don't always give both figures. */
export interface InstallSize {
  downloadBytes?: number
  diskBytes?: number
  /** Languages to choose from, when the store offers a choice. */
  languages?: string[]
  /** DLC the account owns for this game. */
  dlcs?: { id: string; title: string; downloadBytes?: number; diskBytes?: number }[]
}

export type UpdateStatus =
  /** This build has nowhere to look for updates. */
  | { state: 'unavailable' }
  | { state: 'idle' | 'checking' | 'current' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'failed'; error: string }

/** Stores whose shop can be opened inside Obsidian. */
export type ShopId = 'epic' | 'gog' | 'amazon' | 'steam'

export interface ViewBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface AppState {
  update: UpdateStatus
  /** Download progress, 0 to 100, of store tools Obsidian is fetching. */
  helperInstalls: Partial<Record<HelperId, number>>
  /** Newer versions of the store tools Obsidian installed. */
  helperUpdates: Partial<Record<HelperId, string>>
  /** Windows display language, used when the language setting is 'system'. */
  systemLanguage: string
  version: string
  games: Game[]
  running: Record<string, 'starting' | 'running'>
  settings: Settings
  helpers: HelperStatus[]
  storeAccounts: StoreAccount[]
  drives: Drive[]
  scanning: boolean
  /** Stores whose scan failed, with a readable reason. */
  scanErrors: Partial<Record<StoreId, string>>
}

export interface ManualGameInput {
  title: string
  exe: string
  args: string
  cover?: string
}

/** A game executable found by scanning a folder. */
export interface ScanCandidate {
  title: string
  exe: string
  folder: string
  otherExes: string[]
}

export type MetaPatch = Partial<
  Pick<GameMeta, 'favorite' | 'hidden' | 'collections' | 'title' | 'cover' | 'args' | 'options' | 'savePath'>
>

export interface ObsidianApi {
  getState(): Promise<AppState>
  getTasks(): Promise<Task[]>
  onState(cb: (s: AppState) => void): () => void
  onTasks(cb: (t: Task[]) => void): () => void
  /** Problems that turn up when nothing was being clicked, such as a sync after a game closes. */
  onNotice(cb: (message: string) => void): () => void
  refresh(): Promise<void>
  launch(id: string, skipSetup?: boolean): Promise<void>
  patchGame(id: string, patch: MetaPatch): Promise<void>
  openFolder(id: string): Promise<void>
  openStorePage(id: string): Promise<void>
  addManual(input: ManualGameInput): Promise<string>
  removeManual(id: string): Promise<void>
  /** Hands removal to the store's own client. */
  uninstallViaStore(id: string): Promise<void>
  installSize(id: string): Promise<InstallSize>
  /** Free bytes on the drive holding a folder, which need not exist yet. Null if the drive is missing. */
  freeSpace(folder: string): Promise<number | null>
  enqueue(id: string, kind: TaskKind, target?: string, options?: InstallOptions): Promise<void>
  pauseTask(id: string): Promise<void>
  resumeTask(id: string): Promise<void>
  dismissTask(id: string): Promise<void>
  /** 'program' also accepts .bat, .cmd and .ps1, for the per-game before and after steps. */
  pick(kind: 'exe' | 'program' | 'image' | 'folder'): Promise<string | null>
  updateSettings(patch: Partial<Settings>): Promise<void>
  openHelperDownload(id: HelperId): Promise<void>
  /** Downloads a store tool from its official releases, verifies it and starts using it. */
  installHelper(id: HelperId): Promise<void>
  /** Opens the store's own app to install a game Obsidian doesn't manage. */
  installViaStore(id: string): Promise<void>
  checkForUpdate(): Promise<void>
  /** Restarts into an update that has been downloaded. */
  installUpdate(): Promise<void>
  /** Shows a store's shop over the given area of the window, in page pixels. */
  openShop(shop: ShopId, bounds: ViewBounds): Promise<void>
  moveShop(bounds: ViewBounds): Promise<void>
  shopNavigate(action: 'back' | 'forward' | 'reload' | 'home'): Promise<void>
  closeShop(): Promise<void>
  beginLogin(id: HelperId): Promise<void>
  finishLogin(id: HelperId, code: string): Promise<void>
  logout(id: HelperId): Promise<void>
  /** Opens the store's own sign-in page in a window, then lists the games on the account. */
  storeSignIn(id: StoreAccountId): Promise<void>
  storeSignOut(id: StoreAccountId): Promise<void>
  scanFolder(folder: string): Promise<ScanCandidate[]>
  importGames(games: { title: string; exe: string }[]): Promise<string[]>
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>
  isMaximized(): Promise<boolean>
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
  backupSaves(id: string): Promise<void>
  restoreSaves(id: string): Promise<void>
  detectSavePath(id: string): Promise<string | null>
}
