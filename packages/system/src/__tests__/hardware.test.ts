import { describe, expect, it } from 'vitest';
import {
  detectHardware,
  parseLspci,
  parseNvidiaSmi,
  parseProcCpuinfo,
  parseWindowsProbe,
  readAvailableMemoryMb,
  type CommandResult,
  type HardwareDeps,
} from '../hardware.js';

const GB = 1024 * 1024 * 1024;

type Commands = Record<string, string | null>;

function deps(over: Partial<HardwareDeps> & { commands?: Commands; files?: Record<string, string> } = {}): HardwareDeps {
  const { commands = {}, files = {}, ...rest } = over;
  return {
    platform: 'win32',
    arch: 'x64',
    run: async (command): Promise<CommandResult> => {
      const out = commands[command];
      return out === undefined || out === null ? { ok: false, stdout: '' } : { ok: true, stdout: out };
    },
    readTextFile: async (path) => files[path] ?? null,
    totalMemBytes: () => 16 * GB,
    freeMemBytes: () => 9 * GB,
    cpus: () => Array.from({ length: 12 }, () => ({ model: 'Generic CPU' })),
    osRelease: () => '10.0.26100',
    osVersion: () => 'Windows 11 Pro',
    diskStats: async () => ({ totalBytes: 500 * GB, freeBytes: 120 * GB }),
    diskPath: 'C:\\data',
    now: () => new Date('2026-12-04T10:00:00Z'),
    ...rest,
  };
}

const WIN_NVIDIA = JSON.stringify({
  cpu: [{ Name: 'AMD Ryzen 5 5600X 6-Core Processor ', Manufacturer: 'AuthenticAMD', NumberOfCores: 6, NumberOfLogicalProcessors: 12 }],
  os: { Caption: 'Microsoft Windows 11 Pro', Version: '10.0.26100', BuildNumber: '26100', TotalVisibleMemorySize: 16691204, FreePhysicalMemory: 9437184 },
  gpu: [{ Name: 'NVIDIA GeForce RTX 3060', AdapterCompatibility: 'NVIDIA', AdapterRAM: 4293918720, DriverVersion: '32.0.15.6094' }],
  reg: [{ DriverDesc: 'NVIDIA GeForce RTX 3060', MemorySize: 12884901888 }],
});

const WIN_INTEL_LAPTOP = JSON.stringify({
  cpu: [{ Name: 'Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', Manufacturer: 'GenuineIntel', NumberOfCores: 4, NumberOfLogicalProcessors: 8 }],
  os: { Caption: 'Microsoft Windows 11 Home', Version: '10.0.22631', TotalVisibleMemorySize: 8163328, FreePhysicalMemory: 2097152 },
  // A single adapter is serialized by PowerShell as an object, not an array.
  gpu: { Name: 'Intel(R) Iris(R) Xe Graphics', AdapterCompatibility: 'Intel Corporation', AdapterRAM: 1073741824, DriverVersion: '31.0.101.5186' },
  reg: { DriverDesc: 'Intel(R) Iris(R) Xe Graphics', MemorySize: 1073741824 },
});

const WIN_AMD = JSON.stringify({
  cpu: [{ Name: 'AMD Ryzen 7 7700X', Manufacturer: 'AuthenticAMD', NumberOfCores: 8, NumberOfLogicalProcessors: 16 }],
  os: { Caption: 'Microsoft Windows 11 Pro', Version: '10.0.26100', TotalVisibleMemorySize: 33400000, FreePhysicalMemory: 20000000 },
  gpu: [
    { Name: 'AMD Radeon RX 7800 XT', AdapterCompatibility: 'Advanced Micro Devices, Inc.', AdapterRAM: 4293918720, DriverVersion: '31.0.24027.1012' },
    { Name: 'AMD Radeon(TM) Graphics', AdapterCompatibility: 'Advanced Micro Devices, Inc.', AdapterRAM: 536870912 },
    { Name: 'Microsoft Remote Display Adapter', AdapterCompatibility: 'Microsoft', AdapterRAM: 0 },
  ],
  reg: [{ DriverDesc: 'AMD Radeon RX 7800 XT', MemorySize: 17163091968 }],
});

describe('Windows detection', () => {
  it('reads CPU, RAM and an NVIDIA GPU, preferring nvidia-smi over the capped AdapterRAM', async () => {
    const hw = await detectHardware(
      deps({
        commands: {
          'powershell.exe': WIN_NVIDIA,
          'nvidia-smi': 'NVIDIA GeForce RTX 3060, 12288, 1024, 11264, 3, 560.94\r\n',
          ollama: 'ollama version is 0.40.20\n',
        },
      }),
    );
    expect(hw.osName).toBe('Microsoft Windows 11 Pro');
    expect(hw.cpu).toEqual({ vendor: 'AMD', model: 'AMD Ryzen 5 5600X 6-Core Processor', logicalCores: 12, physicalCores: 6 });
    expect(hw.memory.totalMb).toBe(16300);
    expect(hw.gpus).toHaveLength(1);
    expect(hw.gpus[0]).toMatchObject({ vendor: 'nvidia', dedicatedMemoryMb: 12288, freeMemoryMb: 11264, source: 'nvidia-smi', sharedMemoryIsEstimate: true });
    expect(hw.acceleration).toMatchObject({ kind: 'nvidia-cuda', usableVramMb: 12288, certain: true });
    expect(hw.disk?.freeMb).toBe(120 * 1024);
    expect(hw.ollamaBinaryVersion).toBe('0.40.20');
    expect(hw.warnings).toEqual([]);
  });

  it('uses the 64-bit registry value when nvidia-smi is missing (AdapterRAM stops at 4 GB)', async () => {
    const hw = await detectHardware(deps({ commands: { 'powershell.exe': WIN_NVIDIA } }));
    expect(hw.gpus[0]).toMatchObject({ dedicatedMemoryMb: 12288, source: 'registry' });
    expect(hw.acceleration.kind).toBe('nvidia-cuda');
  });

  it('treats an Intel integrated GPU as CPU-only', async () => {
    const hw = await detectHardware(deps({ commands: { 'powershell.exe': WIN_INTEL_LAPTOP }, totalMemBytes: () => 8 * GB, freeMemBytes: () => 2 * GB }));
    expect(hw.gpus[0]).toMatchObject({ vendor: 'intel', integrated: true });
    expect(hw.acceleration).toMatchObject({ kind: 'cpu', usableVramMb: 0 });
    expect(hw.cpu.physicalCores).toBe(4);
    expect(hw.memory.availableMb).toBe(2048);
  });

  it('reports an AMD card as uncertain acceleration and ignores virtual adapters', async () => {
    const hw = await detectHardware(deps({ commands: { 'powershell.exe': WIN_AMD }, totalMemBytes: () => 32 * GB }));
    expect(hw.gpus.map((g) => g.name)).toEqual(['AMD Radeon RX 7800 XT', 'AMD Radeon(TM) Graphics']);
    expect(hw.gpus[0]?.dedicatedMemoryMb).toBe(16368);
    expect(hw.gpus[1]?.integrated).toBe(true);
    expect(hw.acceleration).toMatchObject({ kind: 'amd', certain: false });
  });

  it('survives PowerShell failing: falls back to Node figures and says what is missing', async () => {
    const hw = await detectHardware(deps({ commands: {} }));
    expect(hw.memory.totalMb).toBe(16384);
    expect(hw.cpu.logicalCores).toBe(12);
    expect(hw.cpu.physicalCores).toBeUndefined();
    expect(hw.gpus).toEqual([]);
    expect(hw.acceleration.kind).toBe('cpu');
    expect(hw.warnings.join(' ')).toMatch(/PowerShell/);
    expect(hw.warnings.join(' ')).toMatch(/Physical core count/);
  });

  it('survives garbage output and a failing disk query', async () => {
    const hw = await detectHardware(deps({ commands: { 'powershell.exe': 'Access denied <<<' }, diskStats: async () => null }));
    expect(hw.gpus).toEqual([]);
    expect(hw.disk).toBeUndefined();
    expect(hw.warnings.join(' ')).toMatch(/disk space/);
  });

  it('collects nothing that identifies the person or the machine', async () => {
    const hw = await detectHardware(deps({ commands: { 'powershell.exe': WIN_NVIDIA } }));
    expect(Object.keys(hw).sort()).toEqual(
      ['acceleration', 'arch', 'cpu', 'detectedAt', 'disk', 'gpus', 'memory', 'osName', 'osVersion', 'platform', 'warnings'].sort(),
    );
    expect(JSON.stringify(hw)).not.toMatch(/C:\\\\|user|serial/i);
  });
});

describe('parsers', () => {
  it('parseWindowsProbe rejects non-JSON and tolerates missing sections', () => {
    expect(parseWindowsProbe('')).toBeNull();
    expect(parseWindowsProbe('{"cpu":null,"os":null,"gpu":null,"reg":null}')).toEqual({ gpus: [] });
  });

  it('parseNvidiaSmi handles several cards and skips broken lines', () => {
    const gpus = parseNvidiaSmi('GeForce RTX 4090, 24564, 500, 24064, 0, 560.94\nbroken line\nNVIDIA RTX A2000, 6138, [N/A], 6000, 1, 551.61\n');
    expect(gpus.map((g) => g.dedicatedMemoryMb)).toEqual([24564, 6138]);
    expect(gpus[0]?.name).toBe('NVIDIA GeForce RTX 4090');
    expect(gpus[1]?.usedMemoryMb).toBeUndefined();
  });

  it('parseProcCpuinfo counts physical cores, not threads', () => {
    const block = (p: number, c: number) => `processor\t: 0\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Core(TM) i7-8700\nphysical id\t: ${p}\ncore id\t: ${c}\n`;
    const text = [block(0, 0), block(0, 1), block(0, 0), block(0, 1)].join('\n');
    expect(parseProcCpuinfo(text)).toEqual({ model: 'Intel(R) Core(TM) i7-8700', vendor: 'GenuineIntel', physicalCores: 2 });
  });

  it('parseLspci finds display adapters only', () => {
    const gpus = parseLspci(
      '00:02.0 VGA compatible controller: Intel Corporation UHD Graphics 630 (rev 02)\n00:1f.3 Audio device: Intel Corporation Cannon Lake\n01:00.0 3D controller: NVIDIA Corporation GP107M [GeForce GTX 1050 Ti Mobile] (rev a1)\n',
    );
    expect(gpus.map((g) => g.vendor)).toEqual(['intel', 'nvidia']);
  });
});

describe('Linux and macOS', () => {
  it('reads MemAvailable rather than MemFree on Linux', async () => {
    const hw = await detectHardware(
      deps({
        platform: 'linux',
        files: {
          '/proc/meminfo': 'MemTotal:       16000000 kB\nMemFree:          500000 kB\nMemAvailable:    8192000 kB\n',
          '/proc/cpuinfo': 'vendor_id\t: AuthenticAMD\nmodel name\t: AMD Ryzen 5 3600\nphysical id\t: 0\ncore id\t: 0\n',
          '/etc/os-release': 'PRETTY_NAME="Ubuntu 24.04.1 LTS"\n',
        },
        commands: { lspci: '' },
        freeMemBytes: () => 0.5 * GB,
      }),
    );
    expect(hw.osName).toBe('Ubuntu 24.04.1 LTS');
    expect(hw.memory.availableMb).toBe(8000);
    expect(hw.acceleration.kind).toBe('cpu');
    expect(await readAvailableMemoryMb({ platform: 'linux', readTextFile: async () => 'MemAvailable: 1024000 kB', freeMemBytes: () => 0 })).toBe(1000);
  });

  it('plans for Metal with shared memory on Apple Silicon', async () => {
    const hw = await detectHardware(
      deps({
        platform: 'darwin',
        arch: 'arm64',
        commands: {
          sw_vers: '15.1\n',
          sysctl: 'Apple M2\n',
          system_profiler: JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M2', spdisplays_vendor: 'sppci_vendor_Apple' }] }),
        },
      }),
    );
    expect(hw.acceleration.kind).toBe('apple-metal');
    expect(hw.acceleration.usableVramMb).toBeGreaterThan(10000);
  });
});
