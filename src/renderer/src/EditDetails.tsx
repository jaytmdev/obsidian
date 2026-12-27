import { useMemo, useState, type ReactNode } from 'react'
import { cleanGenres, DESCRIPTION_MAX, DEVELOPER_MAX, GENRE_MAX, GENRES_MAX, isDay } from '../../shared/details'
import type { Game, MetaPatch } from '../../shared/types'
import { t } from './i18n'
import { Dialog, errorText } from './ui'
import { genresOf, matches } from './view'

/** A release date as a date box writes it. Empty when unknown, or outside what can be entered. */
export const dayText = (time: number | undefined): string => {
  const day = time === undefined ? NaN : Math.floor(time / 86_400_000) * 86_400_000
  return isDay(day) ? new Date(day).toISOString().slice(0, 10) : ''
}

/** The day in a date box, whatever the time zone. Null for an empty box, undefined for something that is no such day. */
export function readDay(text: string): number | null | undefined {
  if (!text) return null
  const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text) ?? []
  const time = Date.UTC(Number(year), Number(month) - 1, Number(day))
  return dayText(time) === text ? time : undefined // February 30 would turn into a day in March.
}

export interface Draft {
  developer: string
  released: string
  genres: string[]
  description: string
}

export const draftOf = (game: Game): Draft => ({
  developer: game.developer ?? '',
  released: game.releasedAt || game.custom.includes('releasedAt') ? dayText(game.releasedAt) : '', // Stores write 0 when they don't know.
  genres: game.genres ?? [],
  description: game.description ?? ''
})

/** Only what was changed, so that the rest still follows the store. */
export function changedDetails(before: Draft, after: Draft): MetaPatch {
  const patch: MetaPatch = {}
  if (after.developer.trim() !== before.developer.trim()) patch.developer = after.developer.trim()
  if (after.released !== before.released) patch.releasedAt = readDay(after.released)
  if (after.genres.join('\n') !== before.genres.join('\n')) patch.genres = cleanGenres(after.genres)
  // A text box writes every line break the same way, which is no change.
  const plain = (text: string): string => text.replace(/\r\n?/g, '\n').trim()
  if (plain(after.description) !== plain(before.description)) patch.description = plain(after.description)
  return patch
}

const SUGGESTIONS = 12

export function EditDetails({ game, games, onClose }: { game: Game; games: Game[]; onClose: () => void }): ReactNode {
  const [before] = useState(() => draftOf(game))
  const [draft, setDraft] = useState(before)
  const [genre, setGenre] = useState('')
  // Errors are shown here because a message on the page would be behind this dialog.
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const change = (part: Partial<Draft>): void => setDraft((d) => ({ ...d, ...part }))

  const known = useMemo(() => genresOf(games), [games])
  const chosen = new Set(draft.genres.map((g) => g.trim().toLowerCase()))
  const suggested = known.filter((g) => !chosen.has(g.toLowerCase()) && matches(g, genre)).slice(0, SUGGESTIONS)
  const full = draft.genres.length >= GENRES_MAX
  const withGenre = (name: string): string[] => (name.trim() && !full ? cleanGenres([...draft.genres, name]) : draft.genres)
  const add = (name: string): void => {
    change({ genres: withGenre(name) })
    setGenre('')
  }

  const save = async (patch: MetaPatch): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      if (Object.keys(patch).length) await window.obsidian.patchGame(game.id, patch)
      onClose()
    } catch (err) {
      setError(errorText(err))
      setSaving(false)
    }
  }

  const title = t('details.title', { title: game.title })
  return (
    <Dialog title={title} className="options" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          // A genre that was typed but not added yet counts too.
          void save(changedDetails(before, { ...draft, genres: withGenre(genre) }))
        }}
      >
        <h2>{title}</h2>
        <label className="field">
          {t('details.developer')}
          <input value={draft.developer} maxLength={DEVELOPER_MAX} spellCheck={false} onChange={(e) => change({ developer: e.target.value })} />
        </label>
        <label className="field">
          {t('details.released')}
          {/* The box itself refuses days that don't exist or lie outside these. */}
          <input type="date" min="1950-01-01" max="2100-12-31" value={draft.released} onChange={(e) => change({ released: e.target.value })} />
        </label>
        <div className="field" role="group" aria-label={t('details.genres')}>
          {t('details.genres')}
          {draft.genres.length > 0 && (
            <div className="chips">
              {draft.genres.map((g) => (
                <button key={g} type="button" className="chip" aria-pressed="true" onClick={() => change({ genres: draft.genres.filter((x) => x !== g) })}>{g}</button>
              ))}
            </div>
          )}
          <input
            aria-label={t('details.genres')}
            aria-describedby="genres-hint"
            value={genre}
            maxLength={GENRE_MAX}
            disabled={full}
            spellCheck={false}
            onChange={(e) => setGenre(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !genre.trim()) return
              e.preventDefault() // It would save the whole form.
              add(genre)
            }}
          />
          {!full && suggested.length > 0 && (
            <div className="chips">
              {suggested.map((g) => <button key={g} type="button" className="chip" aria-pressed="false" onClick={() => add(g)}>{g}</button>)}
            </div>
          )}
          <small id="genres-hint">{t('details.genresHint')}</small>
        </div>
        <label className="field">
          {t('details.description')}
          <textarea rows={5} value={draft.description} maxLength={DESCRIPTION_MAX} onChange={(e) => change({ description: e.target.value })} />
        </label>
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="row end wrap">
          {['developer', 'releasedAt', 'genres', 'description'].some((key) => game.custom.includes(key)) && (
            <button type="button" className="btn" disabled={saving} onClick={() => void save({ developer: '', releasedAt: null, genres: [], description: '' })}>
              {t('details.reset')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={saving}>{t('details.save')}</button>
        </div>
      </form>
    </Dialog>
  )
}
