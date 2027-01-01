export const selectionKeys = [
  { action: 'all', key: 'a', label: 'select.all' },
  { action: 'invert', key: 'i', label: 'select.invert' },
  { action: 'clear', key: 'd', label: 'select.none' }
] as const

type Action = (typeof selectionKeys)[number]['action']
type Press = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'repeat' | 'defaultPrevented'>

export function selectionKey(e: Press): Action | undefined {
  if (!e.ctrlKey || e.shiftKey || e.metaKey || e.altKey || e.isComposing || e.repeat || e.defaultPrevented) return
  return selectionKeys.find(item => item.key === e.key.toLowerCase())?.action
}

/** Use the entire filtered result, including covers outside the virtualized grid. */
export function chooseGames(action: Action, shown: string[], current: Set<string> | null): Set<string> | null {
  if (action === 'clear') return current && new Set<string>()
  if (!shown.length) return current
  return new Set(action === 'all' ? shown : shown.filter(id => !current?.has(id)))
}
