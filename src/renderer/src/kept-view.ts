import { useCallback, useEffect, useRef } from 'react'
import type { LibraryView } from '../../shared/types'
import { viewToKeep, type Filter } from './view'

const SAVE_AFTER = 500

/** Saves how the library looks a moment after each change, and at once when the window is hidden or closes. */
export function useKeptView(filter: Filter, loaded: LibraryView | undefined, onError: (err: unknown) => void): void {
  const latest = useRef(filter)
  /** What the data file holds. Null until the first state is here, as saving before that would undo it. */
  const saved = useRef<string | null>(null)
  const failed = useRef(onError)
  if (saved.current === null && loaded) saved.current = JSON.stringify(viewToKeep({ ...loaded, query: '' }))

  const save = useCallback((): void => {
    const view = viewToKeep(latest.current)
    const text = JSON.stringify(view)
    if (saved.current === null || text === saved.current) return
    saved.current = text
    window.obsidian.updateSettings({ library: view }).catch((err: unknown) => failed.current(err))
  }, [])

  useEffect(() => {
    latest.current = filter
    failed.current = onError
  })
  useEffect(() => {
    const timer = setTimeout(save, SAVE_AFTER)
    return () => clearTimeout(timer)
  }, [filter, save])
  useEffect(() => {
    const hidden = (): void => { if (document.hidden) save() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('beforeunload', save)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('beforeunload', save)
    }
  }, [save])
}
