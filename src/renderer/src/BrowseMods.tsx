import { useEffect, useState, type ReactNode } from 'react'
import { MOD_PAGE, MOD_SORTS, type ModBatch, type ModPackage, type ModPage, type ModPlan, type ModReport, type ModSort } from '../../shared/mods'
import { formatDateTime, t, type Key } from './i18n'
import { Icon } from './Icon'
import { packageAction, packageFacts, planLines } from './mods-view'
import { Waiting } from './kit'
import { Pager } from './Pager'
import { Dialog, errorText } from './ui'

/** Long enough that a word being typed isn't searched for letter by letter. */
const TYPING_MS = 300

/** A site that mods can be looked for on and installed from. */
export interface ModSite {
  title: string
  /** Shown while the site is being asked. */
  loading: string
  /** What installing from it does, for the user to agree to. */
  planBody: string
  search(asked: { query: string; page: number; refresh: boolean; sort: ModSort; category: string }): Promise<ModPage>
  plan(id: string): Promise<ModPlan>
  install(id: string): Promise<ModBatch>
}

const SORTS = { downloads: 'mods.browse.sortDownloads', updated: 'sort.updated', rated: 'mods.browse.sortRated' } as const satisfies Record<ModSort, Key>
/** More than this is no help on a card. */
const TAGS = 3

/** One thing a site offers, with the button that installs or updates it. */
export function PackageRow(props: { found: ModPackage; disabled: boolean; onInstall: () => void }): ReactNode {
  const { found, disabled, onInstall } = props
  const action = packageAction(found)
  const [broken, setBroken] = useState(false)
  const label = action === 'update' ? t('mods.update', { version: found.version ?? '' }) : action ? t('mods.install') : t('mods.browse.installed')
  return (
    <li>
      <span className="package-art" aria-hidden="true">
        {found.icon && !broken
          // Behind it is the same picture again, as most are square and would leave the sides empty.
          ? <><img src={found.icon} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} /><img src={found.icon} alt="" loading="lazy" decoding="async" draggable={false} /></>
          : <span className="package-icon"><Icon name="mods" /></span>}
      </span>
      <span className="grow">
        {found.name}
        {found.deprecated && <b>{t('mods.browse.deprecated')}</b>}
        <small>{packageFacts(found)}</small>
        <small>{found.description}</small>
      </span>
      {!!found.categories?.length && <span className="package-tags">{found.categories.slice(0, TAGS).map((tag) => <i key={tag}>{tag}</i>)}</span>}
      <button className="btn small" disabled={disabled || !action} aria-label={`${label}: ${found.name}`} onClick={onInstall}>{label}</button>
    </li>
  )
}

interface Props {
  site: ModSite
  /** The game is open, or something is working on it. */
  locked: boolean
  /** Something was installed, so the list of mods has changed. */
  onInstalled: (names: string[], report: ModReport) => void
  onClose: () => void
}

interface SearchRequest {
  query: string
  page: number
  round: number
  refresh: boolean
  sort: ModSort
  category: string
}

type SearchReply = { asked: SearchRequest } & ({ result: ModPage } | { error: string })

/** Lets the user look through what a site has for a game, and install something with what it needs. */
export function BrowseMods({ site, locked, onInstalled, onClose }: Props): ReactNode {
  const [query, setQuery] = useState('')
  const [asked, setAsked] = useState<SearchRequest>({ query: '', page: 0, round: 0, refresh: false, sort: 'downloads', category: '' })
  const [reply, setReply] = useState<SearchReply | null>(null)
  const [categories, setCategories] = useState<string[]>([])
  // The previous page is not an answer to the filters on screen, even during the typing delay.
  const shown = reply?.asked === asked && query === asked.query ? reply : null
  const result = shown && 'result' in shown ? shown.result : null
  const searchError = shown && 'error' in shown ? shown.error : null
  const loading = !shown
  const [busy, setBusy] = useState(false)
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const [plan, setPlan] = useState<{ found: ModPackage; plan: ModPlan } | null>(null)

  useEffect(() => {
    if (query === asked.query) return
    const timer = setTimeout(() => setAsked((a) => ({ ...a, query, page: 0, refresh: false })), TYPING_MS)
    return () => clearTimeout(timer)
  }, [query, asked.query])
  useEffect(() => {
    let current = true
    site.search(asked).then(
      (page) => {
        if (!current) return
        setCategories(page.categories ?? [])
        // A refresh can leave us past the last page when results have been removed.
        const last = Math.max(0, Math.ceil(page.total / MOD_PAGE) - 1)
        if (asked.page > last) {
          setAsked((a) => a === asked ? { ...a, page: last, refresh: false } : a)
          return
        }
        setReply({ asked, result: page })
      },
      (err) => {
        if (current) setReply({ asked, error: errorText(err) })
      }
    )
    return () => { current = false }
  }, [asked]) // Not the site, which is the same for as long as this dialog is open.

  const again = (refresh = false): void => setAsked((a) => ({ ...a, round: a.round + 1, refresh }))
  const work = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorText(err))
    }
    setBusy(false)
  }
  const choose = (found: ModPackage): Promise<void> => work(async () => setPlan({ found, plan: await site.plan(found.id) }))
  const install = (found: ModPackage): Promise<void> =>
    work(async () => {
      try {
        const { installed, ...report } = await site.install(found.id)
        onInstalled(installed, report)
      } finally {
        again() // Part of it may be in the game even when the rest failed.
      }
    })

  return (
    <Dialog title={site.title} className="browse-mods" onClose={() => !busy && onClose()}>
      <h2>{site.title}</h2>
      <div className="row wrap">
        <input
          type="search" className="grow" autoFocus maxLength={200} spellCheck={false} value={query} disabled={busy}
          aria-label={t('mods.browse.search')} placeholder={t('mods.browse.searchHint')}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!!categories.length && (
          <select aria-label={t('mods.browse.category')} value={asked.category} disabled={busy} onChange={(e) => setAsked((a) => ({ ...a, category: e.target.value, page: 0, refresh: false }))}>
            <option value="">{t('mods.browse.allCategories')}</option>
            {categories.map((c) => <option key={c}>{c}</option>)}
          </select>
        )}
        <select aria-label={t('library.sortBy')} value={asked.sort} disabled={busy} onChange={(e) => setAsked((a) => ({ ...a, sort: e.target.value as ModSort, page: 0, refresh: false }))}>
          {MOD_SORTS.map((s) => <option key={s} value={s}>{t(SORTS[s])}</option>)}
        </select>
        <button className="btn" disabled={busy || loading} onClick={() => again(true)}>{t('mods.browse.refresh')}</button>
      </div>
      <p className="hint" role="status">
        {busy ? t('mods.browse.working')
          : loading ? site.loading
          : result && [
            t('mods.browse.count', { count: result.total }), result.at !== undefined && t('mods.browse.asOf', { when: formatDateTime(result.at) })
          ].filter(Boolean).join(' · ')}
      </p>
      {error && <p className="notice" role="alert">{error}</p>}
      {searchError !== null && (
        <div className="row wrap">
          <p className="notice" role="alert">{searchError}</p>
          <button className="btn small" disabled={busy} onClick={() => again(asked.refresh)}>{t('common.tryAgain')}</button>
        </div>
      )}
      {result && result.packages.length > 0 && (
        <ul className="packages">
          {result.packages.map((found) => (
            <PackageRow key={found.id} found={found} disabled={busy || locked} onInstall={() => void choose(found)} />
          ))}
        </ul>
      )}
      {!result && loading && <Waiting className="packages" count={8} />}
      {result && !loading && !result.total && <p className="hint">{t('mods.browse.none')}</p>}
      {result && !busy && (
        <Pager start={asked.page * MOD_PAGE} size={MOD_PAGE} count={result.total}
          jump={(start) => setAsked((a) => ({ ...a, page: Math.floor(start / MOD_PAGE), refresh: false }))} />
      )}
      <p className="hint">{t('mods.risk')}</p>
      <div className="row end">
        <button className="btn" disabled={busy} onClick={onClose}>{t('common.close')}</button>
      </div>
      {plan && (
        <Dialog title={t('mods.browse.planTitle', { name: plan.found.name })} onClose={() => setPlan(null)}>
          <h2>{t('mods.browse.planTitle', { name: plan.found.name })}</h2>
          <p>{site.planBody}</p>
          <ul className="plan">{planLines(plan.plan).map((line) => <li key={line}>{line}</li>)}</ul>
          <p className="hint">{t('mods.risk')}</p>
          <div className="row end">
            <button className="btn" autoFocus onClick={() => setPlan(null)}>{t('common.cancel')}</button>
            <button className="btn primary" disabled={locked} onClick={() => { const { found } = plan; setPlan(null); void install(found) }}>{t('mods.install')}</button>
          </div>
        </Dialog>
      )}
    </Dialog>
  )
}
