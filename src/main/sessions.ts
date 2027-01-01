import { spawn, type ChildProcess } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Game } from '../shared/types'
import { run } from './exec'
import { answers } from './stores/local'
import { steamRunningApp } from './stores/steam'
import { OWN_MODULES, POWERSHELL, systemTool } from './windows'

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
/** How often an open game's own processes are asked after, which costs next to nothing. A look at all of them costs more. */
const PULSE_MS = 1_000
/** A pulse this late means the PC slept or Obsidian hung, and only a look can tell how long the game really ran. */
const PULSE_LATE_MS = 5_000

export interface RunningProcess {
  pid: number
  parent: number
  /** Lower case. Empty when Windows won't say. */
  path: string
  /** Package family name, lower case. Only Store and Xbox apps have one. */
  family: string
}

/** Stores' own apps. One may sit in a game's folder or have been started by it, but is never closed with it. */
const STORE_APPS = new Set([
  'steam.exe', 'steamwebhelper.exe', 'epicgameslauncher.exe', 'galaxyclient.exe', 'upc.exe', 'ubisoftconnect.exe',
  'eadesktop.exe', 'battle.net.exe'
])
/** How long a game is given to close. */
const CLOSE_MS = 8_000
const CLOSE_LOOK_MS = 500

interface Session {
  game: Game
  /** Null while Obsidian is still getting ready to start the game. */
  launchedAt: number | null
  runningSince: number | null
  /** When it was first seen running, by the clock. Unlike runningSince, sleep doesn't move it. */
  openedAt?: number
  lastSeen: number
  /** Processes counted as this game at the last look. */
  pids: Set<number>
  /** The user has stopped it and it is gone, so there is nothing more to wait for. */
  stopped?: boolean
  /** Only its launcher is open, so there is nothing to tell if it never starts. */
  waiting?: boolean
  /** The last pulse could ask after its processes, so lastSeen is right to the second. */
  pulsed?: boolean
}

export interface SessionEvents {
  onChange(): void
  /** About once a second while a game is open, for whoever shows its time running. */
  onTick?(): void
  /** Time asleep is left out: endedAt - startedAt is time the PC was awake. `openedAt` is the real start. */
  onEnd(gameId: string, startedAt: number, endedAt: number, openedAt: number): void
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
  /** Whether any of these processes is still there. Asked every second, so it has to be cheap. */
  alive?(pids: Iterable<number>): boolean
}

/** What closing a game needs from Windows. Tests supply their own. */
export interface Closer {
  taskkill(args: string[]): Promise<unknown>
  /** Whether Windows lets Obsidian close it. It doesn't for programs running as administrator. */
  allowed(pid: number): boolean
}

const windowsCloser: Closer = {
  taskkill: (args) => run(systemTool('taskkill.exe'), args, { timeoutMs: 15_000 }),
  allowed(pid) {
    try {
      process.kill(pid, 0) // Sends nothing, and only asks for the rights.
      return true
    } catch (err) {
      return !['EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')
    }
  }
}

/** Works out when a launched game is really running, and for how long. */
export class SessionTracker {
  private sessions = new Map<string, Session>()
  private timer: NodeJS.Timeout | null = null
  private polling = false
  private lastPoll = 0
  private pulse: NodeJS.Timeout | null = null
  private lastPulse = 0
  /** A pulse came late. Until the next look has put the times right, pulses change nothing. */
  private late = false

  constructor(
    private readonly events: SessionEvents,
    private readonly probe: Probe = new WindowsProbe(),
    private readonly closer: Closer = windowsCloser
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
   * Seconds each open game has been running, without time asleep. Only what is known counts: up to the last
   * pulse that found the game, or for a game whose processes can't be asked after, at most one look ahead of
   * the last. So this never runs ahead of what the session comes to when it ends.
   */
  played(now = Date.now()): Record<string, number> {
    const out: Record<string, number> = {}
    for (const [id, s] of this.sessions) {
      if (!s.runningSince) continue
      const until = s.pulsed ? s.lastSeen : Math.min(now, s.lastSeen + POLL_MS)
      out[id] = Math.max(0, Math.floor((until - s.runningSince) / 1000))
    }
    return out
  }

  /** When each open game was first seen running, by the clock. */
  opened(): Record<string, number> {
    return Object.fromEntries([...this.sessions].flatMap(([id, s]) => (s.runningSince ? [[id, s.openedAt ?? s.runningSince]] : [])))
  }

  /** The processes of a running game at the last look. */
  pids(gameId: string): number[] {
    const session = this.sessions.get(gameId)
    return session?.runningSince ? [...session.pids] : []
  }

  /**
   * Checks all library games against running processes to detect games started outside the launcher.
   * Games already tracked are skipped. Detected games get a session that ends when the process stops.
   * Says whether Windows gave an answer, as without one a game may well be open.
   */
  async detectRunning(games: Game[]): Promise<boolean> {
    try {
      const installed = games.filter((g) => g.installed)
      await followLinks([...installed.flatMap(pathsOf), ...(this.events.installPaths?.() ?? [])])
      const [processes, steamApp] = await Promise.all([
        this.probe.processes().catch(() => null),
        this.probe.steamApp().catch(() => null)
      ])
      if (!processes) return false
      const roots = (this.events.installPaths?.() ?? []).flatMap(spellings)
      let changed = false
      for (const game of installed) {
        if (this.sessions.has(game.id)) continue
        const pids = matching(processes, game, new Set(), roots)
        const steamMatch = game.store === 'steam' && steamApp === game.appId
        if (pids.size > 0 || steamMatch) {
          const now = Date.now()
          this.sessions.set(game.id, { game, launchedAt: now, runningSince: now, openedAt: now, lastSeen: now, pids })
          changed = true
        } else if (launcherOpen(processes, game)) this.wait(game)
      }
      if (changed) this.events.onChange()
      this.schedule()
      return true
    } catch {
      return false // Detection is best-effort; failures are silent.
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

  /**
   * Asks a game's windows to close, or with `force` ends its processes. Says whether they are gone. The
   * session then ends by itself like any other, so that nothing that follows a game is skipped.
   */
  async stop(gameId: string, force: boolean): Promise<boolean> {
    const session = this.sessions.get(gameId)
    if (!session) return true
    const { game } = session
    const look = async (): Promise<RunningProcess[]> => {
      const list = await this.probe.processes().catch(() => {
        throw new Error("Windows didn't say which programs are running. Try again in a moment.")
      })
      const pids = matching(list, game, session.pids, this.roots())
      return list.filter((p) => pids.has(p.pid) && !isKept(p))
    }
    try {
      let found = await look()
      if (!found.length) {
        if (game.store === 'steam' && (await this.probe.steamApp().catch(() => null)) === game.appId) throw new Error('Close it from Steam.')
        // Being got ready a moment ago, and started since.
        if (this.sessions.has(gameId) && this.sessions.get(gameId) !== session) return this.stop(gameId, force)
        if (!session.runningSince) this.cancel(gameId)
        return true // One that was running has just closed.
      }
      // Seen before the usual look came round, so it counts as played.
      if (session.launchedAt !== null) {
        session.runningSince ??= Date.now()
        session.openedAt ??= session.runningSince
        session.lastSeen = Date.now()
      }
      if (force) {
        // Windows gives the number of a program that has gone to a new one.
        const now = await look()
        found = found.filter((p) => now.some((n) => n.pid === p.pid && n.path === p.path && n.family === p.family))
      }
      const refused = found.filter((p) => !this.closer.allowed(p.pid))
      // Never the whole tree, as a browser the game opened a link in is part of that.
      const close = (list: RunningProcess[]): Promise<unknown> => Promise.all(
        list.map(({ pid }) =>
          this.closer.taskkill(['/PID', String(pid), ...(force ? ['/F'] : [])]).catch((err: unknown) => console.error('taskkill failed:', err)))
      )
      const asked = new Set(found.map((p) => p.pid))
      await close(found.filter((p) => !refused.includes(p)))
      for (const end = Date.now() + CLOSE_MS; ; await new Promise((done) => setTimeout(done, CLOSE_LOOK_MS))) {
        const left = await look()
        if (!left.length) {
          // Its store's tool was still at it, so nothing is watching this one yet.
          if (session.launchedAt === null && this.sessions.get(gameId) === session) this.cancel(gameId)
          session.stopped = true
          return true
        }
        const stuck = refused.some((p) => left.some((l) => l.pid === p.pid))
        if (stuck && (left.length <= refused.length || Date.now() >= end)) {
          throw new Error(`${game.title} is running as administrator, so Obsidian can't close it. Close it yourself.`)
        }
        if (Date.now() >= end) return false
        if (!force) continue
        // The game may have started another of its programs meanwhile.
        const fresh = left.filter((p) => !asked.has(p.pid) && this.closer.allowed(p.pid))
        for (const { pid } of fresh) asked.add(pid)
        await close(fresh)
      }
    } finally {
      this.schedule() // Lets the probe go if nothing is being watched any more.
    }
  }

  /** Folders of all store games in every spelling, so that one inside another's isn't taken for it. */
  private roots(): string[] {
    const paths = [
      ...(this.events.installPaths?.() ?? []), ...this.watched().flatMap(({ game }) => (game.store === 'manual' ? [] : pathsOf(game)))
    ]
    void followLinks(paths) // For the next look. This one makes do with what is known.
    return paths.flatMap(spellings)
  }

  private add(game: Game, launchedAt: number | null): void {
    void followLinks(pathsOf(game))
    this.sessions.set(game.id, { game, launchedAt, runningSince: null, lastSeen: 0, pids: new Set() })
    this.events.onChange()
  }

  /** Looks out for a game whose launcher is open, without showing anything of it. */
  private wait(game: Game): void {
    this.sessions.set(game.id, { game, launchedAt: Date.now() - START_TIMEOUT_MS - 1, runningSince: null, lastSeen: 0, pids: new Set(), waiting: true })
  }

  /** Another program counts as the game now. The next look goes by that. */
  retarget(game: Game): void {
    const session = this.sessions.get(game.id)
    if (!session) return
    session.game = game
    session.pids = new Set()
  }

  private watched(): Session[] {
    return [...this.sessions.values()].filter((s) => s.launchedAt !== null)
  }

  private schedule(): void {
    if (this.timer || this.polling) return
    const list = this.watched()
    this.beat(list.some((s) => s.runningSince))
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

  /** Keeps the pulse going for as long as a game is open. */
  private beat(on: boolean): void {
    if (!on) {
      if (this.pulse) clearInterval(this.pulse)
      this.pulse = null
      return
    }
    if (this.pulse) return
    this.lastPulse = Date.now()
    this.late = false
    this.pulse = setInterval(() => this.feel(), PULSE_MS)
  }

  /**
   * Between looks, asks after the processes each open game had at the last one. That says to the second how long
   * a game has been open, and when it closed. What belongs to a game is still only worked out by a look.
   */
  private feel(): void {
    const now = Date.now()
    const gap = now - this.lastPulse
    this.lastPulse = now
    if (gap < 0 || gap > PULSE_LATE_MS) this.late = true
    for (const s of this.watched()) {
      if (!s.runningSince) continue
      s.pulsed = !!this.probe.alive && s.pids.size > 0
      if (!s.pulsed || this.late) continue
      try {
        if (this.probe.alive!(s.pids)) s.lastSeen = now
      } catch {
        s.pulsed = false // The next look says more.
      }
    }
    this.events.onTick?.()
  }

  private async poll(): Promise<void> {
    const list = this.watched()
    const [processes, steamApp] = await Promise.all([
      this.probe.processes().catch(() => null),
      list.some((s) => s.game.store === 'steam') ? this.probe.steamApp().catch(() => null) : null
    ])
    const now = Date.now()
    this.skipSleep(now)
    this.late = false
    this.lastPulse = now
    const roots = this.roots()
    void followLinks(list.flatMap((s) => pathsOf(s.game)))
    const ended: Session[] = []
    const lost: Session[] = []
    /** Their launcher has closed, and nobody waits for them. */
    const gone: Session[] = []
    let changed = false
    for (const s of list) {
      // Cancelled or started again while this look was under way.
      if (this.sessions.get(s.game.id) !== s) continue
      if (processes) s.pids = matching(processes, s.game, s.pids, roots)
      // Steam names one running app at a time, so a second Steam game is found by its files.
      const alive = s.pids.size > 0 || (s.game.store === 'steam' && steamApp === s.game.appId)
      if (alive) {
        s.lastSeen = now
        s.stopped = false
        if (!s.runningSince) changed = true
        s.runningSince ??= now
        s.openedAt ??= now
      } else if (s.runningSince) {
        if (!processes) continue // A failed look says nothing about the game.
        const grace = s.stopped ? 0 : s.lastSeen - s.runningSince < SHORT_RUN_MS ? GONE_EARLY_MS : GONE_MS
        if (now - s.lastSeen >= grace) ended.push(s)
      } else {
        const waited = now - s.launchedAt!
        // The game can be started from its launcher for as long as that is open. Without an answer, it may still be.
        const open = !!s.game.options?.gameExe && (!processes || launcherOpen(processes, s.game))
        if (waited > START_TIMEOUT_MS && !open) (s.waiting ? gone : lost).push(s)
        else if (waited > START_SHOWN_MS && waited <= START_TIMEOUT_MS) changed = true // state() has stopped listing it.
      }
    }
    for (const s of [...ended, ...lost, ...gone]) this.sessions.delete(s.game.id)
    for (const s of ended) if (processes && launcherOpen(processes, s.game)) this.wait(s.game)
    // Before anyone is told that it closed, so that its time is never shown without the session that just ended.
    for (const s of ended) this.events.onEnd(s.game.id, s.runningSince!, s.lastSeen, Math.min(s.openedAt ?? s.runningSince!, s.runningSince!))
    if (changed || ended.length || lost.length) this.events.onChange()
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

/** Obsidian itself and the stores' apps, which closing a game must leave alone. */
const isKept = ({ pid, path }: RunningProcess): boolean =>
  pid === process.pid || path === process.execPath.toLowerCase() || STORE_APPS.has(path.slice(path.lastIndexOf('\\') + 1))

/** The processes that belong to a game. `before` holds the ones from the last look. */
export function gameProcesses(
  list: RunningProcess[],
  game: Pick<Game, 'store' | 'exe' | 'installPath' | 'launchUri'> & Partial<Pick<Game, 'options'>>,
  before: ReadonlySet<number> = new Set(),
  roots: string[] = []
): Set<number> {
  return matching(list, game, before, roots.flatMap(spellings))
}

/** The same with every spelling of the roots, which is worked out once for all games. */
function matching(
  list: RunningProcess[],
  game: Pick<Game, 'store' | 'exe' | 'installPath' | 'launchUri'> & Partial<Pick<Game, 'options'>>,
  before: ReadonlySet<number>,
  roots: string[]
): Set<number> {
  if (game.store === 'manual') return manualProcesses(list, game.options?.gameExe || game.exe, before)
  const family = /^shell:AppsFolder\\([^!]+)!/i.exec(game.launchUri ?? '')?.[1]?.toLowerCase()
  const own = game.installPath ? spellings(game.installPath) : []
  const isFamily = (p: RunningProcess): boolean => !!family && p.family === family
  const near = list.filter((p) => isFamily(p) || own.some((o) => p.path.startsWith(o)))
  if (!near.length) return new Set() // As for nearly every game, so the rest is only worked out when it matters.
  const inner = roots.filter((r) => !own.includes(r) && own.some((o) => r.startsWith(o)))
  return new Set(near.filter((p) => isFamily(p) || !inner.some((r) => p.path.startsWith(r))).map((p) => p.pid))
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

/** Whether a game's launcher is open, for a game whose own program is known apart from it. Its time doesn't count. */
function launcherOpen(list: RunningProcess[], { store, exe, options }: Pick<Game, 'store' | 'exe'> & Partial<Pick<Game, 'options'>>): boolean {
  if (store !== 'manual' || !exe || !options?.gameExe) return false
  const exes = [exe.toLowerCase(), realPath(exe)]
  return list.some((p) => exes.includes(p.path))
}

/** Where a game's processes are looked for. */
function pathsOf({ store, exe, installPath, options }: Pick<Game, 'store' | 'exe' | 'installPath'> & Partial<Pick<Game, 'options'>>): string[] {
  if (store === 'manual') return [exe, options?.gameExe].flatMap((program) => (program ? [program, dirname(program)] : []))
  return installPath ? [installPath] : []
}

/** Windows reports where a file really is, which differs from the store's path when a link leads there. */
function spellings(folder: string): string[] {
  const all = [folder.toLowerCase().replaceAll('/', '\\'), realPath(folder)]
  return [...new Set(all.map((f) => f.replace(/\\+$/, '') + '\\'))]
}

/** Where paths really lead, lower case. `found` settles once `path` is up to date. */
const realPaths = new Map<string, { path: string; at: number; found: Promise<void> }>()
const REAL_PATH_MS = 600_000

/**
 * Finds out where paths really lead, for realPath to look up. Asking Windows directly would freeze
 * Obsidian for 20 seconds when a path is on a PC that is switched off.
 */
async function followLinks(paths: string[]): Promise<void> {
  await Promise.all([...new Set(paths)].map((path) => {
    const known = realPaths.get(path)
    if (known && Math.abs(Date.now() - known.at) < REAL_PATH_MS) return known.found
    // Until there is an answer, or when it is missing or protected, what was known is the best there is.
    const entry = { path: known?.path ?? path.toLowerCase(), at: Date.now(), found: Promise.resolve() }
    entry.found = answers(path)
      .then(async (ok) => { if (ok) entry.path = (await realpath(path)).toLowerCase() })
      .catch(() => {})
    realPaths.set(path, entry)
    return entry.found
  }))
}

const realPath = (path: string): string => realPaths.get(path)?.path ?? path.toLowerCase()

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
  private looking: Promise<RunningProcess[]> | null = null

  /** Those who ask at the same time share one answer, as two on the same pipe would get mixed up. */
  processes(): Promise<RunningProcess[]> {
    return (this.looking ??= this.look().finally(() => { this.looking = null }))
  }

  private async look(): Promise<RunningProcess[]> {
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

  alive(pids: Iterable<number>): boolean {
    for (const pid of pids) {
      try {
        process.kill(pid, 0) // Sends nothing, and only asks whether it is there.
        return true
      } catch (err) {
        // One running as administrator is there, but won't be asked by Obsidian.
        if (['EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) return true
      }
    }
    return false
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
