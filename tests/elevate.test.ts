/** Runs the real PowerShell script, but without asking for administrator rights. */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { quoteArg, runSteps, startElevated, startToolElevated, stepWorked } from '../src/main/elevate'

let base: string
beforeEach(() => {
  // Characters that PowerShell treats specially, all legal in a Windows folder name.
  base = join(mkdtempSync(join(tmpdir(), 'obsidian-setup-')), "it's [a] $test ’ü")
  mkdirSync(join(base, 'sub'), { recursive: true })
  copyFileSync('C:\\Windows\\System32\\cmd.exe', join(base, 'sub', 'tool.exe'))
})
afterEach(() => rmSync(join(base, '..'), { recursive: true, force: true }))

it('runs every step in order, in its own folder, and reports each exit code', async () => {
  const tool = join('sub', 'tool.exe')
  const codes = await runSteps(
    base,
    [
      { file: tool, args: '/d /c echo "one two">> log.txt& exit 0' },
      { file: tool, args: '/d /c exit 1603' },
      { file: join('sub', 'missing.exe'), args: '' },
      { file: tool, args: '/d /c echo last>> log.txt& exit 3010' }
    ],
    false
  )
  expect(codes).toEqual([0, 1603, -1, 3010])
  expect(codes.map(stepWorked)).toEqual([true, false, false, true])
  expect(readFileSync(join(base, 'sub', 'log.txt'), 'utf8').split(/\r?\n/)).toEqual(['"one two"', 'last', ''])
  expect(readdirSync(base)).toEqual(['sub'])
}, 30_000)

it("doesn't run a program that was swapped while Windows asked, and loads none of the user's modules", async () => {
  const modules = join(base, 'modules')
  mkdirSync(join(modules, 'Planted'), { recursive: true })
  writeFileSync(join(modules, 'Planted', 'Planted.psm1'), 'function ConvertFrom-Json { exit 99 }')
  vi.stubEnv('PSModulePath', `${modules};${process.env['PSModulePath']}`)
  const tool = join('sub', 'tool.exe')
  copyFileSync(join(base, tool), join(base, 'sub', 'second.exe'))
  const codes = await runSteps(base, [
    { file: tool, args: '/d /c copy /y /b tool.exe+tool.exe second.exe >nul' },
    { file: join('sub', 'second.exe'), args: '/d /c echo ran> swapped.txt' },
    { file: tool, args: '/d /c exit 0' }
  ], false)
  vi.unstubAllEnvs()
  expect(codes).toEqual([0, -1, 0])
  expect(existsSync(join(base, 'sub', 'swapped.txt'))).toBe(false)
}, 30_000)

it.each([true, false])('still reports success when a step deletes the whole folder, as uninstallers do (alone: %s)', async (alone) => {
  // The program sits beside the folder, as Windows won't delete one that is running.
  copyFileSync('C:\\Windows\\System32\\cmd.exe', join(base, '..', 'tool.exe'))
  const codes = await runSteps(base, [{ file: '..\\tool.exe', args: `/d /c rd /s /q "${base}"`, alone }], false)
  expect(existsSync(base)).toBe(false)
  expect(codes).toEqual([0])
}, 30_000)

/** Starts Node through the real script, without the prompt, and returns what it was given. */
async function echo(args: string[], env?: Record<string, string>): Promise<{ args: string[]; cwd: string; env: NodeJS.ProcessEnv }> {
  const script = join(base, 'echo.cjs')
  const out = join(base, 'out.json')
  writeFileSync(
    script,
    `const fs = require('fs')
fs.writeFileSync(__dirname + '/part', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env }))
fs.renameSync(__dirname + '/part', __dirname + '/out.json')`
  )
  await startElevated(process.execPath, [script, ...args], { cwd: join(base, 'sub'), env, elevated: false })
  for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 100))
  await new Promise((r) => setTimeout(r, 300)) // Its folder can't be cleared until it has gone.
  return JSON.parse(readFileSync(out, 'utf8'))
}

const awkward = ['plain', 'two words', '', 'say "hi"', 'C:\\ends in\\', 'a\\"b', "it's & | > %PATH% $env:PATH `x`", '\u2019; exit 5']

it('starts a program with awkward arguments and its folder unchanged', async () => {
  const got = await echo(awkward)
  expect(got.args).toEqual(awkward)
  expect(got.cwd.toLowerCase()).toBe(join(base, 'sub').toLowerCase())
}, 30_000)

it('sets the environment from inside the elevated process', async () => {
  const got = await echo(awkward, { OBSIDIAN_ONE: "a'b \u2019 $x", OBSIDIAN_TWO: 'x=y' })
  expect(got.args).toEqual(awkward)
  expect(got.env['OBSIDIAN_ONE']).toBe("a'b \u2019 $x")
  expect(got.env['OBSIDIAN_TWO']).toBe('x=y')
}, 30_000)

it('says when the program is missing, with or without an environment', async () => {
  const gone = join(base, 'gone.exe')
  await expect(startElevated(gone, [], { elevated: false, cwd: base })).rejects.toThrow(/missing/)
  await expect(startElevated(gone, [], { elevated: false, cwd: base, env: { A: '1' } })).rejects.toThrow(/missing/)
}, 30_000)

it('reports a store tool that gives up behind the prompt, and leaves one that keeps going', async () => {
  const tool = join(base, 'tool.cjs')
  const start = (code: string, watchMs?: number): Promise<void> => {
    writeFileSync(tool, code)
    return startToolElevated(process.execPath, [tool, ...awkward], { cwd: base, env: { OBSIDIAN_ONE: "a'b \u2019 $x" }, watchMs, elevated: false })
  }
  await expect(start('console.error("ERROR: Game is out of date \u00fc"); process.exit(1)')).rejects.toThrow('Game is out of date \u00fc')
  await expect(start('console.error("[cli] ERROR: Not signed in")')).rejects.toThrow('Not signed in')
  await start(`require('fs').writeFileSync(__dirname + '/ok.json', JSON.stringify([process.argv.slice(2), process.env.OBSIDIAN_ONE, process.cwd()]))`)
  const [args, one, cwd] = JSON.parse(readFileSync(join(base, 'ok.json'), 'utf8'))
  expect([args, one, cwd.toLowerCase()]).toEqual([awkward, "a'b \u2019 $x", base.toLowerCase()])
  await start(`setTimeout(() => { console.log('more'); require('fs').writeFileSync(__dirname + '/late.txt', '') }, 5000)`, 300)
  expect(existsSync(join(base, 'late.txt'))).toBe(false)
  for (let i = 0; i < 100 && !existsSync(join(base, 'late.txt')); i++) await new Promise((r) => setTimeout(r, 100))
  expect(existsSync(join(base, 'late.txt'))).toBe(true)
  await new Promise((r) => setTimeout(r, 500)) // Its folder can't be cleared until it has gone.
}, 60_000)

it('quotes only where it has to', () => {
  expect(['-a', 'C:\\x\\', 'a b\\', ''].map(quoteArg)).toEqual(['-a', 'C:\\x\\', '"a b\\\\"', '""'])
})

it('runs more steps than fit on a command line', async () => {
  const args = `/d /c rem ${'long '.repeat(60)}& exit 0`
  const codes = await runSteps(base, Array.from({ length: 60 }, () => ({ file: join('sub', 'tool.exe'), args })), false)
  expect(codes).toEqual(Array(60).fill(0))
}, 60_000)

it('hands .msi files to Windows Installer', async () => {
  writeFileSync(join(base, 'sub', 'broken.msi'), 'not an installer')
  // 1620: the package could not be opened. That answer can only come from msiexec.
  expect(await runSteps(base, [{ file: join('sub', 'broken.msi'), args: '/qn' }], false)).toEqual([1620])
}, 30_000)
