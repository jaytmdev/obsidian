/** How the check-up's findings are put into words. Nothing here needs a page to be drawn. */
import type { Check, CheckAction, CheckItem, CheckResult } from '../../shared/checkup'
import { perLanguage, t, type Key } from './i18n'
import { formatSize } from './view'

const day = perLanguage((tag) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium' }))

/** What a check found. Which values there are depends on the text, and the tests hold every text to its own. */
export function checkText({ say, values }: Pick<Check, 'say' | 'values'>): string {
  const { size, ...rest } = values ?? {}
  return (t as (key: Key, values?: Record<string, string | number>) => string)(say, { ...rest, ...(size !== undefined && { size: formatSize(size) }) })
}

export function itemText(item: CheckItem): string {
  if (typeof item === 'string') return item
  if ('drive' in item) return t('checkup.drive', { drive: item.drive, free: formatSize(item.free), total: formatSize(item.total) })
  return [item.driver, item.version, item.at !== null && day().format(item.at)].filter(Boolean).join(' · ')
}

export const actionText = (action: CheckAction): string =>
  action.kind === 'page' ? t('checkup.openPage', { page: t(`nav.${action.page}`) })
  : action.kind === 'setting' ? t('checkup.openPage', { page: t('nav.settings') })
  : action.kind === 'game' ? t('checkup.openGame')
  : t('checkup.openWindows')

export const problemsIn = (checks: CheckResult[]): number => checks.filter((c) => c.state === 'problem' && !c.dismissed).length

/** What needs attention comes first. Otherwise the order stays. */
export function inOrder(checks: CheckResult[]): CheckResult[] {
  const rank = { problem: 0, note: 1, ok: 2 }
  return checks.filter((c) => !c.dismissed).sort((a, b) => rank[a.state] - rank[b.state])
}
