import { spawn, type ChildProcess } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Game } from '../shared/types'
import { run } from './exec'
import { steamRunningApp } from './stores/steam'
import { OWN_MODULES, POWERSHELL } from './windows'

const POLL_MS = 5_000
/** Just after a start, look often enough to catch a launcher that hands over and exits. */
const EARLY_POLL_MS = 1_000
const EARLY_MS = 20_000
/** How long the interface says "starting". After this the game can be started again. */
const START_SHOWN_MS = 180_000
/** Store clients may update themselves or the game first, so keep looking for longer than that. */
const START_TIMEOUT_MS = 900_000
/** A launcher may close a while before the game it started appears. */
const GONE_MS = 15_000
const GONE_EARLY_MS = 45_000
/** Under this, whatever ran may only have been the launcher. */
const SHORT_RUN_MS = 60_000
/** A longer gap between looks means the PC was asleep. */
const SLEEP_MS = 60_000

export interface RunningProcess {
  pid: number
  parent: number
  /** Lower case. Empty when Windows won't say. */
  path: string
  /** Package family name, lower case. Only Store and Xbox apps have one. */
  family: string
}

interface Session {
  game: Game
  /** Null while Obsidian is still getting ready to start the game. */
  launchedAt: number | null
  runningSince: number | null
  lastSeen: number
  /** Processes counted as this game at the last look. */
  pids: Set<number>
}

export interface SessionEvents {
  onChange(): void
  /** Time asleep is left out: endedAt - startedAt is time the PC was awake. */
  onEnd(gameId: string, startedAt: number, endedAt: number): void
  /** The game was started, but Obsidian never saw it running. */
  onLost?(gameId: string): void
  /** Folders of all installed store games, so a game inside another's folder isn't taken for it. */
  installPaths?(): string[]
}

/** What the tracker needs from Windows. Tests supply their own. */
export interface Probe {
  processes(): Promise<RunningProcess[]>
  steamApp(): Promise<string | null>
  stop(): void
}

/** Works out when a launched game is really running, and for how long. */
export class SessionTracker {
  private sessions = new Map<string, Session>()
  private timer: NodeJS.Timeout | null = null
  private polling = false
  private lastPoll = 0

  constructor(
    private readonly events: SessionEvents,
    private readonly probe: Probe = new WindowsProbe()
  ) {}

  state(): Record<string, 'starting' | 'running'> {
    const now = Date.now()
    return Object.fromEntries(
      [...this.sessions]
        .filter(([, s]) => s.runningSince || s.launchedAt === null || now - s.launchedAt <= START_SHOWN_MS)
        .map(([id, s]) => [id, s.runningSince ? 'running' : 'starting'])
    )
  }

  /**
   * Checks all library games against running processes to detect games started outside the launcher.
   * Games already tracked are skipped. Detected games get a session that ends when the process stops.
   */
  async detectRunning(games: Game[]): Promise<void> {
    try {
      const [processes, steamApp] = await Promise.all([
        this.probe.processes().catch(() => null),
        this.probe.steamApp().catch(() => null)
      ])
      if (!processes) return
      const roots = this.events.installPaths?.() ?? []
      let changed = false
      for (const game of games) {
        if (this.sessions.has(game.id) || !game.installed) continue
        const pids = gameProcesses(processes, game, new Set(), roots)
        const steamMatch = game.store === 'steam' && steamApp === game.appId
        if (pids.size > 0 || steamMatch) {
          const now = Date.now()
          this.sessions.set(game.id, { game, launchedAt: now, runningSince: now, lastSeen: now, pids })
          changed = true
        }
      }
      if (changed) {
        this.events.onChange()
        this.schedule()
      }
    } catch {
      // Detection is best-effort; failures are silent.
    }
  }

  /** Shows the game as starting while saves sync and the step before it runs. */
  prepare(game: Game): void {
    this.add(game, null)
  }

  /** Call once the game has been asked to start. */
  begin(game: Game): void {
    this.add(game, Date.now())
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.schedule()
  }

  /** The start failed or was called off. */
  cancel(gameId: string): void {
    if (this.sessions.delete(gameId)) this.events.onChange()
  }

  private add(game: Game, launchedAt: number | null): void {
    this.sessions.set(game.id, { game, launchedAt, runningSince: null, lastSeen: 0, pids: new Set() })
    this.events.onChange()
  }

  private watched(): Session[] {
    return [...this.sessions.values()].filter((s) => s.launchedAt !== null)
  }

  private schedule(): void {
    if (this.timer || this.polling) return
    const list = this.watched()
    if (list.length === 0) {
      this.lastPoll = 0
      return this.probe.stop()
    }
    const now = Date.now()
    this.lastPoll ||= now
    const early = list.some((s) => Math.abs(now - s.launchedAt!) < EARLY_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      this.polling = true
      void this.poll()
        .catch((err: unknown) => console.error('Checking for running games failed:', err))
        .finally(() => {
          this.polling = false
          this.schedule()
        })
    }, early ? EARLY_POLL_MS : POLL_MS)
  }

  private async poll(): Promise<void> {
    const list = this.watched()
    const [processes, steamApp] = await Promise.all([
      this.probe.processes().catch(() => null),
      list.some((s) => s.game.store === 'steam') ? this.probe.steamApp().catch(() => null) : null
    ])
    const now = Date.now()
    this.skipSleep(now)
    const others = this.events.installPaths?.() ?? []
    const roots = [...others, ...this.watched().flatMap((s) => storeFolder(s.game) ?? [])]
    const ended: Session[] = []
    const lost: Session[] = []
    let changed = false
    for (const s of list) {
      // Cancelled or started again while this look was under way.
      if (this.sessions.get(s.game.id) !== s) continue
      if (processes) s.pids = gameProcesses(processes, s.game, s.pids, roots)
      // Steam names one running app at a time, so a second Steam game is found by its files.
      const alive = s.pids.size > 0 || (s.game.store === 'steam' && steamApp === s.game.appId)
      if (alive) {
        s.lastSeen = now
        if (!s.runningSince) changed = true
        s.runningSince ??= now
      } else if (s.runningSince) {
        if (!processes) continue // A failed look says nothing about the game.
        const grace = s.lastSeen - s.runningSince < SHORT_RUN_MS ? GONE_EARLY_MS : GONE_MS
        if (now - s.lastSeen >= grace) ended.push(s)
      } else {
        const waited = now - s.launchedAt!
        if (waited > START_TIMEOUT_MS) lost.push(s)
        else if (waited > START_SHOWN_MS) changed = true // state() has stopped listing it.
      }
    }
    for (const s of [...ended, ...lost]) this.sessions.delete(s.game.id)
    if (changed || ended.length || lost.length) this.events.onChange()
    for (const s of ended) this.events.onEnd(s.game.id, s.runningSince!, s.lastSeen)
    for (const s of lost) this.events.onLost?.(s.game.id)
  }

  /** Moves every session's times past a stretch when nothing ran, or a change to the clock. */
  private skipSleep(now: number): void {
    const gap = now - this.lastPoll
    this.lastPoll = now
    if (gap >= 0 && gap <= SLEEP_MS) return
    const shift = gap - POLL_MS
    for (const s of this.watched()) {
      // One started during the gap has nothing to skip.
      if (gap > 0 && s.launchedAt! > now - gap) continue
      s.launchedAt! += shift
      s.lastSeen += shift
      if (s.runningSince) s.runningSince += shift
    }
  }
}

/** The processes that belong to a game. `before` holds the ones from the last look. */
export function gameProcesses(
  list: RunningProcess[],
  game: Pick<Game, 'store' | 'exe' | 'installPath' | 'launchUri'>,
  before: ReadonlySet<number> = new Set(),
  roots: string[] = []
): Set<number> {
  if (game.store === 'manual') return manualProcesses(list, game.exe, before)
  const family = /^shell:AppsFolder\\([^!]+)!/i.exec(game.launchUri ?? '')?.[1]?.toLowerCase()
  const own = game.installPath ? spellings(game.installPath) : []
  const inner = roots
    .flatMap(spellings)
    .filter((r) => !own.includes(r) && own.some((o) => r.startsWith(o)))
  return new Set(
    list
      .filter(
        (p) =>
          (family && p.family === family) ||
          (own.some((o) => p.path.startsWith(o)) && !inner.some((r) => p.path.startsWith(r)))
      )
      .map((p) => p.pid)
  )
}

/**
 * A game the user added is matched by its exact program, as its folder may hold unrelated ones.
 * Programs it starts from that folder count too, so a launcher that exits isn't the end.
 */
function manualProcesses(list: RunningProcess[], exe: string | undefined, before: ReadonlySet<number>): Set<number> {
  if (!exe) return new Set()
  const exes = [exe.toLowerCase(), realPath(exe)]
  const folders = spellings(dirname(exe))
  const inFolder = list.filter((p) => folders.some((f) => p.path.startsWith(f)))
  const found = new Set(inFolder.filter((p) => exes.includes(p.path) || before.has(p.pid)).map((p) => p.pid))
  for (let size = -1; size !== found.size;) {
    size = found.size
    for (const p of inFolder) if (found.has(p.parent) || before.has(p.parent)) found.add(p.pid)
  }
  return found
}

const storeFolder = (game: Game): string | undefined => (game.store === 'manual' ? undefined : game.installPath)

/** Windows reports where a file really is, which differs from the store's path when a link leads there. */
function spellings(folder: string): string[] {
  const all = [folder.toLowerCase().replaceAll('/', '\\'), realPath(folder)]
  return [...new Set(all.map((f) => f.replace(/\\+$/, '') + '\\'))]
}

const realPaths = new Map<string, { path: string; at: number }>()

function realPath(path: string): string {
  const known = realPaths.get(path)
  if (known && Math.abs(Date.now() - known.at) < 600_000) return known.path
  let real = path
  try {
    real = realpathSync.native(path)
  } catch {
    // Missing or protected. The path as given is the best there is.
  }
  realPaths.set(path, { path: real.toLowerCase(), at: Date.now() })
  return real.toLowerCase()
}

export function isRunningFrom(paths: string[], game: Pick<Game, 'store' | 'exe' | 'installPath'>): boolean {
  const list = paths.map((path, i) => ({ pid: i + 1, parent: 0, path, family: '' }))
  return gameProcesses(list, game).size > 0
}

/**
 * Lists every process with its parent, program and package. It asks for the least access Windows
 * offers, and for games running as administrator asks the system instead of the process.
 */
const LISTER = `
using System; using System.Text; using System.Runtime.InteropServices;
public static class ObsidianProcesses {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Entry {
    public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int priority; public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
  }
  [StructLayout(LayoutKind.Sequential)] struct ImageQuery { public IntPtr pid; public ushort length, max; public IntPtr text; }
  [DllImport("kernel32")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref Entry e);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref Entry e);
  [DllImport("kernel32")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint flags, StringBuilder text, ref uint size);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern int GetPackageFamilyName(IntPtr h, ref uint size, StringBuilder text);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern uint QueryDosDeviceW(string name, StringBuilder text, uint size);
  [DllImport("ntdll")] static extern int NtQuerySystemInformation(int kind, ref ImageQuery query, int size, IntPtr used);
  static string DevicePath(uint pid) {
    var memory = Marshal.AllocHGlobal(4096);
    try {
      var q = new ImageQuery(); q.pid = (IntPtr)(long)pid; q.max = 4096; q.text = memory;
      var ok = NtQuerySystemInformation(88, ref q, Marshal.SizeOf(typeof(ImageQuery)), IntPtr.Zero) == 0;
      return ok && q.length > 0 ? Marshal.PtrToStringUni(memory, q.length / 2) : "";
    } finally { Marshal.FreeHGlobal(memory); }
  }
  static string DrivePath(string path) {
    foreach (var d in Environment.GetLogicalDrives()) {
      var text = new StringBuilder(1024);
      if (QueryDosDeviceW(d.Substring(0, 2), text, 1024) == 0) continue;
      var device = text.ToString();
      if (path.StartsWith(device + "\\\\", StringComparison.OrdinalIgnoreCase)) return d.Substring(0, 2) + path.Substring(device.Length);
    }
    return path;
  }
  public static string List() {
    var o = new StringBuilder();
    var snap = CreateToolhelp32Snapshot(2, 0);
    var e = new Entry(); e.size = (uint)Marshal.SizeOf(typeof(Entry));
    for (var ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e)) {
      if (e.pid <= 4) continue;
      string path = "", family = "";
      var h = OpenProcess(0x1000, false, e.pid);
      if (h != IntPtr.Zero) {
        var text = new StringBuilder(4096); uint n = 4096;
        if (QueryFullProcessImageNameW(h, 0, text, ref n)) path = text.ToString();
        text = new StringBuilder(256); n = 256;
        if (GetPackageFamilyName(h, ref n, text) == 0) family = text.ToString();
        CloseHandle(h);
      }
      if (path == "") path = DrivePath(DevicePath(e.pid));
      o.Append(e.pid).Append("\\t").Append(e.parent).Append("\\t").Append(path).Append("\\t").Append(family).Append("\\n");
    }
    CloseHandle(snap);
    return o.ToString();
  }
}`

/** Answers each line it is sent with a list, and leaves when Obsidian does. */
const WORKER = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition '${LISTER}'
while($null -ne [Console]::In.ReadLine()){[Console]::Out.Write([ObsidianProcesses]::List()+"end\`n");[Console]::Out.Flush()}`

const ANSWER_MS = 20_000
/** A PC that has just started can be too slow for the first answer, so one failure proves nothing. */
const MAX_TRIES = 3

/**
 * Keeps one hidden PowerShell going while games are being watched. Starting a new one for every
 * look would take processor time from the game.
 */
export class WindowsProbe implements Probe {
  private worker: ChildProcess | null = null
  private answered = false
  /** Failures in a row before the first answer. */
  private failures = 0

  steamApp = steamRunningApp

  async processes(): Promise<RunningProcess[]> {
    if (this.failures < MAX_TRIES) {
      try {
        const list = await this.ask()
        this.answered = true
        return list
      } catch (err) {
        this.leave()
        // If it has worked before, a slow moment or waking from sleep is to blame. Start afresh.
        if (this.answered || ++this.failures < MAX_TRIES) throw err
      }
    }
    // Some PCs don't allow compiled code in PowerShell.
    return simpleList()
  }

  stop(): void {
    this.leave()
    this.failures = 0 // Whatever was wrong may have passed by the next game.
  }

  private leave(): void {
    this.worker?.stdin?.end()
    this.worker = null
  }

  private ask(): Promise<RunningProcess[]> {
    this.worker ??= this.start()
    const { stdin, stdout } = this.worker
    const worker = this.worker
    return new Promise((resolve, reject) => {
      let text = ''
      const finish = (err: Error | null): void => {
        clearTimeout(timer)
        stdout!.off('data', onData)
        worker.off('exit', onExit)
        worker.off('error', finish)
        if (err) {
          worker.kill()
          reject(err)
        } else resolve(parseProcesses(text))
      }
      const onData = (chunk: string): void => {
        text += chunk
        if (/(^|\n)end\n$/.test(text)) finish(null)
      }
      const onExit = (): void => finish(new Error('The process list stopped.'))
      const timer = setTimeout(() => finish(new Error('The process list took too long.')), ANSWER_MS)
      stdout!.on('data', onData)
      worker.once('exit', onExit)
      worker.once('error', finish)
      stdin!.write('\n')
    })
  }

  private start(): ChildProcess {
    const worker = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', OWN_MODULES + WORKER], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore']
    })
    worker.stdout!.setEncoding('utf8')
    // It may be gone by the time something is written. The exit is what gets reported.
    worker.stdin!.on('error', () => {})
    worker.on('error', () => {})
    return worker
  }
}

export function parseProcesses(text: string): RunningProcess[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [pid, parent, path, family] = line.split('\t')
    if (path === undefined) return []
    return [{ pid: Number(pid), parent: Number(parent), path: path.toLowerCase(), family: (family ?? '').toLowerCase() }]
  })
}

/** Without parents, packages or games running as administrator, but works everywhere. */
async function simpleList(): Promise<RunningProcess[]> {
  const { code, stdout } = await run(POWERSHELL, [
    '-NoProfile', '-NonInteractive', '-Command',
    OWN_MODULES + '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | Where-Object { $_.Path } | ForEach-Object { "$($_.Id)`t0`t$($_.Path)`t" }; exit 0'
  ])
  const list = parseProcesses(stdout)
  if (code !== 0 || !list.length) throw new Error('Could not list processes.')
  return list
}
