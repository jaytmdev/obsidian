import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {} }))
const { pageFile } = await import('../src/main/page')

const folder = 'C:\\app\\renderer'

it("finds the page's own files", () => {
  expect(pageFile(folder, 'obsidian-app://ui/index.html')).toBe(join(folder, 'index.html'))
  expect(pageFile(folder, 'obsidian-app://overlay/overlay.html')).toBe(join(folder, 'overlay.html'))
  expect(pageFile(folder, 'obsidian-app://ui/assets/a.js?v=1')).toBe(join(folder, 'assets', 'a.js'))
})

it('never leaves its folder', () => {
  for (const path of [
    '', '..%5Cmain.js', '..%2F..%2Fsecret.js', '%2e%2e%5c%2e%2e%5cx.js', 'data.json', 'a.exe', '%', 'C:%5CWindows%5Cx.js'
  ]) {
    expect(pageFile(folder, `obsidian-app://ui/${path}`), path).toBeNull()
  }
  expect(pageFile(folder, 'obsidian-app://ui/%5C%5Chost%5Cshare%5Cx.js')).toBe(join(folder, 'host', 'share', 'x.js'))
  expect(pageFile(folder, 'obsidian-app://other/index.html')).toBeNull()
})
