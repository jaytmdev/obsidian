# Obsidian

One library for the PC games you own, on Windows. Obsidian finds what is installed, signs in to your
stores, and installs, starts and keeps track of your games — all from one place.

## Install

Download `Obsidian-Launcher-Setup` from the [latest release](https://github.com/jaytmdev/obsidian/releases/latest) and
run it. The installer isn't signed yet, so Windows may warn about an unknown publisher.

## Features

### Library

- Finds installed Steam, Epic, GOG, Ubisoft, EA, Battle.net and Xbox games with no sign-in, using the art and
  playtime Steam already has. Steam games you own but haven't installed are listed too.
- Adds any other game by its `.exe`, with launch options, a cover and playtime tracking. When the program is gone, the
  game stays and Obsidian asks where it is now.
- Scan a folder of downloaded games and batch-import them into your library. Those you already have are marked.
- Favourites, collections, hidden games, and sorting by last played, date added, last updated, playtime, release date,
  size or your rating, either way round.
- Covers or a list with columns to sort by. The view, the filters and the window are as you left them at the next start.
- Select several games (`Ctrl` or `Shift` and a click) to hide them, or change their status, favourites or collections.
- A play status, a rating and notes for each game. Notes save after a short pause or with `Ctrl S`, and show when a save needs another try.
- Filters by store, genre, installed and play status, which can be saved as a shelf that fills itself.
- Shows which games you own on several stores, and can show each of them once.
- A random game when you can't decide.
- Quick launch (`Ctrl K`), with initials, library search rules and Page Up/Page Down to browse every match. Settings can give it a shortcut that works from any program.
- Closes an open game when you ask, and can end one that won't close.
- Statistics: what you played by day and month, your most played games, and playtime by store and genre.
- Search recorded sessions by game or initials, sort by duration and see combined time for all matches. Earlier history retained only as daily totals stays in the charts.
- Select games in the library to see combined playtime and reported size.
- Desktop shortcuts for games, and your recent games in the menu of Obsidian's taskbar button.

### Search and saved shelves

Choose **More filters** to add an editable example to the library search box. Combine filters with a title or initials. **Save as shelf** keeps the rules and updates the results as your library changes.

| Find | Search |
| --- | --- |
| Highly rated games played for less than two hours | `rating:>=4 hours:<2` |
| Large installed games outside your favourites | `is:installed gb:>=50 -is:favorite` |
| Games from a studio released in a date range | `dev:"North Star" year:>=2020 year:<2025` |
| Games with a reminder in your notes | `notes:"try co-op"` |
| Unplayed games in a collection | `collection:"Weekend" is:unplayed` |

Other filters include `genre:`, `is:notes`, `is:unrated`, `is:update`, `is:missing` and `is:setup`. Prefix a filter with `-` to exclude matches. Numeric comparisons skip unknown values. Sizes use the same units as the library.

### Store integration

- Signs in to Epic, GOG and Amazon to list, install, update, repair, move and uninstall games. The queue can be
  paused and put in another order, and survives a restart.
- Lists the updates your games have. Epic, GOG and Amazon games can be updated all at once, or by themselves.
- Shows reported download amounts and lets you retry failed installs, updates and repairs together.
- Can pause downloads while you play, keeps the PC awake while it works, and shows progress on the taskbar.
- Installs DLC (Epic, GOG), lets you choose a language (GOG), and syncs cloud saves (Epic, GOG).
- Takes over Epic, GOG and Amazon games that are already on disk, without downloading them again.
- Shows download size, space needed and free space before an install starts.
- Shows the Epic, GOG, Amazon and Steam shops inside the app, kept apart from everything else in Obsidian.

### Your data

- Backs up the saves of any game to a folder you choose, by hand or around every play, and restores any of the last
  ten backups. The saves a restore replaces are kept as a backup too.
- Keeps a copy of its own data for each of the last seven days it was used, to go back to from Settings.
- Exports your whole library to one file, and imports it on this or another PC, joined to what is there or in its place.
- Keeps a log on your PC, and can copy diagnostics without names or codes in them. Nothing is sent anywhere.

### Customisation

- Your own cover, banner, logo, name, developer, release date, genres and description for any game, and the store's back
  whenever you want.
- Per-game launch options: environment variables, a program to run before and after, and run as administrator.
- Optional tray icon, notifications and start with Windows.
- Twelve illustrated themes, including Aurora, Rosewood, Graphite and Parchment. Blackout keeps the background pure black.
- Under Settings → Appearance, choose an accent colour or keep the theme default. Accent colours adapt to light and dark surfaces. Ambient glow is optional. Reset appearance restores the Obsidian palette, automatic accent and glow without changing your text or cover size.
- Six languages: English, German, French, Spanish, Italian and Brazilian Portuguese.
- Arrow-key and gamepad navigation, with a menu for every game (`Shift F10`, or Start on a gamepad), and keyboard
  shortcuts. `F1` lists them.
- Full screen (`F11`) with larger covers, for a TV or a gamepad.
- Five text sizes, and support for Windows high contrast.

### Storage

- Storage page showing what fills each drive and which games you haven't played in six months. Filter the table by drive or inactivity to see combined sizes and how many games report a size.

## Epic, GOG and Amazon

These use separate open-source programs: [legendary](https://github.com/legendary-gl/legendary),
[gogdl](https://github.com/Heroic-Games-Launcher/heroic-gogdl) and [nile](https://github.com/imLinguin/nile).
Obsidian doesn't include them. **Set up** on the Accounts page downloads one from its official GitHub releases and checks
its SHA-256 before it can run.

Some GOG games need runtimes such as DirectX, or a setup program of their own. Obsidian lists them before the first
start and runs them together behind one Windows approval. See `src/main/elevate.ts` and
`src/main/stores/gog-setup.ts`.

Cloud saves are copied before they are replaced: Epic's to `saves\epic\<game>\backups` in the data folder. If a GOG
game's saves changed on this PC and in the cloud, Obsidian changes neither until you choose. With automatic sync on, a
failed sync stops the game from starting, because playing on old saves would later overwrite the newer ones. If you
close Obsidian while a game is open, its closing sync and "after" program don't run, and playtime counts only up to then.
GOG's copies go to `gogdl\saves\<game>`.

**End it now** ends only a game's own programs, never a store's app or a browser the game opened.

## Save backups

For games without cloud saves. Choose a backup folder in Settings and the game's save folder on its page. Obsidian may
suggest one, but uses only a folder you have agreed to, and refuses ones that many programs share, such as Documents.
A backup is a plain copy in a folder named after the time in UTC, so you can also copy files back by hand. Links inside a
save folder are not followed. Obsidian never restores by itself, and removing a game leaves its backups. See `src/main/saves.ts`.

## Mods

A game's page has a Mods section once the game is installed. **Mods are other people's code. Obsidian doesn't check
what they do, and you install them at your own risk.** Obsidian itself only copies a mod's files and never runs any of them.

- **From a file**: "Add mod from file" takes a `.zip` you downloaded, for any game. Obsidian looks inside, suggests where
  the files go (the game's own folder when the archive is laid out like the game, or a folder such as `BepInEx\plugins`,
  `Mods` or `Data` that the game already has) and you choose. It can only guess, so check the mod's own instructions.
  Other archive types (`.7z`, `.rar`) have to be unpacked and zipped first.
- **From Thunderstore**: for a game Thunderstore knows, "Browse Thunderstore" lists its packages. Installing one also
  installs what it needs, the mod loader included, each in its newest version, and files go where Thunderstore's own
  rules for the game say. Obsidian installs into the game's folder itself, not into a profile, so this is only offered
  for games whose loader lives there (BepInEx and MelonLoader). Thunderstore gives a size for each package but no
  checksum, so that and the archive's own checksums are what is verified. Obsidian asks Thunderstore for its list of
  games once a day, and for a game's packages when you browse or have some installed.
- **Minecraft, from Modrinth**: a game named Minecraft, Minecraft Launcher or Minecraft: Java Edition gets a Mods section
  of its own. You say where its mods folder is (usually `%APPDATA%\.minecraft\mods`), and which mod loader (Fabric,
  Forge, NeoForge or Quilt) and release of Minecraft you play. Obsidian suggests what the launcher's own files say was
  played last. "Browse Modrinth" then lists mods that fit. Obsidian takes the newest full release of a mod for that
  loader and version, installs the mods it requires too, and keeps a file only when it has the size and SHA-512 Modrinth
  gives. It doesn't install the mod loader itself, and snapshots of Minecraft aren't offered. `.jar` files you put into
  the folder yourself stay as they are.
- **Nexus Mods** isn't built in. Its rules allow a personal API key for testing and personal use only, not in a program
  that is given out to others, so Obsidian first has to be registered with Nexus Mods. Until then, use "Manual download"
  on a mod's page there and add the `.zip` with "Add mod from file".
- A file of the game that a mod replaces is copied away first, and comes back when the mod is turned off or removed.
  Where two mods have the same file, the one installed later is used, and the other's returns when it goes.
- A file that something else changed after a mod wrote it, such as settings you edited or a file the game updated, is
  left as it is and named. If the game's original can't go back because of that, it is kept in a `kept` folder.
- Nothing is changed while the game is open, starting, or being updated, moved or tidied up after.
- Archives are read strictly: no paths out of the game's folder, no links, no names Windows can't hold, no passwords,
  and limits on the number and size of files. Zip64 archives are read, but those split over several files are not.

Obsidian keeps its own copy of each mod's archive, the game's replaced files and the list of what it wrote in
`mods\<game>` in its data folder. Uninstalling a game doesn't remove them. See `src/main/mods`.

## EA, Battle.net and Ubisoft

Obsidian lists the games you own there too, and their own apps install them.

- **EA and Battle.net** need a sign-in on the Accounts page. It happens on the store's own page, in a window with a
  session of its own. Obsidian doesn't read or save your password, and keeps only the list of games (`accounts.json`).
  Neither store has an official way for programs to ask, so this reads what their website and app read, and a change
  on their side can break it. See `src/main/stores/owned.ts`.
- **Ubisoft** needs no sign-in in Obsidian. It reads the list Ubisoft Connect keeps on this PC, so open that app once first.

## Starting a game from outside

`"Obsidian Launcher.exe" --play=<id>` starts a game, with its id written as in a web address. Shortcuts and the taskbar menu
use it. Nothing else can be asked for this way, and Obsidian registers no web links. See `src/main/launch-args.ts`.

## Not included

Wine/Proton, so no Linux or macOS. Xbox games you own but haven't installed: Microsoft only offers a history of
played games, and only to apps registered with it.

## Updates

Obsidian looks for new versions on [GitHub Releases](https://github.com/jaytmdev/obsidian/releases), and installs one
only when you choose to. For making a release, see [docs/RELEASING.md](docs/RELEASING.md).

## Development

### Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run with live reload |
| `npm test` | Unit tests |
| `npm run typecheck` | Type check |
| `npm run smoke` | Drive the built app end to end; screenshots go to `.smoke/` |
| `npm run smoke:packaged` | The same with the packaged app, in a copy that allows it, after checking the safety switches of the real one |
| `npm run dist` | Build the Windows installer into `release/` |

### Layout

- `src/main` — store scanners, launching, job queue, session tracking. `parse.ts` holds the text parsers.
- `src/preload` — the only bridge between the page and the main process.
- `src/renderer` — React interface.
- `src/shared/types.ts` — the types and API both sides use. `i18n.ts` and `locales` beside it hold the texts.

The interface is in English, German, French, Spanish, Brazilian Portuguese and Italian (`src/shared/locales`),
and so are the tray menu, notifications and message boxes. Error messages are in English only.

### Data

Your data is in `%APPDATA%\Obsidian Launcher\obsidian.json`, with a copy from the last start in `obsidian.json.bak`. Covers, banners and logos you choose are copied to the `covers` folder beside it, daily copies of the data are in `backups`, mods and what they replaced are in `mods`, and the log is in `logs`. When and for how long you played is in `history.json`. Set `OBSIDIAN_DATA_DIR` to keep it elsewhere.

An exported library holds your games, collections, notes, ratings, playtime, history and images, but no store sign-ins. It
does hold each game's launch options and save folder, so look through those before you share the file. An import leaves
them out. Desktop shortcuts for games stay on the desktop when Obsidian is uninstalled.

## Name

On screen the app is Obsidian. Its program, data folder and shortcuts are called `Obsidian Launcher`, because the
[Obsidian](https://obsidian.md) notes app already uses the plain name for its own. The two aren't connected.

## Licence

All rights reserved. See [LICENSE](LICENSE).
