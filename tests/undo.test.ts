import { describe, expect, it } from 'vitest'
import { recordChange, takeBack } from '../src/main/bulk-undo'
import { applyPatch } from '../src/main/data'
import { lookOf, LOOK_KEYS, PLAIN_LOOK } from '../src/renderer/src/appearance'
import { compare, revert } from '../src/shared/undo'
import type { GameMeta, MetaPatch } from '../src/shared/types'

const patch = (metas: Record<string, GameMeta>, ids: string[], change: MetaPatch) =>
  recordChange(metas, ids, () => { for (const id of ids) applyPatch((metas[id] ??= {}), change) })

describe('a change to many games', () => {
  it('is taken back to exactly what was there', () => {
    const before = (): Record<string, GameMeta> => ({
      a: { favorite: true, notes: 'x', status: 'playing', collections: ['One'] }, b: { hidden: true, rating: 3 }, c: { collections: ['Two'] }, other: { favorite: true }
    })
    for (const change of [{ favorite: true }, { favorite: false }, { hidden: true }, { status: 'finished' }, { status: '' }, { collections: ['New'] }, { favorite: false, hidden: true, status: 'dropped' }] as MetaPatch[]) {
      const metas = before()
      const did = patch(metas, ['a', 'b', 'c'], change)
      expect(takeBack(metas, did), JSON.stringify(change)).toBe(did.size)
      // A field nobody set may say false now, which means the same.
      for (const meta of Object.values(metas)) for (const key of ['favorite', 'hidden'] as const) if (!meta[key]) delete meta[key]
      expect(metas).toEqual(before())
    }
  })

  it('leaves out games that were like that already', () => {
    const metas: Record<string, GameMeta> = { a: { favorite: true }, b: {}, c: { collections: [] } }
    expect([...patch(metas, ['a', 'b'], { favorite: true }).keys()]).toEqual(['b'])
    expect(patch(metas, ['a', 'b', 'c'], { hidden: false, status: '' }).size).toBe(0)
    expect(patch(metas, ['a', 'c'], { collections: [] }).size).toBe(0)
  })

  it('keeps whatever was said about a game since', () => {
    const metas: Record<string, GameMeta> = { a: {}, b: {}, c: { status: 'backlog' }, gone: {} }
    const did = patch(metas, ['a', 'b', 'c', 'gone'], { favorite: true, status: 'finished' })
    applyPatch(metas['a']!, { favorite: false, status: 'dropped' })
    applyPatch(metas['b']!, { favorite: false, notes: 'later' })
    delete metas['gone']
    expect(takeBack(metas, did)).toBe(2)
    expect(metas).toEqual({ a: { favorite: false, status: 'dropped' }, b: { favorite: false, notes: 'later' }, c: { status: 'backlog' } })
  })

  it('goes by the whole list of collections, and hands out no list twice', () => {
    const metas: Record<string, GameMeta> = { a: { collections: ['One'] }, b: { collections: ['One'] } }
    const did = patch(metas, ['a', 'b'], { collections: ['One', 'New'] })
    metas['b']!.collections = ['One', 'New', 'Later']
    expect(takeBack(metas, did)).toBe(1)
    expect(metas).toEqual({ a: { collections: ['One'] }, b: { collections: ['One', 'New', 'Later'] } })
    metas['a']!.collections!.push('x')
    expect(did.get('a')!.was.collections).toEqual(['One'])
  })

  it("doesn't take the names every object has for games", () => {
    const metas: Record<string, GameMeta> = {}
    expect(recordChange(metas, ['constructor', 'toString'], () => {}).size).toBe(0)
    expect(takeBack(metas, new Map([['toString', { was: {}, now: {} }]]))).toBe(0)
  })
})

describe('resetting the appearance', () => {
  type Look = ReturnType<typeof lookOf>
  it('can be taken back, except for what was chosen since', () => {
    const before = lookOf({ theme: 'ember', accent: 'mint', ambient: false })
    const change = compare<Look>(before, PLAIN_LOOK, LOOK_KEYS)!
    expect(change.now).toEqual(PLAIN_LOOK)
    expect(revert<Look>(PLAIN_LOOK, change)).toEqual(before)
    expect(revert<Look>({ ...PLAIN_LOOK, theme: 'frost' }, change)).toEqual({ accent: 'mint', ambient: false })
    expect(revert<Look>({ theme: 'frost', accent: 'blue', ambient: false }, change)).toEqual({})
  })

  it('has nothing to take back when it changed nothing', () => {
    expect(compare<Look>(lookOf({ theme: 'obsidian' }), PLAIN_LOOK, LOOK_KEYS)).toBeNull()
    expect(compare<Look>(lookOf({ theme: 'custom' }), PLAIN_LOOK, LOOK_KEYS)).toEqual({ was: { theme: 'custom' }, now: { theme: 'obsidian' } })
  })
})
