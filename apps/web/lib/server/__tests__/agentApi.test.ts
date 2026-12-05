import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// How the web application wires agent tasks: what a task may be created
// with, what the browser is shown, and what happens to tasks when the
// conversation they belong to goes away. No model is involved: no task in
// this file is started (creating one only queues it; the queue finds no
// model and fails the task, which is itself asserted below).
describe('agent tasks in the web application', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-agentapi-')));
    mkdirSync(path.join(dir, 'data'));
    mkdirSync(path.join(dir, 'work'));
    process.env.DATABASE_PATH = path.join(dir, 'data', 'a.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    // Nothing answers here, so no runtime and no model exist for this process.
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    delete process.env.CORTEXCHAT_LOCAL_ONLY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    resetProcessState();
  });
  afterAll(() => {
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const waitForRest = async (id: string) => {
    const { getAgentStore, isTaskActive } = await import('../agents');
    for (let i = 0; i < 200 && (isTaskActive(id) || getAgentStore().getTask(id)?.state === 'CREATED'); i++) await new Promise((r) => setTimeout(r, 25));
    return getAgentStore().getTask(id)!;
  };

  it('the application data folder is protected from becoming a workspace', async () => {
    const { validateWorkspaceRoot } = await import('@cortexchat/agent');
    const { protectedDirectories } = await import('../agents');
    expect(protectedDirectories()).toEqual([path.join(dir, 'data')]);
    expect((await validateWorkspaceRoot(path.join(dir, 'data'), { protectedDirs: protectedDirectories() })).ok).toBe(false);
    expect((await validateWorkspaceRoot(dir, { protectedDirs: protectedDirectories() })).ok).toBe(false); // contains the data folder
    expect((await validateWorkspaceRoot(path.join(dir, 'work'), { protectedDirs: protectedDirectories() })).ok).toBe(true);
  });

  it('refuses a task that refers to something that does not exist', async () => {
    const { createTask } = await import('../agentApi');
    expect(() => createTask({ objective: 'do something', workspaceId: 'nope' })).toThrow(/workspace not found/);
    expect(() => createTask({ objective: 'do something', projectId: 'nope' })).toThrow(/project not found/);
    expect(() => createTask({ objective: 'do something', conversationId: 'nope' })).toThrow(/conversation not found/);
  });

  it('never shows the browser the raw record that is fed back to the model', async () => {
    const { createTask, presentTask } = await import('../agentApi');
    const task = createTask({ objective: 'What is 2 + 2?' });
    const shown = presentTask(task) as Record<string, unknown>;
    expect(shown.checkpoint).toBeUndefined();
    expect(shown.objective).toBe('What is 2 + 2?');
    await waitForRest(task.id);
  });

  it('fails a task clearly when no local model exists, and does not reach for a hosted one', async () => {
    const { createTask } = await import('../agentApi');
    const task = await waitForRest(createTask({ objective: 'What is 3 + 3?' }).id);
    expect(task.state).toBe('FAILED');
    expect(task.error).toMatch(/no .*model/i);
    expect(task.usage.modelCalls).toBe(0);
  });

  it('caps a requested budget at the ceiling', async () => {
    const { createTask, createTaskSchema } = await import('../agentApi');
    expect(createTaskSchema.safeParse({ objective: 'abc', budget: { maxModelCalls: 100000 } }).success).toBe(false);
    expect(createTaskSchema.safeParse({ objective: 'abc', unknown: true }).success).toBe(false);
    const task = createTask({ objective: 'What is 4 + 4?', budget: { maxModelCalls: 3 } });
    expect(task.budget.maxModelCalls).toBe(3);
    await waitForRest(task.id);
  });

  it('makes a task started from a temporary conversation temporary, whatever the request says', async () => {
    const { getDb } = await import('../db');
    const { conversations } = await import('@cortexchat/db');
    const { createTask } = await import('../agentApi');
    const { taskMemoryState } = await import('../memoryTurn');
    const { getSettings } = await import('../runtime');
    const id = randomUUID();
    getDb().insert(conversations).values({ id, title: 'Temporary chat', createdAt: Date.now(), updatedAt: Date.now(), temporary: true }).run();
    const task = createTask({ objective: 'Tidy the notes', conversationId: id, temporary: false });
    expect(task.temporary).toBe(true);
    const memory = taskMemoryState(getDb(), task, getSettings().memory);
    expect(memory.canRecall).toBe(false);
    expect(memory.canStore).toBe(false);
    await waitForRest(task.id);
  });

  it('removes every task of a conversation when the conversation is deleted', async () => {
    const { getDb } = await import('../db');
    const { conversations } = await import('@cortexchat/db');
    const { createTask } = await import('../agentApi');
    const { getAgentStore } = await import('../agents');
    const { deleteConversationCompletely } = await import('../jobs');
    const id = randomUUID();
    getDb().insert(conversations).values({ id, title: 'c', createdAt: Date.now(), updatedAt: Date.now() }).run();
    const task = createTask({ objective: 'Something for this conversation', conversationId: id });
    await waitForRest(task.id);
    expect(getAgentStore().listSteps(task.id).length).toBeGreaterThan(0);
    deleteConversationCompletely(id);
    expect(getAgentStore().getTask(task.id)).toBeUndefined();
    expect(getAgentStore().listSteps(task.id)).toEqual([]);
  });

  it('refuses a hosted model for a task while local-only mode is on', async () => {
    const { createTask } = await import('../agentApi');
    const { updateSettings } = await import('../runtime');
    updateSettings({ mode: 'private' });
    expect(() => createTask({ objective: 'Summarise the folder', allowCloud: true })).toThrow(/Local-only/);
    updateSettings({ mode: 'auto' });
  });

  it('suggests an agent only for work that needs tools, in Estonian and English', async () => {
    const { assess } = await import('../agentApi');
    expect(assess('Mis on Eesti pealinn?').suggestAgent).toBe(false);
    expect(assess('Thanks!').suggestAgent).toBe(false);
    expect(assess('Find why the tests fail in src/date.js, fix the bug and run the tests again.').suggestAgent).toBe(true);
    expect(assess('Leia miks testid ebaõnnestuvad, paranda viga failis src/date.js ja käivita testid uuesti.').suggestAgent).toBe(true);
  });

  it('lists tools with their permission level and all eight profiles', async () => {
    const { listProfiles, listTools } = await import('../agentApi');
    const tools = listTools();
    expect(tools.find((t) => t.id === 'fs_read')?.category).toBe('read');
    expect(tools.find((t) => t.id === 'fs_write')?.category).toBe('workspace_write');
    expect(tools.find((t) => t.id === 'run_command')?.category).toBe('per_call');
    expect(tools.find((t) => t.id === 'git_push')?.category).toBe('high_impact');
    expect(listProfiles().map((p) => p.id)).toEqual(['auto', 'coding', 'research', 'data_analyst', 'architect', 'security_reviewer', 'project_manager', 'personal_assistant']);
  });
});
