import { describe, expect, it } from 'vitest'
import type { Task } from '../src/shared/types'
import {
  queuedBytes, readOptions, TaskQueue, type InProcessJob, type JobControl, type SizedTask, type TaskQueueOptions
} from '../src/main/tasks'

const until = async (check: () => boolean): Promise<void> => {
  const end = Date.now() + 15_000
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}
const soon = (): Promise<void> => new Promise((r) => setTimeout(r, 30))
const node = (code: string) => ({ file: process.execPath, args: ['-e', code] })
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const queue = (opts: Partial<TaskQueueOptions>): TaskQueue =>
  new TaskQueue({ command: async () => async () => {}, onChange: () => {}, onFinished: () => {}, ...opts })

/** An in-process job that ends when told to, or when its signal aborts. */
const stoppable = (onStart: (finish: () => void, job: JobControl) => void): InProcessJob => (job) =>
  new Promise((resolve, reject) => {
    job.signal.addEventListener('abort', () => reject(new Error('stopped')))
    onStart(resolve, job)
  })

describe('jobs Obsidian does itself', () => {
  it('pauses one that listens for it, and runs it again on resume', async () => {
    let starts = 0
    let finish = (): void => {}
    const q = queue({ command: async () => stoppable((f) => { starts++; finish = f }) })
    const t = q.add('a', 'A', 'move')
    await until(() => starts === 1)
    q.pause(t.id)
    await until(() => !q.busy)
    expect(t.status).toBe('paused')
    expect(t.error).toBeUndefined()
    q.resume(t.id)
    await until(() => starts === 2)
    finish()
    await until(() => t.status === 'done')
  })

  it('counts work that finished in spite of a pause as done', async () => {
    let runs = 0
    let finish = (): void => {}
    const recorded: string[] = []
    const q = queue({
      command: async () => (job) => new Promise<void>((r) => { runs++; void job.signal; finish = r }),
      onFinished: (t) => void recorded.push(t.gameId)
    })
    const t = q.add('a', 'A', 'move')
    await until(() => runs === 1)
    q.pause(t.id)
    q.resume(t.id)
    finish()
    await until(() => t.status === 'done')
    await soon()
    expect({ runs, recorded }).toEqual({ runs: 1, recorded: ['a'] })
  })

  it("won't pause while the result is being recorded", async () => {
    let record = (): void => {}
    let recording = false
    const q = queue({
      command: async () => async (job) => void job.signal,
      onFinished: () => new Promise((r) => { recording = true; record = r })
    })
    const t = q.add('a', 'A', 'move')
    await until(() => recording)
    expect(() => q.pause(t.id)).toThrow(/can't be paused/)
    record()
    await until(() => t.status === 'done')
  })

  it('shows the progress it reports', async () => {
    const seen: (number | undefined)[] = []
    const q = queue({
      command: async () => async ({ progress }) => progress({ percent: 40 }),
      onChange: (l) => void seen.push(l[0]?.percent)
    })
    const t = q.add('a', 'A', 'move')
    await until(() => t.status === 'done')
    expect(seen).toContain(40)
  })
})

describe('pausing at awkward moments', () => {
  it('never starts a job paused during preparation, and starts it once after a resume', async () => {
    let ready = (): void => {}
    let prepared = 0
    let runs = 0
    const q = queue({
      command: () => new Promise((r) => { prepared++; ready = () => r(async () => void runs++) })
    })
    const t = q.add('a', 'A', 'install')
    q.pause(t.id)
    ready()
    await until(() => !q.busy)
    expect({ runs, status: t.status }).toEqual({ runs: 0, status: 'paused' })
    q.resume(t.id)
    q.pause(t.id)
    q.resume(t.id)
    await until(() => prepared === 2)
    ready()
    await until(() => prepared === 3 || t.status === 'done')
    ready()
    await until(() => t.status === 'done')
    expect(runs).toBe(1)
  })

  it('waits for the old process to end before a resumed job starts again', async () => {
    const pids: number[] = []
    let overlap = false
    const q = queue({
      command: async () => {
        overlap ||= pids.some(isAlive)
        return node('console.log("Progress: " + process.pid); setInterval(() => {}, 1000)')
      }
    })
    const t = q.add('a', 'A', 'install')
    for (let run = 0; run < 2; run++) {
      await until(() => t.percent !== undefined && !pids.includes(t.percent))
      pids.push(t.percent!)
      q.pause(t.id)
      if (run === 0) q.resume(t.id)
    }
    await until(() => !q.busy)
    expect(pids).toHaveLength(2)
    expect(overlap).toBe(false)
  })
})

describe('closing Obsidian', () => {
  it('ends the tool and its workers before it resolves, and starts nothing else', async () => {
    const started: string[] = []
    // Detached, as Node would otherwise end the worker itself. It gives up by itself in case the test fails.
    const parent = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { detached: true });
      console.log('Progress: ' + process.pid + ' Downloaded: ' + c.pid + ' MiB'); setInterval(() => {}, 1000)`
    const q = queue({ command: async (t) => { started.push(t.gameId); return node(parent) } })
    const a = q.add('a', 'A', 'install')
    const b = q.add('b', 'B', 'install')
    await until(() => a.downloadedMiB !== undefined)
    const pids = [a.percent!, a.downloadedMiB!]
    expect(pids.every(isAlive)).toBe(true)
    await q.stopAll()
    expect(pids.some(isAlive)).toBe(false)
    await soon()
    expect(started).toEqual(['a'])
    expect([a.status, b.status]).toEqual(['paused', 'queued'])
  })

  it('lets work that cannot stop finish, but not for ever', async () => {
    let finish = (): void => {}
    const q = queue({ command: async () => () => new Promise<void>((r) => { finish = r }) })
    const t = q.add('a', 'A', 'uninstall')
    await soon()
    await q.stopAll(20)
    expect(t.status).toBe('running')
    const stopped = q.stopAll()
    finish()
    await stopped
    expect(t.status).toBe('done')
  })

  it("doesn't wait for a job that is only being prepared", async () => {
    const q = queue({ command: () => new Promise(() => {}) })
    const t = q.add('a', 'A', 'install')
    const start = Date.now()
    await q.stopAll()
    expect(Date.now() - start).toBeLessThan(1000)
    expect(t.status).toBe('paused')
  })
})

describe('jobs that have to wait', () => {
  it('passes over a held job, and starts it once woken', async () => {
    const open = new Set(['a'])
    const started: string[] = []
    const q = queue({ command: async (t) => async () => void started.push(t.gameId), held: (t) => open.has(t.gameId) })
    const a = q.add('a', 'A', 'update')
    const b = q.add('b', 'B', 'update')
    await until(() => b.status === 'done')
    q.pause(a.id)
    q.resume(a.id)
    q.wake()
    await soon()
    expect([started, a.status]).toEqual([['b'], 'queued'])
    open.clear()
    q.wake()
    await until(() => a.status === 'done')
    expect(started).toEqual(['b', 'a'])
  })

  it('names the job that closing would cut off, but not one that can stop', async () => {
    let finish = (): void => {}
    let started = 0
    const q = queue({
      command: async (t) =>
        t.gameId === 'a' ? () => new Promise<void>((r) => { finish = r }) : stoppable((f) => { started++; finish = f })
    })
    q.add('a', 'A', 'move')
    await until(() => q.unstoppable !== null)
    expect(q.unstoppable?.gameId).toBe('a')
    expect([q.isUsing('a'), q.isUsing('b')]).toEqual([true, false])
    finish()
    await until(() => !q.busy)
    q.add('b', 'B', 'move')
    await until(() => started === 1)
    expect(q.unstoppable).toBeNull()
    finish()
    await until(() => !q.busy)
  })
})

describe('remembering jobs', () => {
  it('saves unfinished jobs and brings them back paused', async () => {
    let saved: Task[] = []
    let finish = (): void => {}
    const q = queue({
      command: async (t) => (t.gameId === 'done' ? async () => {} : () => new Promise<void>((r) => { finish = r })),
      save: (l) => { saved = JSON.parse(JSON.stringify(l)) as Task[] }
    })
    q.add('done', 'Done', 'install', 'C:\\Games')
    q.add('a', 'A', 'install', 'C:\\Games', { language: 'fr', dlcs: ['1'] }, 5000)
    q.add('b', 'B', 'update')
    await until(() => saved.length === 2 && saved[0]!.status === 'running')

    const started: string[] = []
    const settled: string[] = []
    const next = queue({
      command: async (t) => async () => void started.push(t.gameId),
      onSettled: (t) => void settled.push(t.gameId)
    })
    next.restore(saved)
    await soon()
    expect(started).toEqual([])
    expect(settled).toEqual([])
    expect(next.list()).toMatchObject([
      { gameId: 'a', kind: 'install', status: 'paused', target: 'C:\\Games', options: { language: 'fr', dlcs: ['1'] }, needsBytes: 5000 },
      { gameId: 'b', kind: 'update', status: 'paused' }
    ])
    next.resume(next.list()[1]!.id)
    await until(() => settled.length === 1)
    expect(started).toEqual(['b'])
    finish()
  })

  it('leaves out saved entries that make no sense', () => {
    const good = { id: '1', gameId: 'a', title: 'A', kind: 'install', status: 'running' }
    const q = queue({})
    q.restore([
      good,
      { ...good, id: '2' }, // The same game twice.
      { ...good, id: '3', gameId: 'b', kind: 'format' },
      { ...good, id: '4', gameId: 'c', status: 'done' },
      { ...good, id: '5', gameId: 'd', target: 7 },
      { ...good, id: '6', gameId: 'e', options: { dlcs: ['--delete'] } },
      { ...good, id: '7', gameId: '' },
      null, 'x'
    ])
    expect(q.list().map((t) => t.gameId)).toEqual(['a'])
    for (const junk of [undefined, null, {}, 'x']) expect(() => q.restore(junk)).not.toThrow()
  })

  it("doesn't save for progress alone, and survives a save that fails", async () => {
    let saves = 0
    const q = queue({
      command: async () => async ({ progress }) => { progress({ percent: 1 }) },
      save: () => { saves++; throw new Error('disk full') }
    })
    const t = q.add('a', 'A', 'install')
    await until(() => t.status === 'done')
    expect(saves).toBe(3) // Queued, running, gone.
  })
})

describe('reporting the end of a job', () => {
  it('says so once for each finish or failure, and not for a pause', async () => {
    const settled: string[] = []
    let fail = true
    let started = 0
    const q = queue({
      command: async () => {
        if (fail) throw new Error('no')
        return stoppable(() => started++)
      },
      onSettled: (t) => void settled.push(t.status)
    })
    const t = q.add('a', 'A', 'install')
    await until(() => t.status === 'failed')
    fail = false
    q.resume(t.id)
    await until(() => started === 1)
    q.pause(t.id)
    await until(() => !q.busy)
    expect(settled).toEqual(['failed'])
  })
})

describe('install choices', () => {
  it('accepts codes and refuses anything a tool could take for a switch', () => {
    expect(readOptions(undefined)).toBeUndefined()
    expect(readOptions({ language: 'pt-BR', dlcs: ['12', '12'], extra: 1 })).toEqual({ language: 'pt-BR', dlcs: ['12'] })
    for (const bad of [{ language: '--with-dlcs' }, { language: 5 }, { dlcs: '12' }, { dlcs: ['a"b'] }, 'fr']) {
      expect(() => readOptions(bad)).toThrow(/aren't valid/)
    }
  })
})

describe('room for games in the queue', () => {
  const task = (over: Partial<SizedTask>): SizedTask =>
    ({ id: '1', gameId: 'a', title: 'A', kind: 'install', status: 'queued', target: 'D:\\Games', needsBytes: 1000, ...over })

  it('adds up what is still to be written to the same drive', () => {
    const tasks = [
      task({}),
      task({ status: 'running', target: 'd:\\Other', percent: 75 }),
      task({ status: 'done' }),
      task({ status: 'failed' }),
      task({ target: 'C:\\Games' }),
      task({ needsBytes: undefined }),
      task({ target: undefined })
    ]
    expect(queuedBytes(tasks, 'D:\\Elsewhere\\New')).toBe(1250)
    expect(queuedBytes([], 'D:\\')).toBe(0)
  })
})
