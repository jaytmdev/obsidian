/** The temperature of an NVIDIA card, from the tool that comes with its driver. Windows has no counter for it. */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { systemTool } from '../windows'

const ARGS = ['--query-gpu=name,temperature.gpu', '--format=csv,noheader,nounits', '-l', '2']
/** Older than this, a figure no longer says anything about now. */
const FRESH_MS = 6_000

export function parseTemperature(line: string): { name: string; degrees: number } | null {
  const at = line.lastIndexOf(',')
  const text = line.slice(at + 1).trim()
  const degrees = Number(text)
  // A card that doesn't say writes "[N/A]".
  return at > 0 && text && degrees > 0 && degrees < 150 ? { name: line.slice(0, at).trim(), degrees } : null
}

export interface Thermometer {
  start(): void
  /** Of the card with this name. Nothing when there are two of it, as one can't be told from the other. */
  read(card: string | undefined, now?: number): number | undefined
  pid(): number | undefined
  stop(): void
}

export class NvidiaThermometer implements Thermometer {
  private tool: ChildProcess | null = null
  private last = new Map<string, { degrees: number; at: number; twice: boolean }>()

  /** Only ever from Windows' own folder, where the driver puts it. */
  constructor(private readonly file = systemTool('nvidia-smi.exe')) {}

  start(): void {
    if (this.tool || !existsSync(this.file)) return
    const tool = (this.tool = spawn(this.file, ARGS, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))
    let rest = ''
    tool.stdout!.setEncoding('utf8')
    tool.stdout!.on('data', (chunk: string) => {
      const lines = (rest + chunk).split(/\r?\n/)
      rest = lines.pop()!.slice(-1000)
      for (const line of lines) this.take(line, Date.now())
    })
    tool.on('error', () => {})
  }

  take(line: string, now: number): void {
    const found = parseTemperature(line)
    if (!found) return
    const before = this.last.get(found.name)
    // The cards of one round are written at once, and the rounds are two seconds apart.
    const twice = !!before && now - before.at < 1_000
    this.last.set(found.name, { degrees: found.degrees, at: now, twice })
  }

  read(card: string | undefined, now = Date.now()): number | undefined {
    const found = card === undefined ? undefined : this.last.get(card)
    return found && !found.twice && now - found.at <= FRESH_MS ? found.degrees : undefined
  }

  pid(): number | undefined {
    return this.tool?.pid
  }

  stop(): void {
    this.tool?.kill()
    this.tool = null
    this.last.clear()
  }
}
