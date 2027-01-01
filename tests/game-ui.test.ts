import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { DEFAULT_VIEW } from '../src/shared/library-view'
import type { InstalledMod, ModTarget, ModPackage } from '../src/shared/mods'
import type { AppState, Game, SaveBackup, Task } from '../src/shared/types'
import { ContextMenu } from '../src/renderer/src/ContextMenu'
import { Grid, ListHead } from '../src/renderer/src/LibraryPage'
import { menuPlace, nextItem } from '../src/renderer/src/Menu'
import { PadHints } from '../src/renderer/src/PadHints'
import { setPlayed } from '../src/renderer/src/played'
import { formatSession, LivePlaytime } from '../src/renderer/src/Playtime'
import { SelectBar } from '../src/renderer/src/SelectBar'
import { formatReleased, primaryAction, primaryLocked, savesConflict, uninstallLabel, type PrimaryAction } from '../src/renderer/src/Detail'
import { PackageRow } from '../src/renderer/src/BrowseMods'
import { changedDetails, dayText, draftOf, readDay } from '../src/renderer/src/EditDetails'
import { isGameVersion } from '../src/renderer/src/MinecraftSetup'
import { TargetList } from '../src/renderer/src/ModInstallDialog'
import { ModRow } from '../src/renderer/src/Mods'
import { modFacts, needsReading, packageAction, packageFacts, planLines, reportText, targetLabel, targetNotes } from '../src/renderer/src/mods-view'
import { Notes, Rating } from '../src/renderer/src/Notes'
import { CrashScreen, crashDetails } from '../src/renderer/src/ErrorBoundary'
import { canPause } from '../src/renderer/src/pages'
import { folderSize } from '../src/renderer/src/Saves'
import { BackupList } from '../src/renderer/src/SavesDialog'
import { cleanOptions, envProblem, takesArgs } from '../src/renderer/src/GameOptions'
import { defaultLanguage, installOptions, languageName, parentFolder, totalSize } from '../src/renderer/src/InstallDialog'

const game = (extra: Partial<Game> = {}): Game => ({
  id: 'x', store: 'steam', appId: 'x', title: 'X', installed: true, favorite: false, hidden: false,
  collections: [], args: '', options: {}, custom: [], firstSeen: 0, lastPlayed: 0, playtimeMin: 0, playtimeSec: 0, ...extra
})

it('starts with the interface language, then a close relative, then English', () => {
  expect(defaultLanguage(['en-US', 'de-DE', 'fr-FR'], 'de')).toBe('de-DE')
  expect(defaultLanguage(['en-US', 'pt-PT', 'pt-BR'], 'pt-BR')).toBe('pt-BR')
  expect(defaultLanguage(['en-US', 'es-ES'], 'es-MX')).toBe('es-ES')
  expect(defaultLanguage(['de-DE', 'en_US'], 'ja')).toBe('en_US')
  expect(defaultLanguage(['de-DE', 'pl-PL'], 'ja')).toBe('de-DE')
  expect(defaultLanguage([], 'ja')).toBeUndefined()
})

it('does not mix up Traditional and Simplified Chinese', () => {
  expect(defaultLanguage(['zh-Hans', 'zh-Hant'], 'zh-TW')).toBe('zh-Hant')
  expect(defaultLanguage(['zh-Hant', 'zh-Hans'], 'zh-CN')).toBe('zh-Hans')
  // Hong Kong has no entry of its own here, so only the script can decide.
  expect(defaultLanguage(['zh-CN', 'zh-TW'], 'zh-HK')).toBe('zh-TW')
})

it('copes with codes that are not language codes', () => {
  expect(defaultLanguage(['not a code!', 'en-US'], 'also bad!')).toBe('en-US')
  expect(languageName('not a code!', 'en')).toBe('not a code!')
  expect(languageName('de', 'en')).toBe('German')
  expect(languageName('de', 'fr')).toBe('allemand')
  expect(languageName('pt_BR', 'en')).toMatch(/Portuguese.*Brazil/)
})

it('sends only the choices the store offered', () => {
  expect(installOptions({}, undefined, [])).toBeUndefined()
  expect(installOptions({ languages: ['en-US', 'de-DE'] }, 'de-DE', [])).toEqual({ language: 'de-DE' })
  // Unticking everything has to be said, or the store tool would fall back to its own default.
  expect(installOptions({ dlcs: [{ id: '1', title: 'One' }] }, undefined, [])).toEqual({ dlcs: [] })
})

it('adds the chosen DLC to the size, and says when it cannot', () => {
  const dlcs = [{ id: '1', title: 'One', downloadBytes: 5, diskBytes: 7 }, { id: '2', title: 'Two' }]
  const size = { downloadBytes: 100, diskBytes: 200, dlcs }
  expect(totalSize(size, [])).toEqual({ downloadBytes: 100, diskBytes: 200, exact: true })
  expect(totalSize(size, ['1'])).toEqual({ downloadBytes: 105, diskBytes: 207, exact: true })
  expect(totalSize(size, ['1', '2'])).toEqual({ downloadBytes: 105, diskBytes: 207, exact: false })
  expect(totalSize({ downloadBytes: 100 }, []).diskBytes).toBeUndefined()
})

it('finds the folder that holds a game', () => {
  expect(parentFolder('D:\\Games\\Red Harbor')).toBe('D:\\Games')
  expect(parentFolder('D:\\Games\\Red Harbor\\')).toBe('D:\\Games')
  expect(parentFolder('D:\\Red Harbor')).toBe('D:\\')
})

it('names the line that is not a variable', () => {
  expect(envProblem('A=1\r\n\r\n  B=x=y  \nC=')).toBeNull()
  expect(envProblem('A=1\nnonsense')).toContain('"nonsense"')
  expect(envProblem('=1')).toContain('"=1"')
})

it('stores only the options that were set', () => {
  const all = { env: true, runAsAdmin: true }
  expect(cleanOptions({ env: '  \n', before: undefined, runAsAdmin: false, autoSync: false }, all)).toEqual({})
  expect(cleanOptions({ env: ' A=1\n', before: 'C:\\a.bat', after: 'C:\\b.bat', runAsAdmin: true, autoSync: true }, all)).toEqual({
    env: 'A=1', before: 'C:\\a.bat', after: 'C:\\b.bat', runAsAdmin: true, autoSync: true
  })
})

it('clears options that would stop the game from starting', () => {
  const none = { env: false, runAsAdmin: false }
  expect(cleanOptions({ env: 'A=1', runAsAdmin: true, before: 'C:\\a.bat' }, none)).toEqual({ before: 'C:\\a.bat' })
})

it('offers a choice of saves only for a GOG conflict', () => {
  const task = { id: 't', gameId: 'gog:1', title: 'G', kind: 'sync' as const, status: 'failed' as const }
  expect(savesConflict({ ...task, error: "Your saves on this PC and in GOG's cloud are both new, so neither was changed." })).toBe(true)
  expect(savesConflict({ ...task, error: 'This game has no cloud saves.' })).toBe(false)
  expect(savesConflict(undefined)).toBe(false)
})

it('offers the right main button', () => {
  expect(primaryAction(game())).toBe('play')
  expect(primaryAction(game({ setupPending: true }))).toBe('setup')
  expect(primaryAction(game({ installed: false, helper: 'nile', installUri: 'x://' }))).toBe('install')
  expect(primaryAction(game({ installed: false, installUri: 'steam://install/1' }))).toBe('store-install')
  expect(primaryAction(game({ installed: false, store: 'xbox' }))).toBe('none')
})

it('lets a game be played while its job is queued or paused, but starts no second job', () => {
  const task = (status: Task['status']): Task => ({ id: 't', gameId: 'x', title: 'X', kind: 'repair', status })
  const locked = (action: PrimaryAction, open = false): Task['status'][] =>
    (['queued', 'running', 'paused', 'done', 'failed'] as const).filter((s) => primaryLocked(action, open, task(s)))
  expect(locked('play')).toEqual(['running'])
  expect(locked('install')).toEqual(['queued', 'running', 'paused'])
  expect(locked('setup')).toEqual(['queued', 'running', 'paused'])
  expect(locked('play', true)).toHaveLength(5)
  expect(primaryLocked('play', false, undefined)).toBe(false)
})

it('offers Pause only for jobs the queue can stop', () => {
  const kinds = ['install', 'update', 'repair', 'uninstall', 'move', 'sync', 'setup', 'import'] as const
  expect(kinds.filter((kind) => canPause({ kind, status: 'running' }))).toEqual(['install', 'update', 'repair', 'move'])
  expect(kinds.filter((kind) => canPause({ kind, status: 'queued' }))).toEqual(kinds)
  expect(canPause({ kind: 'install', status: 'paused' })).toBe(false)
})

it('says where a game will be uninstalled', () => {
  expect(uninstallLabel(game({ store: 'manual' }))).toBe('Remove from Obsidian')
  expect(uninstallLabel(game({ store: 'gog', helper: 'gogdl' }))).toBe('Uninstall')
  expect(uninstallLabel(game())).toBe('Uninstall in store app')
  for (const store of ['ea', 'battlenet', 'xbox', 'gog'] as const) {
    expect(uninstallLabel(game({ store }))).toBe('Uninstall in Windows Settings')
  }
})

it('offers extra arguments only where they can be passed on', () => {
  expect(takesArgs(game({ store: 'xbox', launchUri: 'shell:x' }))).toBe(false)
  expect(takesArgs(game({ store: 'epic', launchUri: 'x:', helper: 'legendary' }))).toBe(true)
})

it('shows a release day without shifting it, and nothing when unknown', () => {
  const start = formatReleased(Date.UTC(2020, 11, 10))
  expect(start).toBe(formatReleased(Date.UTC(2020, 11, 10, 23, 59)))
  expect(start).toBe('Dec 10, 2020')
  expect(formatReleased(undefined)).toBeNull()
  expect(formatReleased(0)).toBeNull()
})

it('keeps a day the same day in every time zone', () => {
  const before = process.env['TZ']
  try {
    for (const zone of ['Pacific/Kiritimati', 'UTC', 'Pacific/Pago_Pago']) {
      process.env['TZ'] = zone
      expect(new Date(2020, 0, 1).getTimezoneOffset()).toBe({ 'Pacific/Kiritimati': -840, UTC: 0 }[zone] ?? 660)
      for (const day of ['1950-01-01', '1970-01-01', '2020-02-29', '2100-12-31']) {
        const time = readDay(day)!
        expect(time % 86_400_000 + 0).toBe(0)
        expect(dayText(time), zone).toBe(day)
      }
      expect(formatReleased(readDay('2020-12-10')!)).toBe('Dec 10, 2020')
    }
  } finally {
    if (before === undefined) delete process.env['TZ']
    else process.env['TZ'] = before
  }
  expect(readDay('')).toBeNull()
  for (const bad of ['2021-02-30', '1949-12-31', '2101-01-01', 'soon']) expect(readDay(bad)).toBeUndefined()
  expect(dayText(Date.UTC(2020, 0, 1, 15))).toBe('2020-01-01') // Some stores give a time as well.
  expect(formatReleased(0, true)).toBe('Jan 1, 1970')
})

it('saves only the details that were changed', () => {
  const store = draftOf(game({ developer: 'Dev ', description: 'One\r\nTwo', genres: ['RPG', 'rpg'], releasedAt: Date.UTC(2020, 0, 1, 15) }))
  expect(changedDetails(store, { ...store, description: 'One\nTwo' })).toEqual({})
  // Stores write 0 when they don't know. From the user it is a day.
  expect(draftOf(game({ releasedAt: 0 })).released).toBe('')
  expect(draftOf(game({ releasedAt: 0, custom: ['releasedAt'] })).released).toBe('1970-01-01')
  expect(changedDetails(store, { ...store, genres: ['RPG', ' Puzzle'] })).toEqual({ genres: ['RPG', 'Puzzle'] })
  expect(changedDetails(store, { developer: '', released: '', genres: [], description: '' }))
    .toEqual({ developer: '', releasedAt: null, genres: [], description: '' })
})

it('shows notes as plain text', () => {
  const html = renderToStaticMarkup(createElement(Notes, { game: game({ notes: '</textarea><img src=x onerror=alert(1)>' }) }))
  expect(html).toContain('&lt;/textarea&gt;&lt;img src=x')
  expect(html).not.toContain('<img')
})

it('offers a rating as one choice of six', () => {
  const html = renderToStaticMarkup(createElement(Rating, { value: 3, onChange: () => {} }))
  const inputs = html.match(/<input[^>]*>/g)!
  expect(inputs).toHaveLength(6)
  expect(inputs.map((i) => i.includes('checked'))).toEqual([false, false, true, false, false, false])
  expect(html).toContain('aria-label="1 star"')
  expect(html).toContain('No rating')
})

it('lists backups in the order given, and marks those made before a restore', () => {
  const backup = (id: string, day: number, over: Partial<SaveBackup> = {}): SaveBackup =>
    ({ id, at: Date.UTC(2026, 0, day, 12), files: 2, bytes: 3 * 1024 ** 2, beforeRestore: false, ...over })
  const html = renderToStaticMarkup(createElement(BackupList, {
    backups: [backup('c', 3, { files: 1 }), backup('b', 2, { beforeRestore: true }), backup('a', 1)], chosen: 'b', onChoose: () => {}
  }))
  const rows = html.split('<label').slice(1)
  expect(rows.map((row) => /Jan (\d)/.exec(row)?.[1])).toEqual(['3', '2', '1'])
  expect(rows.map((row) => row.includes('Before a restore'))).toEqual([false, true, false])
  expect(rows.map((row) => row.includes('checked'))).toEqual([false, true, false])
  expect(rows[0]).toMatch(/3(\.0)? MB in 1 file</)
  expect(rows[2]).toMatch(/in 2 files</)
})

it('says when a folder was too big to measure', () => {
  expect(folderSize({ bytes: 5 * 1024 ** 3, files: 9, tooBig: true })).toMatch(/^More than 5(\.0)? GB$/)
})

const drawn = (view: 'grid' | 'list', games: Game[], selection: Set<string> | null = null): string =>
  renderToStaticMarkup(createElement(Grid, {
    view, games, state: { running: { open: 'running' }, settings: { coverSize: 168, library: DEFAULT_VIEW } } as unknown as AppState, returnTo: null, selection,
    onPress: () => {}, onMenu: () => {}, onFocus: () => {}
  }))

it('draws covers and rows without a button inside a button, each with a name', () => {
  const games = [game({ favorite: true }), game({ id: 'open', title: 'Y', installed: false })]
  for (const view of ['grid', 'list'] as const) {
    const html = drawn(view, games)
    let depth = 0
    for (const [tag] of html.matchAll(/<\/?button/g)) {
      depth += tag === '<button' ? 1 : -1
      expect(depth).toBeLessThanOrEqual(1)
    }
    expect(html).not.toContain('role="button"')
    const small = html.match(/<button[^>]*(star|play)-btn[^>]*>/g)!
    expect(small).toHaveLength(3)
    for (const tag of small) expect(tag).toMatch(/tabindex="-1".*aria-label="(Play|Favourite|Remove favourite)"|aria-label="(Play|Favourite|Remove favourite)".*tabindex="-1"/i)
    expect(html).toContain('aria-label="X, Steam, Favourite')
    expect(html).toContain('aria-label="Y, Steam, not installed, Playing')
    expect(html).not.toContain('aria-pressed')
  }
  // A running clock on the cover of an open game, which a screen reader is spared. The list has no room for one.
  setPlayed({ open: 3858 })
  expect(drawn('grid', games)).toContain('Playing<span class="play-clock" aria-hidden="true"> 1:04:18</span>')
  expect(drawn('list', games)).not.toContain('play-clock')
  setPlayed({})
  expect(drawn('grid', games)).not.toContain('play-clock')
  // While games are selected a click can't start one.
  const html = drawn('grid', games, new Set(['x']))
  expect(html).not.toMatch(/(star|play)-btn/)
  expect(html.match(/aria-pressed="\w+"/g)).toEqual(['aria-pressed="true"', 'aria-pressed="false"'])
})

it('says in the headings of the list which order is on', () => {
  const head = (reversed: boolean): string[] =>
    renderToStaticMarkup(createElement(ListHead, { filter: { sort: 'size', reversed }, onSort: () => {} })).match(/<button[^>]*>/g)!
  expect(head(false)).toHaveLength(5)
  expect(head(false).filter((tag) => tag.includes('aria-pressed="true"'))).toEqual([expect.stringContaining('aria-label="Size, Normal order"')])
  expect(head(true).filter((tag) => tag.includes('aria-label'))).toEqual([expect.stringContaining('aria-label="Size, Reversed order"')])
})

it('moves through a menu by arrows, ends and first letters', () => {
  const labels = ['Play', 'Details', 'Hide', 'Play status…']
  const from = (at: number, ...keys: string[]): number[] => keys.map((key) => nextItem(labels, at, key))
  expect(from(0, 'ArrowDown', 'ArrowUp', 'Home', 'End')).toEqual([1, 3, 0, 3])
  expect(from(3, 'ArrowDown')).toEqual([0])
  expect(from(-1, 'ArrowDown', 'ArrowUp')).toEqual([0, 3])
  expect(from(0, 'p', 'P', 'h', 'x', ' ', 'Enter', 'ArrowLeft')).toEqual([3, 3, 2, -1, -1, -1, -1])
  expect(from(3, 'p')).toEqual([0])
  expect(nextItem([], -1, 'ArrowDown')).toBe(-1)
})

it('keeps a menu on the screen', () => {
  expect(menuPlace(100, 200, 1000)).toBe(100)
  expect(menuPlace(900, 200, 1000)).toBe(700)
  expect(menuPlace(1300, 200, 1000)).toBe(800) // Asked for under a cover that ends below the window.
  expect(menuPlace(-50, 200, 1000)).toBe(0)
  expect(menuPlace(100, 200, 150)).toBe(0)
})

it('offers in the menu of a game what can be done with it', () => {
  const items = (extra: Partial<Game>, running = false): string[] => {
    const nothing = (): void => {}
    const html = renderToStaticMarkup(createElement(ContextMenu, {
      game: game(extra), running, locked: false, x: 0, y: 0, onOpen: nothing, onUninstall: nothing, onStop: nothing, onCollections: nothing, onStatus: nothing, onClose: nothing
    }))
    expect(html).toContain('aria-label="Options for X"')
    return [...html.matchAll(/role="menuitem"[^>]*>([^<]*)</g)].map((m) => m[1]!)
  }
  const always = ['Details', 'Favourite', 'Hide', 'Collections…', 'Play status…']
  expect(items({})).toEqual(['Play', ...always, 'Store page', 'Create desktop shortcut', 'Uninstall in store app'])
  expect(items({ installed: false })).toEqual([...always, 'Store page'])
  expect(items({ store: 'manual', installPath: 'C:\\X' })).toEqual(['Play', ...always, 'Open folder', 'Create desktop shortcut', 'Remove from Obsidian'])
  expect(items({}, true).slice(0, 3)).toEqual(['Playing', 'Stop', 'Details'])
  expect(items({ store: 'epic', helper: 'legendary', updateAvailable: true }).slice(-3)).toEqual(['Create desktop shortcut', 'Update', 'Uninstall'])
})

it('hints only at gamepad buttons that do something', () => {
  const buttons = (selecting: boolean, undo = false): string[] =>
    [...renderToStaticMarkup(createElement(PadHints, { selecting, undo })).matchAll(/<kbd>([^<]*)</g)].map((m) => m[1]!)
  expect(buttons(false)).toEqual(['A', 'B', 'X', 'Y', 'Start', 'View', 'LB RB'])
  expect(buttons(true)).toEqual(['A', 'B', 'Start', 'View', 'LB RB'])
  expect(buttons(true, true)).toEqual(['A', 'B', 'X', 'Start', 'View', 'LB RB'])
  expect(renderToStaticMarkup(createElement(PadHints, { selecting: true, undo: true }))).toContain('<kbd>X</kbd> Undo')
})

it('turns off what does nothing for the selected games', () => {
  const off = (chosen: Game[], hidden = false): string[] => {
    const nothing = (): void => {}
    const html = renderToStaticMarkup(createElement(SelectBar, { chosen, shown: 2, collections: ['A', 'B'], hidden, onAll: nothing, onInvert: nothing, onNone: nothing, onDone: nothing }))
    expect(html).toContain('role="toolbar"')
    expect(html).toContain(hidden ? '>Unhide<' : '>Hide<')
    return [...html.matchAll(/<button[^>]*disabled=""[^>]*>([^<]*)</g)].map((m) => m[1]!)
  }
  expect(off([])).toEqual(['Add to favourites', 'Remove from favourites', 'Hide', 'Set play status', 'Add to collection', 'Remove from collection', 'Clear selection'])
  expect(off([game({ collections: ['A'] })], true)).toEqual(['Remove from favourites'])
  expect(off([game({ favorite: true }), game()])).toEqual(['Remove from collection', 'Select all'])
})

it('shows a page that works on its own after a crash', () => {
  const html = renderToStaticMarkup(createElement(CrashScreen, { error: new Error('boom') }))
  for (const text of ['Obsidian ran into a problem', 'Reload', 'Copy details', 'aria-label="Minimize"', 'aria-label="Close"']) expect(html).toContain(text)
  expect(html).not.toContain('boom')
  expect(crashDetails(new Error('boom'))).toMatch(/Error: boom\n\s+at /)
  expect(crashDetails('odd')).toBe('odd')
})

it('shows playtime to the second, counting up while the game is open', () => {
  const show = (g: Game): string => renderToStaticMarkup(createElement(LivePlaytime, { game: g }))
  const mine = game({ id: 'mine', playtimeMin: 61, playtimeSec: 3700 })
  const steam = game({ id: 'steam', playtimeMin: 90, playtimeSec: 5400, playtimeFromStore: true })
  expect(show(mine)).toBe('<span class="play-clock">1 h 1 min 40 s</span>')
  expect(show(game({ id: 'new' }))).toBe('<span class="play-clock">Not played</span>')
  // A store says minutes only, so no seconds are made up until Obsidian has some of its own to add.
  expect(show(steam)).toBe('1.5 h')
  setPlayed({ mine: 25, steam: 7 })
  expect(show(mine)).toBe('<span class="play-clock">1 h 2 min 5 s</span>')
  expect(show(steam)).toBe('<span class="play-clock">1 h 30 min 7 s</span>')
  setPlayed({})
  expect(show(mine)).toBe('<span class="play-clock">1 h 1 min 40 s</span>')
  expect([formatSession({ minutes: 1, seconds: 18 }), formatSession({ minutes: 90 })]).toEqual(['18 s', '1.5 h'])
})

const mod = (extra: Partial<InstalledMod> = {}): InstalledMod => ({
  id: 'm', name: 'Cool Mod', source: 'file', enabled: true, files: 3, bytes: 2048, installedAt: 0, unfinished: false, replaced: 0, changed: 0, ...extra
})
const target = (extra: Partial<ModTarget> = {}): ModTarget => ({ folder: '', strip: '', why: 'root', sample: 'Cool.dll', replaces: 0, ...extra })

it('says what is known about a mod, with its version when it has one', () => {
  expect(modFacts(mod())).toBe('From a file · 3 files · 2 kB')
  expect(modFacts(mod({ version: '1.2.0', files: 1, bytes: 5 * 1024 ** 2 }))).toBe('1.2.0 · From a file · 1 file · 5 MB')
})

it('lists a mod with a tick box that is its name, and says what is wrong with it', () => {
  const row = (m: InstalledMod, disabled = false): string =>
    renderToStaticMarkup(createElement(ModRow, { mod: m, disabled, onToggle: () => {}, onRemove: () => {} }))
  const plain = row(mod({ name: '<b>Cool</b>' }))
  expect(plain).toContain('<input type="checkbox" checked=""/>')
  expect(plain).toContain('&lt;b&gt;Cool&lt;/b&gt;') // A mod's name is text, whatever it looks like.
  expect(plain).toContain('aria-label="Remove &lt;b&gt;Cool&lt;/b&gt;"')
  expect(plain).not.toContain('class="warn"')
  expect(plain).not.toContain('Try again')
  expect(row(mod({ enabled: false }))).toContain('<input type="checkbox"/>')
  expect(row(mod(), true).match(/disabled=""/g)).toHaveLength(2)
  expect(row(mod({ replaced: 2 }))).toContain('2 files replaced by mods installed later')
  expect(row(mod({ changed: 1 }))).toContain('<small class="warn">1 file has changed or is missing</small>')
  const cutOff = row(mod({ unfinished: true }))
  expect(cutOff).toContain('Obsidian was cut off')
  expect(cutOff).toContain('Try again')
})

it('tells what a change did to the files of the game, and keeps quiet when it did nothing', () => {
  expect(reportText({ backedUp: 0, changed: [], kept: null })).toBe('')
  expect(needsReading({ backedUp: 3, changed: [], kept: null })).toBe(false)
  expect(reportText({ backedUp: 1, changed: [], kept: null })).toMatch(/^It replaces 1 of the game's files\. Obsidian keeps the original/)
  const left = { backedUp: 0, changed: ['Data/a.pak', 'Mods/b.cfg', 'c.txt', 'd.txt'], kept: 'C:\\Users\\me\\kept' }
  expect(reportText(left)).toBe(
    '4 files were changed by something else, so Obsidian left them as they are: Data\\a.pak, Mods\\b.cfg, c.txt… ' +
    'Copies of what would otherwise have been lost are in C:\\Users\\me\\kept.'
  )
  expect(needsReading(left)).toBe(true)
  expect(needsReading({ backedUp: 0, changed: ['a'], kept: null })).toBe(true)
})

it('describes each place a mod can go', () => {
  expect(targetLabel(target())).toBe("The game's folder itself")
  expect(targetLabel(target({ folder: 'BepInEx/plugins' }))).toBe('BepInEx\\plugins')
  expect(targetNotes(target())).toEqual(['For example: Cool.dll'])
  expect(targetNotes(target({ why: 'layout', strip: 'Cool-1.0', sample: 'BepInEx/plugins/Cool.dll' }))).toEqual([
    'The archive is laid out like the game.', 'Without the folder Cool-1.0 that wraps the archive.', 'For example: BepInEx\\plugins\\Cool.dll'
  ])
  expect(targetNotes(target({ why: 'known', folder: 'Mods', sample: 'Mods/Cool.dll' }))[0]).toBe('The game already has this folder.')
  const list = renderToStaticMarkup(createElement(TargetList, {
    targets: [target({ replaces: 2 }), target({ folder: 'Mods', why: 'chosen', sample: 'Mods/Cool.dll' })], chosen: 1, onChoose: () => {}
  }))
  expect(list).toContain('role="radiogroup"')
  expect(list.match(/type="radio"/g)).toHaveLength(2)
  expect(list).toContain('<small class="warn">Replaces 2 of the game&#x27;s files</small>')
  expect(list.indexOf('checked')).toBeGreaterThan(list.indexOf('Replaces 2'))
})

const found = (extra: Partial<ModPackage> = {}): ModPackage => ({
  id: 'Owner-Cool_Mod', owner: 'Owner', name: 'Cool Mod', version: '2.0.0', description: 'Does <i>cool</i> things', icon: 'https://gcdn.thunderstore.io/i.png',
  downloads: 1234, bytes: 3 * 1024 ** 2, deprecated: false, ...extra
})

it('lists a Thunderstore package with what the button beside it does', () => {
  const row = (p: ModPackage, disabled = false): string =>
    renderToStaticMarkup(createElement(PackageRow, { found: p, disabled, onInstall: () => {} }))
  expect(packageFacts(found())).toBe('by Owner · 2.0.0 · 1,234 downloads · 3 MB')
  expect(packageAction(found())).toBe('install')
  expect(packageAction(found({ installed: '1.9.0' }))).toBe('update')
  expect(packageAction(found({ installed: '2.0.0' }))).toBeNull()
  const plain = row(found())
  expect(plain).toContain('<img src="https://gcdn.thunderstore.io/i.png" alt=""')
  expect(plain).toContain('Does &lt;i&gt;cool&lt;/i&gt; things') // Whatever a package says about itself is text.
  expect(plain).toContain('aria-label="Install: Cool Mod"')
  expect(plain).not.toContain('disabled')
  expect(row(found({ icon: '' }))).toContain('class="package-icon"')
  expect(row(found({ installed: '1.0.0' }))).toContain('>Update to 2.0.0</button>')
  expect(row(found({ installed: '2.0.0' }))).toMatch(/disabled=""[^>]*>Installed<\/button>/)
  expect(row(found({ deprecated: true }))).toContain('<b>Deprecated</b>')
  expect(row(found(), true)).toContain('disabled=""')
})

it('says what a Thunderstore install brings, and what is left as it is', () => {
  expect(planLines({ steps: [
    { id: 'BepInEx-BepInExPack', name: 'BepInExPack', version: '5.4.2100', bytes: 600 * 1024, action: 'keep' },
    { id: 'Owner-Cool_Mod', name: 'Cool Mod', version: '2.0.0', bytes: 2048, action: 'install' }
  ] })).toEqual(['BepInExPack 5.4.2100 · already installed', 'Cool Mod 2.0.0 · 2 kB'])
})

it('offers an update beside a mod that has one', () => {
  const row = renderToStaticMarkup(createElement(ModRow, { mod: mod({ source: 'thunderstore', ref: 'Owner-Cool_Mod', version: '2.0.0' }), disabled: false, update: '2.1.0', onUpdate: () => {}, onToggle: () => {}, onRemove: () => {} }))
  expect(row).toContain('2.0.0 · Thunderstore · 3 files')
  expect(row).toContain('aria-label="Update to 2.1.0: Cool Mod"')
})

it('copes with a site whose list says less about each mod', () => {
  const hit = found({ version: undefined, bytes: undefined })
  expect(packageFacts(hit)).toBe('by Owner · 1,234 downloads')
  expect(packageAction({ ...hit, installed: '1.0.0' })).toBeNull() // Whether it is the newest isn't known here.
  expect(modFacts(mod({ source: 'modrinth', version: '0.5.8+mc1.20.1', files: 1 }))).toBe('0.5.8+mc1.20.1 · Modrinth · 1 file · 2 kB')
})

it('takes a version of Minecraft only as Minecraft writes it', () => {
  for (const good of ['1.21', '1.20.1', ' 1.8.9 ']) expect(isGameVersion(good)).toBe(true)
  for (const bad of ['', '1', '1.20.x', '24w14a', 'latest', '1.20.1-pre1']) expect(isGameVersion(bad)).toBe(false)
})
