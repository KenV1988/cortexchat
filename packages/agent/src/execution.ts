import { BwrapBackend, ContainerBackend, DEFAULT_MEMORY_MB, detectWindowsMechanisms, withRunTemp, type BackendStatus, type ExecutionSpec, type FullBackend, type IsolationControls } from './isolation.js';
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
 *  isolated_process   network isolation only. Implemented on Linux as a new,
 *                     empty network namespace (`unshare --net`): the process
 *                     has no network interface. Files are NOT isolated. Not
 *                     available on Windows or macOS.
 *  bwrap              Linux namespaces through bubblewrap: only the workspace
 *                     and read-only system directories are visible, an empty
 *                     home, and no network unless the run needs it.
 *  container          a Docker or Podman container made for the one run.
 *  remote_container   reserved for hosted execution in a later phase; no
 *                     implementation exists and it is never selected.
 */
export type ExecutionBackendId = 'builtin' | 'local_process' | 'isolated_process' | 'bwrap' | 'container' | 'remote_container';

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
  /** The approved workspace. Without it a program cannot be confined to one, so only network isolation is possible. */
  workspaceRoot?: string;
  /** The workspace is read-only for this task. */
  readOnly?: boolean;
  memoryMb?: number;
}

/**
 * When a program must be isolated. The user's choice; nothing a model reads or writes can change it.
 *
 *  auto           required in offline mode and once the task has read outside content (default)
 *  always         every program an agent starts must be confined to the workspace
 *  approval_only  never required outside offline mode: programs run as ordinary, NOT isolated
 *                 processes after the user's approval. Offline mode still requires network isolation.
 */
export type IsolationPolicy = 'auto' | 'always' | 'approval_only';
export const ISOLATION_POLICIES: readonly IsolationPolicy[] = ['auto', 'always', 'approval_only'];

/** What a request needs from the operating system, decided from the task's state and the policy alone. */
export function isolationRequirement(request: Pick<ExecutionRequest, 'offline' | 'tainted'>, policy: IsolationPolicy): 'none' | 'network' | 'workspace' {
  if (policy === 'always') return 'workspace';
  if (request.offline) return 'network';
  if (request.tainted && policy === 'auto') return 'network';
  return 'none';
}

export interface ControlStatus {
  enforced: boolean;
  /** Who enforces it, or why nobody does. */
  note: string;
}

/** What Settings shows. Every `enforced` is something probed on this computer, never an intention. */
export interface IsolationStatus {
  platform: NodeJS.Platform;
  policy: IsolationPolicy;
  /** The backend a program runs in when isolation is required; null when there is none. */
  active: ExecutionBackendId | null;
  backends: BackendStatus[];
  /** For a program that must be isolated, on this computer. */
  controls: Record<keyof IsolationControls | 'timeLimit' | 'environment' | 'temporaryDirectory', ControlStatus>;
  /** A container engine is running and only its image is absent: the user may choose to download it. */
  containerImageMissing: boolean;
  summary: string;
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

  private readonly fullBackends: readonly FullBackend[];
  private readonly policyOf: () => IsolationPolicy;
  private full: FullBackend | undefined;
  private fullStatus: BackendStatus[] = [];
  private windows: BackendStatus[] = [];
  private imageMissing = false;

  constructor(
    readonly local: ExecutionBackend = new LocalProcessBackend(),
    readonly isolated: LinuxNetworkIsolatedBackend = new LinuxNetworkIsolatedBackend(),
    options: { full?: readonly FullBackend[]; policy?: () => IsolationPolicy } = {},
  ) {
    this.fullBackends = options.full ?? [new BwrapBackend(), new ContainerBackend()];
    this.policyOf = options.policy ?? (() => 'auto');
  }

  get policy(): IsolationPolicy {
    return this.policyOf();
  }

  /** Must be awaited once before the availability getters are meaningful. */
  async probe(): Promise<void> {
    const result = await this.isolated.available();
    this.isolatedOk = result.ok;
    this.isolatedReason = result.ok ? '' : result.reason;
    this.fullStatus = [];
    this.full = undefined;
    for (const backend of this.fullBackends) {
      const probed = await backend.probe();
      this.fullStatus.push({ id: backend.id, label: backend.label, state: probed.ok ? 'available' : 'unavailable', reason: probed.ok ? '' : probed.reason, isolates: backend.controls, boundary: backend.boundary });
      if (probed.ok && !this.full) this.full = backend;
      if (backend instanceof ContainerBackend && (await backend.imageMissing())) this.imageMissing = true;
    }
    this.windows = await detectWindowsMechanisms();
  }

  /** Whether an agent task's program (always run in its workspace) can be started without network access. False until probed. */
  get networkIsolationAvailable(): boolean {
    return this.isolatedOk === true || this.full !== undefined;
  }

  /**
   * Whether a program that has no workspace (an MCP server) can be started
   * without network access: only the network-namespace backend can do that;
   * the full backends need a workspace folder to confine the program to.
   * False until probed.
   */
  get standaloneNetworkIsolationAvailable(): boolean {
    return this.isolatedOk === true;
  }

  /** Whether a process can be confined to the workspace on this machine. False until probed. */
  get workspaceIsolationAvailable(): boolean {
    return this.full !== undefined;
  }

  get unavailableReason(): string {
    return this.isolatedReason;
  }

  choose(request: ExecutionRequest): { backend: ExecutionBackend } | { refused: string; code: string } {
    if (request.offline && request.needsNetwork) return { refused: 'this needs the network, and cortexchat is in local-only / offline mode', code: 'offline' };
    const need = isolationRequirement(request, this.policy);
    if (need === 'none') return { backend: this.local };
    // The strongest backend first: confined to the workspace, network off unless the operation needs it.
    if (this.full && request.workspaceRoot !== undefined) return { backend: this.fullAdapter(this.full, request) };
    // Network isolation alone satisfies "no network", and only for an operation that does not need the network.
    if (need === 'network' && !request.needsNetwork && this.isolatedOk === true) return { backend: this.isolated };
    if (request.offline) {
      return {
        refused: `offline mode is on and this computer cannot start a program without network access (${this.isolatedReason}). Running programs is switched off until offline mode is turned off`,
        code: 'offline_no_isolation',
      };
    }
    const missing = need === 'workspace' || request.needsNetwork ? 'confine a program to the workspace folder' : 'start a program without network access';
    const why = request.tainted && this.policy === 'auto' ? 'this task has read content from outside (a web page, a document or an external tool), so programs must be isolated' : 'the setting "Isolate programs" requires every program to be isolated';
    return {
      refused: `not started: ${why}, and this computer cannot ${missing} (${this.missingReason()}). The program was not run unprotected instead. Built-in tools still work`,
      code: 'isolation_unavailable',
    };
  }

  private missingReason(): string {
    const parts = this.fullStatus.filter((b) => b.state !== 'available').map((b) => b.reason);
    if (this.isolatedOk !== true) parts.push(this.isolatedReason);
    return parts.filter(Boolean).join('; ') || 'no isolation backend is available';
  }

  private fullAdapter(full: FullBackend, request: ExecutionRequest): ExecutionBackend {
    const network = !request.offline && request.needsNetwork;
    return {
      id: full.id,
      available: () => full.probe(),
      isolation: () => ({ backend: full.id, network: !network, filesystem: true, description: `${full.label}: the program sees only the workspace${network ? ' and may use the network, which this operation needs' : ' and has no network'}.` }),
      run: (program, args, options) => {
        const spec: ExecutionSpec = {
          program,
          args: [...args],
          workspaceRoot: request.workspaceRoot!,
          cwd: options.cwd,
          readOnly: request.readOnly === true,
          network,
          timeoutMs: options.timeoutMs,
          memoryMb: request.memoryMb ?? DEFAULT_MEMORY_MB,
          ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
          ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
          ...(options.env ? { env: options.env } : {}),
        };
        return full.run(spec, options.signal);
      },
    };
  }

  async run(program: string, args: readonly string[], options: RunOptions, request: ExecutionRequest): Promise<RunResult & { backend: ExecutionBackendId; networkIsolated: boolean; filesystemIsolated: boolean }> {
    if (this.isolatedOk === undefined) await this.probe();
    const chosen = this.choose(request);
    if ('refused' in chosen) throw new ToolError(chosen.refused, chosen.code);
    const report = chosen.backend.isolation();
    // Every run gets its own temporary directory, removed afterwards. (bubblewrap and containers make their own.)
    const result = report.filesystem
      ? await chosen.backend.run(program, args, options)
      : await withRunTemp((dir) => chosen.backend.run(program, args, { ...options, env: { ...(options.env ?? {}), TMPDIR: dir, TEMP: dir, TMP: dir } }));
    return { ...result, backend: chosen.backend.id, networkIsolated: report.network, filesystemIsolated: report.filesystem };
  }

  /** The full picture for Settings and `GET /api/system`. Meaningful after `probe()`. */
  status(): IsolationStatus {
    const full = this.full;
    const netOnly = this.isolatedOk === true;
    const none: IsolationControls = { filesystem: false, network: false, memory: false, processTree: true, credentials: false };
    const backends: BackendStatus[] = [
      { id: 'local_process', label: 'Ordinary process (not isolated)', state: 'available', reason: '', isolates: none, boundary: 'none' },
      { id: 'isolated_process', label: 'Network namespace only (Linux unshare)', state: netOnly ? 'available' : 'unavailable', reason: netOnly ? '' : this.isolatedReason, isolates: { ...none, network: true }, boundary: 'namespace' },
      ...this.fullStatus,
      ...this.windows,
    ];
    const by = full ? full.label : netOnly ? 'a Linux network namespace' : '';
    const control = (enforced: boolean, yes: string, no: string): ControlStatus => ({ enforced, note: enforced ? yes : no });
    const nothing = 'not enforced on this computer: no isolation backend is available';
    return {
      platform: process.platform,
      policy: this.policy,
      active: full ? full.id : netOnly ? 'isolated_process' : null,
      backends,
      controls: {
        filesystem: control(!!full, `enforced by ${by}: only the workspace is visible`, full || !netOnly ? nothing : 'not enforced: a network namespace does not restrict files'),
        network: control(!!full || netOnly, `enforced by ${by}`, nothing),
        memory: control(!!full?.controls.memory, `enforced by ${by}`, full ? `not enforced: ${full.label} sets no memory limit` : 'not enforced: an ordinary process has no memory limit'),
        credentials: control(!!full, `enforced by ${by}: the home directory is not visible and no key or token is passed on`, 'partly: variables that name a key, token or password are not passed on, but files in your home directory are readable'),
        processTree: control(true, 'the app ends the whole process tree on timeout or cancel (process group; taskkill /T on Windows)', ''),
        timeLimit: control(true, 'the app stops a program at its time limit', ''),
        environment: control(true, 'only an allow-list of variables is passed on; names that look like secrets are dropped', ''),
        temporaryDirectory: control(true, 'each run gets its own temporary directory, removed afterwards', ''),
      },
      containerImageMissing: this.imageMissing,
      summary: full
        ? `Programs that must be isolated run in ${full.label}. This narrows what a program can reach; it shares this computer's kernel and is not a virtual machine.`
        : netOnly
          ? 'Programs that must be isolated run without network access. Their file access is NOT restricted.'
          : 'This computer has no isolation backend. A program that must be isolated is not started at all; other programs run as ordinary, NOT isolated processes after your approval.',
    };
  }

  /** What Settings and the documentation show: what is actually enforced on this machine. */
  report(): { backends: IsolationReport[]; networkIsolationAvailable: boolean; reason: string } {
    return {
      backends: [
        { backend: 'builtin', network: false, filesystem: false, description: 'Built-in tools run inside cortexchat and reach only paths the workspace guard approved. They start no program.' },
        this.local.isolation(),
        ...(this.isolatedOk === true ? [this.isolated.isolation()] : []),
        ...(this.full ? [{ backend: this.full.id, network: true, filesystem: true, description: `${this.full.label}: a program sees only the workspace and, unless the operation needs it, has no network.` }] : []),
      ],
      networkIsolationAvailable: this.networkIsolationAvailable,
      reason: this.isolatedReason,
    };
  }
}
