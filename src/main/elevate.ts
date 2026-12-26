/** Runs installers, or starts a game, as administrator behind a single Windows prompt. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkTool, run } from './exec'
import { OWN_MODULES, POWERSHELL, systemTool } from './windows'

export interface SetupStep {
  /** Program or .msi, relative to the base folder. */
  file: string
  /** Raw command line, passed on exactly as the installer's author wrote it. */
  args: string
  /** Started by itself, so that Windows' prompt shows its real name and publisher. Only for a single program. */
  alone?: boolean
}

const DECLINED = 77
const NOT_APPROVED = 'Windows was not given approval, so nothing was changed.'

/**
 * Text that is safe inside a single-quoted PowerShell string. PowerShell also ends such a
 * string at curly quotes, so everything but plain ASCII goes in as a JSON escape.
 */
function jsonForPowerShell(value: unknown): string {
  return JSON.stringify(value).replace(
    /['\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

const encode = (script: string): string => Buffer.from(OWN_MODULES + script, 'utf16le').toString('base64')

/** Runs a script without a window and without administrator rights. */
const runScript = (script: string): ReturnType<typeof run> =>
  run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', OWN_MODULES + script], { timeoutMs: 0 })

/** Empty when the file can't be read, which matches nothing. */
async function fingerprint(file: string): Promise<string> {
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch {
    return ''
  }
}

/**
 * The steps are in a file, as a game with much DLC has more than fit on a command line. That file and
 * each program are checked against their fingerprints and then held open, so nothing can be swapped
 * while Windows waits for approval.
 */
function installScript(planFile: string, planPrint: string): string {
  return `$q=ConvertFrom-Json '${jsonForPowerShell({ f: planFile, h: planPrint })}'
function Get-Print($l){[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($l)).Replace('-','')}
$j=[IO.File]::Open($q.f,'Open','Read','Read')
if((Get-Print $j) -ne $q.h){exit 1}
$j.Position=0
$p=ConvertFrom-Json (New-Object IO.StreamReader $j).ReadToEnd()
$c=@()
foreach($s in $p.s){
$f=[IO.Path]::Combine($p.b,$s.f);$a=$s.a
$d=[IO.Path]::GetDirectoryName($f)
$l=$null
try{
$l=[IO.File]::Open($f,'Open','Read','Read')
if((Get-Print $l) -ne $s.h){throw 'changed'}
if($f.EndsWith('.msi')){$a='/i "'+$f+'" '+$a;$f=[Environment]::SystemDirectory+'\\msiexec.exe'}
$i=New-Object Diagnostics.ProcessStartInfo $f,$a
$i.UseShellExecute=$false;$i.WorkingDirectory=$d
$x=[Diagnostics.Process]::Start($i);$x.WaitForExit();$c+=$x.ExitCode
}catch{$c+=-1}finally{if($l){$l.Dispose()}}
[IO.File]::WriteAllText($p.r,($c -join ','))
}`
}

async function runOne(file: string, args: string, elevated: boolean): Promise<number> {
  const plan = { f: file, a: args, d: dirname(file), v: elevated ? 'runas' : '' }
  const { code, stdout } = await runScript(`$p=ConvertFrom-Json '${jsonForPowerShell(plan)}'
try{
$i=New-Object Diagnostics.ProcessStartInfo
$i.FileName=$p.f;$i.Arguments=$p.a;$i.WorkingDirectory=$p.d;$i.UseShellExecute=$true;$i.Verb=$p.v
$x=[Diagnostics.Process]::Start($i);$x.WaitForExit();[Console]::Out.Write($x.ExitCode)
}catch{if($_.Exception.GetBaseException().NativeErrorCode -eq 1223){exit ${DECLINED}}}
exit 0`)
  if (code === DECLINED) throw new Error(NOT_APPROVED)
  return stdout.trim() ? Number(stdout) : -1
}

/** Returns each step's exit code, in order. A step that could not start gives -1. */
export async function runSteps(base: string, steps: SetupStep[], elevated = true): Promise<number[]> {
  const [only] = steps
  if (only?.alone) return [await runOne(join(base, only.file), only.args, elevated)]
  // Not in the base folder: an uninstaller may delete that.
  const resultFile = join(tmpdir(), `obsidian-setup-${randomUUID()}.txt`)
  const planFile = `${resultFile}.json`
  const prints = await Promise.all(steps.map((s) => fingerprint(join(base, s.file))))
  const plan = JSON.stringify({ b: base, r: resultFile, s: steps.map((s, i) => ({ f: s.file, a: s.args, h: prints[i] })) })
  const inner = encode(installScript(planFile, createHash('sha256').update(plan).digest('hex')))
  const outer = `try{Start-Process '${POWERSHELL}' ${elevated ? '-Verb RunAs' : ''} -WindowStyle Hidden -Wait -ErrorAction Stop -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${inner}'}catch{exit ${DECLINED}}`
  try {
    await writeFile(planFile, plan)
    const { code } = await runScript(outer)
    if (code === DECLINED) throw new Error(NOT_APPROVED)
    const text = await readFile(resultFile, 'utf8').catch(() => '')
    const codes = text ? text.split(',').map(Number) : []
    // Steps missing from the list were cut short.
    return steps.map((_, i) => codes[i] ?? -1)
  } finally {
    await Promise.all([resultFile, planFile].map((file) => rm(file, { force: true })))
  }
}

/** Quotes one argument so that a Windows program reads back exactly the same text. */
export function quoteArg(arg: string): string {
  if (arg && !/[\s"]/.test(arg)) return arg
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

const MISSING = 78
const FAILED = 79

/** Sets the environment from inside the elevated process, as Windows doesn't carry it across. */
function envScript(file: string, args: string, cwd: string, env: Record<string, string>): string {
  const plan = { f: file, a: args, d: cwd, e: Object.entries(env).map(([k, v]) => ({ k, v })) }
  return `$p=ConvertFrom-Json '${jsonForPowerShell(plan)}'
try{
$i=New-Object Diagnostics.ProcessStartInfo
$i.FileName=$p.f;$i.Arguments=$p.a;$i.WorkingDirectory=$p.d;$i.UseShellExecute=$false
foreach($e in $p.e){$i.EnvironmentVariables[$e.k]=$e.v}
[void][Diagnostics.Process]::Start($i)
}catch{if(@(2,3) -contains $_.Exception.GetBaseException().NativeErrorCode){exit ${MISSING}};exit ${FAILED}}
exit 0`
}

/**
 * Starts a store tool and watches it for a while. Output goes to files and not pipes, as the tool
 * must be able to go on writing after this has left. The exit code is only written if it exits.
 */
function toolScript(file: string, args: string, cwd: string, env: Record<string, string>, log: string, ms: number): string {
  const plan = { f: file, a: args, d: cwd, l: log, m: ms, e: Object.entries(env).map(([k, v]) => ({ k, v })) }
  return `$p=ConvertFrom-Json '${jsonForPowerShell(plan)}'
try{
foreach($e in $p.e){[Environment]::SetEnvironmentVariable($e.k,$e.v)}
$w={param($t)[Management.Automation.WildcardPattern]::Escape($t)}
$o=@{FilePath=$p.f;WorkingDirectory=(&$w $p.d);RedirectStandardOutput=(&$w "$($p.l).out");RedirectStandardError=(&$w "$($p.l).err")}
if($p.a){$o.ArgumentList=$p.a}
$x=Start-Process @o -NoNewWindow -PassThru -ErrorAction Stop
$null=$x.Handle
if($x.WaitForExit($p.m)){[IO.File]::WriteAllText("$($p.l).code","$($x.ExitCode)")}
}catch{exit ${FAILED}}
exit 0`
}

interface ElevateOptions {
  cwd?: string
  env?: Record<string, string>
  elevated?: boolean
}

/** Starts a program as administrator and doesn't wait for it to close. */
export function startElevated(file: string, args: string[], opts: ElevateOptions = {}): Promise<void> {
  const env = opts.env ?? {}
  const cwd = opts.cwd ?? dirname(file)
  const line = args.map(quoteArg).join(' ')
  return elevate(file, line, cwd, Object.keys(env).length ? envScript(file, line, cwd, env) : null, opts.elevated)
}

/** Like startTool, but as administrator: throws what the tool said if it gives up while being watched. */
export async function startToolElevated(
  file: string,
  args: string[],
  opts: ElevateOptions & { watchMs?: number } = {}
): Promise<void> {
  const cwd = opts.cwd ?? dirname(file)
  const line = args.map(quoteArg).join(' ')
  const log = join(tmpdir(), `obsidian-launch-${randomUUID()}`)
  const read = (part: string): Promise<string> => readFile(`${log}.${part}`, 'utf8').catch(() => '')
  try {
    await elevate(file, line, cwd, toolScript(file, line, cwd, opts.env ?? {}, log, opts.watchMs ?? 8_000), opts.elevated)
    const code = await read('code')
    if (code) checkTool(Number(code), `${await read('out')}\n${await read('err')}`)
  } finally {
    // Any still open in the tool stay behind for Windows to clear up later.
    for (const part of ['out', 'err', 'code']) await rm(`${log}.${part}`, { force: true }).catch(() => {})
  }
}

/** Runs `inner`, or without it the program itself, as administrator. */
async function elevate(file: string, line: string, cwd: string, inner: string | null, elevated = true): Promise<void> {
  const wrap = inner !== null
  const plan = {
    v: elevated ? 'runas' : '',
    w: wrap,
    // Without a wrapper, Windows' prompt names the game itself.
    ...(wrap
      ? {
          f: POWERSHELL,
          a: `-NoProfile -NonInteractive -EncodedCommand ${encode(inner)}`,
          d: systemTool('')
        }
      : { f: file, a: line, d: cwd })
  }
  const script = `$p=ConvertFrom-Json '${jsonForPowerShell(plan)}'
try{
$i=New-Object Diagnostics.ProcessStartInfo
$i.FileName=$p.f;$i.Arguments=$p.a;$i.WorkingDirectory=$p.d;$i.UseShellExecute=$true;$i.Verb=$p.v
if($p.w){$i.WindowStyle='Hidden'}
$x=[Diagnostics.Process]::Start($i)
if($p.w){$x.WaitForExit();exit $x.ExitCode}
}catch{
$n=$_.Exception.GetBaseException().NativeErrorCode
if($n -eq 1223){exit ${DECLINED}}
if(@(2,3) -contains $n){exit ${MISSING}}
exit ${FAILED}
}
exit 0`
  if (script.length > 24_000) throw new Error('The launch options and environment variables are too long.')
  const { code } = await runScript(script)
  if (code === 0) return
  if (code === DECLINED) {
    throw new Error("The game wasn't started, because Windows was not given approval to run it as administrator.")
  }
  if (code === MISSING) throw new Error(`The game's program is missing: ${file}`)
  throw new Error('Windows could not start the game as administrator.')
}

/** Success, success but restart later, or a newer version is already there. */
const FINE = new Set([0, 1638, 1641, 3010, 5100])

export const stepWorked = (code: number): boolean => FINE.has(code)
