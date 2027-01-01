/** What the page and the main process say to each other about mods. */

/** Where a mod came from. */
export type ModSource = 'file' | 'thunderstore'

export interface InstalledMod {
  id: string
  name: string
  version?: string
  source: ModSource
  /** What its source calls it. */
  ref?: string
  enabled: boolean
  files: number
  bytes: number
  installedAt: number
  /** Turning it on or off, or installing it, was cut short. Doing that again puts it right. */
  unfinished: boolean
  /** Files of it that a mod installed later has its own copy of, which is the one in the game. */
  replaced: number
  /** Files of it that are missing or have another size now. */
  changed: number
}

/** One place a mod's files could go. */
export interface ModTarget {
  /** Inside the game's folder, with forward slashes. Empty for the game's folder itself. */
  folder: string
  /** A folder in the archive that is left out, as it only wraps the rest. Empty for none. */
  strip: string
  /** Why it is offered: the archive is laid out like the game, the game has such a folder, or neither. */
  why: 'layout' | 'known' | 'root' | 'chosen'
  /** Where the first file would end up, inside the game's folder. */
  sample: string
  /** Files of the game that it would take the place of. */
  replaces: number
}

/** What is in an archive the user picked, before anything is installed. */
export interface ModPreview {
  /** The archive's full path. */
  file: string
  name: string
  version?: string
  files: number
  bytes: number
  /** The most likely first. */
  targets: ModTarget[]
}

export interface ModChoice {
  name: string
  folder: string
  strip: string
}

/** What happened to the game's files. */
export interface ModReport {
  /** Files of the game that were put aside, and come back when the mod goes. */
  backedUp: number
  /** Files that something else changed, so Obsidian left them as they are. Inside the game's folder. */
  changed: string[]
  /** The folder that now holds copies of what Obsidian would otherwise have lost, if any. */
  kept: string | null
}

export interface ModList {
  /** In the order they were installed. Where two have the same file, the later one's is used. */
  mods: InstalledMod[]
  /** The folder used last time, for the next mod. */
  folder: string | null
}

/** The Thunderstore community of a game. */
export interface ThunderstoreGame {
  community: string
  name: string
  /**
   * Set when Obsidian can't install its packages: the game uses a mod loader Obsidian doesn't set up,
   * has rules Obsidian doesn't know, or its program isn't where Thunderstore expects it.
   */
  unsupported?: 'loader' | 'rules' | 'folder'
}

export interface ThunderstorePackage {
  /** Owner-Name */
  id: string
  owner: string
  name: string
  version: string
  description: string
  /** An https address, or '' for none. */
  icon: string
  downloads: number
  bytes: number
  deprecated: boolean
  /** The version in the game now, if any. */
  installed?: string
}

/** How many packages a page of results has. */
export const THUNDERSTORE_PAGE = 30

export interface ThunderstorePage {
  total: number
  packages: ThunderstorePackage[]
  /** When Thunderstore was asked. */
  at: number
}

/** What installing a package would bring: itself last, after what it needs. */
export interface ThunderstorePlan {
  steps: { id: string; name: string; version: string; bytes: number; action: 'install' | 'update' | 'keep' }[]
}

export interface ThunderstoreResult extends ModReport {
  /** Names of the packages that were installed or updated. */
  installed: string[]
}

export interface ModsApi {
  /** Null when Thunderstore has nothing for this game. */
  thunderstoreGame(gameId: string): Promise<ThunderstoreGame | null>
  /** One page of packages, the most downloaded first. `refresh` asks Thunderstore anew. */
  thunderstoreSearch(gameId: string, query: string, page: number, refresh?: boolean): Promise<ThunderstorePage>
  thunderstorePlan(gameId: string, packageId: string): Promise<ThunderstorePlan>
  /** Installs a package with everything it needs, or updates it. */
  thunderstoreInstall(gameId: string, packageId: string): Promise<ThunderstoreResult>
  /** Newer versions of installed packages, by the id of the mod. */
  thunderstoreUpdates(gameId: string): Promise<Record<string, string>>
  listMods(gameId: string): Promise<ModList>
  /** Asks for a .zip file and says what is in it. Null when the user thought better of it. */
  pickMod(gameId: string): Promise<ModPreview | null>
  /** The same archive again for a folder the user picked, which has to be inside the game's. */
  modTarget(gameId: string, file: string, folder: string): Promise<ModTarget>
  installMod(gameId: string, file: string, choice: ModChoice): Promise<ModReport>
  /** Takes the mod's files out of the game, or puts them back. */
  enableMod(gameId: string, modId: string, enabled: boolean): Promise<ModReport>
  removeMod(gameId: string, modId: string): Promise<ModReport>
}
