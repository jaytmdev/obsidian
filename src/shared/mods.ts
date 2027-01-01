/** What the page and the main process say to each other about mods. */

/** Where a mod came from. */
export type ModSource = 'file' | 'thunderstore' | 'modrinth'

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

/** Something a mod site offers. */
export interface ModPackage {
  /** What the site calls it. */
  id: string
  owner: string
  name: string
  /** The newest version, where the site says so in its list. */
  version?: string
  description: string
  /** An https address, or '' for none. */
  icon: string
  downloads: number
  /** When it last changed. */
  updated?: number
  /** What the site files it under. */
  categories?: string[]
  bytes?: number
  deprecated?: boolean
  /** The version in the game now, if any. */
  installed?: string
}

/** What the packages of a site can be put in order by. Each has the most of it first. */
export const MOD_SORTS = ['downloads', 'updated', 'rated'] as const
export type ModSort = (typeof MOD_SORTS)[number]

/** How many packages a page of results has. */
export const MOD_PAGE = 30

export interface ModPage {
  total: number
  packages: ModPackage[]
  /** Everything the packages for this game are filed under, the most used first, where the site says so. */
  categories?: string[]
  /** When the site was asked, where the answer is kept for a while. */
  at?: number
}

/** What installing something would bring: itself last, after what it needs. */
export interface ModPlan {
  steps: { id: string; name: string; version: string; bytes: number; action: 'install' | 'update' | 'keep' }[]
}

export interface ModBatch extends ModReport {
  /** Names of what was installed or updated. */
  installed: string[]
}

export const MINECRAFT_LOADERS = ['fabric', 'forge', 'neoforge', 'quilt'] as const
export type MinecraftLoader = (typeof MINECRAFT_LOADERS)[number]

/** Where Minecraft's mods go and which ones fit. Only for a game that is Minecraft. */
export interface MinecraftSetup {
  /** The mods folder in use, or null while none is chosen. */
  folder: string | null
  /** Where Minecraft's own launcher keeps mods. */
  usualFolder: string
  loader: MinecraftLoader | null
  /** Such as 1.20.1. */
  gameVersion: string | null
  /** What the launcher's own files say was played last. Only a suggestion. */
  detected: { loader: MinecraftLoader; gameVersion: string } | null
}

/** What a mod manager is, which the page says in a line. */
export type ManagerKind = 'many' | 'profiles' | 'single' | 'loader' | 'launcher' | 'workshop' | 'official'

/** A program or site by someone else that is made for a game's mods. */
export interface ModManager {
  id: string
  name: string
  maker: string
  kind: ManagerKind
  openSource?: true
}

export interface ModManagers {
  /** The best fit first. */
  managers: ModManager[]
  /** The game can be played online, where changed files can break the rules. */
  offline: boolean
}

/** The mods of one game, for the page about all of them. */
export interface GameModList {
  gameId: string
  mods: InstalledMod[]
  /** Why the list can't be read or changed now. */
  problem?: string
}

/** An installed game that a mod site has mods for. */
export interface ModdableGame {
  gameId: string
  site: 'thunderstore' | 'modrinth'
  /** As ThunderstoreGame has it. */
  unsupported?: ThunderstoreGame['unsupported']
}

export interface ModsApi {
  /** The mod managers to recommend for a game. `unsupported` when Thunderstore has mods for it that Obsidian can't install. */
  modManagers(gameId: string, unsupported: boolean): Promise<ModManagers>
  /** Opens the page of its makers in the browser. Only for a manager that is recommended for the game. */
  openModManager(gameId: string, managerId: string): Promise<void>
  /** Every installed game that has mods from Obsidian. Reads only what is on this PC. */
  allMods(): Promise<GameModList[]>
  /** Which installed games the mod sites know. Asks Thunderstore for its list of games when the last one is old. */
  moddableGames(): Promise<ModdableGame[]>
  /** Asks for a .zip file before the game is known. Null when the user thought better of it. */
  pickModFile(): Promise<string | null>
  /** The same for a file that was dropped on the page. */
  dropModFile(file: File): Promise<string>
  /** What is in such a file, and where it could go in this game. */
  previewMod(gameId: string, file: string): Promise<ModPreview>
  /** Null when the game isn't Minecraft. */
  minecraftSetup(gameId: string): Promise<MinecraftSetup | null>
  /** `folder` is the usual one, or one the user picked. */
  setMinecraft(gameId: string, choice: { folder: string; loader: MinecraftLoader; gameVersion: string }): Promise<MinecraftSetup>
  /** Mods on Modrinth that fit the chosen loader and version. */
  modrinthSearch(gameId: string, query: string, page: number, sort?: ModSort): Promise<ModPage>
  modrinthPlan(gameId: string, projectId: string): Promise<ModPlan>
  modrinthInstall(gameId: string, projectId: string): Promise<ModBatch>
  modrinthUpdates(gameId: string): Promise<Record<string, string>>
  /** Null when Thunderstore has nothing for this game. */
  thunderstoreGame(gameId: string): Promise<ThunderstoreGame | null>
  /** One page of packages. `refresh` asks Thunderstore anew. */
  thunderstoreSearch(gameId: string, query: string, page: number, refresh?: boolean, sort?: ModSort, category?: string): Promise<ModPage>
  thunderstorePlan(gameId: string, packageId: string): Promise<ModPlan>
  /** Installs a package with everything it needs, or updates it. */
  thunderstoreInstall(gameId: string, packageId: string): Promise<ModBatch>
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
