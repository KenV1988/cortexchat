import os from 'node:os';
import { z } from 'zod';
import { detectSecrets } from '@cortexchat/core';
import { runProcess, type RunResult } from '../process.js';
import { ToolError, type ToolContext, type ToolSpec } from '../types.js';
import { isProtectedPath, resolveInWorkspace } from '../workspace.js';

/**
 * Git, through the installed `git` program with argument arrays.
 *
 * Every call disables the repository's hooks, external diff drivers,
 * pagers and credential prompts: a repository is untrusted content, and its
 * configuration must not decide what code runs. Local, reversible
 * operations (branch, stage, commit) are workspace writes; anything that
 * rewrites history, discards work or talks to a remote is high impact.
 */

const ALL = ['win32', 'linux', 'darwin'] as const;
const HARDENING = ['-c', `core.hooksPath=${os.devNull}`, '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'credential.helper=', '-c', 'protocol.ext.allow=never', '-c', 'core.sshCommand=false', '-c', 'commit.gpgsign=false', '-c', 'core.editor=true'];
const ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_EDITOR: 'true', GIT_ASKPASS: 'false', GIT_CONFIG_NOSYSTEM: '1' };
const refName = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'letters, digits, ".", "_", "-" and "/" only, not starting with "-"')
  .refine((n) => !n.includes('..') && !n.endsWith('/') && !n.endsWith('.lock') && !n.includes('//'), 'not a valid branch name');

/**
 * Repository configuration that names a program git would start: clean/smudge
 * filters, diff text converters and commands, merge drivers, SSH and proxy
 * commands, pack programs of a remote, signing programs. The command-line
 * hardening above cannot switch these off generically, so a repository whose
 * own configuration sets any of them is refused (global user config is the
 * user's own and is not inspected here).
 */
export const DANGEROUS_GIT_CONFIG = /^(filter\..+|diff\..+\.(command|textconv)|merge\..+\.driver|core\.(sshcommand|gitproxy|alternaterefscommand|askpass)|remote\..+\.(receivepack|uploadpack|proxy|vcs)|gpg\..*program|.*\.program|uploadpack\.packobjectshook|sequence\.editor|interactive\.difffilter|http\..*proxy|url\..+\.insteadof)$/i;

/** Keys in the repository's own configuration that would make git start a program. */
export function dangerousConfigKeys(listing: string): string[] {
  const keys = new Set<string>();
  for (const entry of listing.split('\0')) {
    // `--list -z`: key NEWLINE value NUL
    const key = entry.split('\n')[0]?.trim();
    if (key && DANGEROUS_GIT_CONFIG.test(key)) keys.add(key.toLowerCase());
  }
  return [...keys];
}

async function checkRepositoryConfig(ctx: ToolContext): Promise<void> {
  const scopes = [['--local'], ['--worktree']];
  for (const scope of scopes) {
    let r: RunResult;
    try {
      r = await runProcess('git', [...HARDENING, 'config', ...scope, '--includes', '--list', '-z'], { cwd: ctx.workspace!.rootPath, signal: ctx.signal, timeoutMs: 15_000, env: ENV, maxOutputBytes: 400_000 });
    } catch (error) {
      if (error instanceof ToolError && error.code === 'program_not_found') throw new ToolError('git is not installed, or not on the PATH', 'git_missing');
      throw error;
    }
    if (r.exitCode !== 0) continue; // not a repository, or no worktree config: the real command reports that
    const bad = dangerousConfigKeys(r.stdout);
    if (bad.length > 0) {
      throw new ToolError(`this repository's own git configuration names programs to run (${bad.slice(0, 5).join(', ')}); git tools are refused here. Remove those settings from the repository configuration yourself if you trust them, then try again.`, 'unsafe_repository_config');
    }
  }
}

async function git(ctx: ToolContext, args: string[], options: { timeoutMs?: number; allowFailure?: boolean } = {}): Promise<RunResult> {
  if (!ctx.workspace) throw new ToolError('no workspace is approved for this task', 'no_workspace');
  await checkRepositoryConfig(ctx);
  let result: RunResult;
  try {
    result = await runProcess('git', [...HARDENING, ...args], { cwd: ctx.workspace.rootPath, signal: ctx.signal, timeoutMs: options.timeoutMs ?? 30_000, env: ENV, maxOutputBytes: 400_000 });
  } catch (error) {
    if (error instanceof ToolError && error.code === 'program_not_found') throw new ToolError('git is not installed, or not on the PATH', 'git_missing');
    throw error;
  }
  if (result.timedOut) throw new ToolError('git did not finish in time', 'timeout');
  if (result.exitCode !== 0 && !options.allowFailure) {
    const message = (result.stderr || result.stdout).trim().split('\n').slice(0, 4).join(' ').slice(0, 400);
    throw new ToolError(/not a git repository/i.test(message) ? 'the workspace is not a git repository' : `git failed: ${message}`, /not a git repository/i.test(message) ? 'not_a_repository' : 'git_failed');
  }
  return result;
}

/** The repository must be the workspace or inside it — never a repository that merely contains the workspace. */
async function repositoryRoot(ctx: ToolContext): Promise<string> {
  const top = (await git(ctx, ['rev-parse', '--show-toplevel'])).stdout.trim();
  const inside = await resolveInWorkspace(ctx.workspace!, top, { allowProtected: true }).then(
    (r) => r.relative,
    () => undefined,
  );
  if (inside === undefined) throw new ToolError('the git repository starts above the approved workspace; approve the repository folder itself as the workspace', 'repository_outside_workspace');
  return inside;
}

async function safePaths(ctx: ToolContext, paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    const target = await resolveInWorkspace(ctx.workspace!, p);
    if (target.relative.split('/').includes('.git')) throw new ToolError('paths inside .git cannot be used', 'protected_file');
    out.push(target.relative);
  }
  return out;
}

const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}\n… [${text.length - limit} more characters]` : text);

function parseStatus(porcelain: string) {
  const files: Array<{ path: string; index: string; worktree: string }> = [];
  let branch = '';
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('## ')) branch = line.slice(3);
    else if (line.length > 3) files.push({ index: line[0]!, worktree: line[1]!, path: line.slice(3) });
  }
  return { branch, files };
}

const statusOutput = z.object({
  repositoryRoot: z.string(),
  branch: z.string(),
  clean: z.boolean(),
  staged: z.array(z.string()),
  modified: z.array(z.string()),
  untracked: z.array(z.string()),
  conflicted: z.array(z.string()),
});

async function status(ctx: ToolContext) {
  const root = await repositoryRoot(ctx);
  const { branch, files } = parseStatus((await git(ctx, ['status', '--porcelain=v1', '--branch', '--untracked-files=all'])).stdout);
  const conflicted = files.filter((f) => f.index === 'U' || f.worktree === 'U' || (f.index === 'A' && f.worktree === 'A') || (f.index === 'D' && f.worktree === 'D'));
  return {
    repositoryRoot: root,
    branch,
    clean: files.length === 0,
    staged: files.filter((f) => f.index !== ' ' && f.index !== '?' && !conflicted.includes(f)).map((f) => f.path).slice(0, 300),
    modified: files.filter((f) => f.worktree !== ' ' && f.worktree !== '?' && !conflicted.includes(f)).map((f) => f.path).slice(0, 300),
    untracked: files.filter((f) => f.index === '?').map((f) => f.path).slice(0, 300),
    conflicted: conflicted.map((f) => f.path),
  };
}

const read = { execution: 'verified_process' as const, category: 'read' as const, sideEffect: 'read' as const, platforms: ALL, timeoutMs: 40_000, network: false, resources: { cpu: 'low' as const }, needsWorkspace: true, onError: 'report' as const };
const write = { ...read, category: 'workspace_write' as const, sideEffect: 'write' as const };

export const gitTools: ToolSpec[] = [
  {
    ...read,
    id: 'git_status',
    name: 'Git status',
    description: 'State of the git repository in the workspace: current branch, staged, modified, untracked and conflicted files. Run this before changing or committing anything.',
    input: z.object({}).strict(),
    output: statusOutput,
    run: async (_raw, ctx) => status(ctx),
  },
  {
    ...read,
    id: 'git_log',
    name: 'Git history',
    description: 'Recent commits of the repository (hash, date, author name, subject), optionally limited to one file.',
    input: z.object({ limit: z.number().int().min(1).max(100).default(15), path: z.string().max(1024).optional() }).strict(),
    output: z.object({ commits: z.array(z.object({ hash: z.string(), date: z.string(), author: z.string(), subject: z.string() })) }),
    run: async (raw, ctx) => {
      const a = raw as { limit: number; path?: string };
      await repositoryRoot(ctx);
      const paths = a.path ? await safePaths(ctx, [a.path]) : [];
      const result = await git(ctx, ['log', `--max-count=${a.limit}`, '--date=iso-strict', '--pretty=format:%h%x1f%ad%x1f%an%x1f%s', '--', ...paths], { allowFailure: true });
      // A repository without commits has no log; that is an empty history, not an error.
      if (result.exitCode !== 0 && !/does not have any commits|bad default revision|unknown revision/i.test(result.stderr)) throw new ToolError(`git failed: ${result.stderr.trim().slice(0, 300)}`, 'git_failed');
      const commits = result.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash = '', date = '', author = '', subject = ''] = line.split('\x1f');
          return { hash, date, author, subject: subject.slice(0, 200) };
        });
      return { commits };
    },
  },
  {
    ...read,
    id: 'git_diff',
    name: 'Git diff',
    description: 'Changes in the repository as a unified diff. staged: false shows changes not yet staged; staged: true shows what the next commit would contain. Optionally limited to some paths.',
    input: z.object({ staged: z.boolean().default(false), paths: z.array(z.string().max(1024)).max(50).default([]), stat: z.boolean().default(false) }).strict(),
    output: z.object({ staged: z.boolean(), diff: z.string(), truncated: z.boolean() }),
    run: async (raw, ctx) => {
      const a = raw as { staged: boolean; paths: string[]; stat: boolean };
      await repositoryRoot(ctx);
      const paths = await safePaths(ctx, a.paths);
      const out = (await git(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...(a.staged ? ['--cached'] : []), ...(a.stat ? ['--stat'] : []), '--', ...paths])).stdout;
      return { staged: a.staged, diff: cut(out, 30_000), truncated: out.length > 30_000 };
    },
  },
  {
    ...read,
    id: 'git_branches',
    name: 'Git branches',
    description: 'Local branches of the repository and which one is checked out.',
    input: z.object({}).strict(),
    output: z.object({ current: z.string(), branches: z.array(z.string()) }),
    run: async (_raw, ctx) => {
      await repositoryRoot(ctx);
      const branches = (await git(ctx, ['branch', '--list', '--format=%(refname:short)'])).stdout.split('\n').map((b) => b.trim()).filter(Boolean);
      const current = (await git(ctx, ['branch', '--show-current'])).stdout.trim();
      return { current, branches: branches.slice(0, 300) };
    },
  },
  {
    ...write,
    id: 'git_create_branch',
    name: 'Create branch',
    description: 'Create a new local branch at the current commit and switch to it. Uncommitted changes are carried along untouched. Fails if the branch exists.',
    input: z.object({ name: refName }).strict(),
    output: z.object({ branch: z.string() }),
    preview: (raw) => ({ action: 'Create and switch to a local branch', resource: (raw as { name: string }).name, sideEffects: 'Creates a local branch. Nothing is sent anywhere and no file is changed.' }),
    run: async (raw, ctx) => {
      const { name } = raw as { name: string };
      await repositoryRoot(ctx);
      await git(ctx, ['switch', '--create', name]);
      return { branch: name };
    },
  },
  {
    ...write,
    id: 'git_stage',
    name: 'Stage files',
    description: 'Stage specific files for the next commit. Name each file; staging "everything" is not offered, so unrelated changes are never swept in.',
    input: z.object({ paths: z.array(z.string().min(1).max(1024)).min(1).max(100) }).strict(),
    output: z.object({ staged: z.array(z.string()) }),
    preview: (raw) => ({ action: 'Stage files for commit', resource: (raw as { paths: string[] }).paths.join(', '), sideEffects: 'Marks these files for the next local commit. Reversible; no file content changes.' }),
    run: async (raw, ctx) => {
      await repositoryRoot(ctx);
      const paths = await safePaths(ctx, (raw as { paths: string[] }).paths);
      if (paths.some((p) => p === '.' || p.endsWith('/'))) throw new ToolError('name the files to stage one by one', 'invalid_arguments');
      await git(ctx, ['add', '--', ...paths]);
      return { staged: (await status(ctx)).staged };
    },
  },
  {
    ...write,
    id: 'git_commit',
    name: 'Commit',
    description: 'Create a local commit from the staged files. Inspect git_diff with staged: true first. Refused when nothing is staged or when the staged changes contain something that looks like a credential. Never pushes.',
    input: z.object({ message: z.string().trim().min(3).max(2000) }).strict(),
    output: z.object({ hash: z.string(), branch: z.string(), files: z.array(z.string()) }),
    preview: async (raw, ctx) => {
      const staged = (await git(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'], { allowFailure: true })).stdout;
      return { action: 'Create a local commit', resource: (raw as { message: string }).message.split('\n')[0]!.slice(0, 120), diff: cut(staged, 20_000), sideEffects: 'Records the staged changes in the local repository. Nothing is pushed. Repository hooks are not run.' };
    },
    run: async (raw, ctx) => {
      const { message } = raw as { message: string };
      await repositoryRoot(ctx);
      const names = (await git(ctx, ['diff', '--cached', '--name-only'])).stdout.split('\n').filter(Boolean);
      if (names.length === 0) throw new ToolError('nothing is staged; stage the files to commit first', 'nothing_staged');
      const blocked = names.filter((n) => isProtectedPath(n));
      if (blocked.length > 0) throw new ToolError(`refusing to commit files that hold credentials: ${blocked.join(', ')}`, 'secret_in_commit');
      // Only what this commit ADDS is inspected; a secret already in history is not this commit's doing.
      const added = (await git(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0'])).stdout
        .split('\n')
        .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
        .join('\n');
      const secrets = detectSecrets(added);
      if (secrets.found) throw new ToolError(`refusing to commit: the staged changes contain what looks like a credential (${secrets.kinds.join(', ')}). Remove it and stage again.`, 'secret_in_commit');
      await git(ctx, ['commit', '--no-verify', '--no-gpg-sign', '-m', message]);
      const hash = (await git(ctx, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
      const branch = (await git(ctx, ['branch', '--show-current'])).stdout.trim();
      return { hash, branch, files: names.slice(0, 200) };
    },
  },
  {
    ...read,
    id: 'git_push',
    name: 'Push to remote',
    description: 'Send the current branch to its remote. High impact: publishes commits outside this computer. Always needs the user to approve this exact push. Force pushing is not offered.',
    input: z.object({ remote: refName.default('origin'), branch: refName }).strict(),
    output: z.object({ remote: z.string(), branch: z.string(), output: z.string() }),
    category: 'high_impact',
    sideEffect: 'external',
    network: true,
    timeoutMs: 125_000,
    preview: (raw) => {
      const a = raw as { remote: string; branch: string };
      return { action: 'Push commits to a remote repository', resource: `${a.remote} ${a.branch}`, command: ['git', 'push', a.remote, a.branch], sideEffects: 'Publishes your local commits to another machine. This cannot be undone from here. Uses your own git credentials.' };
    },
    run: async (raw, ctx) => {
      const a = raw as { remote: string; branch: string };
      await repositoryRoot(ctx);
      // The user's own credential helper is needed for a push; hooks stay disabled.
      const result = await runProcess('git', ['-c', `core.hooksPath=${os.devNull}`, '-c', 'protocol.ext.allow=never', 'push', '--no-verify', a.remote, `refs/heads/${a.branch}:refs/heads/${a.branch}`], { cwd: ctx.workspace!.rootPath, signal: ctx.signal, timeoutMs: 120_000, env: { GIT_TERMINAL_PROMPT: '0' } });
      if (result.exitCode !== 0) throw new ToolError(`git push failed: ${result.stderr.trim().slice(0, 400)}`, 'git_failed');
      return { remote: a.remote, branch: a.branch, output: cut((result.stderr || result.stdout).trim(), 2000) };
    },
  },
];
