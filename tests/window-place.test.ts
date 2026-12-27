import { expect, it } from 'vitest'
import { fitBounds, readPlace } from '../src/main/window-place'

const main = { x: 0, y: 0, width: 1920, height: 1040 }
const left = { x: -1280, y: 100, width: 1280, height: 984 }
const place = (extra: object = {}): object => ({ x: 100, y: 80, width: 1000, height: 700, maximized: false, ...extra })
const at = (extra: object, displays = [main, left]): unknown => fitBounds(place(extra), displays)

it('opens the window where it was while its title can be reached', () => {
  expect(at({})).toEqual({ x: 100, y: 80, width: 1000, height: 700 })
  expect(at({ x: -1200, y: 150 })).toMatchObject({ x: -1200, y: 150 })
  expect(at({ x: 1820, y: 1000 })).toMatchObject({ x: 1820, y: 1000 }) // Just enough of it.
  expect(at({ x: 10.4 })).toMatchObject({ x: 10 })
})

it('leaves the place to Windows when the title would be out of reach', () => {
  for (const bad of [{ x: 1821 }, { y: 1001 }, { y: -1 }, { x: 5000 }, { x: -2181 }]) expect(at(bad), JSON.stringify(bad)).toBeNull()
  expect(at({ x: -1200, y: 150 }, [main])).toBeNull() // That display has gone.
  expect(at({}, [])).toBeNull()
})

it('makes a window smaller that no longer fits the displays', () => {
  expect(at({ width: 1900, height: 1000 }, [{ x: 0, y: 0, width: 1280, height: 680 }])).toEqual({ x: 100, y: 80, width: 1280, height: 680 })
})

it('allows the smaller window that small text makes possible', () => {
  const small = { width: 800, height: 520 }
  expect(at(small)).toBeNull()
  expect(fitBounds(place(small), [main], { width: 774, height: 504 })).toEqual({ x: 100, y: 80, ...small })
})

it('ignores a size or place that makes no sense', () => {
  for (const bad of [{ width: 500 }, { height: 0 }, { x: NaN }, { y: '5' }, { width: Infinity }, { x: undefined }, { maximized: 'yes' }]) {
    expect(at(bad), JSON.stringify(bad)).toBeNull()
  }
  for (const bad of [null, undefined, 5, []]) expect(readPlace(bad)).toBeUndefined()
  expect(readPlace(place({ extra: 1 }))).toEqual(place())
})
