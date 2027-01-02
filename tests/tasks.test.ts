import { describe, expect, it } from 'vitest'
import type { Task } from '../src/shared/types'
import {
  queuedBytes, readOptions, readSavedJobs, TaskQueue, type InProcessJob, type JobControl, type SizedTask, type TaskQueueOptions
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

describe('the order of the queue', () => {
  const ids = (q: TaskQueue): string => q.list().map((t) => t.gameId).join('')

  it('moves waiting jobs among themselves, and remembers it', async () => {
    let saved: Task[] = []
    let finish = (): void => {}
    const q = queue({ command: async () => () => new Promise<void>((r) => { finish = r }), save: (l) => { saved = structuredClone(l) } })
    const [a, b, , d] = ['a', 'b', 'c', 'd'].map((id) => q.add(id, id, 'update'))
    const p = q.add('p', 'P', 'update')
    const e = q.add('e', 'E', 'update')
    await until(() => a!.status === 'running')
    q.pause(p.id)
    q.move(d!.id, 'first')
    expect(ids(q)).toBe('adbcpe')
    q.move(d!.id, 'up') // First already.
    q.move(e.id, 'down') // Last already.
    q.move(a!.id, 'down') // Running.
    q.move(p.id, 'first') // Paused.
    expect(ids(q)).toBe('adbcpe')
    q.move(e.id, 'up')
    expect(ids(q)).toBe('adbepc')
    q.move(b!.id, 'down')
    expect(ids(q)).toBe('adebpc')
    expect(() => q.move('nope', 'up')).toThrow(/no longer in the queue/)
    const next = queue({})
    next.restore(saved)
    expect(ids(next)).toBe('adebpc')
    finish()
    await until(() => d!.status === 'running')
    q.pauseAll()
    finish()
  })

  it('pauses everything without starting anything', async () => {
    const started: string[] = []
    const q = queue({ command: async (t) => stoppable(() => started.push(t.gameId)) })
    for (const id of ['a', 'b', 'c']) q.add(id, id, 'update')
    await until(() => started.length === 1)
    q.pauseAll()
    await until(() => !q.busy)
    await soon()
    expect(started).toEqual(['a'])
    expect(q.list().map((t) => t.status)).toEqual(['paused', 'paused', 'paused'])
  })

  it.each([['that cannot stop', 'move'], ['that should not be stopped', 'uninstall']] as const)('leaves a job running %s', async (_name, kind) => {
    let finish = (): void => {}
    let runs = 0
    const q = queue({ command: async () => (kind === 'move' ? () => new Promise<void>((r) => { runs++; finish = r }) : stoppable((f) => { runs++; finish = f })) })
    const a = q.add('a', 'A', kind)
    const b = q.add('b', 'B', 'update')
    await until(() => runs === 1)
    q.pauseAll()
    expect([a.status, b.status]).toEqual(['running', 'paused'])
    finish()
    await until(() => a.status === 'done')
    await soon()
    expect(runs).toBe(1)
  })
})

describe('waiting while a game is open', () => {
  /** Counts how many jobs run at once. */
  const counting = () => {
    const seen = { starts: [] as string[], now: 0, most: 0, finish: (): void => {} }
    const q = queue({
      command: async (t) => (job) => new Promise<void>((resolve, reject) => {
        seen.starts.push(t.gameId)
        seen.most = Math.max(seen.most, ++seen.now)
        const end = (fn: () => void): void => { seen.now--; fn() }
        // Stopping takes a moment, as it does for a real tool.
        job.signal.addEventListener('abort', () => setTimeout(() => end(() => reject(new Error('stopped'))), 20))
        seen.finish = () => end(resolve)
      })
    })
    return { q, seen }
  }

  it('stops a download, keeps its place, and goes on afterwards', async () => {
    const { q, seen } = counting()
    const a = q.add('a', 'A', 'install')
    const b = q.add('b', 'B', 'update')
    const byHand = q.add('c', 'C', 'repair')
    q.pause(byHand.id)
    await until(() => seen.now === 1)
    q.suspend()
    expect([a.status, a.waitingFor, b.waitingFor, byHand.waitingFor]).toEqual(['queued', 'game', 'game', undefined])
    await until(() => !q.busy)
    q.wake()
    q.pause(b.id) // Stays paused afterwards.
    const d = q.add('d', 'D', 'update')
    expect([b.waitingFor, d.waitingFor]).toEqual([undefined, 'game'])
    await soon()
    expect(seen.starts).toEqual(['a'])
    q.unsuspend()
    await until(() => seen.starts.length === 2)
    expect(seen.starts).toEqual(['a', 'a'])
    expect([a.status, a.waitingFor, b.status, byHand.status]).toEqual(['running', undefined, 'paused', 'paused'])
    seen.finish()
    await until(() => seen.starts.length === 3)
    seen.finish()
    await until(() => d.status === 'done')
  })

  it('says when a download that had to stop is really gone', async () => {
    let gone = (): void => {}
    const q = queue({ command: async () => (job) => new Promise<void>((_, reject) => { void job.signal; gone = () => reject(new Error('stopped')) }) })
    q.add('a', 'A', 'install')
    await soon()
    let told = 0
    void q.suspend().then(() => told++)
    void q.suspend().then(() => told++) // Asked again meanwhile.
    await soon()
    expect([told, q.busy]).toEqual([0, true])
    gone()
    await until(() => told === 2)
    expect(q.busy).toBe(false)
  })

  it('tells jobs cut off by closing from those the user paused', async () => {
    let saved: SizedTask[] = []
    const q = queue({ command: async () => stoppable(() => {}), save: (l) => { saved = structuredClone(l) } })
    for (const id of ['a', 'b', 'c']) q.add(id, id, 'update')
    await soon()
    q.pause(q.list()[2]!.id)
    await q.stopAll()
    const next = queue({})
    next.restore(saved)
    expect(next.list().map((t) => [t.gameId, t.status, !!t.cutOff])).toEqual([['a', 'paused', true], ['b', 'paused', true], ['c', 'paused', false]])
    next.resume(next.list()[0]!.id)
    expect(next.list()[0]!.cutOff).toBeUndefined()
  })

  it('lets other work carry on, and work that cannot stop', async () => {
    let finish = (): void => {}
    let runs = 0
    const q = queue({ command: async () => () => new Promise<void>((r) => { runs++; finish = r }) })
    const a = q.add('a', 'A', 'install')
    const b = q.add('b', 'B', 'sync')
    await until(() => runs === 1)
    q.suspend()
    expect(a.status).toBe('running')
    finish()
    await until(() => runs === 2)
    expect([a.status, b.status]).toEqual(['done', 'running'])
    finish()
  })

  it('counts a job as done that finished as it was being stopped', async () => {
    let finish = (): void => {}
    const q = queue({ command: async () => (job) => new Promise<void>((r) => { void job.signal; finish = r }) })
    const t = q.add('a', 'A', 'install')
    await soon()
    q.suspend()
    finish()
    await until(() => t.status === 'done')
    expect(t.waitingFor).toBeUndefined()
    q.unsuspend()
    await soon()
    expect(t.status).toBe('done')
  })

  it('never runs two at once when a game opens and closes quickly', async () => {
    const { q, seen } = counting()
    const a = q.add('a', 'A', 'install')
    q.add('b', 'B', 'install')
    await until(() => seen.now === 1)
    for (let i = 0; i < 3; i++) { q.suspend(); q.unsuspend() }
    await until(() => seen.starts.length === 2)
    await soon()
    expect([seen.starts, seen.most, a.status]).toEqual([['a', 'a'], 1, 'running'])
    q.suspend()
    let saved: SizedTask[] = []
    ;(q as unknown as { opts: TaskQueueOptions }).opts.save = (l) => { saved = structuredClone(l) }
    q.move(q.list()[1]!.id, 'first')
    await q.stopAll()
    expect(saved.map((t) => [t.gameId, t.status, t.waitingFor])).toEqual([['b', 'queued', undefined], ['a', 'queued', undefined]])
  })
})

it('recovers backup jobs into manual review without scheduling interrupted automatic updates', () => {
  const q = queue({})
  const jobs = [
    { id: 'j1', gameId: 'one', title: 'One', kind: 'update', status: 'running', cutOff: true },
    { id: 'j2', gameId: 'two', title: 'Two', kind: 'move', status: 'queued', target: 'C:\\Games' }
  ]
  q.restore(jobs, true)
  expect(q.list()).toHaveLength(2)
  expect(q.list().every((task) => task.status === 'paused' && !task.cutOff)).toBe(true)
  expect(q.busy).toBe(false)
})

it('keeps a valid saved queue authoritative, but never checkpoints a wholly or partly malformed job list', () => {
  const good = { id: '1', gameId: 'one', title: 'One', kind: 'update', status: 'running' }
  expect(readSavedJobs(JSON.stringify([good]))).toEqual([good])
  expect(readSavedJobs('[]')).toEqual([])
  for (const bad of ['[1]', '[{}]', JSON.stringify([good, { broken: true }])]) expect(readSavedJobs(bad)).toBeNull()
})
