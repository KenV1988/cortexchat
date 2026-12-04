import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { filterEnvironment, runProcess, type RunOptions, type RunResult } from './process.js';
import { ToolError } from './types.js';

/**
 * Operating-system isolation for programs an agent starts.
 *
 * Four different things are kept apart here, because they are routinely
 * confused:
 *
 *  resource control   a time limit, a memory limit, ending the process tree
 *  filesystem         the program can see only the approved workspace
 *  network            the program has no network interface
 *  security boundary  whether a hostile program is expected to stay inside
 *                     (namespaces and containers share the host kernel; a
 *                     virtual machine does not)
 *
 * A backend states which of these the operating system enforces for it.
 * Nothing here is switched on by a model, a file or a setting a model can
 * reach: the router decides from the task's state and the user's policy.
 */

/** What one backend makes the operating system enforce. */
export interface IsolationControls {
  /** Only the approved workspace (and read-only system directories) are visible. */
  filesystem: boolean;
  /** No network interface, when the run asks for none. */
  network: boolean;
  /** A memory ceiling the kernel enforces. */
  memory: boolean;
  /** Everything the program started ends with it. */
  processTree: boolean;
  /** The user's home directory — keys, tokens, saved logins — is not visible. */
  credentials: boolean;
}

export type FullBackendId = 'bwrap' | 'container';
export type DetectedOnlyId = 'wsl' | 'windows_sandbox';

export interface BackendStatus {
  id: 'local_process' | 'isolated_process' | FullBackendId | DetectedOnlyId;
  label: string;
  /**
   * available        probed on this computer and usable now
   * unavailable      not installed, not permitted or not working — see `reason`
   * not_implemented  cortexchat can detect it but does not run programs in it
   */
  state: 'available' | 'unavailable' | 'not_implemented';
  reason: string;
  isolates: IsolationControls;
  /** none: an ordinary process. namespace / container: shares the host kernel. vm: a separate kernel. */
  boundary: 'none' | 'namespace' | 'container' | 'vm';
}

/** Everything a backend needs to run one program. Plain data, so a remote worker can receive it. */
export interface ExecutionSpec {
  program: string;
  args: string[];
  /** The approved workspace: the only user directory the program may see. */
  workspaceRoot: string;
  /** Working directory; inside the workspace. */
  cwd: string;
  /** The workspace is mounted read-only. */
  readOnly: boolean;
  /** The run may use the network. False removes every interface. */
  network: boolean;
  timeoutMs: number;
  /** Memory ceiling in megabytes, applied where the backend can enforce one. */
  memoryMb: number;
  maxOutputBytes?: number;
  stdin?: string;
  /** Extra variables. Names that look like secrets are dropped. */
  env?: Record<string, string>;
}

export interface FullBackend {
  readonly id: FullBackendId;
  readonly label: string;
  readonly controls: IsolationControls;
  readonly boundary: 'namespace' | 'container';
  /** Probes the machine once; the answer is cached. */
  probe(): Promise<{ ok: true } | { ok: false; reason: string }>;
  run(spec: ExecutionSpec, signal?: AbortSignal): Promise<RunResult>;
}

export const DEFAULT_MEMORY_MB = 2048;

/** Variables handed to an isolated program: nothing that names a key, and no path into the user's home. */
const SANDBOX_ENV = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'NODE_ENV', 'CI', 'FORCE_COLOR', 'NO_COLOR'];
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|PROXY)/i;

export function sandboxEnvironment(extra: Record<string, string> = {}, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of SANDBOX_ENV) {
    const value = source[name];
    if (value !== undefined) out[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) {
    if (!SECRET_NAME.test(name)) out[name] = value;
  }
  return out;
}

function assertInside(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new ToolError('the working directory is outside the approved workspace', 'outside_workspace');
}

/** Read-only system directories a program needs to start at all. None of them is under a home directory. */
const SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/opt', '/nix/store', '/etc/alternatives', '/etc/ssl', '/etc/ca-certificates', '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d', '/etc/passwd', '/etc/group', '/etc/nsswitch.conf', '/etc/localtime'];
const NETWORK_FILES = ['/etc/resolv.conf', '/etc/hosts'];

/**
 * Linux: bubblewrap (https://github.com/containers/bubblewrap), the tool
 * Flatpak uses. The program runs in new user, mount, PID, IPC and UTS
 * namespaces: it sees read-only system directories, the workspace, an empty
 * /tmp and an empty home — nothing else of the user's files — and, unless
 * the run asks for the network, no network interface.
 *
 * Namespaces share the host kernel. This narrows what a program can reach
 * a great deal; it is not a virtual machine. bubblewrap enforces no memory
 * limit.
 */
export class BwrapBackend implements FullBackend {
  readonly id = 'bwrap' as const;
  readonly label = 'bubblewrap (Linux namespaces)';
  readonly boundary = 'namespace' as const;
  readonly controls: IsolationControls = { filesystem: true, network: true, memory: false, processTree: true, credentials: true };
  private probed: Promise<{ ok: true } | { ok: false; reason: string }> | undefined;

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly runner: typeof runProcess = runProcess,
    private readonly binary = 'bwrap',
  ) {}

  /** The bwrap command line for a run. Exposed for tests: the arguments are the isolation. */
  commandLine(spec: ExecutionSpec, tempDir: string): string[] {
    assertInside(spec.workspaceRoot, spec.cwd);
    const args = ['--die-with-parent', '--new-session', '--unshare-user-try', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try'];
    if (!spec.network) args.push('--unshare-net');
    for (const dir of SYSTEM_DIRS) args.push('--ro-bind-try', dir, dir);
    if (spec.network) for (const file of NETWORK_FILES) args.push('--ro-bind-try', file, file);
    // A program installed outside the system directories (a version manager) is made visible read-only — its own folder, not the home around it.
    for (const dir of toolDirectories(spec.program, spec.workspaceRoot)) args.push('--ro-bind-try', dir, dir);
    args.push('--proc', '/proc', '--dev', '/dev', '--bind', tempDir, '/tmp', '--tmpfs', '/home', '--dir', '/home/sandbox');
    args.push(spec.readOnly ? '--ro-bind' : '--bind', spec.workspaceRoot, spec.workspaceRoot, '--chdir', spec.cwd);
    args.push('--clearenv');
    const env = { ...sandboxEnvironment(spec.env), PATH: sandboxPath(spec.program), HOME: '/home/sandbox', TMPDIR: '/tmp' };
    for (const [name, value] of Object.entries(env)) args.push('--setenv', name, value);
    args.push('--', spec.program, ...spec.args);
    return args;
  }

  probe(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return (this.probed ??= (async () => {
      if (this.platform !== 'linux') return { ok: false as const, reason: 'bubblewrap exists for Linux only' };
      const outside = await mkdtemp(path.join(os.tmpdir(), 'cortexchat-probe-'));
      const workspace = await mkdtemp(path.join(os.tmpdir(), 'cortexchat-probe-ws-'));
      const temp = await mkdtemp(path.join(os.tmpdir(), 'cortexchat-probe-tmp-'));
      const secret = path.join(outside, 'outside.txt');
      try {
        await writeFile(secret, 'x');
        // The probe proves the isolation rather than the presence of a binary: a file outside the workspace must be invisible and only the loopback interface may exist.
        const spec: ExecutionSpec = { program: '/bin/sh', args: ['-c', 'test ! -e "$1" && cat /proc/net/dev', 'probe', secret], workspaceRoot: workspace, cwd: workspace, readOnly: false, network: false, timeoutMs: 10_000, memoryMb: DEFAULT_MEMORY_MB };
        const result = await this.runner(this.binary, this.commandLine(spec, temp), { cwd: workspace, timeoutMs: 10_000 });
        if (result.exitCode !== 0) return { ok: false as const, reason: `bubblewrap is installed but could not create the namespaces here (${(result.stderr.trim().split('\n')[0] ?? `exit ${result.exitCode}`).slice(0, 160)})` };
        const interfaces = result.stdout.split('\n').map((line) => /^\s*([^\s:]+):/.exec(line)?.[1]).filter((name): name is string => !!name);
        if (!interfaces.every((name) => name === 'lo')) return { ok: false as const, reason: 'bubblewrap ran but a network interface was still visible' };
        return { ok: true as const };
      } catch (error) {
        const code = error instanceof ToolError ? error.code : '';
        return { ok: false as const, reason: code === 'program_not_found' ? 'bubblewrap (the "bwrap" program) is not installed' : `bubblewrap could not be started (${error instanceof Error ? error.message.slice(0, 160) : 'unknown error'})` };
      } finally {
        for (const dir of [outside, workspace, temp]) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    })());
  }

  async run(spec: ExecutionSpec, signal?: AbortSignal): Promise<RunResult> {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'cortexchat-run-'));
    try {
      // The outer environment is what bwrap itself sees; the program gets only what --setenv lists.
      return await this.runner(this.binary, this.commandLine(spec, temp), runOptions(spec, signal, spec.workspaceRoot));
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** PATH inside the namespace: the system directories plus the program's own folder when it was named by path. */
function sandboxPath(program: string): string {
  const dirs = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];
  const own = path.isAbsolute(program) ? path.dirname(program) : findOnPath(program);
  if (own && !dirs.includes(own)) dirs.unshift(own);
  return dirs.join(':');
}

function findOnPath(program: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    if (existsSync(path.join(dir, program))) return dir;
  }
  return undefined;
}

/**
 * Directories to show read-only so the program itself can be loaded. A
 * program under a system directory needs none. One installed elsewhere gets
 * its installation folder (the parent of `bin`) — never a whole home.
 */
export function toolDirectories(program: string, workspaceRoot: string): string[] {
  const dir = path.isAbsolute(program) ? path.dirname(program) : findOnPath(program);
  if (!dir) return [];
  let real: string;
  try {
    real = realpathSync(path.join(dir, path.basename(program)));
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const candidate of [dir, path.dirname(real)]) {
    if (SYSTEM_DIRS.some((system) => candidate === system || candidate.startsWith(`${system}/`))) continue;
    if (candidate === workspaceRoot || candidate.startsWith(`${workspaceRoot}${path.sep}`)) continue;
    const prefix = path.basename(candidate) === 'bin' ? path.dirname(candidate) : candidate;
    // Refuse to widen to a home directory or the filesystem root.
    if (prefix === '/' || prefix === os.homedir() || path.dirname(prefix) === '/home' || prefix === '/root') continue;
    out.add(prefix);
  }
  return [...out];
}

function runOptions(spec: ExecutionSpec, signal: AbortSignal | undefined, cwd: string): RunOptions {
  return { cwd, timeoutMs: spec.timeoutMs, ...(signal ? { signal } : {}), ...(spec.maxOutputBytes !== undefined ? { maxOutputBytes: spec.maxOutputBytes } : {}), ...(spec.stdin !== undefined ? { stdin: spec.stdin } : {}) };
}

export const DEFAULT_CONTAINER_IMAGE = 'node:22-bookworm-slim';

/**
 * Docker or Podman, when the user has one installed and running. The
 * program runs in a container made for that one run: no network (unless the
 * run asks for it), a read-only root, the workspace as the only mount, a
 * memory and process-count ceiling enforced by the kernel, no capabilities,
 * none of the host's environment, removed afterwards.
 *
 * The image is never pulled by cortexchat: it must already be on the
 * computer, otherwise the backend reports "image missing" and the user
 * decides. Programs come from the image, not from the host.
 *
 * A container shares the host kernel (on Windows and macOS, the kernel of
 * the engine's own virtual machine).
 */
export class ContainerBackend implements FullBackend {
  readonly id = 'container' as const;
  readonly boundary = 'container' as const;
  readonly controls: IsolationControls = { filesystem: true, network: true, memory: true, processTree: true, credentials: true };
  private probed: Promise<{ ok: true; engine: string } | { ok: false; reason: string; imageMissing?: boolean }> | undefined;

  constructor(
    readonly image: string = DEFAULT_CONTAINER_IMAGE,
    private readonly engines: readonly string[] = ['docker', 'podman'],
    private readonly runner: typeof runProcess = runProcess,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  get label(): string {
    return `container (Docker or Podman, image ${this.image})`;
  }

  /** `<engine> run …` for one program. Exposed for tests: the arguments are the isolation. */
  commandLine(spec: ExecutionSpec, name: string): string[] {
    assertInside(spec.workspaceRoot, spec.cwd);
    const inside = path.posix.join('/workspace', path.relative(spec.workspaceRoot, spec.cwd).split(path.sep).join('/'));
    const args = ['run', '--rm', '--name', name, '--network', spec.network ? 'bridge' : 'none', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m', '--memory', `${spec.memoryMb}m`, '--memory-swap', `${spec.memoryMb}m`, '--pids-limit', '512', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pull', 'never'];
    if (this.platform !== 'win32' && typeof process.getuid === 'function' && typeof process.getgid === 'function') args.push('--user', `${process.getuid()}:${process.getgid()}`);
    if (spec.stdin !== undefined) args.push('-i');
    args.push('--mount', `type=bind,source=${spec.workspaceRoot},target=/workspace${spec.readOnly ? ',readonly' : ''}`, '--workdir', inside);
    for (const [key, value] of Object.entries({ ...sandboxEnvironment(spec.env), HOME: '/tmp', TMPDIR: '/tmp' })) args.push('--env', `${key}=${value}`);
    args.push(this.image, spec.program, ...spec.args);
    return args;
  }

  private detect(): Promise<{ ok: true; engine: string } | { ok: false; reason: string; imageMissing?: boolean }> {
    return (this.probed ??= (async () => {
      let lastReason = 'neither Docker nor Podman is installed';
      for (const engine of this.engines) {
        try {
          const version = await this.runner(engine, ['version', '--format', '{{.Server.Version}}'], { cwd: os.tmpdir(), timeoutMs: 8_000 });
          if (version.exitCode !== 0) {
            lastReason = `${engine} is installed but its engine is not running`;
            continue;
          }
          const image = await this.runner(engine, ['image', 'inspect', '--format', '{{.Id}}', this.image], { cwd: os.tmpdir(), timeoutMs: 8_000 });
          if (image.exitCode !== 0) return { ok: false as const, imageMissing: true, reason: `${engine} is running, but the image "${this.image}" is not on this computer. cortexchat does not download it by itself` };
          // Prove a container without network really starts.
          const run = await this.runner(engine, ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--pull', 'never', this.image, 'true'], { cwd: os.tmpdir(), timeoutMs: 30_000 });
          if (run.exitCode !== 0) {
            lastReason = `${engine} could not start a container (${(run.stderr.trim().split('\n')[0] ?? `exit ${run.exitCode}`).slice(0, 160)})`;
            continue;
          }
          return { ok: true as const, engine };
        } catch (error) {
          if (!(error instanceof ToolError && error.code === 'program_not_found')) lastReason = `${engine} could not be started`;
        }
      }
      return { ok: false as const, reason: lastReason };
    })());
  }

  async probe(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const found = await this.detect();
    return found.ok ? { ok: true } : { ok: false, reason: found.reason };
  }

  /** True when an engine is running and only the image is absent — the one case the user can fix with a download they approve. */
  async imageMissing(): Promise<boolean> {
    const found = await this.detect();
    return !found.ok && found.imageMissing === true;
  }

  async run(spec: ExecutionSpec, signal?: AbortSignal): Promise<RunResult> {
    const found = await this.detect();
    if (!found.ok) throw new ToolError(found.reason, 'isolation_unavailable');
    const name = `cortexchat-run-${randomBytes(6).toString('hex')}`;
    try {
      return await this.runner(found.engine, this.commandLine(spec, name), runOptions(spec, signal, os.tmpdir()));
    } finally {
      // Ending the client does not end the container; remove it by name whatever happened. A no-op when --rm already did.
      await this.runner(found.engine, ['rm', '--force', name], { cwd: os.tmpdir(), timeoutMs: 15_000 }).catch(() => undefined);
    }
  }
}

/**
 * Windows mechanisms cortexchat can see but does not run programs in.
 * Reported so the user knows what the computer has; never selected.
 */
export async function detectWindowsMechanisms(platform: NodeJS.Platform = process.platform, runner: typeof runProcess = runProcess, env: NodeJS.ProcessEnv = process.env): Promise<BackendStatus[]> {
  if (platform !== 'win32') return [];
  const none: IsolationControls = { filesystem: false, network: false, memory: false, processTree: false, credentials: false };
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  const sandboxInstalled = existsSync(path.join(systemRoot, 'System32', 'WindowsSandbox.exe'));
  let wslInstalled = false;
  try {
    wslInstalled = (await runner('wsl.exe', ['--status'], { cwd: os.tmpdir(), timeoutMs: 8_000 })).exitCode === 0;
  } catch {
    wslInstalled = false;
  }
  return [
    { id: 'wsl', label: 'Windows Subsystem for Linux', state: 'not_implemented', boundary: 'vm', isolates: none, reason: wslInstalled ? 'WSL is installed. cortexchat does not run programs in it yet; nothing is isolated by it' : 'WSL is not installed. cortexchat does not use it yet either way' },
    { id: 'windows_sandbox', label: 'Windows Sandbox', state: 'not_implemented', boundary: 'vm', isolates: none, reason: sandboxInstalled ? 'Windows Sandbox is enabled on this computer. cortexchat does not run programs in it yet; nothing is isolated by it' : 'Windows Sandbox is not enabled (it needs Windows Pro, Enterprise or Education). cortexchat does not use it yet either way' },
  ];
}

/** A per-run temporary directory for a program that is not isolated: created before, removed after. */
export async function withRunTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cortexchat-run-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export { filterEnvironment };
