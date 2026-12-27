import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { redact, startLog, withoutName } from '../src/main/log'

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
    rmSync(join(dir, 'logs'))
    mkdirSync(join(dir, 'logs', 'obsidian.log'), { recursive: true })
    expect(() => console.warn('x')).not.toThrow()
    expect(existsSync(join(dir, 'logs', 'obsidian.log'))).toBe(true)
  })
})
