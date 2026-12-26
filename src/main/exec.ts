import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { finalError, lastErrorLine } from './parse'
import { systemTool } from './windows'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  /** Stopped by its time limit, so the exit code means nothing. */
  stopped?: boolean
}

/**
 * This process's environment plus some extras. Windows ignores case in names, so an extra `path`
 * has to take the place of `Path` rather than sit beside it.
 */
export function withEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const names = new Set(Object.keys(extra).map((k) => k.toUpperCase()))
  const kept = Object.entries(process.env).filter(([k]) => !names.has(k.toUpperCase()))
  return { ...Object.fromEntries(kept), ...extra }
}

/** Runs a program to completion without a shell. Never throws on a non-zero exit. */
export function run(
  file: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number; verbatim?: boolean } = {}
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        timeout: opts.timeoutMs ?? 60_000,
        windowsVerbatimArguments: opts.verbatim,
        env: withEnv(opts.env)
      },
      (err, stdout, stderr) => {
        if (err && typeof err.code === 'string') return reject(err)
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
        resolve({ code, stdout, stderr, ...(err?.killed ? { stopped: true } : {}) })
      }
    )
  })
}

export function startDetached(
  file: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: opts.cwd ?? dirname(file),
      env: withEnv(opts.env),
      detached: true,
      stdio: 'ignore'
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** A store tool gave up. `said` is everything it printed, as the message only has the last error. */
export class ToolError extends Error {
  constructor(readonly said: string) {
    super(lastErrorLine(said) ?? 'The store tool stopped without saying why.')
  }
}

/** Throws if a store tool that has exited failed. Some exit with 0 even then. */
export function checkTool(code: number, said: string): void {
  if (code !== 0 || finalError(said)) throw new ToolError(said)
}

/**
 * Starts a game through a store tool. The tool may exit at once or stay until the game closes, so
 * watch it only long enough to catch it giving up, and pass on what it said.
 */
export async function startTool(
  file: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; watchMs?: number } = {}
): Promise<void> {
  // A file and not a pipe: the tool must be able to go on writing after Obsidian has closed.
  const log = join(tmpdir(), `obsidian-launch-${randomUUID()}.txt`)
  const output = await open(log, 'w+')
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(file, args, {
        cwd: dirname(file),
        env: withEnv(opts.env),
        detached: true,
        windowsHide: true,
        stdio: ['ignore', output.fd, output.fd]
      })
      const timer = setTimeout(() => resolve(null), opts.watchMs ?? 8_000)
      child.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.once('exit', (exit) => {
        clearTimeout(timer)
        resolve(exit ?? 1)
      })
      child.unref()
    })
    if (code === null) return
    const { buffer, bytesRead } = await output.read(Buffer.alloc(65_536), 0, 65_536, 0)
    checkTool(code, buffer.toString('utf8', 0, bytesRead))
  } finally {
    await output.close()
    await rm(log, { force: true }).catch(() => {}) // Still open in the tool. Windows clears it up later.
  }
}

/**
 * reg.exe writes in the console's code page, and swaps letters that page lacks for look-alikes. So
 * its console is set to UTF-8 first. This goes through cmd: only pass keys written in Obsidian's own code.
 */
export async function regQuery(key: string, extra: string[] = ['/s']): Promise<string> {
  const query = [key, ...extra].map((arg) => `"${arg}"`).join(' ')
  const { code, stdout, stopped } = await run(
    systemTool('cmd.exe'),
    ['/d', '/v:off', '/s', '/c', `""${systemTool('chcp.com')}" 65001 >nul & "${systemTool('reg.exe')}" query ${query}"`],
    { timeoutMs: 15_000, verbatim: true }
  )
  // An empty answer would look like nothing is installed.
  if (stopped) throw new Error('Windows took too long to list what is installed. Refresh to try again.')
  return code === 0 ? stdout : ''
}
