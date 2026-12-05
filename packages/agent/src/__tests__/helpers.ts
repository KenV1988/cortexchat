import { ExecutionRouter } from '../execution.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, type Db } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createBuiltinRegistry } from '../builtin.js';
import { PROFILES } from '../profiles.js';
import { AgentRunner, answerApproval, type ModelReply, type ModelRequest, type ResolvedModel, type RunnerDeps } from '../runner.js';
import { AgentStore } from '../taskStore.js';
import type { ToolContext, Workspace } from '../types.js';

/**
 * File symbolic links need Developer Mode or administrator rights on Windows, which tests never change.
 * Tests that need one are skipped only where it cannot be made; directory links use a junction on
 * Windows (no rights needed), so the link checks still run there.
 */
export const canLinkFiles = (() => {
  const probe = mkdtempSync(path.join(tmpdir(), 'cortexchat-linkprobe-'));
  try {
    writeFileSync(path.join(probe, 'a'), 'a');
    symlinkSync(path.join(probe, 'a'), path.join(probe, 'b'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();
export const DIR_LINK = process.platform === 'win32' ? 'junction' : 'dir';

const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));

export function createTestDb(): { db: Db; close(): void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-agent-test-'));
  const ctx = createDb(path.join(dir, 'test.sqlite'));
  migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  return {
    db: ctx.db,
    close() {
      ctx.sqlite.close();
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A disposable directory with the given files. Canonical path, so it compares equal to what the guard resolves. */
export function tempDir(files: Record<string, string> = {}): { root: string; cleanup(): void } {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-ws-')));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

export function workspaceOf(root: string, patch: Partial<Workspace> = {}): Workspace {
  return { id: 'ws-1', name: 'test', rootPath: root, readOnly: false, allowedCommands: [], ...patch };
}

/** One router for the tests: probes the machine's isolation once. */
export const testExec = new ExecutionRouter();

export function ctxOf(workspace?: Workspace, patch: Partial<ToolContext> = {}): ToolContext {
  return { taskId: 'task-1', ...(workspace ? { workspace } : {}), signal: new AbortController().signal, offline: false, platform: process.platform, exec: testExec, tainted: false, internet: false, ...patch } as ToolContext;
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
}

/** A disposable Git repository with one commit. */
export function tempRepo(files: Record<string, string>): { root: string; cleanup(): void } {
  const dir = tempDir(files);
  git(dir.root, 'init', '-q');
  git(dir.root, 'add', '-A');
  git(dir.root, 'commit', '-q', '-m', 'initial');
  return dir;
}

export type Scripted = ModelReply | ((request: ModelRequest, index: number) => ModelReply);

/** A model that replies from a script. It is a test double: it says nothing about what a real model would do. */
export function scriptedModel(script: Scripted[], options: { nativeTools?: boolean; contextWindow?: number } = {}): ResolvedModel & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    id: 'scripted',
    contextWindow: options.contextWindow ?? 8192,
    nativeTools: options.nativeTools ?? true,
    requests,
    async call(request) {
      const index = requests.length;
      requests.push(request);
      const next = script[index];
      if (!next) return { text: 'Done.', toolCalls: [] };
      return typeof next === 'function' ? next(request, index) : next;
    },
  };
}

export const call = (name: string, args: Record<string, unknown> = {}): ModelReply => ({ text: '', toolCalls: [{ name, arguments: args }] });
export const say = (text: string): ModelReply => ({ text, toolCalls: [] });

export function harness(options: { files?: Record<string, string>; repo?: boolean; script?: Scripted[]; nativeTools?: boolean; offline?: boolean; deps?: Partial<RunnerDeps>; noWorkspace?: boolean } = {}) {
  const t = createTestDb();
  const dir = options.repo ? tempRepo(options.files ?? { 'README.md': '# test\n' }) : tempDir(options.files ?? {});
  const store = new AgentStore(t.db);
  const registry = createBuiltinRegistry();
  const workspace = options.noWorkspace ? undefined : store.createWorkspace({ name: 'test', rootPath: dir.root });
  const model = scriptedModel(options.script ?? [], { ...(options.nativeTools !== undefined ? { nativeTools: options.nativeTools } : {}) });
  let offline = options.offline ?? false;
  const runner = new AgentRunner({ store, registry, resolveModel: async () => model, offline: () => offline, exec: testExec, ...options.deps } as RunnerDeps);
  const create = (objective: string, profile: keyof typeof PROFILES = 'coding', budget = PROFILES[profile].budget) => store.createTask({ objective, profile, budget, ...(workspace ? { workspaceId: workspace.id } : {}) });
  const run = (taskId: string, signal: AbortSignal = new AbortController().signal) => runner.run(taskId, signal);
  /** Answers every pending approval and continues, until the task stops asking. */
  const runApproving = async (taskId: string, decision: 'approved' | 'denied' = 'approved', scope: 'once' | 'task' | 'workspace' = 'once') => {
    let task = await run(taskId);
    for (let i = 0; i < 40 && task.state === 'WAITING_FOR_PERMISSION'; i++) {
      for (const a of store.listApprovals({ taskId, status: 'pending' })) answerApproval(store, registry, a.id, decision, scope);
      task = await run(taskId);
    }
    return task;
  };
  return {
    store,
    registry,
    runner,
    model,
    workspace,
    root: dir.root,
    create,
    run,
    runApproving,
    setOffline: (v: boolean) => {
      offline = v;
    },
    close() {
      t.close();
      dir.cleanup();
    },
  };
}
