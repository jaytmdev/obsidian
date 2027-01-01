import { expect, it } from 'vitest'
import type { Task, TaskKind } from '../src/shared/types'
import { retryableDownloads, runBatch, transferText } from '../src/renderer/src/queue-tools'
import { formatSmallSize } from '../src/renderer/src/view'

const task = (kind: TaskKind): Task => ({ kind, id: kind, gameId: kind, title: kind, status: 'failed' })
it('only bulk retries failed downloads, never destructive or unrelated operations', () => {
  const kinds: TaskKind[] = ['install', 'sync', 'repair', 'setup', 'update', 'uninstall', 'import', 'move']
  const tasks = kinds.map(task)
  tasks.push({ ...task('install'), status: 'paused' })
  expect(retryableDownloads(tasks).map(t => t.kind)).toEqual(['install', 'repair', 'update'])
})
it('continues after a failure and names the affected game', async () => {
  const seen: string[] = []
  await expect(runBatch([task('install'), task('update')], async id => {
    seen.push(id)
    if (id === 'install') throw new Error('offline')
  })).rejects.toThrow('install — offline')
  expect(seen).toEqual(['install', 'update'])
})
it('shows reported transfer amounts without inventing a missing or outdated total', () => {
  const mib = 1024 ** 2
  expect(transferText({ totalMiB: 12 })).toBe('')
  expect(transferText({ downloadedMiB: 2, totalMiB: 1 })).toBe(formatSmallSize(2 * mib))
  expect(transferText({ downloadedMiB: 0, totalMiB: 12 })).toBe([formatSmallSize(0), formatSmallSize(12 * mib)].join(' / '))
})
