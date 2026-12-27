import { Star } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { NOTES_MAX } from '../../shared/details'
import type { Game } from '../../shared/types'
import { t } from './i18n'
import { useAttempt } from './ui'

/** The user's own notes about a game. They save themselves when the box, the page or the window is left. */
export function Notes({ game }: { game: Game }): ReactNode {
  const { id, notes = '' } = game
  const attempt = useAttempt()
  const [draft, setDraft] = useState(notes)
  /** The same as draft, for saving when React has already let go of this page. */
  const typed = useRef(notes)
  const saved = useRef(notes)
  const saving = useRef(0)

  const write = (text: string): void => {
    typed.current = text
    setDraft(text)
  }
  const save = useCallback(async (): Promise<void> => {
    const text = typed.current
    const before = saved.current
    if (text === before) return
    saved.current = text // Now, as leaving the box and then the page would otherwise save twice.
    saving.current++
    const ok = await attempt(() => window.obsidian.patchGame(id, { notes: text }))
    saving.current--
    if (!ok && saved.current === text) saved.current = before // Leaving the box again tries again.
  }, [attempt, id])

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
    <section>
      <h2>{t('notes.title')}</h2>
      <textarea
        className="notes"
        rows={6}
        aria-label={t('notes.title')}
        placeholder={t('notes.hint')}
        maxLength={NOTES_MAX}
        value={draft}
        onChange={(e) => write(e.target.value)}
        onBlur={() => void save()}
      />
    </section>
  )
}

export function Rating({ value, onChange }: { value: number; onChange: (rating: number) => void }): ReactNode {
  return (
    <div className="rating" role="radiogroup" aria-label={t('rating.label')}>
      {[1, 2, 3, 4, 5].map((n) => (
        <label key={n} className={n <= value ? 'lit' : ''} title={t('rating.stars', { count: n })}>
          <input type="radio" name="rating" aria-label={t('rating.stars', { count: n })} checked={value === n} onChange={() => onChange(n)} />
          <Star fill={n <= value ? 'currentColor' : 'none'} />
        </label>
      ))}
      <label className="none">
        <input type="radio" name="rating" checked={!value} onChange={() => onChange(0)} />
        <span>{t('rating.none')}</span>
      </label>
    </div>
  )
}
