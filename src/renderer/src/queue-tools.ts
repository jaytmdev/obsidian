import type { Task } from '../../shared/types'
import { formatSmallSize } from './view'

export const retryableDownloads = (tasks: Task[]): Task[] =>
  tasks.filter(t => t.status === 'failed' && ['install', 'update', 'repair'].includes(t.kind))

export function transferText({ downloadedMiB, totalMiB }: Pick<Task, 'downloadedMiB' | 'totalMiB'>): string {
  if (downloadedMiB === undefined || downloadedMiB < 0 || !Number.isFinite(downloadedMiB)) return ''
  const done = formatSmallSize(downloadedMiB * 1024 ** 2)
  if (!totalMiB || totalMiB < downloadedMiB || !Number.isFinite(totalMiB)) return done
  return [done, formatSmallSize(totalMiB * 1024 ** 2)].join(' / ')
}

/** A task may have finished or disappeared since the user clicked. Keep processing the rest. */
export async function runBatch(list: Task[], act: (id: string) => Promise<void>): Promise<void> {
  const failures: string[] = []
  for (const task of list) {
    try {
      await act(task.id)
    } catch (error) {
      failures.push(task.title + ' — ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  if (failures.length) throw new Error(failures.join('\n'))
}
