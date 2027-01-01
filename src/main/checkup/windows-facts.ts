/**
 * Asks Windows what the check-up wants to know. Every question only reads, is written here and nowhere else, and has
 * a time limit. What Windows doesn't say, or says in a way that makes no sense, is undefined: never an error.
 */
import { totalmem } from 'node:os'
import { run } from '../exec'
import { OWN_MODULES, POWERSHELL, systemTool } from '../windows'

export interface GraphicsCard {
  name: string
  /** As its maker writes it, where that is known. */
  version: string
  driverAt: number | null
}

export type PowerPlan = 'balanced' | 'high' | 'ultimate' | 'saver' | 'own'

/** A setting of Windows: 'default' when nobody ever chose one. */
export type Switch = 'on' | 'off' | 'default'

export interface WindowsFacts {
  cards?: GraphicsCard[]
  memory?: number
  /** Null when there is none. */
  pagefile?: { automatic: boolean; bytes: number } | null
  gpuScheduling?: Switch
  gameMode?: Switch
  powerPlan?: PowerPlan
}

const LIMIT_MS = 20_000

/** Each part by itself, so that one that fails leaves the others. Windows only ever gets these fixed lines. */
export const SCRIPT = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$r=@{}
$day=[datetime]'1970-01-01'
try{$r.cards=@(Get-CimInstance Win32_VideoController -OperationTimeoutSec 8|ForEach-Object{$at=$null
if($_.DriverDate){$at=[long]($_.DriverDate.ToUniversalTime()-$day).TotalMilliseconds}
@{name=$_.Name;version=$_.DriverVersion;at=$at;device=$_.PNPDeviceID}})}catch{}
try{$r.automatic=[bool](Get-CimInstance Win32_ComputerSystem -OperationTimeoutSec 8).AutomaticManagedPagefile}catch{}
try{$r.pagefiles=@(Get-CimInstance Win32_PageFileUsage -OperationTimeoutSec 8|ForEach-Object{@{mb=$_.AllocatedBaseSize;temporary=[bool]$_.TempPageFile}})}catch{}
try{$r.scheduling=@((Get-ItemProperty -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers').HwSchMode)}catch{}
try{$k='HKCU:\\Software\\Microsoft\\GameBar'
$r.gameMode=@($(if(Test-Path -LiteralPath $k){(Get-ItemProperty -LiteralPath $k).AutoGameModeEnabled}))}catch{}
$r|ConvertTo-Json -Compress -Depth 4
exit 0`

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): string => (typeof value === 'string' ? value.trim().slice(0, 200) : '')
/** PowerShell writes a list of one as the thing itself in some places. */
const list = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : value === undefined || value === null ? undefined : [value])

/** NVIDIA's own number is the last five digits of the one Windows has: 32.0.15.7270 is 572.70. */
export function driverVersion(name: string, version: string): string {
  const digits = version.replace(/\D/g, '')
  return /nvidia/i.test(name) && /^\d+(\.\d+){3}$/.test(version) && digits.length >= 5
    ? `${digits.slice(-5, -2)}.${digits.slice(-2)}`
    : version
}

/** Programs for remote desktops and streaming add cards that aren't there. A real one sits on the PCI bus. */
function readCards(value: unknown): GraphicsCard[] | undefined {
  const all = list(value)?.filter(isObject).filter((card) => text(card['name']))
  if (!all) return undefined
  const real = all.filter((card) => /^PCI\\/i.test(text(card['device'])))
  return (real.length ? real : all).map((card) => {
    const name = text(card['name'])
    const at = card['at']
    return {
      name, version: driverVersion(name, text(card['version'])),
      driverAt: typeof at === 'number' && at > 0 && at < 8.64e15 ? at : null
    }
  })
}

function readPagefile(automatic: unknown, files: unknown): WindowsFacts['pagefile'] {
  // Windows makes a temporary one when there is no other.
  const own = list(files)?.filter(isObject).filter((file) => file['temporary'] !== true)
  const bytes = (own ?? []).reduce((sum, file) => sum + (typeof file['mb'] === 'number' && file['mb'] > 0 ? file['mb'] : 0), 0) * 1024 ** 2
  if (automatic === true) return { automatic: true, bytes }
  if (!own) return undefined
  return own.length ? { automatic: false, bytes } : null
}

/** `value` is a list of one: the number, or null where there is none. Without the list it couldn't be read. */
function readSwitch(value: unknown, on: number, off: number): Switch | undefined {
  if (!Array.isArray(value)) return undefined
  const [set] = value as unknown[]
  return set === undefined || set === null ? 'default' : set === on ? 'on' : set === off ? 'off' : undefined
}

export function readFacts(stdout: string): WindowsFacts {
  let raw: unknown
  try {
    raw = JSON.parse(stdout.slice(Math.max(0, stdout.indexOf('{'))))
  } catch {
    return {}
  }
  if (!isObject(raw)) return {}
  return {
    cards: readCards(raw['cards']),
    pagefile: readPagefile(raw['automatic'], raw['pagefiles']),
    gpuScheduling: readSwitch(raw['scheduling'], 2, 1),
    gameMode: readSwitch(raw['gameMode'], 1, 0)
  }
}

/** The plans every Windows has go by these numbers, whatever they are called in its language. */
const PLANS: Record<string, PowerPlan> = {
  '381b4222-f694-41f0-9685-ff5bb260df2e': 'balanced',
  '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c': 'high',
  'e9a42b02-d5df-448d-aa00-03f14749eb61': 'ultimate',
  'a1841308-3541-4fab-bc81-f71556f20b4a': 'saver'
}

export function readPlan(stdout: string): PowerPlan | undefined {
  const id = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/i.exec(stdout)?.[0].toLowerCase()
  if (!id) return undefined
  return Object.hasOwn(PLANS, id) ? PLANS[id] : 'own'
}

export async function askWindows(ask: typeof run = run): Promise<WindowsFacts> {
  const said = (file: string, args: string[]): Promise<string> =>
    ask(file, args, { timeoutMs: LIMIT_MS }).then(({ code, stdout, stopped }) => (code === 0 && !stopped ? stdout : ''), () => '')
  const [facts, plan] = await Promise.all([
    said(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', OWN_MODULES + SCRIPT]),
    said(systemTool('powercfg.exe'), ['/getactivescheme'])
  ])
  return { ...readFacts(facts), memory: totalmem() || undefined, powerPlan: readPlan(plan) }
}
