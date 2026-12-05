import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutionRouter, ToolError, categoryOf, decide, grantableScopes, operationHash, type AnyTool, type Grant, type ToolContext } from '@cortexchat/agent';
import { closeProcessDatabase, resetProcessState } from '../processState';

// Regression for a confirmed defect: artifact_create wrote a file while classified "read",
// so it ran without the user being asked. Creating, exporting and replacing are separate permissions.
describe('artifact and finance tools: permission classification', () => {
  let dir: string;
  let ws: string;
  let tools: Map<string, AnyTool>;
  let taskId = 'task-1';
  const saved = { ...process.env };
  const base = { allowedTools: 'all' as const, approvedOnce: new Set<string>(), grants: [] as Grant[] };
  const ctx = (patch: Record<string, unknown> = {}): ToolContext =>
    ({ taskId, workspace: { id: 'ws-1', name: 'w', rootPath: ws, readOnly: false, allowedCommands: [] }, signal: new AbortController().signal, offline: false, platform: process.platform, exec: new ExecutionRouter(), tainted: false, internet: false, scope: { collectionIds: [], temporary: false }, ...patch }) as ToolContext;
  const parse = (id: string, raw: unknown) => tools.get(id)!.input.parse(raw);
  const spec = { kind: 'text', content: 'hello' };
  const createArgs = () => parse('artifact_create', { filename: 'note.txt', format: 'txt', spec });

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-apptools-')));
    ws = path.join(dir, 'ws');
    mkdirSync(ws);
    mkdirSync(path.join(dir, 'data'));
    process.env.DATABASE_PATH = path.join(dir, 'data', 'a.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    resetProcessState();
    const { applicationTools } = await import('../appTools');
    tools = new Map(applicationTools().map((t) => [t.id, t]));
    const { getAgentStore } = await import('../agents');
    const { PROFILES } = await import('@cortexchat/agent');
    taskId = getAgentStore().createTask({ objective: 'make a file', profile: 'coding', budget: { ...PROFILES.coding.budget } }).id;
  });
  afterAll(() => {
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('artifact_create is a write in app storage: never "read", asks the first time', () => {
    const tool = tools.get('artifact_create')!;
    expect(categoryOf(tool, createArgs(), ctx())).toBe('app_write');
    expect(tool.sideEffect).toBe('write');
    expect(decide({ ...base, tool, args: createArgs(), ctx: ctx() })).toMatchObject({ decision: 'ask', category: 'app_write' });
    expect(decide({ ...base, tool, args: createArgs(), ctx: ctx({ workspace: undefined }) })).toMatchObject({ decision: 'ask', category: 'app_write' });
    expect(grantableScopes('app_write')).toEqual(['once', 'task']);
  });

  it('a task permission covers later creations in that task only, and outside content voids it', () => {
    const tool = tools.get('artifact_create')!;
    const grant: Grant = { id: 'g', scope: 'task', taskId, toolId: 'artifact_create', category: 'app_write' };
    const other = parse('artifact_create', { filename: 'other.txt', format: 'txt', spec });
    expect(decide({ ...base, grants: [grant], tool, args: other, ctx: ctx() })).toMatchObject({ decision: 'allow', via: 'grant' });
    expect(decide({ ...base, grants: [grant], tool, args: other, ctx: ctx({ taskId: 'task-2' }) })).toMatchObject({ decision: 'ask' });
    expect(decide({ ...base, grants: [grant], tool, args: other, ctx: ctx({ tainted: true }) })).toMatchObject({ decision: 'ask', category: 'app_write' });
    // The permission to create files in the app never reaches the export tool.
    const exp = tools.get('artifact_export')!;
    expect(decide({ ...base, grants: [{ ...grant, toolId: 'artifact_export' }], tool: exp, args: parse('artifact_export', { artifactId: 'x', path: 'a.txt' }), ctx: ctx() })).toMatchObject({ decision: 'ask', category: 'workspace_write' });
  });

  it('export: a new file is a workspace write, replacing a file is high impact and never pre-approved', async () => {
    const exp = tools.get('artifact_export')!;
    const created = (await tools.get('artifact_create')!.run(createArgs(), ctx())) as { artifactId: string };
    const fresh = parse('artifact_export', { artifactId: created.artifactId, path: 'out/note.txt' });
    const replace = parse('artifact_export', { artifactId: created.artifactId, path: 'out/note.txt', overwrite: true });
    expect(categoryOf(exp, fresh, ctx())).toBe('workspace_write');
    expect(categoryOf(exp, replace, ctx())).toBe('high_impact');
    expect(grantableScopes('high_impact')).toEqual(['once']);
    expect(decide({ ...base, tool: exp, args: fresh, ctx: ctx() })).toMatchObject({ decision: 'ask', category: 'workspace_write' });
    expect(decide({ ...base, tool: exp, args: fresh, ctx: ctx({ workspace: undefined }) })).toMatchObject({ decision: 'deny', code: 'no_workspace' });
    expect(decide({ ...base, tool: exp, args: fresh, ctx: ctx({ workspace: { id: 'ws-1', name: 'w', rootPath: ws, readOnly: true, allowedCommands: [] } }) })).toMatchObject({ decision: 'deny', code: 'read_only_workspace' });

    // Standing permissions of any scope never cover a replacement; an approval of the new-file operation does not either.
    const grants: Grant[] = [
      { id: 'g1', scope: 'task', taskId, toolId: 'artifact_export', category: 'workspace_write' },
      { id: 'g2', scope: 'workspace', workspaceId: 'ws-1', toolId: 'artifact_export', category: 'workspace_write' },
    ];
    expect(decide({ ...base, grants, tool: exp, args: fresh, ctx: ctx() })).toMatchObject({ decision: 'allow', via: 'grant' });
    expect(decide({ ...base, grants, tool: exp, args: fresh, ctx: ctx({ tainted: true }) })).toMatchObject({ decision: 'ask' });
    expect(decide({ ...base, grants, approvedOnce: new Set([operationHash('artifact_export', fresh, 'ws-1')]), tool: exp, args: replace, ctx: ctx() })).toMatchObject({ decision: 'ask', category: 'high_impact' });
    expect(decide({ ...base, approvedOnce: new Set([operationHash('artifact_export', replace, 'ws-1')]), tool: exp, args: replace, ctx: ctx() })).toMatchObject({ decision: 'allow', via: 'approval' });

    // Behaviour: creates, refuses to replace without overwrite, replaces with it.
    const first = (await exp.run(fresh, ctx())) as { created: boolean; path: string };
    // The workspace guard reports relative paths with forward slashes on every system.
    expect(first).toMatchObject({ created: true, path: 'out/note.txt' });
    expect(readFileSync(path.join(ws, 'out', 'note.txt'), 'utf8')).toContain('hello');
    writeFileSync(path.join(ws, 'out', 'note.txt'), 'the user changed this');
    await expect(exp.run(fresh, ctx())).rejects.toMatchObject({ code: 'already_exists' });
    expect(readFileSync(path.join(ws, 'out', 'note.txt'), 'utf8')).toBe('the user changed this');
    expect(await exp.run(replace, ctx())).toMatchObject({ created: false });
    expect(readFileSync(path.join(ws, 'out', 'note.txt'), 'utf8')).toContain('hello');
  });

  it('export stays inside the workspace, keeps the real extension, and only copies files of this task', async () => {
    const exp = tools.get('artifact_export')!;
    const created = (await tools.get('artifact_create')!.run(createArgs(), ctx())) as { artifactId: string };
    for (const bad of ['../escape.txt', path.join(dir, 'abs.txt'), '.git/hooks/x.txt']) {
      await expect(exp.run(parse('artifact_export', { artifactId: created.artifactId, path: bad }), ctx()), bad).rejects.toBeInstanceOf(ToolError);
    }
    expect(existsSync(path.join(dir, 'escape.txt'))).toBe(false);
    expect(existsSync(path.join(dir, 'abs.txt'))).toBe(false);
    await expect(exp.run(parse('artifact_export', { artifactId: created.artifactId, path: 'run.bat' }), ctx())).rejects.toMatchObject({ code: 'invalid_arguments' });
    await expect(exp.run(parse('artifact_export', { artifactId: created.artifactId, path: 'b.txt' }), ctx({ taskId: 'someone-else' }))).rejects.toMatchObject({ code: 'not_found' });
    expect(existsSync(path.join(ws, 'b.txt'))).toBe(false);
  });

  it('no application tool starts a program or opens a file externally', () => {
    for (const tool of tools.values()) {
      expect(tool.execution, tool.id).toBeUndefined();
      expect(tool.sideEffect, tool.id).not.toBe('execute');
    }
    expect([...tools.keys()].filter((id) => /open|launch|exec|run/.test(id))).toEqual([]);
  });

  it('finance_calc is a pure calculation: read, no side effect, validated, with the not-advice note', async () => {
    const tool = tools.get('finance_calc')!;
    const a = parse('finance_calc', { request: { operation: 'add_vat', net: '100', ratePercent: 24 } });
    expect(categoryOf(tool, a, ctx())).toBe('read');
    expect(tool.sideEffect).toBe('none');
    const result = (await tool.run(a, ctx())) as { values: Record<string, string>; note: { en: string; et: string } };
    expect(result.values).toEqual({ net: '100.00', vat: '24.00', gross: '124.00' });
    expect(result.note.en).toMatch(/not financial/);
    expect(result.note.et).toMatch(/mitte finants/);
    expect(() => tool.output.parse(result)).not.toThrow();
    await expect(tool.run(parse('finance_calc', { request: { operation: 'add_vat', net: 'lots', ratePercent: 24 } }), ctx())).rejects.toMatchObject({ code: 'invalid_request' });
    expect(() => parse('finance_calc', { request: {}, extra: 1 })).toThrow();
  });
});

describe('POST /api/analysis/finance', () => {
  const post = async (body: unknown) => {
    const { POST } = await import('../../../app/api/analysis/finance/route');
    return POST(new Request('http://127.0.0.1:3000/api/analysis/finance', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  };

  it('computes exactly and returns the note in both languages', async () => {
    const res = await post({ request: { operation: 'loan_payment', principal: '10000', annualRatePercent: '6', payments: 12 } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { values: Record<string, string>; note: { en: string; et: string } };
    expect(json.values.payment).toBe('860.66');
    expect(json.values.totalPaid).toBe('10327.92');
    expect(json.note.en).toMatch(/not financial/);
    expect(json.note.et).toMatch(/mitte finants/);
  });

  it('refuses malformed input with a readable reason', async () => {
    expect((await post({ request: { operation: 'add_vat', net: 'x', ratePercent: 24 } })).status).toBe(422);
    expect((await post({ request: { operation: 'nope' } })).status).toBe(422);
    expect((await post({ request: { operation: 'add_vat', net: 1, ratePercent: 24 }, extra: 1 })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
  });
});
