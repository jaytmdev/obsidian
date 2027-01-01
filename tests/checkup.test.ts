import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Checkup, drivesNow, isReachable, keyOf, missingGames, WINDOWS_ADDRESSES } from '../src/main/checkup'
import { DRIVER_OLD_AFTER_MS, obsidianChecks, windowsChecks, type ObsidianFacts } from '../src/main/checkup/checks'
import { askWindows, driverVersion, readFacts, readPlan, SCRIPT } from '../src/main/checkup/windows-facts'
import { CheckPanel } from '../src/renderer/src/CheckupPage'
import { actionText, checkText, inOrder, itemText, problemsIn } from '../src/renderer/src/checkup-view'
import { OBSIDIAN_CHECKS, WINDOWS_CHECKS, type Check, type CheckResult } from '../src/shared/checkup'
import { setLanguage } from '../src/shared/i18n'
import { LANGUAGES } from '../src/shared/languages'
import { en } from '../src/shared/locales/en'
import type { Game } from '../src/shared/types'

const GB = 1024 ** 3
const NOW = Date.UTC(2027, 0, 1)
const healthy: ObsidianFacts = {
  version: '1.2.0', update: { state: 'current' }, scanned: true, scanErrors: {}, expired: [],
  tools: [{ id: 'legendary', ready: true, needed: true }, { id: 'nile', ready: false, needed: false }],
  missing: [], failedJobs: [], drives: [{ root: 'C:\\', free: 200 * GB, total: 1000 * GB, forInstalls: true }],
  backup: { reachable: true }, withSaves: 2, withoutBackup: []
}
const of = (facts: Partial<ObsidianFacts>, id: Check['id']): Check | undefined => obsidianChecks({ ...healthy, ...facts }).find((c) => c.id === id)
const card = { name: 'NVIDIA GeForce RTX 5070 Ti', version: '32.0.15.7270', at: NOW - 1000, device: 'PCI\\VEN_10DE' }
const printed = (raw: object): string => JSON.stringify({ cards: [card], automatic: true, pagefiles: [{ mb: 4096, temporary: false }], scheduling: [2], gameMode: [1], ...raw })

afterEach(() => void setLanguage('en', 'en-US'))

describe('what Windows says', () => {
  it('is read from one line of JSON', () => {
    expect(readFacts(printed({}))).toEqual({
      cards: [{ name: card.name, version: '572.70', driverAt: NOW - 1000 }], pagefile: { automatic: true, bytes: 4 * GB }, gpuScheduling: 'on', gameMode: 'on'
    })
    expect(readFacts(`\ufeffWARNING: something\r\n${printed({})}\r\n`).gameMode).toBe('on')
  })

  it.each(['', 'nothing', '{', '[]', 'null', '5', '{"cards":', '"{}"'])('says nothing when it prints %s', (text) => {
    for (const value of Object.values(readFacts(text))) expect(value).toBeUndefined()
  })

  it('may have parts missing or odd', () => {
    expect(readFacts('{}')).toEqual({ cards: undefined, pagefile: undefined, gpuScheduling: undefined, gameMode: undefined })
    expect(readFacts(printed({ cards: 'x', automatic: null, pagefiles: undefined, scheduling: 2, gameMode: ['1'] })))
      .toEqual({ cards: [], pagefile: undefined, gpuScheduling: undefined, gameMode: undefined })
    expect(readFacts(printed({ cards: [null, 5, {}, { name: 7 }, { name: 'X', at: 'then', version: 3 }] })).cards).toEqual([{ name: 'X', version: '', driverAt: null }])
    expect(readFacts(printed({ cards: { ...card, at: -5 } })).cards).toEqual([{ name: card.name, version: '572.70', driverAt: null }]) // One that isn't in a list.
  })

  it('leaves out cards that only programs made, unless there are no others', () => {
    const made = { name: 'Parsec Virtual Display Adapter', version: '1', at: null, device: 'ROOT\\DISPLAY\\0000' }
    expect(readFacts(printed({ cards: [made, card] })).cards!.map((c) => c.name)).toEqual([card.name])
    expect(readFacts(printed({ cards: [made] })).cards).toHaveLength(1)
  })

  it('tells a page file from none, and from one Windows made for now', () => {
    expect(readFacts(printed({ automatic: false })).pagefile).toEqual({ automatic: false, bytes: 4 * GB })
    expect(readFacts(printed({ automatic: false, pagefiles: [] })).pagefile).toBeNull()
    expect(readFacts(printed({ automatic: false, pagefiles: [{ mb: 800, temporary: true }] })).pagefile).toBeNull()
  })

  it('tells a setting nobody chose from one that could not be read', () => {
    expect(readFacts(printed({ scheduling: [null], gameMode: [] }))).toMatchObject({ gpuScheduling: 'default', gameMode: 'default' })
    expect(readFacts(printed({ scheduling: [1], gameMode: [0] }))).toMatchObject({ gpuScheduling: 'off', gameMode: 'off' })
    expect(readFacts(printed({ scheduling: [9] })).gpuScheduling).toBeUndefined()
  })

  it('has the driver number NVIDIA uses, and every other as it is', () => {
    expect(driverVersion('NVIDIA GeForce GTX 1060', '31.0.15.3623')).toBe('536.23')
    expect(driverVersion('NVIDIA GeForce GTX 1060', '27.21.14.5671')).toBe('456.71')
    expect(driverVersion('NVIDIA X', '5.1')).toBe('5.1')
    expect(driverVersion('AMD Radeon RX 7800 XT', '32.0.12019.1028')).toBe('32.0.12019.1028')
  })

  it('knows the power plan by its number, in any language', () => {
    expect(readPlan('GUID du mode de gestion de l’alimentation : 381b4222-f694-41f0-9685-ff5bb260df2e  (Utilisation normale)')).toBe('balanced')
    expect(readPlan('Power Scheme GUID: A1841308-3541-4FAB-BC81-F71556F20B4A  (Power saver)')).toBe('saver')
    expect(readPlan('Power Scheme GUID: 11111111-2222-3333-4444-555555555555  (Mine)')).toBe('own')
    expect(readPlan('')).toBeUndefined()
  })

  it('is asked with fixed lines that only read, and a time limit', async () => {
    const asked: { file: string; args: string[]; limit?: number }[] = []
    const facts = await askWindows(async (file, args, opts) => {
      asked.push({ file, args, limit: opts?.timeoutMs })
      if (file.includes('powercfg')) throw new Error('ENOENT')
      return { code: 0, stdout: printed({}), stderr: '', stopped: true }
    })
    expect(facts).toMatchObject({ powerPlan: undefined, memory: expect.any(Number) })
    expect(facts.cards).toBeUndefined() // Stopped halfway, so what it printed isn't all there is.
    expect(asked.map((a) => a.args.at(-1)!.includes(SCRIPT) || a.args.join() === '/getactivescheme')).toEqual([true, true])
    for (const { limit } of asked) expect(limit).toBeGreaterThan(0)
    // Only cmdlets that read. Nothing sets, makes, removes or starts anything.
    const cmdlets = new Set([...SCRIPT.matchAll(/\b[A-Z][A-Za-z]+-[A-Z]\w+/g)].map(([name]) => name))
    expect([...cmdlets].sort()).toEqual(['ConvertTo-Json', 'ForEach-Object', 'Get-CimInstance', 'Get-ItemProperty', 'Test-Path'])
  })
})

describe('Obsidian and the games', () => {
  it('has nothing to say about when all is well', () => {
    const checks = obsidianChecks(healthy)
    expect(checks.map((c) => c.id)).toEqual(OBSIDIAN_CHECKS)
    expect(checks.every((c) => c.state === 'ok' && !c.action)).toBe(true)
  })

  it('counts only what is broken as a problem', () => {
    expect(of({ update: { state: 'ready', version: '2' } }, 'app')).toMatchObject({ state: 'note', values: { version: '2' } })
    expect(of({ update: { state: 'failed', error: 'offline' } }, 'app')!.state).toBe('note')
    expect(of({ scanErrors: { steam: 'No.' } }, 'scan')).toMatchObject({ state: 'problem', items: ['Steam: No.'] })
    expect(of({ scanned: false }, 'scan')!.state).toBe('note')
    expect(of({ backup: null }, 'backupFolder')!.state).toBe('note')
    expect(of({ backup: { reachable: false } }, 'backupFolder')!.state).toBe('problem')
    expect(of({ failedJobs: [{ id: '1', title: 'A', error: 'full' }] }, 'jobs')).toMatchObject({ state: 'problem', items: ['A: full'], action: { page: 'downloads' } })
    expect(of({ missing: [{ id: 'a', title: 'A' }] }, 'programs')).toMatchObject({ state: 'problem', action: { kind: 'game', gameId: 'a' } })
  })

  it('tells an expired sign-in once', () => {
    const facts = { expired: ['ea' as const], scanErrors: { ea: 'Sign in again.', gog: 'Offline.' } }
    expect(of(facts, 'signIn')).toMatchObject({ state: 'problem', items: ['EA'] })
    expect(of(facts, 'scan')!.items).toEqual(['GOG: Offline.'])
  })

  it('misses a tool only when something needs it', () => {
    expect(of({ tools: [{ id: 'nile', ready: false, needed: true }] }, 'tools')).toMatchObject({ state: 'problem', items: ['nile'] })
    expect(of({ tools: [{ id: 'nile', ready: false, needed: false }] }, 'tools')).toMatchObject({ state: 'ok', say: 'checkup.say.toolsNone' })
    expect(of({ tools: [{ id: 'gogdl', ready: true, needed: true, newer: '1.2' }] }, 'tools')).toMatchObject({ state: 'note', items: ['gogdl 1.2'] })
  })

  it('looks at every drive, and names the ones that are short', () => {
    const drive = (root: string, free: number | null, forInstalls = false) => ({ root, free: free && free * GB, total: 500 * GB, forInstalls })
    expect(of({ drives: [drive('C:\\', 100), drive('D:\\', 4), drive('E:\\', 20)] }, 'space')).toMatchObject({ state: 'problem', items: [{ drive: 'D:\\' }] })
    expect(of({ drives: [drive('C:\\', 100), drive('E:\\', 20)] }, 'space')).toMatchObject({ state: 'note', items: [{ drive: 'E:\\' }] })
    expect(of({ drives: [drive('C:\\', 100), drive('F:\\', null)] }, 'space')!.state).toBe('ok') // A drive with games that is away. Those are missing.
    expect(of({ drives: [drive('F:\\', null, true)] }, 'space')).toMatchObject({ state: 'problem', values: { name: 'F:\\' } })
    expect(of({ drives: [{ ...drive('C:\\', 1), free: 0 }] }, 'space')!.state).toBe('problem')
  })

  it('says nothing of backups when they cannot be looked at', () => {
    expect(of({ backup: null, withoutBackup: [{ id: 'a', title: 'A' }] }, 'backups')).toBeUndefined()
    expect(of({ withoutBackup: [{ id: 'a', title: 'A' }] }, 'backups')).toMatchObject({ state: 'note', items: ['A'], values: { count: 1 } })
    expect(of({ withSaves: 0 }, 'backups')!.say).toBe('checkup.say.backupsUnused')
  })
})

describe('this PC', () => {
  const facts = { ...readFacts(printed({})), memory: 31 * GB, powerPlan: 'balanced' as const }
  const state = (extra: object, id: Check['id']): string | undefined => windowsChecks({ ...facts, ...extra }, NOW).find((c) => c.id === id)?.state
  it('has nothing to say about when all is well', () => {
    const checks = windowsChecks(facts, NOW)
    expect(checks.map((c) => c.id)).toEqual(WINDOWS_CHECKS)
    expect(checks.every((c) => c.state === 'ok')).toBe(true)
  })
  it('never makes a problem of what Windows did not say', () => {
    expect(windowsChecks({}, NOW).every((c) => c.state === 'note')).toBe(true)
  })
  it('notes an old driver, little memory, no page file and the power saver', () => {
    const old = { ...facts.cards![0]!, driverAt: NOW - DRIVER_OLD_AFTER_MS - 1 }
    expect(state({ cards: [facts.cards![0]!, old] }, 'driver')).toBe('note')
    expect(state({ cards: [{ ...old, driverAt: null }] }, 'driver')).toBe('note')
    expect(state({ memory: 4 * GB }, 'memory')).toBe('note')
    expect(state({ memory: 7.7 * GB }, 'memory')).toBe('ok') // Sold as 8 GB.
    expect(state({ pagefile: null }, 'pagefile')).toBe('note')
    expect(state({ powerPlan: 'saver' }, 'powerPlan')).toBe('note')
    expect(state({ gpuScheduling: 'off', gameMode: 'off' }, 'gpuScheduling')).toBe('ok') // Only told.
  })
  it('goes by the card that games use, and not by the chip inside the processor', () => {
    const card = (name: string, old: boolean): object => ({ name, version: '1', driverAt: old ? NOW - DRIVER_OLD_AFTER_MS - 1 : NOW })
    for (const chip of ['AMD Radeon(TM) Graphics', 'AMD Radeon(TM) Vega 8 Graphics', 'AMD Radeon 780M Graphics', 'Intel(R) UHD Graphics 770', 'Intel(R) Arc(TM) Graphics']) {
      expect(state({ cards: [card(chip, true), card('NVIDIA GeForce RTX 5070 Ti', false)] }, 'driver'), chip).toBe('ok')
      expect(state({ cards: [card(chip, true)] }, 'driver'), chip).toBe('note')
    }
    for (const real of ['NVIDIA GeForce RTX 5070 Ti', 'AMD Radeon RX 7800 XT', 'Intel(R) Arc(TM) A770 Graphics']) {
      expect(state({ cards: [card('AMD Radeon(TM) Graphics', false), card(real, true)] }, 'driver'), real).toBe('note')
    }
  })
  it('has one problem: no driver at all', () => {
    const checks = windowsChecks({ ...facts, cards: [{ name: 'Microsoft Basic Display Adapter', version: '10', driverAt: 1 }] }, NOW)
    expect(checks.filter((c) => c.state === 'problem').map((c) => c.id)).toEqual(['graphics'])
    expect(checks.some((c) => c.id === 'driver')).toBe(false)
  })
  it('only ever opens pages of Windows settings', () => {
    for (const address of Object.values(WINDOWS_ADDRESSES)) expect(address).toMatch(/^ms-settings:[a-z-]+$/)
  })
})

describe('the check-up', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'obsidian-checkup-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const setup = (facts: () => Partial<ObsidianFacts>) => {
    const windows = vi.fn(async () => ({}))
    const onProblems = vi.fn()
    return { windows, onProblems, checkup: new Checkup({ file: join(dir, 'checkup.json'), obsidian: async () => ({ ...healthy, ...facts() }), windows, onProblems }) }
  }

  it('counts problems, and leaves out those put aside until they change', async () => {
    let missing = [{ id: 'a', title: 'A' }]
    const { checkup, onProblems } = setup(() => ({ missing }))
    const found = (await checkup.run('obsidian')).find((c) => c.id === 'programs')!
    expect([checkup.problems, found.dismissed]).toEqual([1, false])
    checkup.dismiss(found.key, true)
    expect(checkup.problems).toBe(0)
    expect(onProblems).toHaveBeenCalledTimes(2)
    // Kept for the next start.
    const next = setup(() => ({ missing }))
    expect((await next.checkup.run('obsidian')).find((c) => c.id === 'programs')!.dismissed).toBe(true)
    expect(next.checkup.problems).toBe(0)
    missing = [...missing, { id: 'b', title: 'B' }]
    expect((await next.checkup.run('obsidian')).find((c) => c.id === 'programs')!.dismissed).toBe(false)
    expect(next.checkup.problems).toBe(1)
    checkup.dismiss(found.key, false)
    expect(checkup.problems).toBe(1)
    expect(() => checkup.dismiss('made.up', true)).toThrow(/changed since/)
  })

  it('asks Windows once in a while, or when told to', async () => {
    const { checkup, windows } = setup(() => ({}))
    await Promise.all([checkup.run('windows'), checkup.run('windows')])
    await checkup.run('obsidian')
    expect(windows).toHaveBeenCalledTimes(1)
    await checkup.run('windows', true)
    expect(windows).toHaveBeenCalledTimes(2)
    windows.mockRejectedValueOnce(new Error('no'))
    expect((await checkup.run('windows', true)).every((c) => c.state === 'note')).toBe(true)
  })

  it('starts afresh from a damaged file', async () => {
    for (const text of ['damaged', '[]', 'null', '{"dismissed":[5,{}]}']) {
      writeFileSync(join(dir, 'checkup.json'), text)
      expect((await setup(() => ({ failedJobs: [{ id: '1', title: 'A', error: '' }] })).checkup.run('obsidian')).some((c) => c.dismissed)).toBe(false)
    }
  })

  it('knows a drive by its letter and not by its free space', () => {
    const space = (free: number): string => keyOf(of({ drives: [{ root: 'C:\\', free, total: 500 * GB, forInstalls: true }] }, 'space')!)
    expect(space(2 * GB)).toBe(space(3 * GB))
    expect(space(2 * GB)).not.toBe(space(20 * GB))
  })

  it('finds games whose files are gone', async () => {
    mkdirSync(join(dir, 'here'))
    writeFileSync(join(dir, 'here', 'a.exe'), '')
    const game = (id: string, extra: Partial<Game>): Game => ({ id, store: 'steam', installed: true, ...extra }) as Game
    const gone = await missingGames([
      game('folder', { installPath: join(dir, 'here') }), game('no folder', { installPath: join(dir, 'gone') }),
      game('not installed', { installed: false, installPath: join(dir, 'gone') }), game('unknown', {}),
      game('program', { helper: 'nile', installPath: join(dir, 'here'), exe: join(dir, 'here', 'a.exe') }),
      game('no program', { helper: 'nile', installPath: join(dir, 'here'), exe: join(dir, 'here', 'b.exe') }),
      game('by its store', { installPath: join(dir, 'here'), exe: join(dir, 'here', 'b.exe') }),
      game('by hand', { store: 'manual', missing: true })
    ])
    expect(gone.map((g) => g.id)).toEqual(['no folder', 'no program', 'by hand'])
    expect([await isReachable(dir), await isReachable(join(dir, 'gone')), await isReachable(join(dir, 'here', 'a.exe'))]).toEqual([true, false, false])
    expect(await drivesNow([], dir)).toEqual([{ root: parse(dir).root.toUpperCase(), free: expect.any(Number), total: expect.any(Number), forInstalls: true }])
  })
})

describe('the page', () => {
  /** Everything that can be found, one way or another. */
  const all: Check[] = [
    {}, { update: { state: 'ready' as const, version: '2' } }, { update: { state: 'downloading' as const, version: '2', percent: 1 } }, { update: { state: 'failed' as const, error: 'x' } },
    { update: { state: 'unavailable' as const } }, { update: { state: 'idle' as const } }, { scanned: false, scanErrors: {} }, { scanErrors: { steam: 'x' }, expired: ['ea' as const] },
    { tools: [] }, { tools: [{ id: 'nile' as const, ready: false, needed: true }] }, { tools: [{ id: 'nile' as const, ready: true, needed: true, newer: '2' }] },
    { missing: [{ id: 'a', title: 'A' }], failedJobs: [{ id: 'a', title: 'A', error: 'x' }] },
    ...[1, 20, null].map((n) => ({ drives: [{ root: 'C:\\', free: n && n * GB, total: 500 * GB, forInstalls: true }] })),
    { backup: null }, { backup: { reachable: false } }, { withSaves: 0 }, { withoutBackup: [{ id: 'a', title: 'A' }] }
  ].flatMap((facts) => obsidianChecks({ ...healthy, ...facts })).concat([
    {}, { cards: [{ name: 'Microsoft Basic Display Adapter', version: '1', driverAt: 1 }] }, { cards: [{ name: 'X', version: '1', driverAt: 1 }] },
    { cards: [{ name: 'X', version: '1', driverAt: NOW }], memory: 31 * GB, pagefile: null }, { cards: [{ name: 'X', version: '1', driverAt: null }], memory: GB, pagefile: { automatic: true, bytes: 1 } },
    { pagefile: { automatic: false, bytes: GB } }, ...(['on', 'off', 'default'] as const).map((s) => ({ gpuScheduling: s, gameMode: s })),
    ...(['balanced', 'high', 'ultimate', 'saver', 'own'] as const).map((powerPlan) => ({ powerPlan }))
  ].flatMap((facts) => windowsChecks(facts, NOW)))

  it('has words for everything that can be found, in every language, with all their values', () => {
    expect(new Set(all.map((c) => c.say))).toEqual(new Set(Object.keys(en).filter((key) => key.startsWith('checkup.say.'))))
    for (const { code } of LANGUAGES) {
      setLanguage(code, code)
      for (const check of all) {
        const texts = [checkText(check), ...(check.items ?? []).map(itemText), ...(check.action ? [actionText(check.action)] : [])]
        for (const text of texts) expect(text, `${code} ${check.say}`).not.toMatch(/\{|undefined|NaN/)
      }
    }
  })

  it('shows what needs attention first, and keeps what was put aside apart', () => {
    const result = (id: Check['id'], state: Check['state'], dismissed = false): CheckResult => ({ ...of({}, id)!, state, key: id, dismissed })
    const checks = [result('app', 'ok'), result('scan', 'note'), result('jobs', 'problem'), result('space', 'problem', true)]
    expect(inOrder(checks).map((c) => c.id)).toEqual(['jobs', 'scan', 'app'])
    expect(problemsIn(checks)).toBe(1)
    const html = renderToStaticMarkup(createElement(CheckPanel, { part: 'obsidian', checks, onAction: () => {}, onDismiss: () => {} }))
    expect(html).toContain('1 problem')
    expect(html.indexOf('<details')).toBeGreaterThan(html.indexOf('data-state="ok"'))
    expect(html.match(/>Show again</g)).toHaveLength(1)
    expect(html.match(/>Ignore</g)).toHaveLength(2)
    expect(renderToStaticMarkup(createElement(CheckPanel, { part: 'windows', checks: null, onAction: () => {}, onDismiss: () => {} }))).toContain('Checking…')
  })
})
