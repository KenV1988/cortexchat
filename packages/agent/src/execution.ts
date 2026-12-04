import { runProcess, type RunOptions, type RunResult } from './process.js';
import { ToolError } from './types.js';

/**
 * Where a tool's work actually happens. The permission engine decides
 * whether an operation may run; the execution backend decides how much the
 * operating system confines it. The two are different things and are
 * reported separately — an approval is not isolation.
 *
 *  builtin            in-process tools written for cortexchat: they touch only
 *                     what the workspace guard returned and start no program.
 *  local_process      a program started under the user's account, with a
 *                     filtered environment and no shell. NOT confined.
 *  isolated_process   a program started with operating-system isolation.
 *                     Implemented on Linux as a new, empty network namespace
 *                     (`unshare --net`): the process has no network interface.
 *                     Files are NOT isolated. Not available on Windows or macOS.
 *  remote_container   reserved for hosted execution in a later phase; no
 *                     implementation exists and it is never selected.
 */
export type ExecutionBackendId = 'builtin' | 'local_process' | 'isolated_process' | 'remote_container';

export interface IsolationReport {
  backend: ExecutionBackendId;
  /** The operating system prevents the process from opening network connections. */
  network: boolean;
  /** The operating system prevents the process from reaching files outside the workspace. */
  filesystem: boolean;
  /** One honest sentence for the user. */
  description: string;
}

export interface ExecutionBackend {
  readonly id: ExecutionBackendId;
  /** Probes the machine once; the answer is cached. */
  available(): Promise<{ ok: true } | { ok: false; reason: string }>;
  isolation(): IsolationReport;
  run(program: string, args: readonly string[], options: RunOptions): Promise<RunResult>;
}

export class LocalProcessBackend implements ExecutionBackend {
  readonly id = 'local_process' as const;
  async available(): Promise<{ ok: true }> {
    return { ok: true };
  }
  isolation(): IsolationReport {
    return { backend: this.id, network: false, filesystem: false, description: 'An ordinary process under your account. It can read, change and send whatever you can; cortexchat does not confine it.' };
  }
  run(program: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    return runProcess(program, args, options);
  }
}

/**
 * Linux: runs the program in a new network namespace that contains nothing
 * but a loopback interface that is down. Verified by a probe at start-up
 * (the namespace must really be created) — if the kernel or the container
 * forbids it, the backend reports itself unavailable and is never used.
 */
export class LinuxNetworkIsolatedBackend implements ExecutionBackend {
  readonly id = 'isolated_process' as const;
  private probe: Promise<{ ok: true; prefix: string[] } | { ok: false; reason: string }> | undefined;

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly runner: typeof runProcess = runProcess,
  ) {}

  private detect(): Promise<{ ok: true; prefix: string[] } | { ok: false; reason: string }> {
    return (this.probe ??= (async () => {
      if (this.platform !== 'linux') return { ok: false as const, reason: 'operating-system network isolation is implemented for Linux only' };
      // As root a plain new network namespace works; otherwise a user namespace is needed first.
      for (const prefix of [['--net', '--'], ['--user', '--map-root-user', '--net', '--']]) {
        try {
          // The probe proves isolation, not just that the command exists: inside, no interface other than "lo" may be listed.
          const result = await this.runner('unshare', [...prefix, 'sh', '-c', 'ls /sys/class/net | tr "\\n" " "'], { cwd: '/', timeoutMs: 5_000 });
          const interfaces = result.stdout.trim().split(/\s+/).filter(Boolean);
          if (result.exitCode === 0 && interfaces.every((name) => name === 'lo')) return { ok: true as const, prefix };
        } catch {
          /* try the next form */
        }
      }
      return { ok: false as const, reason: 'this system does not allow creating a network namespace (unshare failed)' };
    })());
  }

  async available(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const found = await this.detect();
    return found.ok ? { ok: true } : found;
  }

  isolation(): IsolationReport {
    return { backend: this.id, network: true, filesystem: false, description: 'A process in its own empty network namespace: it cannot open network connections. Files are not isolated — it can still read and change what you can.' };
  }

  /** The command line that starts `program` inside the namespace. Used for MCP servers, which the SDK spawns itself. */
  async wrap(program: string, args: readonly string[]): Promise<{ program: string; args: string[] }> {
    const found = await this.detect();
    if (!found.ok) throw new ToolError(found.reason, 'isolation_unavailable');
    return { program: 'unshare', args: [...found.prefix, program, ...args] };
  }

  async run(program: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    const wrapped = await this.wrap(program, args);
    return this.runner(wrapped.program, wrapped.args, options);
  }
}

export interface ExecutionRequest {
  /** Strict offline (local-only / Private offline) is on. */
  offline: boolean;
  /** The task has read content from outside (web pages, imported documents, MCP results). */
  tainted: boolean;
  /** The operation itself is known to need the network (a push, a package install). */
  needsNetwork: boolean;
}

/**
 * Chooses the backend for a program and says so. Rules, in order:
 *  - needs the network and offline               → refused
 *  - offline                                      → isolated backend, or refused when there is none
 *  - task read external content, no network need  → isolated backend when there is one, else local
 *  - otherwise                                    → local process
 */
export class ExecutionRouter {
  private isolatedOk: boolean | undefined;
  private isolatedReason = 'not probed yet';

  constructor(
    readonly local: ExecutionBackend = new LocalProcessBackend(),
    readonly isolated: LinuxNetworkIsolatedBackend = new LinuxNetworkIsolatedBackend(),
  ) {}

  /** Must be awaited once before `networkIsolationAvailable` is meaningful. */
  async probe(): Promise<void> {
    const result = await this.isolated.available();
    this.isolatedOk = result.ok;
    this.isolatedReason = result.ok ? '' : result.reason;
  }

  /** Whether a process can be started without network access on this machine. False until probed. */
  get networkIsolationAvailable(): boolean {
    return this.isolatedOk === true;
  }

  get unavailableReason(): string {
    return this.isolatedReason;
  }

  choose(request: ExecutionRequest): { backend: ExecutionBackend } | { refused: string; code: string } {
    if (request.offline && request.needsNetwork) return { refused: 'this needs the network, and cortexchat is in local-only / offline mode', code: 'offline' };
    if (request.offline) {
      if (this.networkIsolationAvailable) return { backend: this.isolated };
      return {
        refused: `offline mode is on and this computer cannot start a program without network access (${this.isolatedReason}). Running programs is switched off until offline mode is turned off`,
        code: 'offline_no_isolation',
      };
    }
    if (request.tainted && !request.needsNetwork && this.networkIsolationAvailable) return { backend: this.isolated };
    return { backend: this.local };
  }

  async run(program: string, args: readonly string[], options: RunOptions, request: ExecutionRequest): Promise<RunResult & { backend: ExecutionBackendId; networkIsolated: boolean }> {
    if (this.isolatedOk === undefined) await this.probe();
    const chosen = this.choose(request);
    if ('refused' in chosen) throw new ToolError(chosen.refused, chosen.code);
    const result = await chosen.backend.run(program, args, options);
    return { ...result, backend: chosen.backend.id, networkIsolated: chosen.backend.isolation().network };
  }

  /** What Settings and the documentation show: what is actually enforced on this machine. */
  report(): { backends: IsolationReport[]; networkIsolationAvailable: boolean; reason: string } {
    return {
      backends: [
        { backend: 'builtin', network: false, filesystem: false, description: 'Built-in tools run inside cortexchat and reach only paths the workspace guard approved. They start no program.' },
        this.local.isolation(),
        ...(this.networkIsolationAvailable ? [this.isolated.isolation()] : []),
      ],
      networkIsolationAvailable: this.networkIsolationAvailable,
      reason: this.isolatedReason,
    };
  }
}
