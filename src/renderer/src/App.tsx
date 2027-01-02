import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { CheckAction } from '../../shared/checkup'
import { FIRST_COLOURS, themeCode } from '../../shared/custom-theme'
import { applyAppearance, applyPlaying, isPlaying } from './appearance'
import { DEFAULT_VIEW } from '../../shared/library-view'
import type { AppState, Game, SavedFilter, ShopId, Task } from '../../shared/types'
import { Icon } from './Icon'
import { AddGame } from './AddGame'
import { Atmosphere } from './Atmosphere'
import { RenameCollection } from './Collections'
import { CheckupPage } from './CheckupPage'
import { ConsolePage } from './Console'
import { ImportGames } from './ImportGames'
import { CustomColoursContext } from './CustomTheme'
import { Detail } from './Detail'
import { CrashScreen } from './ErrorBoundary'
import { pressOnCover } from './focused'
import { formatTag, setLanguage, t } from './i18n'
import { KeysDialog } from './KeysDialog'
import { NameShelf } from './LibraryDialogs'
import { LibraryPage, type Place } from './LibraryPage'
import { Logo } from './Logo'
import { Menu, menuSpot } from './Menu'
import { ModsPage } from './ModsPage'
import { openMenu, topDialog, useDirectionalInput, type PageAction } from './nav'
import { PadHints } from './PadHints'
import { WhatsNew } from './ReleaseNotes'
import { AccountsPage, DownloadsPage, StoragePage } from './pages'
import { Palette } from './Palette'
import { PlayingNow } from './PlayingStatus'
import type { Command } from './commands'
import type { SettingId } from './settings-list'
import { SettingsPage } from './SettingsPage'
import { ShopPage } from './Shop'
import { isTyping, matchShortcut, mayRun, PAGES, SIDEBAR, type Covering, type PageId, type ShortcutId } from './shortcuts'
import { StatsPage } from './StatsPage'
import { setPlayed } from './played'
import { TitleBar } from './TitleBar'
import { TrophiesPage } from './TrophiesPage'
import { UpdateBanner } from './UpdateBanner'
import { bannerVersion, restartBlock, versionNews } from './update-notice'
import { Art, AttemptContext, Confirm, errorText, Notice, NoticeContext, UndoContext, type Attempt, type UndoOffer } from './ui'
import { useKeptView } from './kept-view'
import { captureReturnPlace } from './return-to'
import { copiesOf, knownShelf, NO_FILTERS, pickRandom, seedFilter, sortGames, type Filter } from './view'
import { Welcome } from './Welcome'

type Page = PageId

/** The slowest double click Windows can be set to is 900 ms. */
const DOUBLE_CLICK_MS = 900
/** Games in the side bar. The stylesheet shows fewer in a low window. */
const RECENTS = 5

/** What is open over the page, if anything. */
function covering(): Covering {
  if (openMenu()) return 'other'
  const dialog = topDialog()
  if (!dialog) return null
  return dialog.matches('.palette') ? 'palette' : dialog.matches('.keys') ? 'help' : 'other'
}

export function App(): ReactNode {
  const [state, setState] = useState<AppState | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [page, setPage] = useState<Page>('library')
  const [openId, setOpenId] = useState<string | null>(null)
  /** The console takes the place of the Settings page, which it is opened from. 'left' until another page is chosen. */
  const [consoleView, setConsoleView] = useState<'closed' | 'open' | 'left'>('closed')
  /** A setting chosen in quick launch, until Settings has shown it. */
  const [goal, setGoal] = useState<SettingId | null>(null)
  const [overlay, setOverlay] = useState<'palette' | 'add' | 'import' | 'welcome' | 'help' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Each stays until it is dismissed. It may be the only word that saves didn't sync. */
  const [notices, setNotices] = useState<string[]>([])
  /** Good news. A new one gets a new number, and with it its full time on screen. */
  const [done, setDone] = useState<{ id: number; text: string } | null>(null)
  /** What can be taken back. Apart from the good news, so that none of it takes this one's place. */
  const [offer, setOffer] = useState<{ id: number; text: string; undo: () => Promise<string> } | null>(null)
  const [broken, setBroken] = useState<{ error: unknown } | null>(null)
  // Kept here rather than in the pages, so both last until Obsidian closes.
  const [filter, setFilter] = useState<Filter>({ ...DEFAULT_VIEW, query: '' })
  /** Games picked to be changed together, or null when that is off. */
  const [selection, setSelection] = useState<Set<string> | null>(null)
  const [shop, setShop] = useState<ShopId>('epic')
  /** What is being done with a collection in the sidebar. */
  const [collection, setCollection] = useState<{ name: string; x: number; y: number; step: 'menu' | 'rename' | 'delete' } | null>(null)
  /** The same for a shelf made from filters. */
  const [smart, setSmart] = useState<{ id: string; x: number; y: number; step: 'menu' | 'rename' | 'delete' } | null>(null)
  /** The shelf to move to once the collection that had the focus has changed its name, or is gone. */
  const [nextShelf, setNextShelf] = useState<string | null>(null)
  /** Full screen, where everything is larger and there is no title bar. */
  const [big, setBig] = useState(false)
  const [padUsed, setPadUsed] = useState(false)
  /** The version of Obsidian whose banner was put off with "Later". */
  const [later, setLater] = useState<string | null>(null)
  /** The release notes that are open. */
  const [news, setNews] = useState<{ version: string; notes: string } | null>(null)
  const main = useRef<HTMLElement>(null)
  const returnTo = useRef<Place | null>(null)
  /** When a game was last opened, by performance.now(). */
  const openedAt = useRef(-Infinity)
  /** The shelf Obsidian opened on, until it is clear whether its collection still exists. */
  const firstShelf = useRef<string | null>(null)
  const seeded = useRef(false)
  const lastSurprise = useRef<string | undefined>(undefined)

  useEffect(() => {
    // The language is set before React draws the state it came with, so a change shows at once.
    const show = (next: AppState): void => {
      const lang = setLanguage(next.settings.language, next.systemLanguage)
      // Setting even the same one makes the browser look over the style of the whole page.
      if (document.documentElement.lang !== lang) document.documentElement.lang = lang
      if (!seeded.current) {
        seeded.current = true
        const seed = seedFilter(next.settings.library, null, next.settings.savedFilters)
        firstShelf.current = seed.shelf
        setFilter(seed)
      }
      setPlayed(next.played)
      setState(next)
    }
    const offState = window.obsidian.onState(show)
    const offPlayed = window.obsidian.onPlayed(setPlayed)
    const offTasks = window.obsidian.onTasks(setTasks)
    const offNotice = window.obsidian.onNotice((text) => setNotices((all) => (all.includes(text) ? all : [...all, text])))
    const offOpenGame = window.obsidian.onOpenGame((id) => {
      returnTo.current = null
      setOpenId(id)
    })
    window.obsidian.getState().then((first) => {
      show(first)
      if (!first.settings.welcomed) setOverlay('welcome')
      const told = versionNews(first)
      if (told === 'show' && first.versionNotes) setNews({ version: first.version, notes: first.versionNotes })
      // Kept at once, so that the notes come up a single time even if Obsidian closes while they are open.
      if (told) window.obsidian.updateSettings({ seenVersion: first.version }).catch((err: unknown) => setError(errorText(err)))
    }).catch((err: unknown) => setBroken({ error: err }))
    void window.obsidian.getTasks().then(setTasks)
    const offBig = window.obsidian.onFullScreenChange(setBig)
    void window.obsidian.isFullScreen().then(setBig)
    const offPalette = window.obsidian.onOpenPalette(() => {
      if (!covering()) setOverlay('palette')
    })
    return () => {
      offState()
      offPlayed()
      offTasks()
      offNotice()
      offOpenGame()
      offBig()
      offPalette()
    }
  }, [])

  useKeptView(filter, state?.settings.library, (err) => setError(errorText(err)))

  // The first scan has to finish before a collection can be missed, and a store that can't be read may hold its games.
  useEffect(() => {
    const first = firstShelf.current
    if (!state || first === null || state.scanning || Object.keys(state.scanErrors).length) return
    firstShelf.current = null
    const known = knownShelf(first, state.games.flatMap((g) => g.collections), state.settings.savedFilters)
    setFilter((f) => (f.shelf === first && known !== first ? { ...f, shelf: known } : f))
  }, [state])

  useEffect(() => {
    if (page !== 'library' || openId) setSelection(null)
  }, [page, openId])

  // By what they are, as the state comes anew with every change.
  const customKey = state?.settings.customTheme && themeCode(state.settings.customTheme)
  useLayoutEffect(() => {
    if (state) applyAppearance(document.documentElement, state.settings)
  }, [state?.settings.theme, state?.settings.accent, state?.settings.ambient, customKey])

  // By whether, not by which: the state comes anew with every change, and the page is only told when this one does.
  const playing = !!state && isPlaying(state.running)
  useLayoutEffect(() => applyPlaying(document.documentElement, playing), [playing])

  useEffect(() => {
    if (nextShelf === null) return
    // Unless something else has been clicked since.
    if (document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-shelf="${CSS.escape(nextShelf)}"]`)?.focus()
    setNextShelf(null)
  }, [nextShelf])

  const attempt = useCallback<Attempt>(async (action) => {
    setError(null) // Not once it is done: a slow action would then clear errors that came up meanwhile.
    try {
      await action()
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    }
  }, [])

  const notice = useCallback((text: string) => setDone((last) => ({ id: (last?.id ?? 0) + 1, text })), [])
  const clearGoal = useCallback(() => setGoal(null), [])
  const clearDone = useCallback(() => setDone(null), [])
  const offerUndo = useCallback<UndoOffer>((text, undo) => setOffer((last) => ({ id: (last?.id ?? 0) + 1, text, undo })), [])
  const clearOffer = useCallback(() => setOffer(null), [])
  const takeBack = (): void => {
    if (!offer) return
    setOffer(null) // At once, so that it is done only once.
    void attempt(async () => notice(await offer.undo()))
  }
  // An achievement unlocked in an open game is good news, and goes away by itself like the rest of it.
  useEffect(() => window.obsidian.onAchievements((change) => { if (change.notice) notice(change.notice) }), [notice])

  const closeCollection = useCallback(() => setCollection((c) => (c?.step === 'menu' ? null : c)), [])
  const closeSmart = useCallback(() => setSmart((s) => (s?.step === 'menu' ? null : s)), [])

  const leaveConsole = useCallback(() => setConsoleView((view) => (view === 'open' ? 'left' : view)), [])
  const back = useCallback(() => {
    if (overlay) setOverlay(null)
    else if (selection) setSelection(null)
    else if (openId !== null) setOpenId(null)
    else leaveConsole()
  }, [overlay, selection, openId, leaveConsole])
  /** X plays nothing while games are selected or in Settings, so there it takes back what was just done. */
  const padUndoes = !!offer && (selection !== null || (page === 'settings' && openId === null))
  const run = (action: ShortcutId | PageAction): void => {
    if (!state) return // Nothing below exists yet.
    const reachable = PAGES.find((p) => action === `page-${p}`)
    if (reachable) go(reachable)
    else if (action === 'preferences') go('settings')
    else if (action === 'palette') setOverlay((o) => (o === 'palette' ? null : 'palette'))
    else if (action === 'help') setOverlay((o) => (o === 'help' ? null : 'help'))
    else if (action === 'undo') takeBack()
    else if (action === 'refresh') void (state.scanning || attempt(() => window.obsidian.refresh()))
    else if (action === 'fullscreen') toggleBig()
    else if (action === 'console') {
      const showing = consoleView === 'open' && page === 'settings' && !open
      go('settings')
      setConsoleView(showing ? 'left' : 'open')
    } else if (action === 'search') {
      flushSync(() => go('library')) // The box may be on a page that isn't drawn yet.
      document.querySelector<HTMLInputElement>('.search input')?.select()
    } else if (action === 'play') {
      if (!pressOnCover('.play-btn') && open?.installed && !open.setupPending && !state.running[open.id]) void attempt(() => window.obsidian.launch(open.id))
    } else if (action === 'favorite') {
      if (!pressOnCover('.star-btn') && open) void attempt(() => window.obsidian.patchGame(open.id, { favorite: !open.favorite }))
    } else {
      const step = action === 'next' ? 1 : SIDEBAR.length - 1
      flushSync(() => go(SIDEBAR[(SIDEBAR.indexOf(page) + step) % SIDEBAR.length]!))
      // What had the focus has gone. Moving on from the sidebar beats starting at the title bar.
      document.querySelector<HTMLElement>('.side [aria-current]')?.focus()
    }
  }
  const latestRun = useRef(run)
  const latestPad = useRef<typeof run>(run)
  useEffect(() => {
    latestRun.current = run
    latestPad.current = (action) => run(action === 'play' && padUndoes ? 'undo' : action)
  })
  const onPadAction = useCallback((action: PageAction) => latestPad.current(action), [])
  useDirectionalInput(back, onPadAction, setPadUsed)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const shortcut = e.defaultPrevented ? null : matchShortcut(e, isTyping(e.target))
      if (shortcut) {
        e.preventDefault()
        if (mayRun(shortcut, e, covering())) latestRun.current(shortcut)
        // An open list of choices closes by itself.
      } else if (e.key === 'Escape' && !document.querySelector('dialog[open], select:open')) back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [back])

  const collections = useMemo(
    () => [...new Set(state?.games.flatMap((g) => g.collections))].sort((a, b) => a.localeCompare(b)),
    [state?.games]
  )

  const copies = useMemo(() => copiesOf(state?.games ?? []), [state?.games])

  const locale = formatTag()
  const recents = useMemo(
    () => sortGames(state?.games.filter((g) => !g.hidden && g.lastPlayed > 0) ?? [], 'recent').slice(0, RECENTS),
    [state?.games, locale]
  )

  const open = openId == null ? undefined : state?.games.find((g) => g.id === openId)
  const gameOpen = open !== undefined
  const openGame = useCallback((g: Game): void => {
    setOverlay(null)
    openedAt.current = performance.now()
    if (!gameOpen) returnTo.current = captureReturnPlace(main.current, g.id)
    setOpenId(g.id)
    setConsoleView((view) => (view === 'left' ? 'closed' : view)) // Coming back from the game is not coming back from the console.
  }, [gameOpen])

  if (!state) return broken
    ? <CrashScreen error={broken.error} />
    : <div className="launch-screen" role="status" aria-busy="true"><Logo label={t('checkup.name.app')} /></div>
  const go = (p: Page): void => {
    returnTo.current = null
    setPage(p)
    setOpenId(null)
    setConsoleView('closed')
  }
  /** The second half of a double click on a game lands on the page it opened, on whatever is there. */
  const dropDoubleClick = (e: MouseEvent): void => {
    if (!open || e.detail < 2 || performance.now() - openedAt.current > DOUBLE_CLICK_MS) return
    e.preventDefault()
    e.stopPropagation()
  }
  const showShelf = (shelf: string): void => {
    // A shelf made from filters starts with none in the bar, which would narrow it down further.
    setFilter((f) => ({ ...f, ...(shelf.startsWith('s:') ? NO_FILTERS : {}), shelf }))
    go('library')
  }
  const toggleBig = (): void => void attempt(() => window.obsidian.windowControl('fullscreen'))
  /** However it closes, the welcome doesn't come back by itself. */
  const leaveWelcome = (): void => {
    setOverlay(null)
    if (!state.settings.welcomed) void attempt(() => window.obsidian.updateSettings({ welcomed: true }))
  }
  /** Follows the collection that is showing when it changes its name, or is gone. */
  const followShelf = (from: string, to: string): void => {
    setFilter((f) => (f.shelf === from ? { ...f, shelf: to } : f))
    setNextShelf(to)
  }
  const { savedFilters } = state.settings
  /** These go together with the collection. */
  const basedOn = (name: string): SavedFilter[] => savedFilters.filter((s) => s.collection === name)
  const deleteCollection = (name: string): void => {
    const shelves = basedOn(name).map((s) => `s:${s.id}`)
    void attempt(() => window.obsidian.deleteCollection(name)).then((ok) => {
      if (!ok) return
      followShelf(`c:${name}`, 'all')
      setFilter((f) => (shelves.includes(f.shelf) ? { ...f, shelf: 'all' } : f))
    })
  }
  const saveShelves = (list: SavedFilter[]): Promise<void> => window.obsidian.updateSettings({ savedFilters: list })
  const addShelf = async (name: string): Promise<void> => {
    const { query, store, installed, genre, status, duplicates, shelf } = filter
    const id = crypto.randomUUID()
    await saveShelves([...savedFilters, {
      id, name, query: query.trim(), store, installed, genre, status, duplicates,
      collection: shelf.startsWith('c:') ? shelf.slice(2) : '', favorites: shelf === 'favorites'
    }])
    showShelf(`s:${id}`)
    setNextShelf(`s:${id}`)
  }
  const deleteShelf = (id: string): void =>
    void attempt(() => saveShelves(savedFilters.filter((s) => s.id !== id))).then((ok) => ok && followShelf(`s:${id}`, 'all'))
  const surprise = (shown: Game[]): void => {
    const game = pickRandom(shown, lastSurprise.current, Math.random, state.running)
    if (!game) return
    lastSurprise.current = game.id
    openGame(game)
  }
  /** What was chosen in quick launch besides games. */
  const runCommand = (command: Command): void => {
    setOverlay(null)
    if (command.kind === 'setting') {
      go('settings')
      setGoal(command.setting)
    } else if (command.kind === 'page') {
      flushSync(() => go(command.page))
      document.querySelector<HTMLElement>('.side [aria-current]')?.focus() // What had the focus before has gone.
    } else {
      switch (command.action) {
        case 'addGame': return setOverlay('add')
        case 'importGames': return setOverlay('import')
        case 'help': return setOverlay('help')
        case 'random': return surprise(state.games.filter((g) => !g.hidden))
        case 'refresh': case 'fullscreen': return run(command.action)
        case 'console':
          go('settings')
          return setConsoleView('open')
        case 'updates':
          go('settings')
          setGoal('updates') // Where the answer shows.
          setLater(null)
          // One that is on its way or ready needs no looking for, and a copy that can't look says so there.
          if (['idle', 'current', 'failed'].includes(update.state)) void attempt(() => window.obsidian.checkForUpdate())
      }
    }
  }
  /** The button beside a finding of the check-up. Windows' own pages open in Windows. */
  const followCheck = (action: CheckAction): void => {
    if (action.kind === 'page') go(action.page)
    else if (action.kind === 'setting') {
      go('settings')
      setGoal(action.setting)
    } else if (action.kind === 'windows') void attempt(() => window.obsidian.openWindowsPage(action.page))
    else {
      const game = state.games.find((g) => g.id === action.gameId)
      if (game) openGame(game)
    }
  }
  const message = error ?? notices[0] // What was just clicked comes first. The notices wait behind it.
  const update = state.update
  const offered = bannerVersion(update, later)
  const showNotes = (of: 'update' | 'version'): void => {
    if (of === 'version' && state.versionNotes) setNews({ version: state.version, notes: state.versionNotes })
    if (of === 'update' && update.state === 'ready' && update.notes) setNews({ version: update.version, notes: update.notes })
  }
  const pending = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length

  /** `dot` says what is waiting on that page, when something is. */
  const nav = (p: Page, icon: ReactNode, label: string, badge = 0, dot = ''): ReactNode => (
    <button className="nav" aria-current={page === p ? 'page' : undefined} onClick={() => go(p)}>
      {icon}<span>{label}</span>{badge > 0 && <b className="badge">{badge}</b>}
      {dot && <b className="badge dot" role="img" aria-label={dot} title={dot} />}
    </button>
  )
  /** Its name only shows when pointed at, except in full screen, where there is room below the picture. */
  const tool = (icon: ReactNode, label: string, act: () => void, off = false): ReactNode => (
    <button className="nav" disabled={off} {...(big ? {} : { 'aria-label': label, title: label })} onClick={act}>{icon}{big && <span>{label}</span>}</button>
  )
  const shelf = (id: string, icon: ReactNode, label: string): ReactNode => (
    <button key={id} className="nav" data-shelf={id} aria-current={page === 'library' && filter.shelf === id ? 'page' : undefined} onClick={() => showShelf(id)}>
      {icon}<span>{label}</span>
    </button>
  )
  const collectionShelf = (name: string): ReactNode => {
    const options = (e: MouseEvent): void => {
      e.preventDefault()
      setCollection({ name, ...menuSpot(e), step: 'menu' })
    }
    return (
      <div key={`c:${name}`} className="shelf" onContextMenu={options}>
        {shelf(`c:${name}`, <Icon name="tag" />, name)}
        <button className="shelf-more" aria-haspopup="menu" aria-label={t('collection.options', { name })} onClick={options}><Icon name="more" /></button>
      </div>
    )
  }

  const smartShelf = ({ id, name }: SavedFilter): ReactNode => {
    const options = (e: MouseEvent): void => {
      e.preventDefault()
      setSmart({ id, ...menuSpot(e), step: 'menu' })
    }
    return (
      <div key={`s:${id}`} className="shelf" onContextMenu={options}>
        {shelf(`s:${id}`, <Icon name="filter" />, name)}
        <button className="shelf-more" aria-haspopup="menu" aria-label={t('collection.options', { name })} onClick={options}><Icon name="more" /></button>
      </div>
    )
  }
  const smartNow = smart && savedFilters.find((s) => s.id === smart.id)

  return (
    <AttemptContext value={attempt}><NoticeContext value={notice}><UndoContext value={offerUndo}><CustomColoursContext value={state.settings.customTheme ?? FIRST_COLOURS}>
      <div className="shell" data-big={big || undefined}>
        <Atmosphere />
        {!big && <TitleBar />}
        <aside className="side">
          {big && <button className="nav big-exit" onClick={toggleBig}><Icon name="windowed" /><span>{t('big.exit')}</span></button>}
          <Logo label={t('checkup.name.app')} />
          <small className="nav-label">{t('nav.library')}</small>
          <nav aria-label={t('nav.library')}>
            {shelf('all', <Icon name="library" />, t('nav.allGames'))}
            {shelf('favorites', <Icon name="favorite" />, t('nav.favorites'))}
            {collections.map(collectionShelf)}
            {savedFilters.map(smartShelf)}
            {(filter.shelf === 'hidden' || state.games.some((g) => g.hidden)) &&
              shelf('hidden', filter.shelf === 'hidden' ? <Icon name="visible" /> : <Icon name="hidden" />, t('nav.hidden'))}
          </nav>
          {recents.length > 0 && !big && (
            <>
              <small className="nav-label">{t('nav.recent')}</small>
              <nav className="recents" aria-label={t('nav.recent')}>
                {recents.map((g) => (
                  <button key={g.id} className={state.running[g.id] ? 'nav on' : 'nav'} onClick={() => openGame(g)}>
                    <Art className="thumb" src={g.cover} title="" /><span>{g.title}</span>
                  </button>
                ))}
              </nav>
            </>
          )}
          <small className="nav-label">{t('game.play')}</small>
          <nav aria-label={t('game.play')} className="pages">
            {nav('trophies', <Icon name="trophy" />, t('nav.trophies'))}
            {nav('mods', <Icon name="mods" />, t('nav.mods'))}
            {nav('stats', <Icon name="stats" />, t('nav.stats'))}
          </nav>
          <small className="nav-label">{t('nav.manage')}</small>
          <nav aria-label={t('nav.manage')} className="pages">
            {nav('shops', <Icon name="store" />, t('nav.shops'))}
            {nav('downloads', <Icon name="downloads" />, t('nav.downloads'), pending)}
            {nav('storage', <Icon name="storage" />, t('nav.storage'))}
            {nav('checkup', <Icon name="checkup" />, t('nav.checkup'), state.checkupProblems)}
            {nav('accounts', <Icon name="profile" />, t('nav.accounts'))}
            {nav('settings', <Icon name="settings" />, t('nav.settings'), 0, update.state === 'ready' ? t('banner.dot') : '')}
          </nav>
          <div className="side-foot">
            <PlayingNow state={state} onOpen={openGame} />
            <div className="side-end">
              <button className="nav wide" aria-label={t('nav.addGame')} title={t('nav.addGame')} onClick={() => setOverlay('add')}><Icon name="add" /><span>{t('nav.addGame')}</span></button>
              {tool(<Icon name="import" />, t('import.title'), () => setOverlay('import'))}
              {tool(
                <Icon name="refresh" className={state.scanning ? 'spin' : ''} />, state.scanning ? t('nav.refreshing') : t('nav.refresh'),
                () => void attempt(() => window.obsidian.refresh()), state.scanning
              )}
              {!big && tool(<Icon name="fullscreen" />, t('big.enter'), toggleBig)}
            </div>
          </div>
        </aside>

        {offered !== null && (
          <UpdateBanner
            version={offered}
            block={restartBlock(state, tasks)}
            onNotes={update.state === 'ready' && update.notes ? () => showNotes('update') : undefined}
            onLater={() => setLater(offered)}
          />
        )}
        <main ref={main} className={open ? 'with-tabs' : undefined} key={open ? `game-${open.id}` : consoleView === 'open' ? 'console' : page} onClickCapture={dropDoubleClick}>
          {open ? (
            <Detail game={open} state={state} task={tasks.find((t) => t.gameId === open.id)} collections={collections} copies={copies} onOpen={openGame} onBack={() => setOpenId(null)} onSettings={() => go('settings')} />
          ) : page === 'library' ? (
            <LibraryPage state={state} tasks={tasks} filter={filter} setFilter={setFilter} returnTo={returnTo.current} onOpen={openGame} onSearch={() => setOverlay('palette')} onAdd={() => setOverlay('add')} collections={collections} copies={copies} selection={selection} setSelection={setSelection} onAccounts={() => go('accounts')} onImport={() => setOverlay('import')} onSurprise={surprise} onSaveShelf={addShelf} />
          ) : page === 'shops' ? (
            <ShopPage shop={shop} onShop={setShop} covered={overlay !== null || collection !== null || smart !== null || news !== null} />
          ) : page === 'downloads' ? (
            <DownloadsPage tasks={tasks} games={state.games} running={state.running} />
          ) : page === 'storage' ? (
            <StoragePage state={state} returnTo={returnTo.current} onOpen={openGame} />
          ) : page === 'stats' ? (
            <StatsPage state={state} returnTo={returnTo.current} onOpen={openGame} />
          ) : page === 'trophies' ? (
            <TrophiesPage state={state} returnTo={returnTo.current} onOpen={openGame} />
          ) : page === 'mods' ? (
            <ModsPage state={state} tasks={tasks} returnTo={returnTo.current} onOpen={openGame} />
          ) : page === 'checkup' ? (
            <CheckupPage state={state} onAction={followCheck} />
          ) : page === 'accounts' ? (
            <AccountsPage state={state} />
          ) : consoleView === 'open' ? (
            <ConsolePage onBack={leaveConsole} />
          ) : (
            <SettingsPage state={state} big={big} onBig={toggleBig} onKeys={() => setOverlay('help')} onWelcome={() => setOverlay('welcome')} fromConsole={consoleView === 'left'} onConsole={() => setConsoleView('open')} onUpdateCheck={() => setLater(null)} onNotes={showNotes} goal={goal} onGoal={clearGoal} />
          )}
        </main>
        {padUsed && <PadHints selecting={selection !== null} undo={padUndoes} />}

        <div className="toasts">
          {/* Always there, as screen readers only read out changes to something they already know. */}
          <div role="status">{done && <Notice key={done.id} text={done.text} onDone={clearDone} />}</div>
          <div role="status">{offer && <Notice key={offer.id} text={offer.text} onDone={clearOffer} onUndo={takeBack} />}</div>
          {message && (
            <div className="toast" role="alert">
              <span>{message}</span>
              <button className="btn small" onClick={() => (error ? setError(null) : setNotices((all) => all.slice(1)))}>{t('app.dismiss')}</button>
            </div>
          )}
        </div>
        {collection?.step === 'menu' && (
          <Menu x={collection.x} y={collection.y} label={collection.name} onClose={closeCollection}>
            <button role="menuitem" onClick={() => setCollection({ ...collection, step: 'rename' })}>{t('collection.rename')}</button>
            <button role="menuitem" onClick={() => setCollection({ ...collection, step: 'delete' })}>{t('collection.delete')}</button>
          </Menu>
        )}
        {collection?.step === 'rename' && (
          <RenameCollection
            name={collection.name}
            collections={collections}
            onRenamed={(to) => followShelf(`c:${collection.name}`, `c:${to}`)}
            onClose={() => setCollection(null)}
          />
        )}
        {collection?.step === 'delete' && (
          <Confirm
            title={t('collection.deleteTitle', { name: collection.name })}
            body={[
              t('collection.deleteBody'),
              basedOn(collection.name).length > 0 && t('collection.deleteSmart', { names: basedOn(collection.name).map((s) => s.name).join(', ') })
            ].filter(Boolean).join(' ')}
            action={t('collection.delete')}
            onConfirm={() => deleteCollection(collection.name)}
            onClose={() => setCollection(null)}
          />
        )}
        {smart?.step === 'menu' && smartNow && (
          <Menu x={smart.x} y={smart.y} label={smartNow.name} onClose={closeSmart}>
            <button role="menuitem" onClick={() => setSmart({ ...smart, step: 'rename' })}>{t('smart.rename')}</button>
            <button role="menuitem" onClick={() => setSmart({ ...smart, step: 'delete' })}>{t('smart.delete')}</button>
          </Menu>
        )}
        {smart?.step === 'rename' && smartNow && (
          <NameShelf
            title={t('collection.renameTitle', { name: smartNow.name })}
            name={smartNow.name}
            action={t('smart.rename')}
            onSave={(name) => saveShelves(savedFilters.map((s) => (s.id === smart.id ? { ...s, name } : s)))}
            onClose={() => setSmart(null)}
          />
        )}
        {smart?.step === 'delete' && smartNow && (
          <Confirm
            title={t('smart.deleteTitle', { name: smartNow.name })}
            body={t('smart.deleteBody')}
            action={t('smart.delete')}
            onConfirm={() => deleteShelf(smart.id)}
            onClose={() => setSmart(null)}
          />
        )}
        {overlay === 'palette' && <Palette state={state} big={big} onOpen={openGame} onCommand={runCommand} onClose={() => setOverlay(null)} />}
        {overlay === 'help' && <KeysDialog onClose={() => setOverlay(null)} />}
        {overlay === 'welcome' && (
          <Welcome
            state={state}
            onClose={leaveWelcome}
            onAccounts={() => { leaveWelcome(); go('accounts') }}
            onImport={() => { leaveWelcome(); setOverlay('import') }}
          />
        )}
        {news && <WhatsNew version={news.version} notes={news.notes} onClose={() => setNews(null)} />}
        {overlay === 'add' && <AddGame onClose={() => setOverlay(null)} onAdded={(id) => { returnTo.current = null; setOverlay(null); setOpenId(id) }} />}
        {overlay === 'import' && <ImportGames onClose={() => setOverlay(null)} onImported={(count) => { setOverlay(null); notice(count ? t('notice.imported', { count }) : t('import.nothingNew')); void window.obsidian.refresh() }} />}
      </div>
    </CustomColoursContext></UndoContext></NoticeContext></AttemptContext>
  )
}
