/**
 * Hardware discovery. Everything here is read-only, needs no administrator
 * rights and collects nothing personal: no user name, host name, serial
 * number, MAC address or file path leaves this module.
 *
 * Every source (PowerShell/CIM, nvidia-smi, /proc, sysctl) is optional. A
 * source that is missing or fails adds a warning; detection itself never
 * throws, and the result always says which values are estimates.
 */
import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';

export interface CommandResult {
  ok: boolean;
  stdout: string;
}

/** Runs a program without a shell. Injected so tests can replay fixtures. */
export type CommandRunner = (command: string, args: string[], timeoutMs: number) => Promise<CommandResult>;

export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';

export interface GpuInfo {
  vendor: GpuVendor;
  name: string;
  /** Integrated graphics share system RAM and have little or no memory of their own. */
  integrated: boolean;
  /** Dedicated video memory. Absent when no trustworthy source reported it. */
  dedicatedMemoryMb?: number;
  /** System RAM the GPU may borrow. On Windows this is an estimate (half of RAM), not a measurement. */
  sharedMemoryMb?: number;
  sharedMemoryIsEstimate?: boolean;
  /** Live figures; only NVIDIA exposes them without elevated or localized counters. */
  usedMemoryMb?: number;
  freeMemoryMb?: number;
  utilizationPercent?: number;
  driverVersion?: string;
  /** Where the memory figure came from: `nvidia-smi`, `registry`, `cim`, `sysfs`, `system_profiler`. */
  source: string;
}

export type AccelerationKind = 'nvidia-cuda' | 'amd' | 'apple-metal' | 'cpu';

export interface AccelerationInfo {
  kind: AccelerationKind;
  /** Video memory a local runtime could plausibly use, before any reserve. 0 for CPU-only. */
  usableVramMb: number;
  /**
   * False when acceleration depends on the runtime supporting this card
   * (AMD on Windows, for example). The runtime's own report after loading a
   * model is the only proof that the GPU is really used.
   */
  certain: boolean;
  note: string;
}

export interface HardwareInfo {
  platform: NodeJS.Platform;
  osName: string;
  osVersion: string;
  arch: string;
  cpu: {
    vendor: string;
    model: string;
    logicalCores: number;
    /** Absent when it could not be determined; never guessed from the logical count. */
    physicalCores?: number;
  };
  memory: { totalMb: number; availableMb: number };
  gpus: GpuInfo[];
  acceleration: AccelerationInfo;
  disk?: { totalMb: number; freeMb: number };
  /** `ollama --version` output when the binary is on PATH. */
  ollamaBinaryVersion?: string;
  /** What could not be detected, in plain words. */
  warnings: string[];
  detectedAt: string;
}

export interface HardwareDeps {
  platform: NodeJS.Platform;
  arch: string;
  run: CommandRunner;
  readTextFile: (path: string) => Promise<string | null>;
  totalMemBytes: () => number;
  freeMemBytes: () => number;
  cpus: () => { model: string }[];
  osRelease: () => string;
  osVersion: () => string;
  diskStats: (path: string) => Promise<{ totalBytes: number; freeBytes: number } | null>;
  /** Directory whose volume is checked for free space (the data directory, or the model store). */
  diskPath: string;
  now: () => Date;
}

const MB = 1024 * 1024;

export const defaultRunner: CommandRunner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * MB, encoding: 'utf8' },
        (error, stdout) => resolve({ ok: !error, stdout: typeof stdout === 'string' ? stdout : '' }),
      );
    } catch {
      resolve({ ok: false, stdout: '' });
    }
  });

export function defaultHardwareDeps(diskPath: string = process.cwd()): HardwareDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    run: defaultRunner,
    readTextFile: async (path) => {
      try {
        return await readFile(path, 'utf8');
      } catch {
        return null;
      }
    },
    totalMemBytes: () => os.totalmem(),
    freeMemBytes: () => os.freemem(),
    cpus: () => os.cpus(),
    osRelease: () => os.release(),
    osVersion: () => os.version(),
    diskStats: async (path) => {
      try {
        const s = await statfs(path);
        return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
      } catch {
        return null;
      }
    },
    diskPath,
    now: () => new Date(),
  };
}

function vendorOf(text: string): GpuVendor {
  const t = text.toLowerCase();
  if (/nvidia|geforce|quadro|\brtx\b|\bgtx\b|tesla/.test(t)) return 'nvidia';
  if (/\bamd\b|radeon|advanced micro devices|\bati\b/.test(t)) return 'amd';
  if (/intel|\barc\b|iris|uhd graphics/.test(t)) return 'intel';
  if (/apple/.test(t)) return 'apple';
  return 'other';
}

/** Virtual and remote display adapters are not GPUs a model can run on. */
function isVirtualAdapter(name: string): boolean {
  return /basic (render|display)|remote display|virtual|parsec|citrix|vmware|hyper-v|displaylink|mirror|idd/i.test(name);
}

function isIntegrated(vendor: GpuVendor, name: string): boolean {
  if (vendor === 'intel') return !/\barc\b.*\b[ab]\d{3}\b/i.test(name);
  if (vendor === 'amd') return /radeon(\(tm\))? (graphics|vega|r\d)\b|\b\d{3}m\b/i.test(name) && !/\brx\b/i.test(name);
  if (vendor === 'apple') return true;
  return false;
}

function cpuVendor(model: string, hint = ''): string {
  const t = `${hint} ${model}`.toLowerCase();
  if (t.includes('intel')) return 'Intel';
  if (t.includes('amd') || t.includes('ryzen') || t.includes('epyc')) return 'AMD';
  if (t.includes('apple')) return 'Apple';
  if (t.includes('qualcomm') || t.includes('snapdragon')) return 'Qualcomm';
  return hint.trim() || 'unknown';
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

// ---------------------------------------------------------------------------
// NVIDIA (all platforms)
// ---------------------------------------------------------------------------

export function parseNvidiaSmi(stdout: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 6 || !parts[0]) continue;
    const total = num(parts[1]);
    if (total === undefined) continue;
    const used = num(parts[2]);
    const free = num(parts[3]);
    const util = num(parts[4]);
    gpus.push({
      vendor: 'nvidia',
      name: parts[0].startsWith('NVIDIA') ? parts[0] : `NVIDIA ${parts[0]}`,
      integrated: false,
      dedicatedMemoryMb: Math.round(total),
      ...(used !== undefined ? { usedMemoryMb: Math.round(used) } : {}),
      ...(free !== undefined ? { freeMemoryMb: Math.round(free) } : {}),
      ...(util !== undefined ? { utilizationPercent: Math.round(util) } : {}),
      ...(parts[5] ? { driverVersion: parts[5] } : {}),
      source: 'nvidia-smi',
    });
  }
  return gpus;
}

async function nvidiaGpus(run: CommandRunner): Promise<GpuInfo[]> {
  const result = await run(
    'nvidia-smi',
    ['--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu,driver_version', '--format=csv,noheader,nounits'],
    5000,
  );
  return result.ok ? parseNvidiaSmi(result.stdout) : [];
}

/** Adds adapters from a second source unless nvidia-smi already described the same card more precisely. */
function mergeGpus(primary: GpuInfo[], secondary: GpuInfo[]): GpuInfo[] {
  const merged = [...primary];
  const nvidiaKnown = primary.filter((g) => g.vendor === 'nvidia').length;
  let nvidiaSeen = 0;
  for (const gpu of secondary) {
    if (gpu.vendor === 'nvidia' && nvidiaSeen < nvidiaKnown) {
      nvidiaSeen++;
      continue;
    }
    merged.push(gpu);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

/**
 * One PowerShell call, compatible with Windows PowerShell 5.1 (always present
 * on Windows 11). `Win32_VideoController.AdapterRAM` is a 32-bit value capped
 * near 4 GB, so the display-class registry key (`qwMemorySize`, 64-bit) is
 * read as well; it is readable without elevation.
 */
export const WINDOWS_PROBE_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$cpu=@(Get-CimInstance Win32_Processor | Select-Object Name,Manufacturer,NumberOfCores,NumberOfLogicalProcessors)',
  '$os=Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber,TotalVisibleMemorySize,FreePhysicalMemory',
  '$gpu=@(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterCompatibility,AdapterRAM,DriverVersion)',
  "$reg=@(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | ForEach-Object { [pscustomobject]@{ DriverDesc=$_.DriverDesc; MemorySize=$_.'HardwareInformation.qwMemorySize' } })",
  '[pscustomobject]@{cpu=$cpu;os=$os;gpu=$gpu;reg=$reg} | ConvertTo-Json -Depth 4 -Compress',
].join('; ');

interface WindowsProbe {
  cpu?: unknown;
  os?: { Caption?: string; Version?: string; BuildNumber?: string; TotalVisibleMemorySize?: unknown; FreePhysicalMemory?: unknown } | null;
  gpu?: unknown;
  reg?: unknown;
}

export interface ParsedWindowsProbe {
  osName?: string;
  osVersion?: string;
  cpuModel?: string;
  cpuVendor?: string;
  physicalCores?: number;
  logicalCores?: number;
  totalMb?: number;
  availableMb?: number;
  gpus: GpuInfo[];
}

export function parseWindowsProbe(stdout: string): ParsedWindowsProbe | null {
  let data: WindowsProbe;
  try {
    data = JSON.parse(stdout.trim().replace(/^﻿/, '')) as WindowsProbe;
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const out: ParsedWindowsProbe = { gpus: [] };

  const cpus = asArray(data.cpu as Record<string, unknown> | Record<string, unknown>[] | null);
  if (cpus.length > 0) {
    const first = cpus[0] ?? {};
    if (typeof first.Name === 'string') out.cpuModel = first.Name.trim();
    if (typeof first.Manufacturer === 'string') out.cpuVendor = first.Manufacturer;
    // Sum across sockets.
    const physical = cpus.reduce((sum, c) => sum + (num(c.NumberOfCores) ?? 0), 0);
    const logical = cpus.reduce((sum, c) => sum + (num(c.NumberOfLogicalProcessors) ?? 0), 0);
    if (physical > 0) out.physicalCores = physical;
    if (logical > 0) out.logicalCores = logical;
  }

  if (data.os) {
    if (data.os.Caption) out.osName = data.os.Caption.trim();
    if (data.os.Version) out.osVersion = data.os.Version;
    const totalKb = num(data.os.TotalVisibleMemorySize);
    const freeKb = num(data.os.FreePhysicalMemory);
    if (totalKb) out.totalMb = Math.round(totalKb / 1024);
    if (freeKb !== undefined) out.availableMb = Math.round(freeKb / 1024);
  }

  const registry = new Map<string, number>();
  for (const entry of asArray(data.reg as Record<string, unknown> | Record<string, unknown>[] | null)) {
    const size = num(entry.MemorySize);
    if (typeof entry.DriverDesc === 'string' && size) registry.set(entry.DriverDesc.trim().toLowerCase(), size);
  }

  for (const adapter of asArray(data.gpu as Record<string, unknown> | Record<string, unknown>[] | null)) {
    const name = typeof adapter.Name === 'string' ? adapter.Name.trim() : '';
    if (!name || isVirtualAdapter(name)) continue;
    const vendor = vendorOf(`${String(adapter.AdapterCompatibility ?? '')} ${name}`);
    const integrated = isIntegrated(vendor, name);
    const fromRegistry = registry.get(name.toLowerCase());
    const adapterRam = num(adapter.AdapterRAM);
    const bytes = fromRegistry ?? adapterRam;
    out.gpus.push({
      vendor,
      name,
      integrated,
      ...(bytes ? { dedicatedMemoryMb: Math.round(bytes / MB) } : {}),
      ...(typeof adapter.DriverVersion === 'string' ? { driverVersion: adapter.DriverVersion } : {}),
      // AdapterRAM cannot express more than ~4 GB; say which source was used.
      source: fromRegistry ? 'registry' : 'cim',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Linux
// ---------------------------------------------------------------------------

export function parseProcCpuinfo(text: string): { model?: string; vendor?: string; physicalCores?: number } {
  const model = /^model name\s*:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? /^Model\s*:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const vendor = /^vendor_id\s*:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const cores = new Set<string>();
  for (const block of text.split(/\n\s*\n/)) {
    const physical = /^physical id\s*:\s*(\d+)$/m.exec(block)?.[1];
    const core = /^core id\s*:\s*(\d+)$/m.exec(block)?.[1];
    if (physical !== undefined && core !== undefined) cores.add(`${physical}:${core}`);
  }
  return {
    ...(model ? { model } : {}),
    ...(vendor ? { vendor } : {}),
    ...(cores.size > 0 ? { physicalCores: cores.size } : {}),
  };
}

export function parseMeminfoAvailableMb(text: string): number | undefined {
  const kb = num(/^MemAvailable:\s*(\d+)\s*kB/m.exec(text)?.[1]);
  return kb === undefined ? undefined : Math.round(kb / 1024);
}

export function parseLspci(stdout: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /(VGA compatible controller|3D controller|Display controller):\s*(.+)$/i.exec(line);
    if (!match?.[2]) continue;
    const name = match[2].replace(/\s*\(rev [0-9a-f]+\)\s*$/i, '').trim();
    if (isVirtualAdapter(name)) continue;
    const vendor = vendorOf(name);
    gpus.push({ vendor, name, integrated: isIntegrated(vendor, name), source: 'lspci' });
  }
  return gpus;
}

// ---------------------------------------------------------------------------
// macOS
// ---------------------------------------------------------------------------

export function parseSystemProfilerDisplays(stdout: string): GpuInfo[] {
  try {
    const data = JSON.parse(stdout) as { SPDisplaysDataType?: Record<string, unknown>[] };
    return (data.SPDisplaysDataType ?? []).map((entry) => {
      const name = String(entry.sppci_model ?? entry._name ?? 'GPU');
      const vendor = vendorOf(`${String(entry.spdisplays_vendor ?? '')} ${name}`);
      const vram = /(\d+)\s*(GB|MB)/i.exec(String(entry.spdisplays_vram ?? entry._spdisplays_vram ?? ''));
      const vramMb = vram?.[1] ? Number(vram[1]) * (vram[2]?.toUpperCase() === 'GB' ? 1024 : 1) : undefined;
      return {
        vendor,
        name,
        integrated: vendor === 'apple' || vendor === 'intel',
        ...(vramMb ? { dedicatedMemoryMb: vramMb } : {}),
        source: 'system_profiler',
      };
    });
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

export function summarizeAcceleration(gpus: GpuInfo[], platform: NodeJS.Platform, arch: string, totalMb: number): AccelerationInfo {
  const discrete = gpus.filter((g) => !g.integrated && (g.dedicatedMemoryMb ?? 0) >= 2048);
  const nvidia = discrete.filter((g) => g.vendor === 'nvidia').sort((a, b) => (b.dedicatedMemoryMb ?? 0) - (a.dedicatedMemoryMb ?? 0));
  if (nvidia[0]) {
    return {
      kind: 'nvidia-cuda',
      usableVramMb: nvidia.reduce((sum, g) => sum + (g.dedicatedMemoryMb ?? 0), 0),
      certain: true,
      note: 'NVIDIA GPU with CUDA; local runtimes use it automatically when the driver is installed.',
    };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      kind: 'apple-metal',
      // Unified memory: the GPU shares system RAM. Two thirds is a planning estimate, not a hard limit.
      usableVramMb: Math.round(totalMb * 0.66),
      certain: true,
      note: 'Apple Silicon (Metal). GPU memory is shared with system RAM; the usable figure is an estimate.',
    };
  }
  const amd = discrete.filter((g) => g.vendor === 'amd').sort((a, b) => (b.dedicatedMemoryMb ?? 0) - (a.dedicatedMemoryMb ?? 0));
  if (amd[0]) {
    return {
      kind: 'amd',
      usableVramMb: amd[0].dedicatedMemoryMb ?? 0,
      certain: false,
      note: 'AMD GPU. Whether it is used depends on the runtime supporting this card; check the "GPU" column after loading a model.',
    };
  }
  const intelArc = discrete.find((g) => g.vendor === 'intel');
  return {
    kind: 'cpu',
    usableVramMb: 0,
    certain: true,
    note: intelArc
      ? 'Intel Arc GPU found, but mainstream local runtimes do not use it by default; planning for CPU inference.'
      : gpus.length > 0
        ? 'Only integrated graphics found; models run on the CPU.'
        : 'No GPU detected; models run on the CPU.',
  };
}

export async function detectHardware(deps: HardwareDeps = defaultHardwareDeps()): Promise<HardwareInfo> {
  const warnings: string[] = [];
  const cpuList = deps.cpus();
  let cpuModel = cpuList[0]?.model?.trim() || 'unknown';
  let cpuVendorHint = '';
  let logicalCores = Math.max(cpuList.length, 1);
  let physicalCores: number | undefined;
  let totalMb = Math.round(deps.totalMemBytes() / MB);
  let availableMb = Math.round(deps.freeMemBytes() / MB);
  let osName: string = deps.platform;
  let osVersion = deps.osRelease();
  let gpus: GpuInfo[] = [];

  const nvidia = await nvidiaGpus(deps.run);

  if (deps.platform === 'win32') {
    osName = 'Windows';
    const result = await deps.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_PROBE_SCRIPT], 20000);
    const probe = result.ok ? parseWindowsProbe(result.stdout) : null;
    if (!probe) {
      warnings.push('PowerShell hardware query failed; GPU details and physical core count are unavailable.');
      gpus = nvidia;
    } else {
      if (probe.osName) osName = probe.osName;
      if (probe.osVersion) osVersion = probe.osVersion;
      if (probe.cpuModel) cpuModel = probe.cpuModel;
      if (probe.cpuVendor) cpuVendorHint = probe.cpuVendor;
      if (probe.physicalCores) physicalCores = probe.physicalCores;
      if (probe.logicalCores) logicalCores = probe.logicalCores;
      if (probe.totalMb) totalMb = probe.totalMb;
      // os.freemem() is the live figure; the probe's is used only if Node reported nothing.
      if (!availableMb && probe.availableMb !== undefined) availableMb = probe.availableMb;
      gpus = mergeGpus(nvidia, probe.gpus);
    }
    for (const gpu of gpus) {
      // Windows lets any adapter borrow up to half of system RAM as "shared GPU memory".
      gpu.sharedMemoryMb = Math.round(totalMb / 2);
      gpu.sharedMemoryIsEstimate = true;
    }
  } else if (deps.platform === 'linux') {
    osName = 'Linux';
    const release = await deps.readTextFile('/etc/os-release');
    const pretty = release ? /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(release)?.[1] : undefined;
    if (pretty) osName = pretty;
    const cpuinfo = await deps.readTextFile('/proc/cpuinfo');
    if (cpuinfo) {
      const parsed = parseProcCpuinfo(cpuinfo);
      if (parsed.model) cpuModel = parsed.model;
      if (parsed.vendor) cpuVendorHint = parsed.vendor;
      if (parsed.physicalCores) physicalCores = parsed.physicalCores;
    }
    const meminfo = await deps.readTextFile('/proc/meminfo');
    const available = meminfo ? parseMeminfoAvailableMb(meminfo) : undefined;
    if (available !== undefined) availableMb = available;
    const lspci = await deps.run('lspci', [], 5000);
    gpus = mergeGpus(nvidia, lspci.ok ? parseLspci(lspci.stdout) : []);
    if (!lspci.ok && nvidia.length === 0) warnings.push('lspci is not available; non-NVIDIA GPUs cannot be listed.');
    // AMD exposes VRAM through sysfs without any tool.
    for (let card = 0; card < 4; card++) {
      const text = await deps.readTextFile(`/sys/class/drm/card${card}/device/mem_info_vram_total`);
      const bytes = text ? num(text.trim()) : undefined;
      const target = gpus.find((g) => g.vendor === 'amd' && g.dedicatedMemoryMb === undefined);
      if (bytes && target) {
        target.dedicatedMemoryMb = Math.round(bytes / MB);
        target.source = 'sysfs';
      }
    }
  } else if (deps.platform === 'darwin') {
    osName = 'macOS';
    const sw = await deps.run('sw_vers', ['-productVersion'], 3000);
    if (sw.ok && sw.stdout.trim()) osVersion = sw.stdout.trim();
    const brand = await deps.run('sysctl', ['-n', 'machdep.cpu.brand_string'], 3000);
    if (brand.ok && brand.stdout.trim()) cpuModel = brand.stdout.trim();
    const physical = await deps.run('sysctl', ['-n', 'hw.physicalcpu'], 3000);
    const count = physical.ok ? num(physical.stdout.trim()) : undefined;
    if (count) physicalCores = count;
    const displays = await deps.run('system_profiler', ['SPDisplaysDataType', '-json'], 10000);
    gpus = displays.ok ? parseSystemProfilerDisplays(displays.stdout) : [];
    if (!displays.ok) warnings.push('system_profiler failed; GPU details are unavailable.');
  } else {
    warnings.push(`Hardware detection is limited on platform "${deps.platform}".`);
    gpus = nvidia;
  }

  if (physicalCores === undefined) warnings.push('Physical core count could not be determined.');
  for (const gpu of gpus) {
    if (!gpu.integrated && gpu.dedicatedMemoryMb === undefined) {
      warnings.push(`Video memory of "${gpu.name}" could not be determined; it is not counted as usable.`);
    }
  }

  const disk = await deps.diskStats(deps.diskPath);
  if (!disk) warnings.push('Free disk space could not be determined.');

  const ollama = await deps.run('ollama', ['--version'], 4000);
  const ollamaVersion = ollama.ok ? /(\d+\.\d+\.\d+[\w.-]*)/.exec(ollama.stdout)?.[1] : undefined;

  return {
    platform: deps.platform,
    osName,
    osVersion,
    arch: deps.arch,
    cpu: {
      vendor: cpuVendor(cpuModel, cpuVendorHint),
      model: cpuModel,
      logicalCores,
      ...(physicalCores !== undefined ? { physicalCores } : {}),
    },
    memory: { totalMb, availableMb: Math.min(availableMb, totalMb) },
    gpus,
    acceleration: summarizeAcceleration(gpus, deps.platform, deps.arch, totalMb),
    ...(disk ? { disk: { totalMb: Math.round(disk.totalBytes / MB), freeMb: Math.round(disk.freeBytes / MB) } } : {}),
    ...(ollamaVersion ? { ollamaBinaryVersion: ollamaVersion } : {}),
    warnings,
    detectedAt: deps.now().toISOString(),
  };
}

/** Live memory reading: cheap enough to take before every model load. */
export async function readAvailableMemoryMb(deps: Pick<HardwareDeps, 'platform' | 'readTextFile' | 'freeMemBytes'> = defaultHardwareDeps()): Promise<number> {
  if (deps.platform === 'linux') {
    const meminfo = await deps.readTextFile('/proc/meminfo');
    const available = meminfo ? parseMeminfoAvailableMb(meminfo) : undefined;
    if (available !== undefined) return available;
  }
  return Math.round(deps.freeMemBytes() / MB);
}

/** Live NVIDIA memory reading; an empty list on every other machine. */
export async function readNvidiaMemory(run: CommandRunner = defaultRunner): Promise<GpuInfo[]> {
  return nvidiaGpus(run);
}

/** CPU utilization between two calls, from the kernel's tick counters (no external command). */
export function createCpuSampler(cpus: () => os.CpuInfo[] = () => os.cpus()): () => number | undefined {
  let previous: { idle: number; total: number } | undefined;
  return () => {
    let idle = 0;
    let total = 0;
    for (const cpu of cpus()) {
      idle += cpu.times.idle;
      total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
    }
    const last = previous;
    previous = { idle, total };
    if (!last || total <= last.total) return undefined;
    return Math.round((1 - (idle - last.idle) / (total - last.total)) * 100);
  };
}
