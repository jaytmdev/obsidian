import { useEffect, useState, type ReactNode } from 'react'
import { THUNDERSTORE_PAGE, type ModReport, type ThunderstoreGame, type ThunderstorePackage, type ThunderstorePage, type ThunderstorePlan } from '../../shared/mods'
import type { Game } from '../../shared/types'
import { formatDateTime, t } from './i18n'
import { packageAction, packageFacts, planLines } from './mods-view'
import { Pager } from './Pager'
import { Dialog, errorText } from './ui'

/** Long enough that a word being typed isn't searched for letter by letter. */
const TYPING_MS = 300

/** One package of a community, with the button that installs or updates it. */
export function PackageRow(props: { found: ThunderstorePackage; disabled: boolean; onInstall: () => void }): ReactNode {
  const { found, disabled, onInstall } = props
  const action = packageAction(found)
  const [broken, setBroken] = useState(false)
  return (
    <li>
      {found.icon && !broken
        ? <img src={found.icon} alt="" width={48} height={48} loading="lazy" draggable={false} onError={() => setBroken(true)} />
        : <span className="package-icon" aria-hidden="true" />}
      <span className="grow">
        {found.name}
        {found.deprecated && <b>{t('mods.thunderstore.deprecated')}</b>}
        <small>{packageFacts(found)}</small>
        <small>{found.description}</small>
      </span>
      <button className="btn small" disabled={disabled || !action} aria-label={`${action === 'update' ? t('mods.thunderstore.update', { version: found.version }) : t('mods.install')}: ${found.name}`} onClick={onInstall}>
        {action === 'update' ? t('mods.thunderstore.update', { version: found.version }) : action ? t('mods.install') : t('mods.thunderstore.installed')}
      </button>
    </li>
  )
}

interface Props {
  game: Game
  info: ThunderstoreGame
  /** The game is open, or something is working on it. */
  locked: boolean
  /** Something was installed, so the list of mods has changed. */
  onInstalled: (names: string[], report: ModReport) => void
  onClose: () => void
}

/** Lets the user look through a game's packages on Thunderstore and install one with what it needs. */
export function ThunderstoreDialog({ game, info, locked, onInstalled, onClose }: Props): ReactNode {
  const [query, setQuery] = useState('')
  const [asked, setAsked] = useState({ query: '', page: 0, round: 0, refresh: false })
  const [result, setResult] = useState<ThunderstorePage | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const [plan, setPlan] = useState<{ found: ThunderstorePackage; plan: ThunderstorePlan } | null>(null)

  useEffect(() => {
    if (query === asked.query) return
    const timer = setTimeout(() => setAsked((a) => ({ ...a, query, page: 0, refresh: false })), TYPING_MS)
    return () => clearTimeout(timer)
  }, [query, asked.query])
  useEffect(() => {
    let current = true
    setLoading(true)
    window.obsidian.thunderstoreSearch(game.id, asked.query, asked.page, asked.refresh).then(
      (page) => {
        if (!current) return
        setResult(page)
        setError('')
        setLoading(false)
      },
      (err) => {
        if (!current) return
        setError(errorText(err))
        setLoading(false)
      }
    )
    return () => { current = false }
  }, [game.id, asked])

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
  const choose = (found: ThunderstorePackage): Promise<void> =>
    work(async () => setPlan({ found, plan: await window.obsidian.thunderstorePlan(game.id, found.id) }))
  const install = (found: ThunderstorePackage): Promise<void> =>
    work(async () => {
      try {
        const { installed, ...report } = await window.obsidian.thunderstoreInstall(game.id, found.id)
        onInstalled(installed, report)
      } finally {
        again() // Part of it may be in the game even when the rest failed.
      }
    })

  const title = t('mods.thunderstore.title', { name: info.name })
  return (
    <Dialog title={title} className="thunderstore" onClose={() => !busy && onClose()}>
      <h2>{title}</h2>
      <div className="row wrap">
        <input
          type="search" className="grow" autoFocus maxLength={200} spellCheck={false} value={query}
          aria-label={t('mods.thunderstore.search')} placeholder={t('mods.thunderstore.searchHint')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn" disabled={busy || loading} onClick={() => again(true)}>{t('mods.thunderstore.refresh')}</button>
      </div>
      <p className="hint" role="status">
        {busy ? t('mods.thunderstore.working')
          : loading ? t('mods.thunderstore.loading')
          : result && `${t('mods.thunderstore.count', { count: result.total })} · ${t('mods.thunderstore.asOf', { when: formatDateTime(result.at) })}`}
      </p>
      {error && <p className="notice" role="alert">{error}</p>}
      {result && result.packages.length > 0 && (
        <ul className="packages">
          {result.packages.map((found) => (
            <PackageRow key={found.id} found={found} disabled={busy || locked} onInstall={() => void choose(found)} />
          ))}
        </ul>
      )}
      {result && !loading && !result.total && <p className="hint">{t('mods.thunderstore.none')}</p>}
      {result && (
        <Pager start={asked.page * THUNDERSTORE_PAGE} size={THUNDERSTORE_PAGE} count={result.total}
          jump={(start) => setAsked((a) => ({ ...a, page: Math.floor(start / THUNDERSTORE_PAGE), refresh: false }))} />
      )}
      <p className="hint">{t('mods.risk')}</p>
      <div className="row end">
        <button className="btn" disabled={busy} onClick={onClose}>{t('common.close')}</button>
      </div>
      {plan && (
        <Dialog title={t('mods.thunderstore.planTitle', { name: plan.found.name })} onClose={() => setPlan(null)}>
          <h2>{t('mods.thunderstore.planTitle', { name: plan.found.name })}</h2>
          <p>{t('mods.thunderstore.planBody')}</p>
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
