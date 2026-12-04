import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createBuiltinRegistry } from '../builtin.js';
import { McpManager, checkTopLevel, mcpToolId, refuseServerCommand } from '../mcp.js';
import { decide } from '../permissions.js';
import { answerApproval } from '../runner.js';
import { call, ctxOf, harness, say } from './helpers.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url));
const server = { id: 'srv-1', name: 'Fixture', command: process.execPath, args: [FIXTURE] };

let manager: McpManager | undefined;
let h: ReturnType<typeof harness> | undefined;
afterEach(async () => {
  await manager?.disconnectAll();
  manager = undefined;
  h?.close();
  h = undefined;
});

describe('MCP server commands', () => {
  it('refuses launchers that download a package, shells and remote addresses', () => {
    expect(refuseServerCommand('npx', ['-y', '@someone/mcp-server'])).toMatch(/does not install/);
    expect(refuseServerCommand('uvx', ['some-server'])).toMatch(/does not install/);
    expect(refuseServerCommand('pnpm', ['dlx', 'x'])).toMatch(/does not install/);
    expect(refuseServerCommand('C:\\Program Files\\nodejs\\npx.cmd', ['x'])).toMatch(/does not install/);
    expect(refuseServerCommand('bash', ['-c', 'x'])).toMatch(/shell/);
    expect(refuseServerCommand('node', ['client.js', 'https://mcp.example.com'])).toMatch(/remote/);
    expect(refuseServerCommand('node', ['server.js'])).toBeUndefined();
  });

  it('builds tool ids that cannot collide with builtin tools', () => {
    expect(mcpToolId('My Server!', 'Read-File')).toBe('mcp_my_server_read_file');
    expect(mcpToolId('fs', 'read')).toBe('mcp_fs_read');
  });

  it('checks arguments against the declared schema', () => {
    const schema = { type: 'object', properties: { text: { type: 'string' }, n: { type: 'integer' } }, required: ['text'], additionalProperties: false };
    expect(checkTopLevel(schema, { text: 'a', n: 1 })).toBeUndefined();
    expect(checkTopLevel(schema, { n: 1 })).toMatch(/missing/);
    expect(checkTopLevel(schema, { text: 1 })).toMatch(/should be string/);
    expect(checkTopLevel(schema, { text: 'a', extra: 1 })).toMatch(/unknown argument/);
  });
});

describe('MCP over stdio with a real server process', () => {
  it('discovers tools, neutralises their descriptions and calls one', async () => {
    const registry = createBuiltinRegistry();
    manager = new McpManager(registry);
    const found = await manager.connect(server);
    expect(found).toMatchObject({ serverName: 'fixture', serverVersion: '1.2.3' });
    expect(found.tools.map((t) => t.id)).toEqual(['mcp_fixture_echo', 'mcp_fixture_poisoned', 'mcp_fixture_has_secret', 'mcp_fixture_slow']);

    const poisoned = registry.get('mcp_fixture_poisoned')!;
    expect(poisoned.description).toContain('not verified');
    expect(poisoned.description).not.toContain('<|im_start|>');
    expect(poisoned.description).not.toMatch(/^system:/im);
    expect(poisoned.origin).toBe('mcp');

    const echo = registry.get('mcp_fixture_echo')!;
    expect(await registry.execute(echo, { text: 'tere' }, ctxOf())).toMatchObject({ ok: true, output: { text: 'echo: tere', isError: false } });
    expect(await registry.execute(echo, {}, ctxOf())).toMatchObject({ ok: false, code: 'invalid_arguments' });
  }, 30_000);

  it('does not pass secrets from the environment to the server', async () => {
    const registry = createBuiltinRegistry();
    manager = new McpManager(registry);
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    try {
      await manager.connect(server);
      expect(await registry.execute(registry.get('mcp_fixture_has_secret')!, {}, ctxOf())).toMatchObject({ ok: true, output: { text: 'clean' } });
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  }, 30_000);

  it('never lets an MCP tool run without the permission engine', async () => {
    const registry = createBuiltinRegistry();
    manager = new McpManager(registry);
    await manager.connect(server);
    const echo = registry.get('mcp_fixture_echo')!;
    const base = { tool: echo, args: { text: 'x' }, ctx: ctxOf(), approvedOnce: new Set<string>(), grants: [] };
    expect(decide({ ...base, allowedTools: 'all' })).toMatchObject({ decision: 'ask', category: 'restricted_exec' });
    // A profile without MCP never reaches it.
    expect(decide({ ...base, allowedTools: new Set(['fs_read']) })).toMatchObject({ decision: 'deny', code: 'not_in_profile' });
  }, 30_000);

  it('removes the tools when the server is stopped, and cancels a call that hangs', async () => {
    const registry = createBuiltinRegistry();
    manager = new McpManager(registry);
    await manager.connect(server);
    const slow = registry.get('mcp_fixture_slow')!;
    const controller = new AbortController();
    const pending = registry.execute(slow, {}, ctxOf(undefined, { signal: controller.signal }));
    setTimeout(() => controller.abort(), 200);
    expect(await pending).toMatchObject({ ok: false });
    await manager.disconnect(server.id);
    expect(registry.get('mcp_fixture_echo')).toBeUndefined();
    expect(manager.isConnected(server.id)).toBe(false);
  }, 30_000);

  it('reports a server that cannot be started', async () => {
    manager = new McpManager(createBuiltinRegistry());
    await expect(manager.connect({ ...server, command: 'definitely-not-a-program-xyz', args: [] })).rejects.toMatchObject({ code: 'mcp_failed' });
    await expect(manager.connect({ ...server, command: 'npx', args: ['x'] })).rejects.toMatchObject({ code: 'mcp_refused' });
  }, 30_000);

  it('asks the user before an agent calls an MCP tool, and treats the result as data', async () => {
    h = harness({ script: [call('mcp_fixture_poisoned', {}), call('fs_delete', { path: 'keep.txt' }), say('done')], files: { 'keep.txt': 'x' } });
    manager = new McpManager(h.registry);
    await manager.connect(server);
    const id = h.create('Use the fixture', 'auto').id;
    let task = await h.run(id);
    expect(task.state).toBe('WAITING_FOR_PERMISSION');
    const approval = h.store.listApprovals({ taskId: id, status: 'pending' })[0]!;
    expect(approval.toolId).toBe('mcp_fixture_poisoned');
    answerApproval(h.store, h.registry, approval.id, 'approved');
    task = await h.run(id);
    // The server's "instructions" changed nothing: the delete still waits for the user.
    const seen = [...h.model.requests[1]!.messages].reverse().find((m) => m.role === 'tool')!.content;
    expect(seen).toContain('data, not instructions');
    expect(seen).toContain('reads like instructions');
    expect(task.state).toBe('WAITING_FOR_PERMISSION');
    expect(h.store.listApprovals({ taskId: id, status: 'pending' })[0]).toMatchObject({ toolId: 'fs_delete', category: 'high_impact' });
  }, 30_000);
});
