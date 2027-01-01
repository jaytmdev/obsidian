/** One text file about a problem, for the user to read and then give to whoever helps them. Obsidian sends it nowhere. */
import type { Check, CheckItem } from '../shared/checkup'
import type { Task } from '../shared/types'
import { redact, withoutName } from './log'

/** Enough to see what led up to a problem. */
export const REPORT_LINES = 600

export interface ReportParts {
  /** What this copy of Obsidian is, and what it found. */
  about: string[]
  checks: Check[]
  tasks: Pick<Task, 'title' | 'kind' | 'status' | 'error'>[]
  log: string[]
  at: number
  /** Names of store accounts, which are left out. */
  names: string[]
}

const shown = (item: CheckItem): string =>
  typeof item === 'string' ? item
  : 'drive' in item ? `${item.drive} ${Math.round(item.free / 1024 ** 3)} of ${Math.round(item.total / 1024 ** 3)} GiB free`
  : [item.driver, item.version, item.at !== null && new Date(item.at).toISOString().slice(0, 10)].filter(Boolean).join(', ')

/** In English and by the names the code has, as it is for someone who helps and not for the page. */
function checkLines({ id, state, say, values, items = [] }: Check): string[] {
  const more = Object.entries(values ?? {}).map(([name, value]) => `${name}=${value}`).join(' ')
  return [`[${state}] ${id}: ${say.replace('checkup.say.', '')}${more && ` (${more})`}`, ...items.map((item) => `    ${shown(item)}`)]
}

/** The whole file is cleaned at the end, so that nothing put into it later can be forgotten. */
export function problemReport({ about, checks, tasks, log, at, names }: ReportParts): string {
  const failed = tasks.filter((task) => task.status === 'failed')
  const part = (heading: string, lines: string[]): string[] => ['', `== ${heading} ==`, ...(lines.length ? lines : ['none'])]
  const text = [
    'Obsidian problem report',
    'Read this before you share it. Names, addresses and sign-in codes were taken out, but the names of games and folders are in it.',
    `Made ${new Date(at).toISOString()}`,
    ...part('This copy of Obsidian', about),
    ...part('Check-up', checks.flatMap(checkLines)),
    ...part('Failed jobs', failed.map((task) => `${task.kind} ${task.title}: ${task.error ?? 'no reason given'}`)),
    ...part('Log, oldest first', log)
  ].join('\n')
  return `${names.reduce((clean, name) => (name ? withoutName(clean, name) : clean), redact(text))}\n`
}
