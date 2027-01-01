import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunResult } from '../src/main/exec'
import { BATCH_MS, LogBuffer, MAX_ENTRIES, redact, startLog, withoutName } from '../src/main/log'
import {
  Journal, lengthText, scanFinished, scanStarted, sessionLines, sessionText, storeCounts, taskLines, toolCall, toolProblem, updateLine
} from '../src/main/log-lines'
import type { LogEntry, Task } from '../src/shared/types'

const who = { home: 'C:\\Users\\Jane Doe', user: 'Jane Doe' }
const clean = (text: string): string => redact(text, who)

describe('redact', () => {
  it.each([
    ['C:\\Users\\Jane Doe\\Games\\x.exe is missing', '%USERPROFILE%\\Games\\x.exe is missing'],
    ['c:/users/jane doe/Games', '%USERPROFILE%/Games'],
    ['{"path":"C:\\\\Users\\\\Jane Doe\\\\a"}', '{"path":"%USERPROFILE%\\\\a"}'],
    ['file:///C:/Users/Jane%20Doe/a.png', 'file:///%USERPROFILE%/a.png'],
    ['C:\\Users\\JANEDO~1\\AppData', 'C:\\Users\\%USERNAME%\\AppData'],
    ['C:\\Users\\Public\\Games', 'C:\\Users\\Public\\Games'],
    ['D:\\Saves\\Jane Doe\\slot1', 'D:\\Saves\\%USERNAME%\\slot1']
  ])('takes names out of paths: %s', (text, wanted) => expect(clean(text)).toBe(wanted))

  it.each([
    ['https://embed.gog.com/on_login_success?origin=client&code=AbC123xyz done', 'https://embed.gog.com/on_login_success?[removed] done'],
    ['https://x.com/a#access_token=abc', 'https://x.com/a?[removed]'],
    ['https://me:secret@x.com/a', 'https://x.com/a'],
    ['Authorization: Bearer abcdEFGH.123-456_x', 'Authorization: Bearer [removed]'],
    ['"authorizationCode":"0f9d8c7b6a5e4d3c"', '"authorizationCode":"[removed]"'],
    ['refresh_token=abc123', 'refresh_token=[removed]'],
    ['got 0f9d8c7b6a5e4d3c2b1a0f9d8c7b6a5e back', 'got [removed] back'],
    ['signed in as jane.doe+x@mail.example.co.uk.', 'signed in as [e-mail].']
  ])('takes out codes and addresses: %s', (text, wanted) => expect(clean(text)).toBe(wanted))

  it.each([
    "The update job for Half-Life 2: Episode One failed: The drive is full.",
    "Error: EPERM: operation not permitted, rename { errno: -4048, code: 'EPERM', syscall: 'rename' }",
    'legendary ended with code 1, exit code: 5',
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\csgo.exe',
    'https://github.com/jaytmdev/obsidian/releases could not be reached',
    'electron@45.8.2 at 2026-01-31T18-04-05-123Z',
    'ERR_UPDATER_LATEST_VERSION_NOT_FOUND'
  ])('leaves ordinary text alone: %s', (text) => expect(clean(text)).toBe(text))

  it('takes out an account name only where it is a word', () => {
    expect(withoutName('Ana (ana) banana', 'Ana')).toBe('[account] ([account]) banana')
  })
})

describe('the log file', () => {
  let dir: string
  const before = { error: console.error, warn: console.warn }
  const listeners = ['uncaughtExceptionMonitor', 'unhandledRejection'].map((name) => [name, process.listeners(name as 'exit')] as const)
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'obsidian-log-'))
    console.error = vi.fn()
    console.warn = vi.fn()
  })
  afterEach(() => {
    Object.assign(console, before)
    for (const [name, kept] of listeners) {
      for (const fn of process.listeners(name as 'exit')) if (!kept.includes(fn)) process.off(name, fn)
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('gets what goes to the console, cleaned, and the console still does too', () => {
    const shown = console.error
    const log = startLog(dir)
    log.note('started')
    console.error('Could not reach a@b.com:', new Error('no'))
    console.warn('careful')
    expect(shown).toHaveBeenCalledWith('Could not reach a@b.com:', expect.any(Error))
    const text = readFileSync(join(dir, 'logs', 'obsidian.log'), 'utf8')
    expect(text).toMatch(/INFO started\n.*ERROR Could not reach \[e-mail\]: Error: no\n[^]*WARN careful\n$/)
    expect(log.tail(1)[0]).toMatch(/WARN careful$/)
  })

  it('never takes up more than two files of the size allowed', () => {
    const log = startLog(dir, 1000)
    for (let i = 0; i < 100; i++) log.note(`line ${i}`)
    const files = readdirSync(log.dir)
    expect(files.sort()).toEqual(['obsidian.log', 'obsidian.log.1'])
    for (const file of files) expect(statSync(join(log.dir, file)).size).toBeLessThanOrEqual(1000)
    expect(log.tail(30).map((l) => l.split(' ').at(-1))).toEqual(Array.from({ length: 30 }, (_, i) => String(70 + i)))
  })

  it('says nothing when it cannot be written', () => {
    writeFileSync(join(dir, 'logs'), 'in the way')
    const shown = vi.mocked(console.error)
    const log = startLog(dir)
    expect(() => console.error('x')).not.toThrow()
    expect(shown).toHaveBeenCalledTimes(1)
    expect(log.tail(5)).toEqual([])
    expect(log.entries().map((e) => e.text)).toEqual(['x']) // The console still has it.
    rmSync(join(dir, 'logs'))
    mkdirSync(join(dir, 'logs', 'obsidian.log'), { recursive: true })
    expect(() => console.warn('x')).not.toThrow()
    expect(existsSync(join(dir, 'logs', 'obsidian.log'))).toBe(true)
  })
})

describe('what the console is given', () => {
  let dir: string
  const before = { error: console.error, warn: console.warn }
  const listeners = ['uncaughtExceptionMonitor', 'unhandledRejection'].map((name) => [name, process.listeners(name as 'exit')] as const)
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'obsidian-log-'))
    console.error = vi.fn()
    console.warn = vi.fn()
  })
  afterEach(() => {
    vi.useRealTimers()
    Object.assign(console, before)
    for (const [name, kept] of listeners) {
      for (const fn of process.listeners(name as 'exit')) if (!kept.includes(fn)) process.off(name, fn)
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps only the last lines, and goes on counting', () => {
    const buffer = new LogBuffer(3)
    for (let i = 1; i <= 5; i++) buffer.add('INFO', `line ${i}`, i * 1000)
    expect(buffer.entries()).toEqual([
      { id: 3, time: 3000, level: 'info', text: 'line 3' },
      { id: 4, time: 4000, level: 'info', text: 'line 4' },
      { id: 5, time: 5000, level: 'info', text: 'line 5' }
    ])
    buffer.entries().pop() // A copy, so nobody else can empty it.
    expect(buffer.entries()).toHaveLength(3)
    expect(MAX_ENTRIES).toBe(2000)
    const full = new LogBuffer()
    for (let i = 0; i < MAX_ENTRIES + 10; i++) full.add('INFO', 'x')
    expect(full.entries()).toHaveLength(MAX_ENTRIES)
    expect(full.entries()[0]!.id).toBe(11)
  })

  it('cuts a very long line short, which the file keeps whole', () => {
    const log = startLog(dir)
    log.note('start ' + 'word '.repeat(2000))
    const [entry] = log.entries()
    expect(entry!.text).toHaveLength(4001)
    expect(entry!.text.endsWith('…')).toBe(true)
    expect(readFileSync(join(dir, 'logs', 'obsidian.log'), 'utf8').length).toBeGreaterThan(10_000)
  })

  it('says how serious each line is', () => {
    const log = startLog(dir)
    log.note('fine')
    console.warn('careful')
    console.error('broken')
    process.emit('uncaughtExceptionMonitor', new Error('the end'), 'uncaughtException')
    expect(log.entries().map(({ id, level, text }) => [id, level, text.split('\n')[0]])).toEqual([
      [1, 'info', 'fine'], [2, 'warn', 'careful'], [3, 'error', 'broken'], [4, 'error', 'Error: the end']
    ])
    expect(readFileSync(join(dir, 'logs', 'obsidian.log'), 'utf8')).toMatch(/INFO fine\n.* WARN careful\n.* ERROR broken\n.* CRASH Error: the end\n/)
  })

  it('has the same cleaned text as the file, with the time it was written', () => {
    const log = startLog(dir)
    const from = Date.now()
    console.error('Could not reach a@b.com with refresh_token=abc123 in C:\\Users\\Someone\\Games:', new Error('no'))
    log.note('first\nsecond')
    const [problem, note] = log.entries()
    expect(problem!.text).toMatch(/^Could not reach \[e-mail\] with refresh_token=\[removed\] in C:\\Users\\%USERNAME%\\Games: Error: no\n/)
    expect(JSON.stringify(log.entries())).not.toMatch(/a@b\.com|abc123|Someone/)
    expect(note!.text).toBe('first\nsecond') // The file indents what follows a line break. The console draws it as it is.
    expect(problem!.time).toBeGreaterThanOrEqual(from)
    expect(problem!.time).toBeLessThanOrEqual(Date.now())
    const file = readFileSync(join(dir, 'logs', 'obsidian.log'), 'utf8')
    expect(file).toContain(`${new Date(problem!.time).toISOString()} ERROR ${problem!.text.replace(/\n/g, '\n  ')}\n`)
    expect(file).toContain(' INFO first\n  second\n')
  })

  it('leaves out the names of accounts, in the file too', () => {
    const log = startLog(dir)
    let names = ['Ana', '']
    log.hide(() => names)
    console.error('Ana (ana) has no licence for Banana')
    names = []
    log.note('Ana is back')
    expect(log.entries().map((e) => e.text)).toEqual(['[account] ([account]) has no licence for Banana', 'Ana is back'])
    expect(readFileSync(join(dir, 'logs', 'obsidian.log'), 'utf8')).toMatch(/ERROR \[account\] \(\[account\]\) has no licence for Banana\n/)
  })

  it('hands new lines on together, at most every quarter of a second', () => {
    vi.useFakeTimers()
    const log = startLog(dir)
    log.note('before anyone listens')
    expect(vi.getTimerCount()).toBe(0) // Nobody to tell, so nothing to wait for.
    const sent: LogEntry[][] = []
    const stop = log.follow((entries) => sent.push(entries))
    log.note('one')
    vi.advanceTimersByTime(100)
    console.warn('two')
    vi.advanceTimersByTime(BATCH_MS - 101)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent.map((batch) => batch.map((e) => [e.id, e.level, e.text]))).toEqual([[[2, 'info', 'one'], [3, 'warn', 'two']]])
    vi.advanceTimersByTime(10 * BATCH_MS)
    expect(sent).toHaveLength(1) // Nothing new, nothing sent.
    log.note('three')
    vi.advanceTimersByTime(BATCH_MS)
    expect(sent[1]!.map((e) => e.text)).toEqual(['three'])
    log.note('never sent')
    stop()
    expect(vi.getTimerCount()).toBe(0)
    log.note('nor this')
    vi.advanceTimersByTime(10 * BATCH_MS)
    expect(sent).toHaveLength(2)
    expect(log.entries().map((e) => e.text)).toEqual(['before anyone listens', 'one', 'two', 'three', 'never sent', 'nor this'])
  })

  it('tells only the last to ask, and survives one that fails', () => {
    vi.useFakeTimers()
    const buffer = new LogBuffer(5, 250)
    const first = vi.fn()
    const stopFirst = buffer.follow(first)
    const second = vi.fn((_entries: LogEntry[]) => { throw new Error('the window has gone') })
    buffer.follow(second)
    stopFirst() // Too late to stop anything: the second has taken over.
    for (let i = 1; i <= 8; i++) buffer.add('INFO', `line ${i}`)
    expect(() => vi.advanceTimersByTime(250)).not.toThrow()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    // No more than the console keeps.
    expect(second.mock.calls[0]![0].map((e) => e.id)).toEqual([4, 5, 6, 7, 8])
    buffer.add('INFO', 'after the failure')
    vi.advanceTimersByTime(250)
    expect(second).toHaveBeenCalledTimes(2)
  })
})

describe('what is written down', () => {
  const task = (id: string, status: Task['status'], kind: Task['kind'] = 'install'): Task => ({ id, gameId: id, title: id.toUpperCase(), kind, status })

  it('writes how long something took', () => {
    expect([0, 400, 42_000, 59_400, 59_600, 300_000, 3_570_000, 3_600_000, 7_500_000, -5].map(lengthText)).toEqual([
      '0 s', '0 s', '42 s', '59 s', '1 min', '5 min', '1 h 0 min', '1 h 0 min', '2 h 5 min', '0 s'
    ])
  })

  it('writes how long a game was open to the second', () => {
    expect([0, 400, 42_000, 59_600, 725_000, 3_600_000, 3_618_000, 7_505_400, -5, NaN].map(sessionText)).toEqual([
      '0 s', '0 s', '42 s', '1 min 0 s', '12 min 5 s', '1 h 0 min 0 s', '1 h 0 min 18 s', '2 h 5 min 5 s', '0 s', '0 s'
    ])
  })

  it('counts the games of each store', () => {
    expect(storeCounts([{ store: 'steam' }, { store: 'epic' }, { store: 'steam' }, { store: 'manual' }])).toBe('Steam 2, Epic 1, Added by you 1')
    expect(storeCounts([])).toBe('none')
    expect(scanStarted(false)).toBe('Looking for games on this PC.')
    expect(scanStarted(true)).toMatch(/asking the stores/)
    expect(scanFinished([{ store: 'steam', installed: true }, { store: 'gog', installed: false }], 2400))
      .toBe('The library scan took 2 s. Games: Steam 1, GOG 1. Installed: 1 of 2.')
  })

  it('says when a game starts and when it is seen running, once each', () => {
    const title = (id: string): string => `Game ${id}`
    expect(sessionLines({}, { a: 'starting' }, title)).toEqual(['Game a is starting.'])
    expect(sessionLines({ a: 'starting' }, { a: 'starting' }, title)).toEqual([])
    expect(sessionLines({ a: 'starting' }, { a: 'running', b: 'running' }, title)).toEqual(['Game a is running.', 'Game b is running.'])
    expect(sessionLines({ a: 'running' }, {}, title)).toEqual([]) // How it ended is said where that is known.
  })

  it('says when a job starts or is paused, and nothing about its progress', () => {
    const seen = new Map<string, Task['status']>()
    expect(taskLines(seen, [task('a', 'queued'), task('b', 'paused', 'update')])).toEqual([]) // One brought back from last time.
    expect(taskLines(new Map([['a', 'queued']]), [task('a', 'running')])).toEqual(['The install job for A started.'])
    const halfway: Task = { ...task('a', 'running'), percent: 50 }
    expect(taskLines(new Map([['a', 'running']]), [halfway])).toEqual([])
    expect(taskLines(new Map([['a', 'running']]), [task('a', 'paused')])).toEqual(['The install job for A was paused.'])
    expect(taskLines(new Map([['a', 'running']]), [task('a', 'done'), task('c', 'running', 'move')])).toEqual(['The move job for C started.'])
  })

  it('follows a check for a new version, but not each percent of the download', () => {
    expect(updateLine('idle', { state: 'checking' })).toBe('Checking for a new version of Obsidian.')
    expect(updateLine('checking', { state: 'current' })).toBe('Obsidian is up to date.')
    expect(updateLine('checking', { state: 'unavailable' })).toMatch(/can't update itself/)
    expect(updateLine('checking', { state: 'downloading', version: '1.2.0', percent: 0 })).toBe('Downloading Obsidian 1.2.0.')
    expect(updateLine('downloading', { state: 'downloading', version: '1.2.0', percent: 40 })).toBeNull()
    expect(updateLine('downloading', { state: 'ready', version: '1.2.0' })).toMatch(/1\.2\.0 is downloaded/)
    expect(updateLine('checking', { state: 'failed', error: 'x' })).toBeNull() // The updater writes that down itself.
  })

  it('names a tool and its command, and nothing else it was given', () => {
    expect(toolCall('C:\\Users\\Jane Doe\\AppData\\tools\\legendary\\legendary.exe', ['list', '--third-party'])).toBe('legendary list')
    expect(toolCall('/opt/tools/nile', ['auth', '--login', '--non-interactive'])).toBe('nile auth')
    expect(toolCall('D:\\gogdl.EXE', ['--auth-config-path', 'C:\\Users\\Jane\\auth.json', 'auth', '--code', 'AbC123'])).toBe('gogdl auth')
    expect(toolCall('legendary.exe', ['-y', 'sync-saves', 'Fortnite', '--save-path', 'D:\\saves'])).toBe('legendary sync-saves')
    expect(toolCall('nile.exe', ['--code', '0f9D8c7b'])).toBe('nile')
  })

  it('says what went wrong with a tool from what it printed as errors only', () => {
    const result = (extra: Partial<RunResult>): RunResult => ({ code: 0, stdout: '', stderr: '', ...extra })
    expect(toolProblem(result({ stdout: 'ERROR: not really' }))).toBeNull()
    expect(toolProblem(result({ code: 1 }))).toBe('ended with code 1.')
    expect(toolProblem(result({ code: 2, stdout: '{"displayName":"Jane"}', stderr: '[cli] INFO: hello\n[cli] ERROR: Login failed\n' })))
      .toBe('ended with code 2: Login failed')
    expect(toolProblem(result({ code: 1, stopped: true }))).toBe('took too long and was stopped.')
  })

  it('keeps a journal that only writes what has changed', async () => {
    const notes: string[] = []
    const warnings: string[] = []
    const journal = new Journal((line) => notes.push(line), (line) => warnings.push(line))
    const title = (id: string): string => id.toUpperCase()
    journal.scanStarted(false)
    const open: Record<string, 'starting' | 'running'> = { a: 'starting' }
    journal.sessions(open, title)
    journal.sessions(open, title)
    open['a'] = 'running' // The same list, changed in place.
    journal.sessions(open, title)
    journal.sessions({}, title)
    journal.sessionEnded('A', 3_905_400)
    journal.sessionLost('B')
    journal.tasks([task('a', 'queued')])
    journal.tasks([task('a', 'running')])
    journal.tasks([{ ...task('a', 'running'), percent: 10 }])
    journal.taskDone(task('a', 'done'))
    journal.updateChanged({ state: 'checking' })
    journal.updateChanged({ state: 'downloading', version: '2.0.0', percent: 0 })
    journal.updateChanged({ state: 'downloading', version: '2.0.0', percent: 50 })
    journal.updateChanged({ state: 'failed', error: 'x' })
    journal.updateChanged({ state: 'checking' })
    journal.toolUpdates({})
    journal.toolUpdates({ legendary: '0.20.40', nile: '1.2.0' })
    journal.toolUpdates({ legendary: '0.20.40', nile: '1.2.0' })
    journal.gameUpdates([])
    journal.gameUpdates(['A', 'B'])
    expect(notes).toEqual([
      'Looking for games on this PC.',
      'A is starting.',
      'A is running.',
      'A closed after 1 h 5 min 5 s.',
      'B was started, but Obsidian never saw it running.',
      'The install job for A started.',
      'The install job for A finished.',
      'Checking for a new version of Obsidian.',
      'Downloading Obsidian 2.0.0.',
      'Checking for a new version of Obsidian.',
      'Newer store tools are out: legendary 0.20.40, nile 1.2.0.',
      'Updates are out for: A, B.'
    ])
    expect(warnings).toEqual([])
  })

  it('warns when a store tool fails, once for the same failure, and hands the result on as it is', async () => {
    const warnings: string[] = []
    const journal = new Journal(() => {}, (line) => warnings.push(line))
    let next: RunResult | Error = { code: 1, stdout: 'secret answer', stderr: 'ERROR: offline' }
    const calls: unknown[][] = []
    const run = journal.tools(async (...args) => {
      calls.push(args)
      if (next instanceof Error) throw next
      return next
    })
    const list = (): Promise<RunResult> => run('C:\\tools\\legendary.exe', ['list', '--code', 'AbC123xyz'], { timeoutMs: 5 })
    expect(await list()).toBe(next)
    expect(calls).toEqual([['C:\\tools\\legendary.exe', ['list', '--code', 'AbC123xyz'], { timeoutMs: 5 }]])
    await list()
    expect(warnings).toEqual(['legendary list ended with code 1: offline'])
    await run('C:\\tools\\legendary.exe', ['info', 'Fortnite'])
    expect(warnings).toHaveLength(2) // Another command is another matter.
    next = { code: 0, stdout: '[]', stderr: '' }
    await list()
    next = { code: 1, stdout: '', stderr: 'ERROR: offline' }
    await list()
    expect(warnings.filter((w) => w.startsWith('legendary list'))).toHaveLength(2) // It worked in between, so it is news again.
    next = Object.assign(new Error('spawn C:\\tools\\legendary.exe ENOENT'), { code: 'ENOENT' })
    await expect(list()).rejects.toBe(next)
    expect(warnings.at(-1)).toBe('legendary list could not be run: spawn C:\\tools\\legendary.exe ENOENT')
    expect(warnings.join('\n')).not.toMatch(/AbC123xyz|secret answer|Fortnite/)
  })

  it('warns through the console by default, which the log takes up', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await new Journal(() => {}).tools(async () => ({ code: 3, stdout: '', stderr: '' }))('nile.exe', ['library', 'sync'])
    expect(warn).toHaveBeenCalledWith('nile library ended with code 3.')
    warn.mockRestore()
  })
})
