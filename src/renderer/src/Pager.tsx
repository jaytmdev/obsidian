import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { formatNumber, t } from './i18n'

interface Props {
  start: number
  size: number
  count: number
  jump: (start: number) => void
}

export function Pager({ start, size, count, jump }: Props): ReactNode {
  if (count <= size) return null
  return (
    <div className="row pager">
      <button className="btn small" aria-label={t('pages.previous')} title={t('pages.previous')}
        disabled={!start} onClick={() => jump(start - size)}><ChevronLeft size={16} /></button>
      <span role="status">{formatNumber(start + 1)}–{formatNumber(Math.min(start + size, count))} / {formatNumber(count)}</span>
      <button className="btn small" aria-label={t('pages.next')} title={t('pages.next')}
        disabled={start + size >= count} onClick={() => jump(start + size)}><ChevronRight size={16} /></button>
    </div>
  )
}
