import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { LibraryChoice, LibrarySummary } from '../../shared/types'
import { formatDateTime, t } from './i18n'
import { Dialog, errorText } from './ui'

/** What to use of a library file that has been read. Nothing that can start a program is ticked at first. */
export function ImportLibrary({ summary, onClose }: { summary: LibrarySummary; onClose: () => void }): ReactNode {
  const { savedAt, games, sessions, images, programs, withArgs, dropped } = summary
  const [mode, setMode] = useState<LibraryChoice['mode']>('merge')
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const [args, setArgs] = useState(false)
  const [busy, setBusy] = useState(false)
  // Shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const first = useRef<HTMLInputElement>(null)
  const id = useId()
  useEffect(() => first.current?.focus(), [])

  const toggle = (index: number): void => {
    const next = new Set(chosen)
    if (!next.delete(index)) next.add(index)
    setChosen(next)
  }
  const all = chosen.size === programs.length
  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await window.obsidian.applyLibraryFile({ mode, programs: [...chosen], args }) // Obsidian restarts when it works.
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Dialog title={t('transfer.title')} onClose={() => !busy && onClose()}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <h2>{t('transfer.title')}</h2>
        <p>{t('transfer.summary', { when: formatDateTime(savedAt), games, sessions, images })}</p>
        {dropped > 0 && <p className="hint">{t('transfer.dropped', { count: dropped })}</p>}
        <div className="choices" role="radiogroup" aria-label={t('transfer.title')}>
          {(['merge', 'replace'] as const).map((m) => (
            <label key={m} className="check">
              <input ref={m === 'merge' ? first : undefined} type="radio" name={`${id}-mode`} checked={mode === m} onChange={() => setMode(m)} />
              {t(`transfer.${m}`)}
            </label>
          ))}
        </div>
        {programs.length > 0 && (
          <>
            <p id={`${id}-programs`}>{t('transfer.programs')}</p>
            <div className="backups" role="group" aria-labelledby={`${id}-programs`}>
              {programs.map((p) => (
                <label key={p.index} className="check">
                  <input type="checkbox" checked={chosen.has(p.index)} onChange={() => toggle(p.index)} />
                  <span>
                    {p.title}{!p.exists && <b>{t('transfer.programMissing')}</b>}
                    <small><code>{p.exe}{p.args && ` ${p.args}`}</code></small>
                  </span>
                </label>
              ))}
            </div>
            <div className="row">
              <button type="button" className="btn small" onClick={() => setChosen(all ? new Set() : new Set(programs.map((p) => p.index)))}>
                {all ? t('import.deselectAll') : t('import.selectAll')}
              </button>
            </div>
          </>
        )}
        {withArgs > 0 && (
          <label className="check">
            <input type="checkbox" checked={args} onChange={(e) => setArgs(e.target.checked)} />
            {t('transfer.args', { count: withArgs })}
          </label>
        )}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="row end">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={busy}>{t('transfer.apply')}</button>
        </div>
      </form>
    </Dialog>
  )
}
