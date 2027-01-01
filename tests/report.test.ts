import { expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { problemReport } from '../src/main/report'

const report = (extra: object = {}): string => problemReport({
  about: ['Obsidian 1.2.0'], checks: [], tasks: [], log: [], at: Date.UTC(2027, 0, 1), names: [], ...extra
})

it('has every part, also when there is nothing in it', () => {
  const text = report()
  expect(text).toMatch(/^Obsidian problem report\nRead this before you share it\./)
  for (const heading of ['This copy of Obsidian', 'Check-up', 'Failed jobs', 'Log, oldest first']) expect(text).toContain(`== ${heading} ==`)
  expect(text.match(/^none$/gm)).toHaveLength(3)
})

it('tells checks and failed jobs in plain lines', () => {
  const text = report({
    checks: [
      { id: 'memory', state: 'ok', say: 'checkup.say.memoryOk', values: { size: 5 } },
      { id: 'space', state: 'problem', say: 'checkup.say.spaceFull', items: [{ drive: 'D:\\', free: 2 * 1024 ** 3, total: 100 * 1024 ** 3 }] },
      { id: 'driver', state: 'note', say: 'checkup.say.driverOld', items: [{ driver: 'NVIDIA X', version: '572.70', at: Date.UTC(2025, 0, 2) }, { driver: 'Y', version: '1', at: null }] }
    ],
    tasks: [{ title: 'A', kind: 'update', status: 'failed', error: 'The drive is full.' }, { title: 'B', kind: 'install', status: 'done' }, { title: 'C', kind: 'repair', status: 'failed' }]
  })
  expect(text).toContain('[ok] memory: memoryOk (size=5)')
  expect(text).toContain('[problem] space: spaceFull\n    D:\\ 2 of 100 GiB free')
  expect(text).toContain('    NVIDIA X, 572.70, 2025-01-02\n    Y, 1\n')
  expect(text).toContain('update A: The drive is full.\nrepair C: no reason given\n')
  expect(text).not.toContain('install B')
})

it('takes names, addresses and codes out of every part', () => {
  const secret = `SomePlayer some.player@example.com ${join(homedir(), 'Games')} token=abcdef123456 https://x.example/a?code=987654`
  const text = report({
    about: [secret], log: [secret], tasks: [{ title: secret, kind: 'update', status: 'failed', error: secret }],
    checks: [{ id: 'scan', state: 'problem', say: 'checkup.say.scanFailed', values: { error: secret }, items: [secret] }], names: ['', 'SomePlayer']
  })
  expect(text).not.toMatch(/SomePlayer|some\.player|abcdef123456|987654/)
  expect(text).not.toContain(homedir())
  expect(text.match(/\[account\]/g)).toHaveLength(6)
})
