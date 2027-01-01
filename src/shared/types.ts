import type { CheckPart, CheckResult, WindowsPage } from './checkup'
import type { CustomColours } from './custom-theme'
import type { ModsApi } from './mods'
import type { Corner, Measuring, OverlaySize, ReadingId, Readings, SessionPerformance } from './performance'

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
  /** For a launcher that stays open: only the time this program runs counts as playing. */
  gameExe?: string
  /** Sync cloud saves before starting and after closing. */
  autoSync?: boolean
  /** Back up save files before starting and after closing. */
  autoBackupSaves?: boolean
}

/** One backup of a game's saves. */
export interface SaveBackup {
  /** The name of its folder. */
  id: string
  at: number
  files: number
  bytes: number
  /** Made by Obsidian from the saves a restore was about to replace. */
  beforeRestore: boolean
}

/** Where a game's saves are, as far as Obsidian knows. */
export interface SaveFolderInfo {
  /** The folder the user chose. */
  path: string | null
  /** A folder Obsidian found. Only a suggestion, and only given while none is chosen. */
  detected: string | null
  /** The chosen folder isn't there now. */
  missing: boolean
  bytes: number
  files: number
  /** Obsidian stopped counting, so there is more than `bytes` and `files` say. */
  tooBig: boolean
}

export const PLAY_STATUSES = ['backlog', 'playing', 'finished', 'dropped'] as const
export type PlayStatus = (typeof PLAY_STATUSES)[number]

/** What the user has said or done about a game. */
export interface GameMeta {
  options?: GameOptions
  favorite?: boolean
  hidden?: boolean
  collections?: string[]
  title?: string
  /** Obsidian's own copies of images the user chose. */
  cover?: string
  hero?: string
  logo?: string
  /** These four take the place of what the store says. */
  developer?: string
  description?: string
  genres?: string[]
  releasedAt?: number
  /** Only ever set by the user, never worked out from what was played. */
  status?: PlayStatus
  notes?: string
  /** 1 to 5. */
  rating?: number
  args?: string
  /** User-set folder where this game keeps its saves. */
  savePath?: string
  firstSeen?: number
  /** When Obsidian last installed or updated it, for stores that don't say. */
  updatedAt?: number
  lastPlayed?: number
  playtimeMin?: number
  /** What Obsidian itself counted, to the second. The minutes stay beside it, for whatever only knows those. */
  playtimeSec?: number
  /** The most its store ever said, for when the store forgets or is gone. */
  storePlaytimeMin?: number
}

/** The merged record the interface shows. */
export interface Game extends Omit<ScannedGame, 'storePlaytimeMin' | 'storeLastPlayed' | 'aliases'> {
  favorite: boolean
  hidden: boolean
  collections: string[]
  args: string
  options: GameOptions
  savePath?: string
  status?: PlayStatus
  notes?: string
  rating?: number
  /** The details above that are the user's own rather than the store's, such as 'cover' or 'genres'. */
  custom: string[]
  /** The program of a game added by hand wasn't there at the last look. */
  missing?: true
  firstSeen: number
  lastPlayed: number
  playtimeMin: number
  playtimeSec: number
  /** The store counted it, and stores only count minutes. */
  playtimeFromStore?: true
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
  /** Why a queued job isn't started. Worked out anew each time, never saved. */
  waitingFor?: 'game'
}

export const SORTS = ['recent', 'title', 'added', 'updated', 'playtime', 'size', 'released', 'rating'] as const
export type SortId = (typeof SORTS)[number]

/** How the library page was left: its order, its filters and what it shows. The search text isn't kept. */
export interface LibraryView {
  sort: SortId
  reversed: boolean
  view: 'grid' | 'list'
  /** 'all', 'favorites', 'hidden', 'c:<collection>' or 's:<id of a saved filter>' */
  shelf: string
  store: StoreId | 'all'
  installed: 'any' | 'yes' | 'no'
  /** A genre as listed by genresOf, or '' for any. */
  genre: string
  /** '' for any. 'unplayed' goes by playtime, and the others by what the user said. */
  status: '' | PlayStatus | 'unplayed'
  /** Only games owned on more than one store. */
  duplicates: boolean
}

/** A shelf that fills itself with whatever matches. */
export interface SavedFilter extends Pick<LibraryView, 'store' | 'installed' | 'genre' | 'status' | 'duplicates'> {
  id: string
  name: string
  query: string
  /** The collection it is limited to, or ''. */
  collection: string
  favorites: boolean
}

export const THEMES = ['obsidian', 'midnight', 'ember', 'evergreen', 'neon', 'blackout', 'aurora', 'rosewood', 'graphite', 'daylight', 'frost', 'parchment'] as const
export type ThemeId = (typeof THEMES)[number]
/** One of Obsidian's own, or the one the user made. */
export type ThemeChoiceId = ThemeId | 'custom'

/** The text sizes to choose from. 1 is the usual one. */
export const UI_SCALES = [0.9, 1, 1.1, 1.25, 1.5] as const

export const ACCENTS = ['auto', 'violet', 'blue', 'cyan', 'mint', 'gold', 'orange', 'pink', 'silver'] as const
export type AccentId = (typeof ACCENTS)[number]

export interface Settings {
  accent?: AccentId
  ambient?: boolean
  theme: ThemeChoiceId
  /** The colours of the 'custom' theme. Missing until some have been chosen. */
  customTheme?: CustomColours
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
  /** Installs, updates and repairs wait while a game is open. */
  pauseWhilePlaying: boolean
  /** The PC doesn't go to sleep while a job runs. */
  keepAwake: boolean
  /** Epic, GOG and Amazon games are updated without being asked. */
  autoUpdate: boolean
  /** The welcome has been seen or skipped. */
  welcomed: boolean
  /** Keys that open quick launch from any program, such as Ctrl+Alt+O. Empty means none. */
  globalShortcut: string
  /** Text size. One of UI_SCALES. */
  uiScale: number
  startFullScreen: boolean
  library: LibraryView
  savedFilters: SavedFilter[]
  /** Show a game owned on several stores as one. */
  showOneCopy: boolean
  /** Tell Discord which game is open, for friends to see. */
  discordPresence: boolean
  /** The application at Discord to show it under. Empty means Obsidian's own, when it has one. */
  discordAppId: string
  /** Add the game's total playtime to what Discord shows. */
  discordShowPlaytime: boolean
  /** The version of Obsidian whose "What's new" has been shown, or needed no showing. Empty when none has. */
  seenVersion: string
  /** Say so when an achievement is unlocked in an open game. On unless it is false. */
  achievementPopups?: boolean
  /** Figures about the open game in a window over it. Off unless it is true. The rest has defaults in performance.ts. */
  overlay?: boolean
  overlayCorner?: Corner
  overlaySize?: OverlaySize
  overlayOpacity?: number
  overlayReadings?: ReadingId[]
  /** Keys that show and hide the overlay. Empty or missing means none. */
  overlayShortcut?: string
  /** Show them in Obsidian too, while it can be seen. On unless it is false. */
  liveReadings?: boolean
}

/** One time a game was open. */
export interface PlaySession {
  gameId: string
  start: number
  end: number
  /** Fewer than between start and end when the PC slept. */
  minutes: number
  /** The same to the second. Sessions from before Obsidian counted those have none. */
  seconds?: number
  /** What was measured meanwhile, when anything was. */
  performance?: SessionPerformance
}

/** What is left of sessions from long ago. */
export interface PlayDay {
  gameId: string
  /** A local day such as 2026-01-31. */
  day: string
  minutes: number
}

/** What Obsidian saw being played. */
export interface History {
  /** When Obsidian began to keep it. */
  since: number
  /** Oldest first. */
  sessions: PlaySession[]
  days: PlayDay[]
}

/** One achievement of a game, as its store describes it. */
export interface Achievement {
  id: string
  name: string
  description?: string
  /** The store's pictures, as https addresses. */
  icon?: string
  iconLocked?: string
  /** The store keeps its name and description secret until it is unlocked. */
  hidden?: boolean
  unlocked: boolean
  /** Missing when the store doesn't say when. */
  unlockedAt?: number
  /** The part of all players who have it, from 0 to 100. */
  rarity?: number
}

/** A game's achievements as they were last read. */
export interface GameAchievements {
  gameId: string
  total: number
  unlocked: number
  achievements: Achievement[]
}

/** How far along one game is, for a page about all of them. */
export interface TrophyGame {
  gameId: string
  unlocked: number
  total: number
  /** When the newest was unlocked, where the store says. */
  lastAt?: number
}

/** Everything unlocked, as the lists kept on this PC have it. */
export interface TrophyOverview {
  games: TrophyGame[]
  /** The newest first. Only those with a date. */
  recent: { gameId: string; achievement: Achievement }[]
}

/** A game's achievements were read again and have changed. */
export interface AchievementsChange {
  gameId: string
  /** Good news to show, when something was unlocked just now. */
  notice?: string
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
  /** `notes` is what the release says about itself, as plain Markdown text. It is never HTML. */
  | { state: 'downloading'; version: string; percent: number; notes?: string }
  | { state: 'ready'; version: string; notes?: string }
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
  /** What is new in this version, and in those skipped on the way to it, as plain Markdown text. */
  versionNotes?: string
  games: Game[]
  running: Record<string, 'starting' | 'running'>
  /** Seconds each open game has been running. The page hears of every further one through onPlayed. */
  played: Record<string, number>
  /** When each of them was opened, by the clock. */
  opened?: Record<string, number>
  measuring?: Measuring
  /** Download progress, 0 to 100, of the tool that measures frames. */
  frameToolInstall?: number
  settings: Settings
  helpers: HelperStatus[]
  storeAccounts: StoreAccount[]
  drives: Drive[]
  /** Games that have closed, but whose closing step, save sync or save backup is still going. */
  tidying: string[]
  scanning: boolean
  /** Stores whose scan failed, with a readable reason. */
  scanErrors: Partial<Record<StoreId, string>>
  /** Problems the check-up found that haven't been put aside. */
  checkupProblems?: number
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
  /** One of these programs is in the library, or the folder is part of a game that is. */
  alreadyIn?: 'exe' | 'folder'
}

/** '', [], 0 and null take away what the user said, so the store's own shows again. */
export type MetaPatch = Partial<
  Pick<
    GameMeta,
    | 'favorite' | 'hidden' | 'collections' | 'title' | 'cover' | 'hero' | 'logo' | 'args' | 'options' | 'savePath'
    | 'developer' | 'description' | 'genres' | 'notes' | 'rating'
  > & { releasedAt: number | null; status: PlayStatus | '' }
>

/** A change to many games at once. */
export interface BulkPatch {
  favorite?: boolean
  hidden?: boolean
  status?: PlayStatus | ''
  addCollection?: string
  removeCollection?: string
}

/** What a change to many games came to. */
export interface BulkResult {
  /** Games that weren't like that already. */
  changed: number
  /** To hand to undoGames. Null when nothing changed. */
  undo: number | null
}

/** What is in a library file, for the user to choose from. */
export interface LibrarySummary {
  savedAt: number
  /** Games it says something about. */
  games: number
  sessions: number
  images: number
  /** Games added by hand, with everything that would be started. */
  programs: { index: number; title: string; exe: string; args: string; exists: boolean }[]
  /** Other games that have launch options. */
  withArgs: number
  /** Parts Obsidian doesn't take from a file. */
  dropped: number
}

export interface LibraryChoice {
  mode: 'merge' | 'replace'
  /** The `index` of each program to add. */
  programs: number[]
  /** Use the launch options of the other games. */
  args: boolean
}

/** How serious a line of the log is. A crash counts as an error. */
export type LogLevel = 'info' | 'warn' | 'error'

/** One line of the log as the console shows it, with names and codes already taken out. */
export interface LogEntry {
  /** Counts up for as long as Obsidian is open, so the page can tell what it already has. */
  id: number
  time: number
  level: LogLevel
  text: string
}

export interface ObsidianApi extends ModsApi {
  getState(): Promise<AppState>
  getTasks(): Promise<Task[]>
  onState(cb: (s: AppState) => void): () => void
  onTasks(cb: (t: Task[]) => void): () => void
  /** Problems that turn up when nothing was being clicked, such as a sync after a game closes. */
  onNotice(cb: (message: string) => void): () => void
  /** About once a second while a game is open: the seconds each open game has been running. */
  onPlayed(cb: (played: Record<string, number>) => void): () => void
  refresh(): Promise<void>
  launch(id: string, skipSetup?: boolean): Promise<void>
  patchGame(id: string, patch: MetaPatch): Promise<void>
  /** Changes all of the games, or none when anything is wrong. */
  patchGames(ids: string[], patch: BulkPatch): Promise<BulkResult>
  /** Takes back the last change to many games, and says how many of them still were as it left them. */
  undoGames(undo: number): Promise<number>
  /** A name that is already in use joins the two collections. */
  renameCollection(from: string, to: string): Promise<void>
  /** The games in it stay in the library. */
  deleteCollection(name: string): Promise<void>
  openFolder(id: string): Promise<void>
  openStorePage(id: string): Promise<void>
  addManual(input: ManualGameInput): Promise<string>
  removeManual(id: string): Promise<void>
  /** Gives a game added by hand another program, which the user has to have picked. */
  setManualExe(id: string, exe: string): Promise<void>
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
  /** Opens a link in the browser. Only one that the release notes Obsidian has shown hold. */
  openNotesLink(url: string): Promise<void>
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
  /** Adds the ones that aren't in the library yet, and returns their ids. */
  importGames(games: { title: string; exe: string }[]): Promise<string[]>
  /** 'maximize' and 'fullscreen' switch it on or off. */
  windowControl(action: 'minimize' | 'maximize' | 'fullscreen' | 'close'): Promise<void>
  isMaximized(): Promise<boolean>
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
  isFullScreen(): Promise<boolean>
  onFullScreenChange(cb: (full: boolean) => void): () => void
  /** The system-wide shortcut was pressed. */
  onOpenPalette(cb: () => void): () => void
  /** Says 'unchanged' when the newest backup already has these saves. */
  backupSaves(id: string): Promise<'made' | 'unchanged'>
  /** Newest first. */
  listSaveBackups(id: string): Promise<SaveBackup[]>
  /** Keeps the current saves as another backup first. */
  restoreSaves(id: string, backupId: string): Promise<void>
  /** Measures the game's save folder, the one found for it, or `folder`, which the user has to have picked. */
  saveFolderInfo(id: string, folder?: string): Promise<SaveFolderInfo>
  openLogs(): Promise<void>
  openDataFolder(): Promise<void>
  /** Puts a description of this copy of Obsidian and its last log lines on the clipboard, without names. */
  copyDiagnostics(): Promise<void>
  /** Asks where to, and writes one cleaned text file about this copy of Obsidian. Sends nothing. False when the user thought better of it. */
  saveProblemReport(): Promise<boolean>
  /** Asks an open game to close, or with `force` ends it. False when it is still open after a few seconds. */
  stopGame(id: string, force: boolean): Promise<boolean>
  /** What was played, or only what is about one game. */
  getHistory(gameId?: string): Promise<History>
  /** Leaves the total playtime of each game as it is. */
  clearHistory(): Promise<void>
  /** Puts a shortcut on the desktop that starts the game. */
  createShortcut(id: string): Promise<void>
  /** A game was asked for from outside the window and couldn't start, so its page should show. */
  onOpenGame(cb: (id: string) => void): () => void
  /** Changes the order of the jobs that are waiting. */
  moveTask(id: string, to: 'first' | 'up' | 'down'): Promise<void>
  pauseAllTasks(): Promise<void>
  /** Queues every update Obsidian can do itself now. `skipped` has the names of the others. */
  updateAll(): Promise<{ queued: number; skipped: string[] }>
  /** Copies of Obsidian's own data, newest first. */
  listDataCopies(): Promise<{ id: string; at: number }[]>
  /** Goes back to one of them and restarts Obsidian. */
  restoreDataCopy(id: string): Promise<void>
  /** Asks where to, and saves the whole library to one file. Null when the user thought better of it. */
  exportLibrary(): Promise<{ skippedImages: number } | null>
  /** Asks for such a file and says what is in it. Nothing is changed yet. */
  readLibraryFile(): Promise<LibrarySummary | null>
  /** Uses the file that was read last, and restarts Obsidian. */
  applyLibraryFile(choice: LibraryChoice): Promise<void>
  /** The last lines of the log, oldest first. */
  getLog(): Promise<LogEntry[]>
  /** Lines written since, a few at a time. */
  onLog(cb: (entries: LogEntry[]) => void): () => void
  /** What the game's store says there is to unlock in it, as last read. Null when that was never known. */
  getAchievements(id: string): Promise<GameAchievements | null>
  onAchievements(cb: (change: AchievementsChange) => void): () => void
  /** All of it at once from what is kept on this PC, without asking any store. */
  getTrophies(): Promise<TrophyOverview>
  /** Looks at Obsidian and the games, or at what Windows says about this PC. Only looks. `again` asks Windows anew. */
  getCheckup(part: CheckPart, again?: boolean): Promise<CheckResult[]>
  /** Puts a finding aside until it changes, or takes that back. */
  dismissCheck(key: string, dismissed: boolean): Promise<void>
  /** Opens a page of Windows' own settings. */
  openWindowsPage(page: WindowsPage): Promise<void>
  /** Says whether the page shows figures about the open game. Nothing is measured for it otherwise. */
  watchReadings(on: boolean): Promise<void>
  onReadings(cb: (of: { gameId: string; readings: Readings }) => void): () => void
  /** Downloads the tool that measures frames from its maker's release, verifies it and starts using it. */
  installFrameTool(): Promise<void>
  removeFrameTool(): Promise<void>
}
