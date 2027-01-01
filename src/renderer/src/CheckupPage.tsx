import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { CheckAction, CheckPart, CheckResult, CheckState } from '../../shared/checkup'
import type { AppState } from '../../shared/types'
import { actionText, checkText, inOrder, itemText, problemsIn } from './checkup-view'
import './hubs.css'
import { t } from './i18n'
import { PageHeader, Panel, StatusPill } from './kit'
import { errorText, useAttempt } from './ui'

const TONES = { ok: 'good', note: 'accent', problem: 'bad' } as const satisfies Record<CheckState, string>
const PARTS = { obsidian: 'checkup.games', windows: 'checkup.pc' } as const satisfies Record<CheckPart, string>

/** One check: how it is, what that means, and the one thing to do about it. */
export function CheckRow({ check, onAction, onDismiss }: {
  check: CheckResult
  onAction: (action: CheckAction) => void
  /** Puts it aside, or takes that back. */
  onDismiss: (dismissed: boolean) => void
}): ReactNode {
  const { id, state, items = [], action, dismissed } = check
  const name = t(`checkup.name.${id}`)
  return (
    <li className="check-row" data-state={state}>
      <div className="grow">
        <div className="row wrap"><h3>{name}</h3><StatusPill tone={TONES[state]}>{t(`checkup.state.${state}`)}</StatusPill></div>
        <p>{checkText(check)}</p>
        {items.length > 0 && <ul>{items.map(itemText).map((text, i) => <li key={`${i} ${text}`}>{text}</li>)}</ul>}
      </div>
      {((action && !dismissed) || state !== 'ok') && <div className="row wrap end">
        {action && !dismissed && <button className="btn small" aria-label={`${name}: ${actionText(action)}`} onClick={() => onAction(action)}>{actionText(action)}</button>}
        {state !== 'ok' && (
          <button className="btn small" aria-label={`${t(dismissed ? 'checkup.restore' : 'checkup.dismiss')}: ${name}`} onClick={() => onDismiss(!dismissed)}>
            {t(dismissed ? 'checkup.restore' : 'checkup.dismiss')}
          </button>
        )}
      </div>}
    </li>
  )
}

/** One half of the check-up. Null while it is still being asked. */
export function CheckPanel({ part, checks, problem, onAction, onDismiss }: {
  part: CheckPart
  checks: CheckResult[] | null
  problem?: string
  onAction: (action: CheckAction) => void
  onDismiss: (key: string, dismissed: boolean) => void
}): ReactNode {
  const count = problemsIn(checks ?? [])
  const aside = (checks ?? []).filter((c) => c.dismissed)
  const row = (c: CheckResult): ReactNode => <CheckRow key={c.id} check={c} onAction={onAction} onDismiss={(on) => onDismiss(c.key, on)} />
  return (
    <Panel
      rows title={t(PARTS[part])}
      status={checks && <StatusPill tone={count ? 'bad' : 'good'}>{count ? t('checkup.problems', { count }) : t('checkup.noProblems')}</StatusPill>}
    >
      {problem && <p className="warn check-row" role="alert">{problem}</p>}
      {!checks && !problem && <p className="hint check-row" role="status">{t('checkup.checking')}</p>}
      {checks && <ul className="checks" data-rows="">{inOrder(checks).map(row)}</ul>}
      {aside.length > 0 && (
        <details className="check-row">
          <summary>{t('checkup.dismissed')} ({aside.length})</summary>
          <p className="hint">{t('checkup.dismissedHint')}</p>
          <ul className="checks">{aside.map(row)}</ul>
        </details>
      )}
    </Panel>
  )
}

/** Looks over Obsidian, the games and this PC. It only looks: every button opens a page, and the rest is up to the user. */
export function CheckupPage({ state, onAction }: { state: AppState; onAction: (action: CheckAction) => void }): ReactNode {
  const attempt = useAttempt()
  const [found, setFound] = useState<Record<CheckPart, CheckResult[] | null>>({ obsidian: null, windows: null })
  const [problems, setProblems] = useState<Partial<Record<CheckPart, string>>>({})
  const [busy, setBusy] = useState(false)
  const gone = useRef(false)

  const look = useCallback(async (part: CheckPart, again = false): Promise<void> => {
    try {
      const checks = await window.obsidian.getCheckup(part, again)
      if (gone.current) return
      setFound((all) => ({ ...all, [part]: checks }))
      setProblems((all) => ({ ...all, [part]: undefined }))
    } catch (err) {
      if (!gone.current) setProblems((all) => ({ ...all, [part]: errorText(err) }))
    }
  }, [])
  useEffect(() => {
    gone.current = false
    void look('windows')
    return () => { gone.current = true }
  }, [look])
  // Again whenever something it is about has changed.
  useEffect(() => void look('obsidian'), [look, state.scanning, state.checkupProblems, state.update.state, state.settings.saveBackupDir])
  const again = async (): Promise<void> => {
    setBusy(true)
    await Promise.all([look('obsidian'), look('windows', true)])
    if (!gone.current) setBusy(false)
  }
  const dismiss = (key: string, on: boolean): void =>
    void attempt(() => window.obsidian.dismissCheck(key, on)).then(() => Promise.all([look('obsidian'), look('windows')]))
  return (
    <div className="page hub">
      <PageHeader title={t('nav.checkup')} about={t('checkup.about')}>
        <button className="btn primary" aria-disabled={busy} onClick={() => void (busy || again())}>
          <RefreshCw aria-hidden="true" className={busy ? 'spin' : undefined} />{busy ? t('checkup.checking') : t('checkup.again')}
        </button>
      </PageHeader>
      {(['obsidian', 'windows'] as const).map((part) => (
        <CheckPanel key={part} part={part} checks={found[part]} problem={problems[part]} onAction={onAction} onDismiss={dismiss} />
      ))}
    </div>
  )
}
