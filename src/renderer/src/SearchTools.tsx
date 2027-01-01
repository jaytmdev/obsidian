import type { ReactNode } from 'react'
import { FILTER_TEXT_MAX } from '../../shared/library-view'
import { t } from './i18n'
import { Dialog } from './ui'

const examples = [
  ['library.favorite', 'is:favorite'], ['library.updateFlag', 'is:update'],
  ['library.missingFlag', 'is:missing'], ['game.setUp', 'is:setup'],
  ['notes.title', 'is:notes'], ['rating.none', 'is:unrated'],
  ['status.unplayed', 'is:unplayed'], ['rating.label', 'rating:>=4'],
  ['column.playtime', 'hours:<2'], ['column.size', 'gb:>=50'],
  ['game.released', 'year:>=2020'], ['game.developer', 'dev:"Studio"'],
  ['game.collections', 'collection:"RPG"'], ['game.genres', 'genre:"Action"']
] as const

export function SearchTools({ query, apply, close }: {
  query: string
  apply: (value: string, start: number, end: number) => void
  close: () => void
}): ReactNode {
  return (
    <Dialog title={t('library.moreFilters')} onClose={close} className="search-tools">
      <p>{t('library.searchHelp')}</p>
      <div className="search-examples">
        {examples.map(([label, token]) => {
          const value = [query.trim(), token].filter(Boolean).join(' ')
          const quote = value.indexOf('"', value.length - token.length)
          return (
            <button key={token} className="btn" disabled={value.length > FILTER_TEXT_MAX}
              onClick={() => apply(value, quote < 0 ? value.length : quote + 1, quote < 0 ? value.length : value.length - 1)}>
              <span>{t(label)}</span><code>{token}</code>
            </button>
          )
        })}
      </div>
    </Dialog>
  )
}
