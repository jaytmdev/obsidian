import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { NOTES_MAX } from '../../shared/details'
import type { Game } from '../../shared/types'
import { Icon } from './Icon'
import { formatNumber, t } from './i18n'
import { useAttempt } from './ui'

/** The user's own notes about a game. They save after a pause and when the box, the page or the window is left. */
export function Notes({ game }: { game: Game }): ReactNode {
  const { id, notes = '' } = game
  const attempt = useAttempt()
  const [draft, setDraft] = useState(notes)
  /** The same as draft, for saving when React has already let go of this page. */
  const typed = useRef(notes)
  const saved = useRef<string | null>(notes)
  const saving = useRef(0)
  const revision = useRef(0)
  const [status, setStatus] = useState<'dirty' | 'saving' | 'saved' | 'failed' | null>(null)

  const write = (text: string): void => {
    typed.current = text
    setDraft(text)
  }
  const save = useCallback(async (): Promise<void> => {
    const text = typed.current
    const before = saved.current
    if (text === before) {
      if (!saving.current) setStatus(null)
      return
    }
    const request = ++revision.current
    setStatus('saving')
    saved.current = text // Now, as leaving the box and then the page would otherwise save twice.
    saving.current++
    const ok = await attempt(() => window.obsidian.patchGame(id, { notes: text }))
    saving.current--
    if (request !== revision.current) return
    if (!ok) saved.current = null // A previous request may also have failed. Always allow retry.
    if (typed.current === text) setStatus(ok ? 'saved' : 'failed')
  }, [attempt, id])

  useEffect(() => {
    if (status !== 'dirty') return
    const timer = setTimeout(() => void save(), 900)
    return () => clearTimeout(timer)
  }, [draft, status, save])

  // Notes that come from elsewhere show here, but never in place of what is being typed.
  useEffect(() => {
    if (saving.current) return
    const untouched = typed.current === saved.current
    saved.current = notes
    if (untouched) write(notes)
  }, [notes])

  useEffect(() => {
    const now = (): void => void save()
    const hidden = (): void => { if (document.hidden) now() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('beforeunload', now) // The window is closing, which moves no focus.
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('beforeunload', now)
      now()
    }
  }, [save])

  return (
    <section className="card">
      <h2>{t('notes.title')}</h2>
      <textarea
        className="notes"
        rows={6}
        aria-label={t('notes.title')}
        placeholder={t('notes.hint')}
        maxLength={NOTES_MAX}
        value={draft}
        onChange={(e) => {
          write(e.target.value)
          setStatus('dirty')
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key.toLowerCase() === 's') {
            e.preventDefault()
            if (!e.repeat) void save()
          }
        }}
        onBlur={() => void save()}
      />
      <div className="row wrap notes-foot">
        <small className={status === 'failed' ? 'bad' : 'hint'} role="status">{status && t(`notes.${status}`)}</small>
        {status === 'failed' && <button className="btn small" onClick={() => void save()}>{t('common.tryAgain')}</button>}
        <span className="grow" />
        {/* Only once there is a reason to care. */}
        {draft.length > NOTES_MAX * 0.8 && <small className="hint">{formatNumber(draft.length)} / {formatNumber(NOTES_MAX)}</small>}
      </div>
    </section>
  )
}

export function Rating({ value, onChange }: { value: number; onChange: (rating: number) => void }): ReactNode {
  return (
    <div className="rating" role="radiogroup" aria-label={t('rating.label')}>
      {[1, 2, 3, 4, 5].map((n) => (
        <label key={n} className={n <= value ? 'lit' : ''} title={t('rating.stars', { count: n })}>
          <input type="radio" name="rating" aria-label={t('rating.stars', { count: n })} checked={value === n} onChange={() => onChange(n)} />
          <Icon name="favorite" className={n <= value ? '' : 'off'} />
        </label>
      ))}
      <label className="none">
        <input type="radio" name="rating" checked={!value} onChange={() => onChange(0)} />
        <span>{t('rating.none')}</span>
      </label>
    </div>
  )
}
