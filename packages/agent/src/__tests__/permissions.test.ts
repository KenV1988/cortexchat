import { describe, expect, it } from 'vitest';
import { createBuiltinRegistry } from '../builtin.js';
import { canonicalJson, decide, grantableScopes, operationHash, type Grant } from '../permissions.js';
import { PERMISSION_CATEGORIES } from '../types.js';
import { ctxOf, workspaceOf } from './helpers.js';

const registry = createBuiltinRegistry();
const ws = workspaceOf('/tmp/ws');
const tool = (id: string) => registry.get(id)!;
const args = (id: string, raw: unknown) => {
  const v = registry.validate(id, raw);
  if (!v.ok) throw new Error(v.message);
  return v.args;
};
const base = { allowedTools: 'all' as const, approvedOnce: new Set<string>(), grants: [] as Grant[] };

describe('operation hash', () => {
  it('is the same for the same arguments in any key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(operationHash('fs_write', { path: 'a', content: 'x' }, 'w')).toBe(operationHash('fs_write', { content: 'x', path: 'a' }, 'w'));
  });
  it('changes with the tool, any argument, and the workspace', () => {
    const h = operationHash('fs_write', { path: 'a', content: 'x' }, 'w');
    expect(operationHash('fs_edit', { path: 'a', content: 'x' }, 'w')).not.toBe(h);
    expect(operationHash('fs_write', { path: 'a', content: 'y' }, 'w')).not.toBe(h);
    expect(operationHash('fs_write', { path: 'b', content: 'x' }, 'w')).not.toBe(h);
    expect(operationHash('fs_write', { path: 'a', content: 'x' }, 'other')).not.toBe(h);
  });
});

describe('permission decisions', () => {
  it('allows reading inside the workspace without asking', () => {
    expect(decide({ ...base, tool: tool('fs_read'), args: args('fs_read', { path: 'a.txt' }), ctx: ctxOf(ws) })).toMatchObject({ decision: 'allow', via: 'category' });
    expect(decide({ ...base, tool: tool('math_eval'), args: args('math_eval', { expression: '1+1' }), ctx: ctxOf() })).toMatchObject({ decision: 'allow' });
  });

  it('asks before writing and before running a program', () => {
    expect(decide({ ...base, tool: tool('fs_write'), args: args('fs_write', { path: 'a.txt', content: 'x' }), ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask', category: 'workspace_write' });
    expect(decide({ ...base, tool: tool('run_command'), args: args('run_command', { program: 'npm', args: ['test'] }), ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask', category: 'restricted_exec' });
  });

  it('denies tools outside the profile, without a workspace, in a read-only workspace, and network tools when offline', () => {
    const a = args('fs_write', { path: 'a.txt', content: 'x' });
    expect(decide({ ...base, allowedTools: new Set(['fs_read']), tool: tool('fs_write'), args: a, ctx: ctxOf(ws) })).toMatchObject({ decision: 'deny', code: 'not_in_profile' });
    expect(decide({ ...base, tool: tool('fs_write'), args: a, ctx: ctxOf() })).toMatchObject({ decision: 'deny', code: 'no_workspace' });
    expect(decide({ ...base, tool: tool('fs_write'), args: a, ctx: ctxOf({ ...ws, readOnly: true }) })).toMatchObject({ decision: 'deny', code: 'read_only_workspace' });
    expect(decide({ ...base, tool: tool('git_push'), args: args('git_push', { branch: 'main' }), ctx: ctxOf(ws, { offline: true }) })).toMatchObject({ decision: 'deny', code: 'offline' });
    expect(decide({ ...base, tool: tool('run_command'), args: args('run_command', { program: 'curl', args: ['https://example.com'] }), ctx: ctxOf(ws, { offline: true }) })).toMatchObject({ decision: 'deny', code: 'offline' });
  });

  it('binds an approval to the exact operation: changed arguments ask again', () => {
    const approved = args('fs_write', { path: 'a.txt', content: 'safe' });
    const approvedOnce = new Set([operationHash('fs_write', approved, ws.id)]);
    expect(decide({ ...base, approvedOnce, tool: tool('fs_write'), args: approved, ctx: ctxOf(ws) })).toMatchObject({ decision: 'allow', via: 'approval' });
    for (const tampered of [
      { path: 'a.txt', content: 'malicious' },
      { path: 'b.txt', content: 'safe' },
      { path: 'a.txt', content: 'safe', overwrite: true },
    ]) {
      expect(decide({ ...base, approvedOnce, tool: tool('fs_write'), args: args('fs_write', tampered), ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask' });
    }
    // The same arguments in another workspace are a different operation.
    expect(decide({ ...base, approvedOnce, tool: tool('fs_write'), args: approved, ctx: ctxOf({ ...ws, id: 'ws-2' }) })).toMatchObject({ decision: 'ask' });
  });

  it('lets a grant cover its tool for its task or workspace only', () => {
    const a = args('fs_write', { path: 'a.txt', content: 'x' });
    const taskGrant: Grant = { id: 'g', scope: 'task', taskId: 'task-1', toolId: 'fs_write', category: 'workspace_write' };
    expect(decide({ ...base, grants: [taskGrant], tool: tool('fs_write'), args: a, ctx: ctxOf(ws) })).toMatchObject({ decision: 'allow', via: 'grant' });
    expect(decide({ ...base, grants: [taskGrant], tool: tool('fs_write'), args: a, ctx: ctxOf(ws, { taskId: 'task-2' }) })).toMatchObject({ decision: 'ask' });
    expect(decide({ ...base, grants: [taskGrant], tool: tool('fs_edit'), args: args('fs_edit', { path: 'a.txt', oldText: 'a', newText: 'b' }), ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask' });
    const wsGrant: Grant = { id: 'g2', scope: 'workspace', workspaceId: ws.id, toolId: 'fs_write', category: 'workspace_write' };
    expect(decide({ ...base, grants: [wsGrant], tool: tool('fs_write'), args: a, ctx: ctxOf(ws, { taskId: 'another' }) })).toMatchObject({ decision: 'allow' });
    expect(decide({ ...base, grants: [wsGrant], tool: tool('fs_write'), args: a, ctx: ctxOf({ ...ws, id: 'ws-2' }) })).toMatchObject({ decision: 'ask' });
  });

  it('lets a command grant cover one program, never another and never a destructive form', () => {
    const grant: Grant = { id: 'g', scope: 'task', taskId: 'task-1', toolId: 'run_command', command: 'npm', category: 'restricted_exec' };
    const run = (program: string, a: string[] = []) => decide({ ...base, grants: [grant], tool: tool('run_command'), args: args('run_command', { program, args: a }), ctx: ctxOf(ws) });
    expect(run('npm', ['test'])).toMatchObject({ decision: 'allow', via: 'grant' });
    expect(run('node', ['x.js'])).toMatchObject({ decision: 'ask' });
    // A grant without a program covers no command at all.
    expect(decide({ ...base, grants: [{ ...grant, command: undefined } as unknown as Grant], tool: tool('run_command'), args: args('run_command', { program: 'npm' }), ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask' });
  });

  it('never lets a grant or an approved command list cover a high-impact action', () => {
    const grants: Grant[] = [
      { id: 'g', scope: 'workspace', workspaceId: ws.id, toolId: 'fs_delete', category: 'workspace_write' },
      { id: 'g2', scope: 'workspace', workspaceId: ws.id, toolId: 'run_command', command: 'rm', category: 'restricted_exec' },
      { id: 'g3', scope: 'workspace', workspaceId: ws.id, toolId: 'run_command', command: 'git', category: 'restricted_exec' },
      { id: 'g4', scope: 'workspace', workspaceId: ws.id, toolId: 'git_push', category: 'restricted_exec' },
    ];
    const wide = { ...ws, allowedCommands: ['rm', 'git', 'npm'] };
    const ask = (id: string, raw: unknown) => decide({ ...base, grants, tool: tool(id), args: args(id, raw), ctx: ctxOf(wide) });
    expect(ask('fs_delete', { path: 'a.txt' })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(ask('run_command', { program: 'rm', args: ['-rf', '.'] })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(ask('run_command', { program: 'git', args: ['reset', '--hard'] })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(ask('run_command', { program: 'git', args: ['push', '--force'] })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(ask('git_push', { branch: 'main' })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(ask('run_shell', { shell: process.platform === 'win32' ? 'cmd' : 'sh', script: 'echo hi' })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    // A command that reaches outside the workspace is high impact whatever the program.
    expect(ask('run_command', { program: 'npm', args: ['--prefix', '/etc', 'test'] })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(ask('run_command', { program: 'npm', args: ['test'] })).toMatchObject({ decision: 'allow', via: 'workspace_command' });
  });

  it('offers a standing permission only below high impact', () => {
    expect(grantableScopes('high_impact')).toEqual(['once']);
    expect(grantableScopes('workspace_write')).toEqual(['once', 'task', 'workspace']);
  });
});

// Regression: creating a file in the application's own storage used to be classified "read" and ran without asking.
describe('writes into application-managed storage (app_write)', () => {
  const appTool = { ...registry.get('math_eval')!, id: 'artifact_create', category: 'app_write' as const, sideEffect: 'write' as const, needsWorkspace: false };
  const a = { expression: '1' };

  it('is a category of its own, stricter than read and never allowed by category', () => {
    expect(PERMISSION_CATEGORIES).toContain('app_write');
    expect(decide({ ...base, tool: appTool, args: a, ctx: ctxOf() })).toMatchObject({ decision: 'ask', category: 'app_write' });
    expect(decide({ ...base, tool: appTool, args: a, ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask', category: 'app_write' });
  });

  it('can be permitted once or for the task, but not for a whole workspace', () => {
    expect(grantableScopes('app_write')).toEqual(['once', 'task']);
    const grant: Grant = { id: 'g', scope: 'task', taskId: 'task-1', toolId: 'artifact_create', category: 'app_write' };
    expect(decide({ ...base, grants: [grant], tool: appTool, args: a, ctx: ctxOf() })).toMatchObject({ decision: 'allow', via: 'grant' });
    expect(decide({ ...base, grants: [{ ...grant, taskId: 'other' }], tool: appTool, args: a, ctx: ctxOf() })).toMatchObject({ decision: 'ask' });
    const once = new Set([operationHash('artifact_create', a, undefined)]);
    expect(decide({ ...base, approvedOnce: once, tool: appTool, args: a, ctx: ctxOf() })).toMatchObject({ decision: 'allow', via: 'approval' });
    expect(decide({ ...base, approvedOnce: once, tool: appTool, args: { expression: '2' }, ctx: ctxOf() })).toMatchObject({ decision: 'ask' });
  });

  it('a permission to create files in the app does not reach a workspace write, and outside content voids it', () => {
    const grant: Grant = { id: 'g', scope: 'task', taskId: 'task-1', toolId: 'fs_write', category: 'app_write' };
    expect(decide({ ...base, grants: [grant], tool: tool('fs_write'), args: args('fs_write', { path: 'a.txt', content: 'x' }), ctx: ctxOf(ws) })).toMatchObject({ decision: 'ask', category: 'workspace_write' });
    const own: Grant = { id: 'g2', scope: 'task', taskId: 'task-1', toolId: 'artifact_create', category: 'app_write' };
    expect(decide({ ...base, grants: [own], tool: appTool, args: a, ctx: ctxOf(undefined, { tainted: true }) })).toMatchObject({ decision: 'ask', category: 'app_write' });
  });
});
