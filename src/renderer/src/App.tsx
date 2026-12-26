import { Eye, EyeOff, HardDrive, Tag } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AppState, Game, ShopId, Task } from '../../shared/types'
import { Icon } from './Icon'
import { AddGame } from './AddGame'
import { ImportGames } from './ImportGames'
import { Detail } from './Detail'
import { setLanguage, t } from './i18n'
import { LibraryPage, type Place } from './LibraryPage'
import { useDirectionalInput } from './nav'
import { AccountsPage, DownloadsPage, SettingsPage, StoragePage } from './pages'
import { Palette } from './Palette'
import { ShopPage } from './Shop'
import { TitleBar } from './TitleBar'
import { AttemptContext, errorText, type Attempt } from './ui'
import { NO_FILTERS, type Filter } from './view'

type Page = 'library' | 'shops' | 'downloads' | 'storage' | 'accounts' | 'settings'

export function App(): ReactNode {
  const [state, setState] = useState<AppState | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [page, setPage] = useState<Page>('library')
  const [openId, setOpenId] = useState<string | null>(null)
  const [overlay, setOverlay] = useState<'palette' | 'add' | 'import' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Each stays until it is dismissed. It may be the only word that saves didn't sync. */
  const [notices, setNotices] = useState<string[]>([])
  // Kept here rather than in the pages, so both last until Obsidian closes.
  const [filter, setFilter] = useState<Filter>({ ...NO_FILTERS, sort: 'recent', shelf: 'all' })
  const [shop, setShop] = useState<ShopId>('epic')
  const main = useRef<HTMLElement>(null)
  const returnTo = useRef<Place | null>(null)

  useEffect(() => {
    // The language is set before React draws the state it came with, so a change shows at once.
    const show = (next: AppState): void => {
      document.documentElement.lang = setLanguage(next.settings.language, next.systemLanguage)
      setState(next)
    }
    const offState = window.obsidian.onState(show)
    const offTasks = window.obsidian.onTasks(setTasks)
    const offNotice = window.obsidian.onNotice((text) => setNotices((all) => (all.includes(text) ? all : [...all, text])))
    void window.obsidian.getState().then(show)
    void window.obsidian.getTasks().then(setTasks)
    return () => {
      offState()
      offTasks()
      offNotice()
    }
  }, [])

  useEffect(() => {
    if (state) document.documentElement.dataset['theme'] = state.settings.theme
  }, [state?.settings.theme])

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

  const back = useCallback(() => {
    if (overlay) setOverlay(null)
    else setOpenId(null)
  }, [overlay])
  useDirectionalInput(back)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        // Any other dialog may hold something half filled in, so it has to be closed first.
        const dialog = document.querySelector('dialog[open]')
        if (e.repeat || (dialog && !dialog.matches('.palette'))) return
        setOverlay((o) => (o === 'palette' ? null : 'palette'))
      } else if (e.key === 'Escape' && !document.querySelector('dialog[open]')) back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [back])

  const collections = useMemo(
    () => [...new Set(state?.games.flatMap((g) => g.collections))].sort((a, b) => a.localeCompare(b)),
    [state?.games]
  )

  if (!state) return null
  const open = state.games.find((g) => g.id === openId)
  const go = (p: Page): void => {
    returnTo.current = null
    setPage(p)
    setOpenId(null)
  }
  const showShelf = (shelf: string): void => {
    setFilter((f) => ({ ...f, shelf }))
    go('library')
  }
  const openGame = (g: Game): void => {
    setOverlay(null)
    if (page === 'library' && !open) returnTo.current = { scrollTop: main.current?.scrollTop ?? 0, gameId: g.id }
    setOpenId(g.id)
  }
  const message = error ?? notices[0] // What was just clicked comes first. The notices wait behind it.
  const pending = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length

  const nav = (p: Page, icon: ReactNode, label: string, badge = 0): ReactNode => (
    <button className="nav" aria-current={page === p ? 'page' : undefined} onClick={() => go(p)}>
      {icon}<span>{label}</span>{badge > 0 && <b className="badge">{badge}</b>}
    </button>
  )
  const shelf = (id: string, icon: ReactNode, label: string): ReactNode => (
    <button key={id} className="nav" aria-current={page === 'library' && filter.shelf === id ? 'page' : undefined} onClick={() => showShelf(id)}>
      {icon}<span>{label}</span>
    </button>
  )

  return (
    <AttemptContext value={attempt}>
      <div className="shell">
        <TitleBar />
        <aside className="side">
          <Icon name="logo" className="brand" label="Obsidian" />
          <small className="nav-label">{t('nav.library')}</small>
          <nav aria-label={t('nav.library')}>
            {shelf('all', <Icon name="library" />, t('nav.allGames'))}
            {shelf('favorites', <Icon name="favorite" />, t('nav.favorites'))}
            {collections.map((c) => shelf(`c:${c}`, <Tag />, c))}
            {(filter.shelf === 'hidden' || state.games.some((g) => g.hidden)) &&
              shelf('hidden', filter.shelf === 'hidden' ? <Eye /> : <EyeOff />, t('nav.hidden'))}
          </nav>
          <small className="nav-label">{t('nav.manage')}</small>
          <nav aria-label={t('nav.manage')} className="side-end">
            {nav('shops', <Icon name="store" />, t('nav.shops'))}
            {nav('downloads', <Icon name="downloads" />, t('nav.downloads'), pending)}
            {nav('storage', <HardDrive />, t('nav.storage'))}
            {nav('accounts', <Icon name="profile" />, t('nav.accounts'))}
            {nav('settings', <Icon name="settings" />, t('nav.settings'))}
            <div className="nav-sep" />
            <button className="nav" onClick={() => setOverlay('add')}><Icon name="add" /><span>{t('nav.addGame')}</span></button>
            <button className="nav" onClick={() => setOverlay('import')}><Icon name="downloads" /><span>{t('import.title')}</span></button>
            <button className="nav" disabled={state.scanning} onClick={() => void attempt(() => window.obsidian.refresh())}>
              <Icon name="refresh" className={state.scanning ? 'spin' : ''} /><span>{state.scanning ? t('nav.refreshing') : t('nav.refresh')}</span>
            </button>
          </nav>
        </aside>

        <main ref={main} key={open ? `game-${open.id}` : page}>
          {open ? (
            <Detail game={open} state={state} task={tasks.find((t) => t.gameId === open.id)} collections={collections} onBack={() => setOpenId(null)} />
          ) : page === 'library' ? (
            <LibraryPage state={state} filter={filter} setFilter={setFilter} returnTo={returnTo.current} onOpen={openGame} onSearch={() => setOverlay('palette')} onAdd={() => setOverlay('add')} />
          ) : page === 'shops' ? (
            <ShopPage shop={shop} onShop={setShop} covered={overlay !== null} />
          ) : page === 'downloads' ? (
            <DownloadsPage tasks={tasks} games={state.games} />
          ) : page === 'storage' ? (
            <StoragePage state={state} onOpen={openGame} />
          ) : page === 'accounts' ? (
            <AccountsPage state={state} />
          ) : (
            <SettingsPage state={state} />
          )}
        </main>

        {message && (
          <div className="toast" role="alert">
            <span>{message}</span>
            <button className="btn small" onClick={() => (error ? setError(null) : setNotices((all) => all.slice(1)))}>{t('app.dismiss')}</button>
          </div>
        )}
        {overlay === 'palette' && <Palette state={state} onOpen={openGame} onClose={() => setOverlay(null)} />}
        {overlay === 'add' && <AddGame onClose={() => setOverlay(null)} onAdded={(id) => { returnTo.current = null; setOverlay(null); setOpenId(id) }} />}
        {overlay === 'import' && <ImportGames onClose={() => setOverlay(null)} onImported={() => { setOverlay(null); void window.obsidian.refresh() }} />}
      </div>
    </AttemptContext>
  )
}
