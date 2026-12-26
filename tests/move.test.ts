import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearLeftovers, moveFolder } from '../src/main/move'

/** Lets a test pretend the folders are on different drives, and break one step. */
const fake = vi.hoisted(() => ({
  otherDrive: '' as string,
  copied: null as null | ((to: string) => void),
  busy: '' as string
}))

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code })
  }
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (fake.busy && from === fake.busy) fail('EBUSY')
      if (fake.otherDrive && from.startsWith(fake.otherDrive) !== to.startsWith(fake.otherDrive)) fail('EXDEV')
      return real.rename(from, to)
    },
    copyFile: async (from: string, to: string, mode?: number) => {
      await real.copyFile(from, to, mode)
      fake.copied?.(to)
    }
  }
})

let root: string
let from: string
let to: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obsidian-move-'))
  from = join(root, 'old', 'Game')
  to = join(root, 'new')
  mkdirSync(join(from, 'data', 'empty'), { recursive: true })
  writeFileSync(join(from, 'game.exe'), 'program')
  writeFileSync(join(from, 'data', 'level.pak'), Buffer.alloc(3_000_000, 7))
  Object.assign(fake, { otherDrive: '', copied: null, busy: '' })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function expectWhole(path: string): void {
  expect(readFileSync(join(path, 'game.exe'), 'utf8')).toBe('program')
  expect(readFileSync(join(path, 'data', 'level.pak')).equals(Buffer.alloc(3_000_000, 7))).toBe(true)
  expect(existsSync(join(path, 'data', 'empty'))).toBe(true)
}

/** The original is whole and nothing of ours is left anywhere. */
function expectUntouched(): void {
  expectWhole(from)
  expect(readdirSync(join(root, 'old'))).toEqual(['Game'])
  expect(existsSync(to) ? readdirSync(to) : []).toEqual([])
}

it('leaves the game where it was when the move is stopped partway', async () => {
  fake.otherDrive = to
  const stop = new AbortController()
  fake.copied = () => stop.abort()
  let recorded = false
  await expect(moveFolder(from, to, async () => { recorded = true }, stop.signal)).rejects.toThrow(/abort/i)
  expect(recorded).toBe(false)
  expectUntouched()
})

describe.each(['the same drive', 'another drive'])('moving a folder to %s', (where) => {
  beforeEach(() => {
    if (where === 'another drive') fake.otherDrive = to
  })

  it('moves everything and leaves nothing behind', async () => {
    chmodSync(join(from, 'game.exe'), 0o444)
    expect(await moveFolder(from, to)).toBe(join(to, 'Game'))
    expectWhole(join(to, 'Game'))
    expect(readdirSync(join(root, 'old'))).toEqual([])
    expect(readdirSync(to)).toEqual(['Game'])
  })

  it('undoes the move when the new place cannot be recorded', async () => {
    await expect(moveFolder(from, to, () => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full')
    expectUntouched()
  })

  it('leaves a game that is in use alone', async () => {
    fake.busy = from
    await expect(moveFolder(from, to)).rejects.toThrow(/Close anything using it/)
    expectUntouched()
  })
})

describe('moving a folder safely', () => {
  it('refuses a taken name, its own folder, a missing folder and a drive', async () => {
    mkdirSync(join(to, 'Game'), { recursive: true })
    await expect(moveFolder(from, to)).rejects.toThrow(/already exists/)
    await expect(moveFolder(from, join(root, 'old'))).rejects.toThrow(/already exists/)
    await expect(moveFolder(from, from)).rejects.toThrow(/its own folder/)
    await expect(moveFolder(from, join(from.toUpperCase(), 'data'))).rejects.toThrow(/its own folder/)
    await expect(moveFolder(join(root, 'gone'), to)).rejects.toThrow(/missing/)
    await expect(moveFolder('C:\\', to)).rejects.toThrow(/whole drive/)
    await expect(moveFolder(from, 'somewhere')).rejects.toThrow(/full folder path/)
    expectWhole(from)
  })

  it('sees through a junction that leads back into the game', async () => {
    symlinkSync(join(from, 'data'), join(root, 'link'), 'junction')
    await expect(moveFolder(from, join(root, 'link'))).rejects.toThrow(/its own folder/)
    expectWhole(from)
  })

  it('throws away a copy that does not match', async () => {
    fake.otherDrive = to
    fake.copied = (path) => {
      if (basename(path) === 'game.exe') writeFileSync(path, 'pr0gram')
    }
    await expect(moveFolder(from, to)).rejects.toThrow(/did not copy correctly/)
    expectUntouched()
  })

  it('notices files that appear while copying', async () => {
    fake.otherDrive = to
    fake.copied = () => writeFileSync(join(from, 'new.sav'), 'x')
    await expect(moveFolder(from, to)).rejects.toThrow(/changed during the move/)
    expect(readdirSync(to)).toEqual([])
    expect(existsSync(join(from, 'new.sav'))).toBe(true)
  })

  it('clears up what a move that was cut short left behind, and nothing else', async () => {
    fake.otherDrive = to
    const make = (...parts: string[]): void => {
      mkdirSync(join(root, ...parts), { recursive: true })
      writeFileSync(join(root, ...parts, 'part.pak'), 'x')
    }
    make('new', 'Game.obsidian-partial-0a1b2c3d')
    make('old', 'Other.obsidian-done-0a1b2c3d')
    make('old', 'Other.obsidian-moved-0a1b2c3d') // Could be the only whole copy.
    make('new', 'My.obsidian-partial-notes')
    // A copy that is being made mustn't be taken for a leftover.
    let during: Promise<void> | undefined
    fake.copied = () => {
      during ??= clearLeftovers(to)
    }
    await moveFolder(from, to)
    await during
    expectWhole(join(to, 'Game'))
    expect(readdirSync(to).sort()).toEqual(['Game', 'My.obsidian-partial-notes'])
    expect(readdirSync(join(root, 'old'))).toEqual(['Other.obsidian-moved-0a1b2c3d'])
    await clearLeftovers(join(root, 'missing'))
  })

  it('does not follow links to another drive', async () => {
    fake.otherDrive = to
    mkdirSync(join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(from, 'linked'), 'junction')
    await expect(moveFolder(from, to)).rejects.toThrow(/is a link/)
    expect(readdirSync(to)).toEqual([])
  })
})
