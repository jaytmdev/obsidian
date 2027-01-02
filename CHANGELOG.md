# Changelog

What changed in each version of Obsidian, newest first. It is written for the people who use Obsidian:
a release takes its notes from here, and Obsidian shows them under "What's new".

Add a line under **Unreleased** with every change that someone using Obsidian would notice. Releasing
moves those lines under the new version's number. See [docs/RELEASING.md](docs/RELEASING.md).

## Unreleased

## 1.1.12

- Library details and settings, play history, managed artwork, achievements and the unfinished download queue now have stronger on-device recovery. A missing or damaged library or history can recover from its last good mirror or one of up to seven dated copies. Recovered queue items stay paused for you to review. Keep an independent copy on another drive for protection against disk loss.
- The Saves tab now tells you separately when a source or backup folder cannot be checked, and reuses a single backup list for the page and restore dialog. When a configured local save folder is missing but its backups are available, you can restore it.
- New save backups are verified against the actual file contents, including changes that keep the same size and timestamp. Changes during a backup or a damaged modern restore candidate do not silently replace the current saves. A compact index makes listing new backups cheaper; older snapshot folders still work.
- The featured-games row has a dedicated strip for navigation and a clearer current position. Change slides with the keyboard or pointer; automatic movement stays off while a game is running or when Windows requests reduced motion. Theme previews now show how each palette looks on actual launcher controls.
- In Statistics, choose 7, 30 or 90 days or 12 months to see tracked playtime and the games you played most. Compare with an earlier period when enough history exists. Search recent sessions and filter by store and date. Returning from a game puts the focus back on the session you opened.
- On the Trophies page, narrow the game list by store or sort unfinished games by the fewest achievements remaining.
- Windows setup and uninstall have refreshed artwork and clearer guidance about your data. Keep personal files, games and save backups outside the launcher installation folder: setup can replace that folder and uninstall removes it. Obsidian's separate user profile is kept.
- Large libraries do less work while you search, scroll and select games. The library keeps its sort order between searches, the featured row no longer ranks every candidate repeatedly, and looking up a single game no longer rebuilds the whole library.
- Make a shelf that keeps itself current: use `played:7d` for games played in the last seven calendar days, `added:30d` for recent additions, or `played:>90d` for games you haven't played in more than 90 days. These filters are also in **More filters**; save one as a shelf to come back to it.

## 1.1.11

- Mod browsing only shows packages for the current search and offers a retry if it fails.
- Closing the mod file chooser cancels the pending preview, so an installer no longer opens after Cancel.
- Stop confirmations close when a game exits and do not return when the game is opened again.
- Positive status labels, such as those in PC check-up, are easier to read on custom themes.

## 1.1.10

- Game pages show the name alongside custom logos, with larger Play and Stop buttons on wide screens and icons for stats and tabs.
- The launcher tracking tip now lines up with the session panel.
- Wide Settings windows fit more theme previews in a row and highlight the setting you are using.
- Mods now puts its navigation and search above the installation advice.

- Play and Stop now share the same spot on the game page.
- Games without a banner have a shorter header and a shortcut to choose artwork.
- Playtime and other stats are easier to read. When a description is missing, About shows game details and shortcuts to edit them or open the folder.
- Settings uses two columns on wide windows to keep controls close to their labels.
- Switch between installed mods, browsing and updates at the top of Mods.
- Thunderstore packs that only list other mods can now install without putting extra files into your game.
- Returning to the library brings back familiar artwork sooner, and scrolling reuses the covers still in view.
- A new loading screen shows the refreshed Obsidian logo while the library opens. The Windows icon matches it.

## 1.1.9

- **Mods for 39 more games**, Schedule I, and others that use the newer MelonLoader among them. Obsidian puts each mod where MelonLoader
  looks for it, and brings MelonLoader along when a mod forgets to say that it needs it.
- Browsing mods shows picture cards, and you can pick a category and put them in order by downloads, date or rating.
- For a launcher that stays open, choose the game's own program on the game's page under **Manage**. Only the game counts as
  playing then, and not the time in its launcher.
- Pages use the whole width of a large screen.
- The live figures of an open game are there at once when you come back to them, and have their place while they are being read.
- Trophies and Statistics show what they had last right away, and their shape while they load the first time.
- The PC check-up goes by the driver of your real graphics card, and no longer by the small chip inside the processor.

## 1.1.8

- A new look on every page: panels lit in your theme's own colours, larger headings, light from a piece of obsidian behind it all,
  and rows that are easier to read. All themes have it, and Blackout stays black.
- A game's page has a large picture with **Play**, a favourite star and a menu for everything else on it. Below are its figures
  at a glance, and the rest is sorted into **Overview**, **Achievements**, **Mods**, **Saves** and **Manage**.
- Achievements are cards now, with the ones you have unlocked lit up. Show all of them, or only the unlocked or locked ones.
- The top of the library shows several games instead of only the last one you played, and says why: to jump back in, never
  played, recently added, a favourite you haven't opened lately and more. The choice changes every day.
- Covers have a clear **Play** button when you point at them, and a star that stays on your favourites.
- The side bar lists the games you played last. Adding, importing and refreshing are at its foot.
- You can switch on backing up saves before and after playing right where a game's saves are.
- Scrolling through a large library is smoother.
- **Trophies**, a new page in the sidebar: everything you have unlocked in all your games, the newest ones, the games you are
  closest to completing, and each game's progress. It opens at once and needs no connection.
- **Mods**, a new page in the sidebar: the mods of all your games in one list, with a search, updates for one or all of a
  game, and the games you can browse mods for. Pick or drop a .zip file there and choose the game it is for.
- **PC check-up**, a new page in the sidebar: looks at your stores, tools, games, drives and save backups, and at the graphics
  driver, memory and a few Windows settings. It explains what it finds and offers a button that opens the right page. It
  changes nothing by itself, and what you don't mind can be ignored.
- **Save a problem report** in the console writes one text file with the log, what failed and what the check-up found, for when
  you ask someone for help. Names and sign-in codes are taken out. Obsidian sends it nowhere, so read it before you share it.
- Updating a mod that is turned off leaves it off.
- **Performance overlay**: a small window over your game with the figures you choose, such as processor, graphics card and
  memory. It is off until you switch it on under **Settings**, and never touches the game. It shows over borderless and
  windowed games, not over exclusive full screen. For FPS and frame times, Obsidian can download Intel's free PresentMon.
- A game that is open says so in one place: since when, for how long, how it is running, and **Stop**, in the library, on its
  page and in the side bar. Last sessions show the average FPS and the memory used, when those were measured.

## 1.1.7

- What you've done is kept safer. Achievements you unlocked stay unlocked even if a store forgets them, playtime a store
  once reported is remembered, and achievements are part of an exported library. Play history and achievements each keep a
  spare copy for when a file is damaged.
- New icons everywhere, drawn as cut stones in one style. They and the stone in Obsidian's name take the colour of your theme
  and accent, are larger in the side bar and in full screen, and a star you haven't given is hollow.
- **Mods** on a game's page recommends mod managers for more than 200 games, says who makes each one, and opens its
  official page. Obsidian doesn't download or start them.

## 1.1.6

- **Settings** is sorted into groups, with a search that finds a setting by its name, by what it does or by other words for it,
  in your language and in English. Settings that are on or off are switches now, and each change says when it was saved.
- Quick launch (Ctrl K) finds pages, actions and settings too. Games still come first. Start with **>** to see only the rest.
- Changing many games at once, or resetting the appearance, can be taken back: choose **Undo** in the message that
  follows, or press Ctrl Z. Games you have changed again since stay as they are.
- A theme of your own: choose **Custom** under **Settings** and pick four colours. Obsidian works out the rest, keeps
  text readable, and gives you a short code to share the theme with.

## 1.1.5

- Obsidian now tells you above the page when a new version is ready, with what's new in it. Choose
  **Restart to update**, or **Later** to go on with what you were doing.
- A copy that stays open, or in the tray, looks for a new version every few hours instead of only when it starts.
- After an update, Obsidian shows once what's new. You can read it again under **Settings**.
- Playtime is now counted to the second. A game that is open shows a clock for this session, in the library and
  on its page, and its total counts up while you play.
- Obsidian can show the game you are playing on Discord, with its cover and how long it has been open. Switch it on
  under **Settings**; hidden games are never shown.
- A console under **Settings** shows what Obsidian has been doing, line by line, to filter and copy when something goes wrong.
- A game's page lists its achievements for Steam, GOG and Epic games, with how far along you are. Obsidian tells you
  when you unlock one, with a Windows notification for GOG and Epic games. Steam shows its own.
- Mods: add a mod from a .zip file on a game's page, browse and install from Thunderstore for games that use BepInEx or
  MelonLoader, and Minecraft mods from Modrinth. Obsidian keeps the game's own files, so switching a mod off or removing it
  puts them back. Mods are other people's work, installed at your own risk.
- A calmer look: pictures come in softly, artwork runs into the page, progress bars say what they mean, and
  Obsidian stands still while a game is open.
