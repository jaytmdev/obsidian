import { useEffect, useState } from 'react'
import { hasRelativeDate } from './library-search'

/** Only a time-based search or shelf needs to invalidate its cached results at local midnight. */
export function useRelativeSearchDay(query: string, shelfQuery = ''): number {
  const enabled = hasRelativeDate(query) || hasRelativeDate(shelfQuery)
  const [day, setDay] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = (): void => {
      clearTimeout(timer)
      if (document.hidden) return
      const midnight = new Date()
      setDay(midnight.setHours(0, 0, 0, 0))
      midnight.setDate(midnight.getDate() + 1)
      timer = setTimeout(refresh, Math.max(1, midnight.getTime() - Date.now()))
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [enabled])
  return enabled ? day : 0
}
