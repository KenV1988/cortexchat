import nodePath from 'node:path';
import { z } from 'zod';
import { ToolError, type PermissionCategory, type ToolContext, type ToolSpec } from '../types.js';
import { resolveInWorkspace } from '../workspace.js';

/**
 * Running programs. Two tools:
 *
 *  - run_command: one program with an argument array, no shell. May be
 *    covered by a standing permission for that exact program.
 *  - run_shell: a script for PowerShell, cmd or bash. A script can do
 *    anything, so it is always high impact: the user approves the exact
 *    text every time.
 *
 * Neither is a sandbox. See docs/PERMISSIONS.md.
 */

const ALL = ['win32', 'linux', 'darwin'] as const;

/** Programs that delete, reconfigure or escalate. Running one is high impact whatever the arguments. */
const HIGH_IMPACT_PROGRAMS = new Set([
  'rm', 'rmdir', 'del', 'erase', 'rd', 'format', 'mkfs', 'dd', 'shred', 'diskpart', 'fdisk', 'shutdown', 'reboot', 'halt', 'poweroff',
  'sudo', 'su', 'doas', 'runas', 'chmod', 'chown', 'icacls', 'takeown', 'attrib', 'reg', 'regedit', 'sc', 'net', 'netsh', 'schtasks', 'crontab', 'systemctl', 'service', 'launchctl',
  'kill', 'pkill', 'killall', 'taskkill', 'mount', 'umount', 'setx', 'bcdedit', 'wmic', 'cipher', 'vssadmin', 'ssh', 'scp', 'sftp', 'ftp', 'telnet', 'nc', 'ncat', 'netcat', 'docker', 'podman', 'kubectl', 'terraform', 'aws', 'az', 'gcloud', 'gh', 'vercel', 'netlify', 'firebase', 'heroku', 'flyctl',
]);
/** Interpreters: with inline code they run arbitrary instructions, so they are high impact then. */
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'cmd', 'powershell', 'pwsh', 'node', 'deno', 'bun', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'lua', 'osascript', 'wscript', 'cscript', 'mshta']);
const INLINE_CODE_FLAGS = new Set(['-c', '-e', '--eval', '-p', '--print', '-command', '-encodedcommand', '-enc', '-ec', '/c', '/k', '-r', '--require', '-m', '-file', '-f', '-']);
/** Programs whose purpose is the network. */
const NETWORK_PROGRAMS = new Set(['curl', 'wget', 'ping', 'nslookup', 'dig', 'traceroute', 'tracert', 'ssh', 'scp', 'sftp', 'ftp', 'telnet', 'nc', 'ncat', 'netcat', 'invoke-webrequest', 'iwr', 'aria2c', 'rsync']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'npx', 'bun', 'pip', 'pip3', 'pipx', 'uv', 'poetry', 'cargo', 'go', 'gem', 'bundle', 'composer', 'dotnet', 'nuget', 'mvn', 'gradle', 'apt', 'apt-get', 'brew', 'choco', 'winget', 'scoop', 'dnf', 'yum', 'pacman']);
const NETWORK_SUBCOMMANDS = /^(install|i|add|update|upgrade|up|ci|dlx|exec|create|publish|login|fetch|pull|push|clone|download|get|restore|sync|search|view|info|audit|outdated|tap)$/i;
const PUBLISHING = /^(publish|deploy|release|login|logout|adduser|owner|token|unpublish|deprecate)$/i;

const GIT_ORDINARY = new Set(['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog', 'add', 'commit']);
const GIT_DANGEROUS_OPTION = /^(--output(=|$)|--ext-diff$|--textconv$|--exec(=|$)|--upload-pack(=|$)|--receive-pack(=|$)|--open-files-in-pager(=|$)|-O|--no-index$|--force$|-f$)/;
/** Staging everything, or committing around the checks, is not an ordinary step. */
const GIT_ADD_WIDE = /^(-A|--all|-u|--update|\.|\*|:\/)$/;
const GIT_COMMIT_RISKY = /^(--amend|--no-verify|-n|-a|--all|-am|-an)$/;

/** The program's name as a grant refers to it: no directory, no .exe, lower case. */
export function programName(program: string): string {
  return nodePath.win32
    .basename(program.replace(/\//g, '\\'))
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com|ps1)$/, '');
}

export function needsNetwork(program: string, args: readonly string[]): boolean {
  const name = programName(program);
  if (NETWORK_PROGRAMS.has(name)) return true;
  if (name === 'git') return args.some((a) => /^(push|pull|fetch|clone|ls-remote|submodule)$/.test(a));
  if (PACKAGE_MANAGERS.has(name)) return args.some((a) => NETWORK_SUBCOMMANDS.test(a));
  return args.some((a) => /^(https?|ftp|ssh|git):\/\//i.test(a));
}

export function commandCategory(program: string, args: readonly string[]): PermissionCategory {
  const name = programName(program);
  if (HIGH_IMPACT_PROGRAMS.has(name)) return 'high_impact';
  // A path to a program instead of a name could be anything, including something the task just wrote.
  if (/[\\/]/.test(program)) return 'high_impact';
  if (INTERPRETERS.has(name)) {
    const lower = args.map((a) => a.toLowerCase());
    // "node --test" and "python -m pytest" are ordinary; "node -e …", "bash -c …", "python -" are scripts.
    const inline = lower.some((a) => INLINE_CODE_FLAGS.has(a) && !(name.startsWith('py') && a === '-m') && !(name === 'node' && a === '-r'));
    if (inline || ['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'cmd', 'powershell', 'pwsh', 'osascript', 'wscript', 'cscript', 'mshta'].includes(name)) return 'high_impact';
  }
  // Sending or fetching data is never covered by a standing permission.
  if (NETWORK_PROGRAMS.has(name)) return 'high_impact';
  if (name === 'git') {
    // Only plain, well-understood subcommands are ordinary. Options before the subcommand (-c, -C, --git-dir, --exec-path)
    // and options that make git run a program or write elsewhere can do anything.
    if (!GIT_ORDINARY.has(args[0] ?? '')) return 'high_impact';
    if (args.some((a) => GIT_DANGEROUS_OPTION.test(a))) return 'high_impact';
    if (args[0] === 'add' && args.some((a) => GIT_ADD_WIDE.test(a))) return 'high_impact';
    if (args[0] === 'commit' && args.some((a) => GIT_COMMIT_RISKY.test(a))) return 'high_impact';
    if (args[0] === 'branch' && args.some((a) => /^-/.test(a) && !/^(-a|-r|-v|-vv|--all|--list|--show-current|--remotes)$/.test(a))) return 'high_impact';
  }
  // Installing downloads and runs other people's code; publishing leaves this computer.
  if (PACKAGE_MANAGERS.has(name) && args.some((a) => PUBLISHING.test(a) || NETWORK_SUBCOMMANDS.test(a))) return 'high_impact';
  if (args.some((a) => /^(https?|ftp|ssh|git):\/\//i.test(a))) return 'high_impact';
  if (args.some((a) => /^(--force|-rf|-fr|--hard|--no-preserve-root)$/i.test(a))) return 'high_impact';
  return 'restricted_exec';
}

/**
 * Whether an argument names a place outside the workspace: an absolute path
 * elsewhere, a home-relative path, or one that climbs out with "..". Such a
 * command is not covered by any standing permission.
 */
export function referencesOutside(args: readonly string[], root: string, windows: boolean): boolean {
  const path = windows ? nodePath.win32 : nodePath.posix;
  for (const arg of args) {
    // "--out=/tmp/x" and "-o/tmp/x" carry a path after the flag.
    const value = /^--?[\w-]+=(.*)$/.exec(arg)?.[1] ?? arg;
    if (/^(https?|ftp|ssh|git|file):/i.test(value)) continue;
    if (/^~([\\/]|$)/.test(value) || /^\$(HOME|USERPROFILE|env:)/i.test(value) || /%(USERPROFILE|APPDATA|HOMEPATH)%/i.test(value)) return true;
    if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) {
      const resolved = path.resolve(root, value);
      const rel = path.relative(root, resolved);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return true;
    }
    // On Windows "/etc" and "\Windows" are absolute on the current drive, and "D:x" is relative to another
    // drive's folder: both can leave the workspace (found on the owner's Windows PC, where "/etc" passed).
    // A two-character switch such as "/s" or "/q" is not taken as a path; longer ones err towards asking.
    const absolute = windows ? /^([a-zA-Z]:|[\\/]{2}|[\\/][^\\/\s]{2,})/.test(value) : /^\/[^/]/.test(value) && value.length > 1;
    if (absolute) {
      const rel = path.relative(root, path.resolve(root, value));
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return true;
    }
  }
  return false;
}

const outputSchema = z.object({
  exitCode: z.number().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  durationMs: z.number(),
  /** Where it ran: 'local_process' (not confined) or 'isolated_process' (no network access). */
  backend: z.string(),
  networkIsolated: z.boolean(),
});

async function cwdOf(ctx: ToolContext, cwd: string): Promise<string> {
  if (!ctx.workspace) throw new ToolError('no workspace is approved for this task', 'no_workspace');
  return (await resolveInWorkspace(ctx.workspace, cwd)).absolute;
}

const tail = (text: string, limit: number) => (text.length > limit ? `… [${text.length - limit} earlier characters left out]\n${text.slice(-limit)}` : text);

function availableShells(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['powershell', 'cmd'] : ['bash', 'sh'];
}

export const terminalTools: ToolSpec[] = [
  {
    id: 'run_command',
    name: 'Run program',
    description: 'Run one program in the workspace with a list of arguments, e.g. program "npm", args ["test"]. No shell: pipes, redirects, && and wildcards do not work — run one program at a time. Returns exit code, output and errors. The user may have to approve it.',
    input: z
      .object({
        program: z.string().min(1).max(200).regex(/^[^\0\n\r]+$/, 'must be a single program name'),
        args: z.array(z.string().max(4000).regex(/^[^\0]*$/)).max(64).default([]),
        cwd: z.string().max(1024).default('.'),
        timeoutSeconds: z.number().int().min(1).max(900).default(120),
      })
      .strict(),
    output: outputSchema,
    category: (raw, ctx) => {
      const a = raw as { program: string; args: string[]; cwd: string };
      if (ctx.workspace && referencesOutside([...a.args, a.cwd], ctx.workspace.rootPath, ctx.platform === 'win32')) return 'high_impact';
      return commandCategory(a.program, a.args);
    },
    sideEffect: 'execute',
    execution: 'process',
    platforms: ALL,
    timeoutMs: 905_000,
    network: (raw) => {
      const a = raw as { program: string; args: string[] };
      return needsNetwork(a.program, a.args);
    },
    resources: { cpu: 'high' },
    needsWorkspace: true,
    onError: 'report',
    commandOf: (raw) => programName((raw as { program: string }).program),
    preview: async (raw, ctx) => {
      const a = raw as { program: string; args: string[]; cwd: string };
      const outside = ctx.workspace !== undefined && referencesOutside([...a.args, a.cwd], ctx.workspace.rootPath, ctx.platform === 'win32');
      const category = outside ? 'high_impact' : commandCategory(a.program, a.args);
      return {
        action: 'Run program',
        resource: `${ctx.workspace?.name ?? 'workspace'} / ${a.cwd}`,
        command: [a.program, ...a.args],
        sideEffects:
          outside
            ? 'An argument points OUTSIDE the approved workspace. The program runs with your own user rights; cortexchat does not sandbox it.'
            : category === 'high_impact'
            ? 'This program can delete data, change the system or reach other machines. It runs with your own user rights; cortexchat does not sandbox it.'
            : 'Runs with your own user rights inside the workspace folder. cortexchat does not sandbox it: the program can read and change anything you can.',
      };
    },
    run: async (raw, ctx) => {
      const a = raw as { program: string; args: string[]; cwd: string; timeoutSeconds: number };
      const cwd = await cwdOf(ctx, a.cwd);
      const result = await ctx.exec.run(a.program, a.args, { cwd, signal: ctx.signal, timeoutMs: a.timeoutSeconds * 1000 }, { offline: ctx.offline, tainted: ctx.tainted, needsNetwork: needsNetwork(a.program, a.args), workspaceRoot: ctx.workspace!.rootPath, readOnly: ctx.workspace!.readOnly });
      return {
        backend: result.backend,
        networkIsolated: result.networkIsolated,
        exitCode: result.exitCode,
        stdout: tail(result.stdout, 12_000),
        stderr: tail(result.stderr, 6_000),
        timedOut: result.timedOut,
        truncated: result.stdoutTruncated || result.stderrTruncated,
        durationMs: result.durationMs,
      };
    },
  },
  {
    id: 'run_shell',
    name: 'Run shell script',
    description: 'Run a short script in PowerShell or cmd (Windows) or bash (Linux, macOS), in the workspace. Only when one program with arguments (run_command) cannot do the job. The user must approve the exact script every time.',
    input: z.object({ shell: z.enum(['powershell', 'cmd', 'bash', 'sh']), script: z.string().min(1).max(8000), cwd: z.string().max(1024).default('.'), timeoutSeconds: z.number().int().min(1).max(900).default(120) }).strict(),
    output: outputSchema,
    category: 'high_impact',
    sideEffect: 'execute',
    platforms: ALL,
    timeoutMs: 905_000,
    execution: 'process',
    // What a script reaches cannot be known from its text. Offline it runs only where the
    // operating system can cut its network (decided by the permission engine and the execution router).
    network: false,
    resources: { cpu: 'high' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw, ctx) => {
      const a = raw as { shell: string; script: string; cwd: string };
      return { action: `Run ${a.shell} script`, resource: `${ctx.workspace?.name ?? 'workspace'} / ${a.cwd}`, command: [a.shell, a.script], sideEffects: 'A script can do anything your user account can: delete files, change settings, send data. It is not sandboxed. Read it before approving.' };
    },
    run: async (raw, ctx) => {
      const a = raw as { shell: 'powershell' | 'cmd' | 'bash' | 'sh'; script: string; cwd: string; timeoutSeconds: number };
      if (!availableShells(ctx.platform).includes(a.shell)) throw new ToolError(`${a.shell} is not available on this operating system; use ${availableShells(ctx.platform).join(' or ')}`, 'unsupported_shell');
      const cwd = await cwdOf(ctx, a.cwd);
      // The script travels on standard input (or as one argument for cmd): it is never spliced into a command line.
      const [program, args, stdin]: [string, string[], string | undefined] =
        a.shell === 'powershell'
          ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], a.script]
          : a.shell === 'cmd'
            ? ['cmd.exe', ['/d', '/s', '/c', a.script], undefined]
            : [a.shell, ['-s'], a.script];
      const result = await ctx.exec.run(program, args, { cwd, signal: ctx.signal, timeoutMs: a.timeoutSeconds * 1000, ...(stdin !== undefined ? { stdin } : {}) }, { offline: ctx.offline, tainted: ctx.tainted, needsNetwork: false, workspaceRoot: ctx.workspace!.rootPath, readOnly: ctx.workspace!.readOnly });
      return { backend: result.backend, networkIsolated: result.networkIsolated, exitCode: result.exitCode, stdout: tail(result.stdout, 12_000), stderr: tail(result.stderr, 6_000), timedOut: result.timedOut, truncated: result.stdoutTruncated || result.stderrTruncated, durationMs: result.durationMs };
    },
  },
];
