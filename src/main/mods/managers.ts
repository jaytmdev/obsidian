/**
 * Mod managers Obsidian can point to: who makes them, the page their makers run, and the games each is
 * for. Obsidian never downloads or starts one. The page only ever names a manager, so what the browser
 * is sent to is decided here and nowhere else.
 *
 * To add one: use the maker's own site or repository, never a mirror. Check that the program is still
 * looked after and supports the game, and check each Steam id against Steam's own list. Leave out cheat
 * tools, and games whose online rules forbid mods.
 */
import type { ManagerKind, ModManager, ModManagers } from '../../shared/mods'
import { plainTitle } from './thunderstore'

interface Manager {
  name: string
  maker: string
  kind: ManagerKind
  url: string
  openSource?: true
}

const MANAGERS = {
  // For many games.
  vortex: { name: 'Vortex', maker: 'Nexus Mods', kind: 'many', url: 'https://www.nexusmods.com/site/mods/1', openSource: true },
  mo2: { name: 'Mod Organizer 2', maker: 'Mod Organizer 2 Team', kind: 'profiles', url: 'https://www.modorganizer.org/', openSource: true },
  r2modman: { name: 'r2modman', maker: 'ebkr', kind: 'profiles', url: 'https://thunderstore.io/package/ebkr/r2modman/', openSource: true },
  gale: { name: 'Gale', maker: 'Kesomannen', kind: 'profiles', url: 'https://github.com/Kesomannen/gale', openSource: true },
  reloaded2: { name: 'Reloaded-II', maker: 'Sewer56', kind: 'loader', url: 'https://github.com/Reloaded-Project/Reloaded-II', openSource: true },
  fluffy: { name: 'Fluffy Mod Manager', maker: 'FluffyQuack', kind: 'many', url: 'https://www.nexusmods.com/site/mods/818' },
  curseforge: { name: 'CurseForge', maker: 'Overwolf', kind: 'many', url: 'https://www.curseforge.com/download/app' },
  // For one game or series.
  smapi: { name: 'SMAPI', maker: 'Pathoschild', kind: 'loader', url: 'https://smapi.io/', openSource: true },
  stardrop: { name: 'Stardrop', maker: 'Floogen', kind: 'profiles', url: 'https://github.com/Floogen/Stardrop', openSource: true },
  smm: {
    name: 'Satisfactory Mod Manager', maker: 'Satisfactory Modding', kind: 'single',
    url: 'https://docs.ficsit.app/satisfactory-modding/latest/ForUsers/SatisfactoryModManager.html', openSource: true
  },
  bg3mm: { name: "Baldur's Gate 3 Mod Manager", maker: 'LaughingLeader', kind: 'single', url: 'https://github.com/LaughingLeader/BG3ModManager', openSource: true },
  lumafly: { name: 'Lumafly', maker: 'TheMulhima', kind: 'single', url: 'https://github.com/TheMulhima/Lumafly', openSource: true },
  prism: { name: 'Prism Launcher', maker: 'Prism Launcher', kind: 'launcher', url: 'https://prismlauncher.org/', openSource: true },
  modrinth: { name: 'Modrinth App', maker: 'Modrinth', kind: 'launcher', url: 'https://modrinth.com/app', openSource: true },
  rimsort: { name: 'RimSort', maker: 'RimSort', kind: 'single', url: 'https://github.com/RimSort/RimSort', openSource: true },
  ckan: { name: 'CKAN', maker: 'KSP-CKAN', kind: 'single', url: 'https://github.com/KSP-CKAN/CKAN', openSource: true },
  bsmanager: { name: 'BSManager', maker: 'Zagrios', kind: 'single', url: 'https://github.com/Zagrios/bs-manager', openSource: true },
  irony: { name: 'Irony Mod Manager', maker: 'bcssov', kind: 'launcher', url: 'https://github.com/bcssov/IronyModManager', openSource: true },
  runcher: { name: 'Runcher', maker: 'Frodo45127', kind: 'launcher', url: 'https://github.com/Frodo45127/runcher', openSource: true },
  me3tweaks: { name: 'ME3Tweaks Mod Manager', maker: 'ME3Tweaks', kind: 'single', url: 'https://me3tweaks.com/modmanager/', openSource: true },
  frosty: { name: 'Frosty Mod Manager', maker: 'CadeEvs', kind: 'launcher', url: 'https://github.com/CadeEvs/FrostyToolsuite/releases', openSource: true },
  me3: { name: 'me3', maker: 'garyttierney', kind: 'loader', url: 'https://github.com/garyttierney/me3', openSource: true },
  hedge: { name: 'Hedge Mod Manager', maker: 'hedge-dev', kind: 'single', url: 'https://github.com/hedge-dev/HedgeModManager', openSource: true },
  samm: { name: 'SA Mod Manager', maker: 'X-Hax', kind: 'single', url: 'https://github.com/X-Hax/SA-Mod-Manager', openSource: true },
  shinryu: { name: 'Shin Ryu Mod Manager', maker: 'SRMM Studio', kind: 'single', url: 'https://github.com/SRMM-Studio/ShinRyuModManager', openSource: true },
  overstrike: { name: 'Overstrike', maker: 'Tkachov', kind: 'single', url: 'https://github.com/Tkachov/Overstrike', openSource: true },
  openkh: { name: 'OpenKH', maker: 'OpenKH', kind: 'single', url: 'https://github.com/OpenKH/OpenKh', openSource: true },
  heaven7: { name: '7th Heaven', maker: 'Tsunamods', kind: 'launcher', url: 'https://7thheaven.rocks/', openSource: true },
  junction8: { name: 'Junction VIII', maker: 'Tsunamods', kind: 'launcher', url: 'https://github.com/tsunamods-codes/Junction-VIII', openSource: true },
  olympus: { name: 'Olympus', maker: 'Everest Team', kind: 'single', url: 'https://everestapi.github.io/', openSource: true },
  outerwilds: { name: 'Outer Wilds Mod Manager', maker: 'ow-mods', kind: 'single', url: 'https://outerwildsmods.com/mod-manager/', openSource: true },
  geode: { name: 'Geode', maker: 'Geode Team', kind: 'loader', url: 'https://geode-sdk.org/', openSource: true },
  modfinder: {
    name: 'ModFinder', maker: 'Pathfinder WOTR Modding Community', kind: 'single',
    url: 'https://github.com/Pathfinder-WOTR-Modding-Community/ModFinder', openSource: true
  },
  flightcore: { name: 'FlightCore', maker: 'R2NorthstarTools', kind: 'single', url: 'https://github.com/R2NorthstarTools/FlightCore', openSource: true },
  trios: { name: 'TriOS', maker: 'wispborne', kind: 'launcher', url: 'https://github.com/wispborne/TriOS', openSource: true },
  contentmanager: { name: 'Content Manager', maker: 'x4fab', kind: 'launcher', url: 'https://acstuff.club/app/', openSource: true },
  tmodloader: { name: 'tModLoader', maker: 'TML Team', kind: 'loader', url: 'https://store.steampowered.com/app/1281930/tModLoader/', openSource: true },
  // The makers' own.
  workshop: { name: 'Steam Workshop', maker: 'Valve', kind: 'workshop', url: 'https://steamcommunity.com/workshop/' },
  factorio: { name: 'Factorio Mod Portal', maker: 'Wube Software', kind: 'official', url: 'https://mods.factorio.com/' },
  beamng: { name: 'BeamNG Repository', maker: 'BeamNG', kind: 'official', url: 'https://www.beamng.com/resources/' },
  modhub: { name: 'ModHub', maker: 'GIANTS Software', kind: 'official', url: 'https://www.farming-simulator.com/mods.php' },
  paradoxmods: { name: 'Paradox Mods', maker: 'Paradox Interactive', kind: 'official', url: 'https://mods.paradoxplaza.com/games/cities_skylines_2' }
} as const satisfies Record<string, Manager>

export type ManagerId = keyof typeof MANAGERS

interface Entry {
  title: string
  /** The best fit first. */
  managers: ManagerId[]
  steam: number[]
  gog?: string[]
  /** Other names stores give it. */
  also?: string[]
  /** Another game has the same name, so only a store's id will do. */
  idOnly?: true
  /** It can be played online, where changed files can break the rules. */
  offline?: true
}
type More = Omit<Entry, 'title' | 'managers' | 'steam'>

/** Games that share their managers. */
const group = (managers: ManagerId[], ...games: [title: string, steam: number | number[], more?: More][]): Entry[] =>
  games.map(([title, steam, more]) => ({ title, managers, steam: [steam].flat(), ...more }))

const GAMES: Entry[] = [
  // Bethesda's and those built on them.
  ...group(['mo2', 'vortex'],
    ['The Elder Scrolls V: Skyrim Special Edition', 489830, { gog: ['1711230643'], also: ['The Elder Scrolls V: Skyrim Anniversary Edition'] }],
    ['The Elder Scrolls V: Skyrim VR', 611670],
    ['Fallout 3', [22300, 22370], { gog: ['1454315831'], also: ['Fallout 3: Game of the Year Edition'] }],
    ['Fallout: New Vegas', [22380, 22490], { gog: ['1454587428'], also: ['Fallout: New Vegas Ultimate Edition'] }],
    ['Fallout 4', 377160, { gog: ['1998527297'], also: ['Fallout 4: Game of the Year Edition'] }],
    ['Fallout 4 VR', 611660],
    ['Starfield', 1716740],
    ['The Elder Scrolls IV: Oblivion', [22330, 900883], { gog: ['1458058109'], also: ['The Elder Scrolls IV: Oblivion Game of the Year Edition'] }],
    ['The Elder Scrolls III: Morrowind', 22320, { gog: ['1435828767'], also: ['The Elder Scrolls III: Morrowind Game of the Year Edition'] }],
    ['Enderal: Forgotten Stories', 933480]),
  ...group(['mo2', 'vortex', 'workshop'], ['The Elder Scrolls V: Skyrim', 72850]),
  ...group(['mo2'],
    ['Enderal: Forgotten Stories (Special Edition)', 976620],
    ['The Elder Scrolls IV: Oblivion Remastered', 2623190],
    ['Kingdom Come: Deliverance II', 1771300],
    ['Control Ultimate Edition', 870780, { gog: ['2049187585'] }],
    ['NieR:Automata', 524220]),

  // Handled by Vortex, or by Mod Organizer 2 as well.
  ...group(['vortex', 'mo2'],
    ['The Witcher 3: Wild Hunt', [292030, 499450], {
      gog: ['1207664643', '1207664663', '1495134320', '1640424747'],
      also: ['The Witcher 3: Wild Hunt - Game of the Year Edition', 'The Witcher 3: Wild Hunt - Complete Edition', 'The Witcher 3: Wild Hunt — Remastered']
    }],
    ['The Witcher 2: Assassins of Kings', 20920, { gog: ['1207658930'], also: ['The Witcher 2: Assassins of Kings Enhanced Edition'] }],
    ['The Witcher: Enhanced Edition', 20900, { gog: ['1207658924'], also: ["The Witcher: Enhanced Edition Director's Cut"] }],
    ['Cyberpunk 2077', 1091500, { gog: ['1423049311'] }],
    ["No Man's Sky", 275850, { gog: ['1446213994'] }],
    ['Kingdom Come: Deliverance', 379430, { gog: ['1719198803'] }],
    ['Blade and Sorcery', 629730],
    ['Dragon Age: Origins', [17450, 47810], { gog: ['1949616134'], also: ['Dragon Age: Origins - Ultimate Edition'] }],
    ['Dragon Age II', 1238040, { also: ['Dragon Age II: Ultimate Edition', 'Dragon Age 2'] }],
    ['Vampire: The Masquerade - Bloodlines', 2600, { gog: ['1207659240'] }],
    ['X4: Foundations', 392160, { gog: ['1395669635'] }],
    ['Dark Souls: Prepare to Die Edition', 211420, { offline: true }],
    ['Dark Souls II: Scholar of the First Sin', 335300, { offline: true }]),
  ...group(['vortex'],
    ['Hogwarts Legacy', 990080],
    ['7 Days to Die', 251570],
    ['The Sims 3', 47890],
    ['Code Vein', 678960],
    ['Bloodstained: Ritual of the Night', 692850],
    ['Spyro Reignited Trilogy', 996580],
    ['GreedFall', 606880],
    ['Grim Dawn', 219990],
    ['BATTLETECH', 637090],
    ['Pillars of Eternity II: Deadfire', 560130],
    ['Pathfinder: Kingmaker', 640820, { also: ['Pathfinder: Kingmaker — Enhanced Plus Edition'] }],
    ['STAR WARS Knights of the Old Republic', 32370, { gog: ['1207666283'] }],
    ['STAR WARS Knights of the Old Republic II: The Sith Lords', 208580, { gog: ['1421404581'] }],
    ['Halo: The Master Chief Collection', 976730, { offline: true }]),
  ...group(['modfinder', 'vortex'],
    ['Pathfinder: Wrath of the Righteous', 1184370, { gog: ['1207187357'], also: ['Pathfinder: Wrath of the Righteous - Enhanced Edition'] }]),
  ...group(['curseforge', 'vortex'], ['The Sims 4', 1222670]),

  // Games with a manager of their own.
  ...group(['smapi', 'stardrop', 'vortex'], ['Stardew Valley', 413150, { gog: ['1453375253'] }]),
  ...group(['smm'], ['Satisfactory', 526870]),
  ...group(['bg3mm', 'vortex', 'mo2'], ["Baldur's Gate 3", 1086940, { gog: ['1456460669'] }]),
  ...group(['lumafly'], ['Hollow Knight', 367520]),
  ...group(['prism', 'modrinth', 'curseforge'],
    ['Minecraft', [], { also: ['Minecraft Launcher', 'Minecraft: Java Edition'] }]),
  ...group(['rimsort', 'workshop'], ['RimWorld', 294100]),
  ...group(['ckan'], ['Kerbal Space Program', 220200]),
  ...group(['bsmanager'], ['Beat Saber', 620980]),
  ...group(['olympus'], ['Celeste', 504230]),
  ...group(['outerwilds'], ['Outer Wilds', 753640]),
  ...group(['geode'], ['Geometry Dash', 322170]),
  ...group(['tmodloader'], ['Terraria', 105600]),
  ...group(['contentmanager'], ['Assetto Corsa', 244210]),
  ...group(['trios'], ['Starsector', []]),
  ...group(['heaven7'], ['FINAL FANTASY VII', [39140, 3837340]]),
  ...group(['junction8'], ['FINAL FANTASY VIII', 39150]),
  ...group(['openkh'],
    ['KINGDOM HEARTS -HD 1.5+2.5 ReMIX-', 2552430],
    ['KINGDOM HEARTS HD 2.8 Final Chapter Prologue', 2552440]),
  ...group(['me3tweaks'],
    ['Mass Effect Legendary Edition', 1328670],
    ['Mass Effect', 17460, { also: ['Mass Effect (2007)'] }],
    ['Mass Effect 2', 2362420, { also: ['Mass Effect 2 (2010) Edition'] }],
    ['Mass Effect 3', 1238020, { also: ['Mass Effect 3 (2012 Edition)'], offline: true }]),
  ...group(['frosty'],
    ['Dragon Age Inquisition', 1222690, { offline: true }],
    ['Mass Effect Andromeda', 1238000, { offline: true }],
    ["Mirror's Edge Catalyst", 1233570]),
  ...group(['me3'],
    ['ELDEN RING', 1245620, { offline: true }],
    ['ELDEN RING NIGHTREIGN', 2622380, { offline: true }],
    ['DARK SOULS III', 374320, { offline: true }],
    ['ARMORED CORE VI FIRES OF RUBICON', 1888160, { offline: true }]),
  ...group(['me3', 'vortex', 'mo2'], ['Sekiro: Shadows Die Twice', 814380, { also: ['Sekiro: Shadows Die Twice - GOTY Edition'] }]),
  ...group(['reloaded2'],
    ['Persona 3 Portable', 1809700],
    ['Persona 3 Reload', 2161700],
    ['Persona 4 Golden', 1113000],
    ['Persona 5 Royal', 1687950],
    ['Metaphor: ReFantazio', 2679460],
    ['Shin Megami Tensei V: Vengeance', 1875830]),
  ...group(['hedge'],
    ['Sonic Generations', 71340, { also: ['Sonic Generations Collection'] }],
    ['Sonic Lost World', 329440],
    ['Sonic Forces', 637100],
    ['Sonic Colors: Ultimate', 2055290, { also: ['Sonic Colours: Ultimate'] }],
    ['Sonic Origins', 1794960],
    ['Sonic Frontiers', 1237320],
    ['SONIC X SHADOW GENERATIONS', 2513280]),
  ...group(['samm'],
    ['Sonic Adventure DX', 71250],
    ['Sonic Adventure 2', 213610]),
  ...group(['shinryu'],
    ['Yakuza 0', 638970],
    ["Yakuza 0 Director's Cut", 2988580],
    ['Yakuza Kiwami', [834530, 3717330]],
    ['Yakuza Kiwami 2', [927380, 3717340]],
    ['Yakuza 3 Remastered', 1088710],
    ['Yakuza Kiwami 3', 3937550, { also: ['Yakuza Kiwami 3 & Dark Ties'] }],
    ['Yakuza 4 Remastered', 1105500],
    ['Yakuza 5 Remastered', 1105510],
    ['Yakuza 6: The Song of Life', 1388590],
    ['Yakuza: Like a Dragon', 1235140],
    ['Judgment', 2058180],
    ['Lost Judgment', 2058190],
    ['Like a Dragon Gaiden: The Man Who Erased His Name', 2375550],
    ['Like a Dragon: Infinite Wealth', 2072450],
    ['Like a Dragon: Pirate Yakuza in Hawaii', 3061810]),
  ...group(['overstrike'],
    ["Marvel's Spider-Man Remastered", 1817070],
    ["Marvel's Spider-Man: Miles Morales", 1817190],
    ["Marvel's Spider-Man 2", 2651280],
    ['Ratchet & Clank: Rift Apart', 1895880]),

  // Capcom's, and others Fluffy Mod Manager knows.
  ...group(['fluffy', 'vortex'],
    // GOG sells the games of 1998 and 1999 under the same names.
    ['Resident Evil 2', 883710, { idOnly: true }],
    ['Resident Evil 3', 952060, { idOnly: true }],
    ['Devil May Cry 5', 601150]),
  ...group(['fluffy'],
    ['Resident Evil 4', 2050650, { idOnly: true }],
    ['Resident Evil 7 Biohazard', 418370],
    ['Resident Evil Village', 1196590],
    ['Resident Evil Requiem', 3764200],
    ["Dragon's Dogma 2", 2054970],
    ['Dead Rising Deluxe Remaster', 2527390],
    ['Kunitsu-Gami: Path of the Goddess', 2510710],
    ['Onimusha: Way of the Sword', 2638890],
    ['PRAGMATA', 3357650],
    ['Stellar Blade', 3489700],
    ['FINAL FANTASY XVI', 2515020],
    ['Black Myth: Wukong', 2358720],
    ['SILENT HILL f', 2947440],
    ['SILENT HILL 2', 2124490, { gog: ['1225972913', '2051029707'], idOnly: true }],
    ['Monster Hunter Wilds', 2246340, { offline: true }]),
  ...group(['fluffy', 'mo2'],
    ['Monster Hunter Rise', 1446780, { offline: true }],
    ["Dragon's Dogma: Dark Arisen", 367500, { gog: ['1242384383'] }],
    ['FINAL FANTASY VII REMAKE INTERGRADE', 1462040],
    ['FINAL FANTASY VII REBIRTH', 2909400]),
  ...group(['vortex', 'mo2'], ['Monster Hunter: World', 582010, { offline: true }]),

  // On Thunderstore. Those Obsidian can't install for are also found by Thunderstore's own list.
  ...group(['r2modman', 'gale'],
    ['Lethal Company', 1966720],
    ['R.E.P.O.', 3241660],
    ['PEAK', 3527290],
    ['Content Warning', 2881650],
    ['Risk of Rain 2', 632360],
    ['Risk of Rain Returns', 1337520],
    ['Hades II', 1145350],
    ['Balatro', 2379780],
    ['Schedule I', 3164500],
    ['BONELAB', 1592190],
    ['BONEWORKS', 823500],
    ['GTFO', 493520],
    ['H3VR', 450540, { also: ['Hot Dogs, Horseshoes & Hand Grenades'] }],
    ['Dyson Sphere Program', 1366540],
    ['Core Keeper', 1621690],
    ['Hollow Knight: Silksong', 1030300],
    ['Inscryption', 1092790],
    ['Cult of the Lamb', 1313140],
    ['Outward', 794260, { also: ['Outward Definitive Edition'] }],
    ['Potion Craft', 1210320, { also: ['Potion Craft: Alchemist Simulator'] }],
    ['Timberborn', 1062090],
    ['TCG Card Shop Simulator', 3070070],
    ['ULTRAKILL', 1229490],
    ['Trombone Champ', 1059990],
    ['WEBFISHING', 3146520],
    ['Nine Sols', 1809540],
    ['Shadows of Doubt', 986130],
    ['Sons Of The Forest', 1326470],
    ['The Planet Crafter', 1284190],
    ['DREDGE', 1562430],
    ['Disco Elysium', 632470, { also: ['Disco Elysium - The Final Cut'] }],
    ['Against the Storm', 1336490],
    ['Across the Obelisk', 1385380],
    ['Enter the Gungeon', 311690],
    ['Totally Accurate Battle Simulator', 508440, { also: ['TABS'] }],
    ['Ravenfield', 636480],
    ['Stacklands', 1948280],
    ['Sun Haven', 1432860],
    ['Wildfrost', 1811990],
    ['Monster Train 2', 2742830],
    ['ATLYSS', 2768430],
    ['Erenshor', 2382520],
    ['TaleSpire', 720620],
    ['Astroneer', 361420]),
  ...group(['r2modman', 'gale', 'vortex'], ['Valheim', 892970], ['Palworld', 1623730]),
  ...group(['r2modman', 'gale', 'vortex', 'mo2'], ['Subnautica', 264710], ['Subnautica: Below Zero', 848450]),
  ...group(['r2modman'], ['Brotato', 1942280], ['Dome Keeper', 1637320]),
  ...group(['flightcore', 'r2modman', 'gale'], ['Titanfall 2', 1237970]),

  // Paradox's and Total War's, where the Workshop has the mods and a launcher sorts them.
  ...group(['irony', 'workshop'],
    ['Stellaris', 281990],
    ['Hearts of Iron IV', 394360],
    ['Europa Universalis IV', 236850],
    ['Crusader Kings III', 1158310]),
  ...group(['irony'],
    ['Europa Universalis V', 3450310],
    ['Victoria 3', 529340],
    ['Imperator: Rome', 859580],
    ['Star Trek: Infinite', 1622900]),
  ...group(['runcher', 'workshop'], ['Total War: WARHAMMER III', 1142710]),
  ...group(['runcher'],
    ['Total War: WARHAMMER II', 594570],
    ['Total War: WARHAMMER', 364360],
    ['Total War: ROME II - Emperor Edition', 214950],
    ['Total War: ATTILA', 325610],
    ['Total War: PHARAOH', 1937780],
    ['A Total War Saga: TROY', 1099410]),
  ...group(['runcher', 'vortex'], ['Total War: THREE KINGDOMS', 779340]),

  // The makers' own way.
  ...group(['workshop', 'vortex'],
    ['Mount & Blade II: Bannerlord', 261550],
    ['Kenshi', 233860],
    ['Darkest Dungeon', 262060, { gog: ['1450711444'] }],
    ['Divinity: Original Sin 2', 435150, { also: ['Divinity: Original Sin 2 - Definitive Edition'] }],
    ['XCOM 2', 268500, { gog: ['1482002159'] }],
    ['Starbound', 211820],
    ['Oxygen Not Included', 457140],
    ['Prison Architect', 233450]),
  ...group(['workshop'],
    ['Cities: Skylines', 255710],
    ["Garry's Mod", 4000],
    ['Left 4 Dead 2', 550],
    ['Project Zomboid', 108600],
    ["Sid Meier's Civilization V", 8930],
    ["Sid Meier's Civilization VI", 289070],
    ['Arma 3', 107410],
    ["Don't Starve Together", 322330],
    ['Space Engineers', 244850],
    ['The Binding of Isaac: Rebirth', 250900],
    ['Teardown', 1167630],
    ['People Playground', 1118200],
    ['Tabletop Simulator', 286160],
    ['Euro Truck Simulator 2', 227300],
    ['American Truck Simulator', 270880],
    ['Barotrauma', 602960],
    ['Dwarf Fortress', 975370],
    ['Rain World', 312520],
    ['Slay the Spire', 646570],
    ['Transport Fever 2', 1066780],
    ['Noita', 881100],
    ['Caves of Qud', 333640]),
  ...group(['factorio'], ['Factorio', 427520]),
  ...group(['beamng'], ['BeamNG.drive', 284160]),
  ...group(['modhub'], ['Farming Simulator 25', 2300320], ['Farming Simulator 22', 1248130]),
  ...group(['paradoxmods'], ['Cities: Skylines II', 949230])
]

/**
 * On Thunderstore, but played against others online, where a changed game can be against the rules.
 * Nothing is recommended for these.
 */
const COMPETITIVE = ['Gorilla Tag', 'SOULCALIBUR VI', 'Dread Hunger', 'Bloons TD 6'].map(plainTitle)

type Wanted = { store: string; appId: string; title: string }

/** The entry of a game: by its store's id where the catalogue has one, else by a name that is exactly the same. */
function entryFor(game: Wanted): Entry | undefined {
  const byId = GAMES.find((e) => (game.store === 'steam' ? e.steam.some((id) => String(id) === game.appId) : game.store === 'gog' && e.gog?.includes(game.appId)))
  const title = plainTitle(game.title)
  if (byId || !title) return byId
  // Steam's ids are all known, so a game there with another id is another game, such as a remake.
  return GAMES.find((e) => !e.idOnly && !(game.store === 'steam' && e.steam.length) && [e.title, ...(e.also ?? [])].some((name) => plainTitle(name) === title))
}

/**
 * The managers to recommend for a game. `unsupported` is for one that Thunderstore has mods for but
 * Obsidian can't install: r2modman reads the same list of games from Thunderstore, so it knows it.
 */
export function managersFor(game: Wanted, unsupported: boolean): ModManagers {
  const entry = entryFor(game)
  // The Workshop is only for who has the game on Steam.
  const ids: ManagerId[] = (entry?.managers ?? []).filter((id) => id !== 'workshop' || game.store === 'steam')
  if (unsupported && !ids.includes('r2modman') && !COMPETITIVE.includes(plainTitle(game.title))) ids.push('r2modman')
  return {
    managers: ids.map((id): ModManager => {
      const { url: _, ...shown }: Manager = MANAGERS[id]
      return { id, ...shown }
    }),
    offline: entry?.offline === true
  }
}

/** The page of a manager that is recommended for this game, or null for anything else the page may ask for. */
export function managerPage(game: Wanted, id: unknown): string | null {
  const found = managersFor(game, true).managers.find((m) => m.id === id)
  if (!found) return null
  const steam = found.id === 'workshop' && entryFor(game)?.steam.find((app) => String(app) === game.appId)
  return steam ? `https://steamcommunity.com/app/${steam}/workshop/` : MANAGERS[found.id as ManagerId].url
}

/** For the tests, which check every address and every game. */
export const CATALOGUE = { managers: MANAGERS as Record<string, Manager>, games: GAMES }
