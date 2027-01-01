/**
 * What Windows itself says about an open game: processor, memory, graphics card. Nothing here opens the game,
 * reads its memory or touches its files. Everything comes from lists that Windows keeps about all programs, which
 * is also where Task Manager gets them.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { Readings } from '../../shared/performance'
import { OWN_MODULES, POWERSHELL } from '../windows'

/**
 * The counters are asked for by their English names, which work in every language of Windows. Only figures come
 * out, so nothing has to be read in the user's own language. Written for the C# that Windows comes with, and without
 * a single quote, as it goes to PowerShell inside a pair of those.
 */
export const COUNTERS = `
using System; using System.Text; using System.Globalization; using System.Runtime.InteropServices;
public static class ObsidianCounters {
  [StructLayout(LayoutKind.Sequential)] public struct MemoryStatus { public uint size, load; public ulong total, free, pageTotal, pageFree, virtualTotal, virtualFree, extended; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct AdapterDesc {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string name;
    public uint vendor, device, subsystem, revision; public UIntPtr video, system, shared; public uint luidLow; public int luidHigh; public uint flags;
  }
  [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface IAdapter {
    void O1(); void O2(); void O3(); void O4(); void A1(); void A2(); void A3();
    [PreserveSig] int GetDesc1(out AdapterDesc desc);
  }
  [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface IFactory {
    void O1(); void O2(); void O3(); void O4(); void F1(); void F2(); void F3(); void F4(); void F5();
    [PreserveSig] int EnumAdapters1(uint index, [MarshalAs(UnmanagedType.Interface)] out IAdapter adapter);
  }
  [DllImport("dxgi")] static extern int CreateDXGIFactory1(ref Guid id, [MarshalAs(UnmanagedType.Interface)] out IFactory factory);
  [DllImport("ntdll")] static extern int NtQuerySystemInformation(int kind, IntPtr data, int size, out int needed);
  [DllImport("kernel32")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  [DllImport("kernel32")] static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("pdh", CharSet = CharSet.Unicode)] static extern int PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh", CharSet = CharSet.Unicode)] static extern int PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh")] static extern int PdhCollectQueryData(IntPtr query);
  [DllImport("pdh", CharSet = CharSet.Unicode)] static extern int PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr items);
  static IntPtr query, engines, memory, list, items; static int listSize = 1048576; static uint itemsSize;
  static string adapters = ""; static bool started;
  static string Luid(uint high, uint low) { return "0x" + high.ToString("X8") + "_0x" + low.ToString("X8"); }
  static void Start() {
    started = true;
    try { SetThreadDpiAwarenessContext((IntPtr)(-4)); } catch {}
    try {
      if (PdhOpenQueryW(null, IntPtr.Zero, out query) == 0) {
        PdhAddEnglishCounterW(query, "\\\\GPU Engine(*)\\\\Utilization Percentage", IntPtr.Zero, out engines);
        PdhAddEnglishCounterW(query, "\\\\GPU Adapter Memory(*)\\\\Dedicated Usage", IntPtr.Zero, out memory);
      }
    } catch {}
    try {
      var id = new Guid("770aae78-f26f-4dba-a829-253c83d1b387"); IFactory factory;
      if (CreateDXGIFactory1(ref id, out factory) != 0) return;
      var o = new StringBuilder(); IAdapter adapter;
      for (uint i = 0; i < 16 && factory.EnumAdapters1(i, out adapter) == 0; i++) {
        AdapterDesc d;
        if (adapter.GetDesc1(out d) == 0 && (d.flags & 2) == 0)
          o.Append("adapter\\t").Append(Luid((uint)d.luidHigh, d.luidLow)).Append("\\t").Append(d.video.ToUInt64()).Append("\\t").Append(d.name).Append("\\n");
        Marshal.ReleaseComObject(adapter);
      }
      Marshal.ReleaseComObject(factory);
      adapters = o.ToString();
    } catch {}
  }
  static void Counter(StringBuilder o, string name, IntPtr counter) {
    if (counter == IntPtr.Zero) return;
    uint count; var size = itemsSize;
    var result = PdhGetFormattedCounterArrayW(counter, 0x8200, ref size, out count, items);
    if (result == unchecked((int)0x800007D2)) {
      if (items != IntPtr.Zero) Marshal.FreeHGlobal(items);
      itemsSize = size + 16384; items = Marshal.AllocHGlobal((int)itemsSize); size = itemsSize;
      result = PdhGetFormattedCounterArrayW(counter, 0x8200, ref size, out count, items);
    }
    if (result != 0) return;
    for (var i = 0; i < count; i++) {
      var at = new IntPtr(items.ToInt64() + i * 24);
      if ((uint)Marshal.ReadInt32(at, 8) > 1) continue;
      var value = BitConverter.Int64BitsToDouble(Marshal.ReadInt64(at, 16));
      if (value <= 0) continue;
      o.Append(name).Append("\\t").Append(Marshal.PtrToStringUni(Marshal.ReadIntPtr(at))).Append("\\t").Append(value.ToString("F2", CultureInfo.InvariantCulture)).Append("\\n");
    }
  }
  public static string Read(string wanted) {
    if (IntPtr.Size != 8) return "";
    if (!started) Start();
    var o = new StringBuilder(); var pids = "," + wanted + ",";
    long idle, kernel, user;
    if (GetSystemTimes(out idle, out kernel, out user)) o.Append("system\\t").Append(idle).Append("\\t").Append(kernel + user).Append("\\n");
    var status = new MemoryStatus(); status.size = (uint)Marshal.SizeOf(typeof(MemoryStatus));
    if (GlobalMemoryStatusEx(ref status)) o.Append("memory\\t").Append(status.total).Append("\\n");
    var needed = 0; var answer = -1;
    for (var i = 0; i < 4; i++) {
      if (list == IntPtr.Zero) list = Marshal.AllocHGlobal(listSize);
      answer = NtQuerySystemInformation(5, list, listSize, out needed);
      if (answer != unchecked((int)0xC0000004)) break;
      Marshal.FreeHGlobal(list); list = IntPtr.Zero; listSize = needed + 262144;
    }
    if (answer == 0) for (var at = list; ;) {
      var pid = Marshal.ReadIntPtr(at, 80).ToInt64();
      if (pids.Contains("," + pid + ","))
        o.Append("process\\t").Append(pid).Append("\\t").Append(Marshal.ReadInt64(at, 40) + Marshal.ReadInt64(at, 48)).Append("\\t").Append(Marshal.ReadInt64(at, 8)).Append("\\n");
      var next = Marshal.ReadInt32(at);
      if (next == 0) break;
      at = new IntPtr(at.ToInt64() + next);
    }
    uint owner; Rect r; var front = GetForegroundWindow();
    if (front != IntPtr.Zero && GetWindowThreadProcessId(front, out owner) != 0 && pids.Contains("," + owner + ",") && GetWindowRect(front, out r))
      o.Append("window\\t").Append(r.left).Append("\\t").Append(r.top).Append("\\t").Append(r.right - r.left).Append("\\t").Append(r.bottom - r.top).Append("\\n");
    if (query != IntPtr.Zero && PdhCollectQueryData(query) == 0) { Counter(o, "engine", engines); Counter(o, "dedicated", memory); }
    return o.Append(adapters).ToString();
  }
}`

/** Answers each line, which holds the processes to look at, and leaves when Obsidian does. */
const WORKER = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
Add-Type -IgnoreWarnings -TypeDefinition '${COUNTERS}'
while($null -ne ($l=[Console]::In.ReadLine())){[Console]::Out.Write([ObsidianCounters]::Read($l)+"end\`n");[Console]::Out.Flush()}`

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** One answer. Times only ever count up, so it takes two answers to say how busy something was. */
export interface CounterSample {
  system?: { idle: number; all: number }
  ramTotal?: number
  processes: Map<number, { time: number; memory: number }>
  /** How busy each part of each graphics card was with each process. Parts with nothing to do are left out. */
  engines: { pid: number; adapter: string; engine: string; busy: number }[]
  /** Bytes in use, for each graphics card. */
  dedicated: Map<string, number>
  adapters: { id: string; memory: number; name: string }[]
  /** The game's window in real pixels, while it is the one in front. */
  window?: Box
}

const INSTANCE = /^pid_(\d+)_luid_(0x[\da-f]+_0x[\da-f]+)_(phys_\d+_eng_\d+)/i
const CARD = /^luid_(0x[\da-f]+_0x[\da-f]+)_phys_\d+/i

export function parseCounters(text: string): CounterSample {
  const sample: CounterSample = { processes: new Map(), engines: [], dedicated: new Map(), adapters: [] }
  for (const line of text.split(/\r?\n/)) {
    const [kind, ...parts] = line.split('\t')
    const [a = NaN, b = NaN, c = NaN, d = NaN] = parts.map(Number)
    if (kind === 'system' && a >= 0 && b > 0) sample.system = { idle: a, all: b }
    else if (kind === 'memory' && a > 0) sample.ramTotal = a
    else if (kind === 'process' && a > 0 && b >= 0 && c >= 0) sample.processes.set(a, { time: b, memory: c })
    else if (kind === 'window' && [a, b, c, d].every(Number.isFinite) && c > 0 && d > 0) sample.window = { x: a, y: b, width: c, height: d }
    else if (kind === 'engine' && b > 0) {
      const found = INSTANCE.exec(parts[0]!)
      if (found) sample.engines.push({ pid: Number(found[1]), adapter: found[2]!.toLowerCase(), engine: found[3]!.toLowerCase(), busy: b })
    } else if (kind === 'dedicated' && b >= 0) {
      const id = CARD.exec(parts[0]!)?.[1]?.toLowerCase()
      if (id) sample.dedicated.set(id, (sample.dedicated.get(id) ?? 0) + b)
    } else if (kind === 'adapter' && parts[0] && b >= 0 && parts[2]) sample.adapters.push({ id: parts[0].toLowerCase(), memory: b, name: parts[2].trim() })
  }
  return sample
}

/** How busy a process kept the busiest part it used of any graphics card. */
function graphicsOf(sample: CounterSample, pid: number): { busy: number; adapter: string } | undefined {
  return sample.engines.filter((e) => e.pid === pid)
    .reduce<{ busy: number; adapter: string } | undefined>((most, e) => (most && most.busy >= e.busy ? most : e), undefined)
}

/** The graphics card the game draws with. With more than one and nothing to go by, there is no telling. */
function cardOf(sample: CounterSample, pids: number[], before: string | undefined): string | undefined {
  const used = pids.flatMap((pid) => graphicsOf(sample, pid) ?? []).sort((a, b) => b.busy - a.busy)[0]
  return used?.adapter ?? before ?? (sample.adapters.length === 1 ? sample.adapters[0]!.id : undefined)
}

const part = (n: number): number => Math.min(100, Math.max(0, n))

export interface Measured extends Pick<Readings, 'gpu' | 'vramUsed' | 'vramTotal' | 'cpu' | 'gameCpu' | 'ram' | 'ramTotal'> {
  /** The graphics card's id, to look for the same one next time, and its name. */
  card?: string
  cardName?: string
}

/** What two answers in a row come to. */
export function readCounters(before: CounterSample | null, now: CounterSample, pids: number[], card?: string): Measured {
  const out: Measured = {}
  const open = pids.filter((pid) => now.processes.has(pid))
  const span = before?.system && now.system ? now.system.all - before.system.all : 0
  if (span > 0) {
    out.cpu = part(100 - ((now.system!.idle - before!.system!.idle) / span) * 100)
    // One that started in between has nothing to be compared with yet.
    const known = open.filter((pid) => before!.processes.has(pid))
    if (known.length) {
      out.gameCpu = part(known.reduce((sum, pid) => sum + Math.max(0, now.processes.get(pid)!.time - before!.processes.get(pid)!.time), 0) / span * 100)
    }
  }
  if (open.length) out.ram = open.reduce((sum, pid) => sum + now.processes.get(pid)!.memory, 0)
  if (now.ramTotal) out.ramTotal = now.ramTotal
  const id = cardOf(now, open, card)
  if (!id) return out
  out.card = id
  // A card is as busy as its busiest part, the way Task Manager counts it.
  const parts = new Map<string, number>()
  for (const e of now.engines) if (e.adapter === id) parts.set(e.engine, (parts.get(e.engine) ?? 0) + e.busy)
  // The first answer has no figures about parts at all, which isn't the same as a card with nothing to do.
  if (now.engines.length) out.gpu = part(Math.max(0, ...parts.values()))
  const used = now.dedicated.get(id)
  const about = now.adapters.find((a) => a.id === id)
  if (used !== undefined) out.vramUsed = used
  if (about?.memory) out.vramTotal = about.memory
  if (about) out.cardName = about.name
  return out
}

/** The one of a game's processes that draws it: the one the graphics card works for, or else the largest. */
export function mainProcess(sample: CounterSample, pids: number[]): number | undefined {
  const open = pids.filter((pid) => sample.processes.has(pid))
  const drawing = open.map((pid) => ({ pid, busy: graphicsOf(sample, pid)?.busy ?? 0 })).sort((a, b) => b.busy - a.busy)[0]
  if (drawing && drawing.busy >= 1) return drawing.pid
  return open.sort((a, b) => sample.processes.get(b)!.memory - sample.processes.get(a)!.memory)[0]
}

/** What the sampler needs from Windows. Tests supply their own. */
export interface CounterSource {
  read(pids: number[]): Promise<CounterSample>
  /** Its own process, so that what it costs can be measured too. */
  pid(): number | undefined
  stop(): void
}

const ANSWER_MS = 20_000
/** Starting takes seconds. Somebody who only looks at another page finds the figures at once when coming back. */
const LINGER_MS = 60_000

/** One hidden PowerShell for as long as something is being measured, as starting one each second would cost the game. */
export class WindowsCounters implements CounterSource {
  private worker: ChildProcess | null = null
  private leaving: NodeJS.Timeout | undefined

  pid(): number | undefined {
    return this.worker?.pid
  }

  stop(): void {
    clearTimeout(this.leaving)
    // It does nothing until it is asked again. When Obsidian closes, its input ends by itself, and so does it.
    this.leaving = setTimeout(() => {
      this.worker?.stdin?.end()
      this.worker = null
    }, LINGER_MS)
    this.leaving.unref()
  }

  read(pids: number[]): Promise<CounterSample> {
    clearTimeout(this.leaving)
    const worker = (this.worker ??= this.start())
    return new Promise((resolve, reject) => {
      let text = ''
      const finish = (err: Error | null): void => {
        clearTimeout(timer)
        worker.stdout!.off('data', onData)
        worker.off('exit', onExit)
        worker.off('error', finish)
        if (!err) return resolve(parseCounters(text))
        worker.kill()
        if (this.worker === worker) this.worker = null
        reject(err)
      }
      const onData = (chunk: string): void => {
        text += chunk
        if (/(^|\n)end\n$/.test(text)) finish(null)
      }
      const onExit = (): void => finish(new Error('The counters stopped.'))
      const timer = setTimeout(() => finish(new Error('The counters took too long.')), ANSWER_MS)
      worker.stdout!.on('data', onData)
      worker.once('exit', onExit)
      worker.once('error', finish)
      worker.stdin!.write(`${pids.join(',')}\n`)
    })
  }

  private start(): ChildProcess {
    const worker = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', OWN_MODULES + WORKER], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    worker.stdout!.setEncoding('utf8')
    // It may be gone by the time something is written. The exit is what gets reported.
    worker.stdin!.on('error', () => {})
    worker.on('error', () => {})
    return worker
  }
}
