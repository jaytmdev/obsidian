/** The shared texts, and the part of them that needs React. */
import { createElement, Fragment, type ReactNode } from 'react'
import { find, type Key, type NamesIn } from '../../shared/i18n'

export * from '../../shared/i18n'

/** Like t, for a sentence with an element inside it, such as a link. */
export function rich<K extends Key>(key: K, values: Record<NamesIn<K>, ReactNode>): ReactNode {
  // Splitting on a group keeps the names: they are every second part.
  const parts = find(key, values).split(/\{(\w+)\}/)
  return createElement(Fragment, null, ...parts.map((part, i) => (i % 2 ? values[part as NamesIn<K>] : part)))
}
