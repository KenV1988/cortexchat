import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// What a research task may be created with. No model exists in this
// process and every outgoing HTTP request is recorded and refused, so a
// task that is created fails at once without searching anything.
describe('research tasks: what may be created', () => {
  let dir: string;
  const saved = { ...process.env };
  const requested: string[] = [];

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-researchapi-')));
    mkdirSync(path.join(dir, 'data'));
    process.env.DATABASE_PATH = path.join(dir, 'data', 'a.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    for (const name of ['CORTEXCHAT_LOCAL_ONLY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'CORTEXCHAT_SEARCH_PROVIDER', 'CORTEXCHAT_SEARXNG_URL', 'BRAVE_SEARCH_API_KEY']) delete process.env[name];
    resetProcessState();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      requested.push(String(input instanceof Request ? input.url : input));
      throw new TypeError('fetch failed');
    });
  });
  afterEach(() => {
    for (const name of ['CORTEXCHAT_LOCAL_ONLY', 'CORTEXCHAT_SEARCH_PROVIDER', 'CORTEXCHAT_SEARXNG_URL', 'BRAVE_SEARCH_API_KEY']) delete process.env[name];
  });
  afterAll(() => {
    vi.unstubAllGlobals();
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
  const failure = (fn: () => unknown): { status?: number; message: string } => {
    try {
      fn();
    } catch (err) {
      return err as { status?: number; message: string };
    }
    throw new Error('expected a refusal');
  };
  const count = async () => (await import('../agents')).getAgentStore().listTasks().length;

  it('refuses research with no search service configured, and creates nothing', async () => {
    const { createTask } = await import('../agentApi');
    const before = await count();
    const refused = failure(() => createTask({ objective: 'What changed in the EU battery regulation?', kind: 'research', internet: true }));
    expect(refused.status).toBe(409);
    expect(refused.message).toMatch(/No search service is configured/);
    expect(refused.message).toMatch(/CORTEXCHAT_SEARXNG_URL/);
    expect(await count()).toBe(before);
  });

  it('refuses research unless internet access was switched on for the task', async () => {
    process.env.CORTEXCHAT_SEARXNG_URL = 'http://searx.invalid';
    const { createTask } = await import('../agentApi');
    for (const kind of ['research', 'deep_research'] as const) {
      const refused = failure(() => createTask({ objective: 'What changed in the EU battery regulation?', kind }));
      expect(refused.status, kind).toBe(400);
      expect(refused.message).toMatch(/needs internet access to be switched on/);
      expect(failure(() => createTask({ objective: 'What changed in the EU battery regulation?', kind, internet: false })).status).toBe(400);
    }
  });

  it('refuses internet access in local-only mode — by environment and by Private Offline mode — even with a search service configured', async () => {
    process.env.CORTEXCHAT_SEARXNG_URL = 'http://searx.invalid';
    const { createTask } = await import('../agentApi');
    const { updateSettings } = await import('../runtime');
    const before = await count();

    process.env.CORTEXCHAT_LOCAL_ONLY = 'true';
    for (const input of [
      { objective: 'Research the battery regulation', kind: 'research' as const, internet: true },
      { objective: 'Research the battery regulation', kind: 'deep_research' as const, internet: true },
      { objective: 'Look something up for me', internet: true },
    ]) {
      const refused = failure(() => createTask(input));
      expect(refused.status).toBe(409);
      expect(refused.message).toMatch(/offline mode is on: internet access is switched off/);
    }
    delete process.env.CORTEXCHAT_LOCAL_ONLY;

    updateSettings({ mode: 'private' });
    expect(failure(() => createTask({ objective: 'Research the battery regulation', kind: 'research', internet: true })).status).toBe(409);
    updateSettings({ mode: 'auto' });
    expect(await count()).toBe(before);
  });

  it('“none” switches the search service off even when an address is set', async () => {
    process.env.CORTEXCHAT_SEARXNG_URL = 'http://searx.invalid';
    process.env.CORTEXCHAT_SEARCH_PROVIDER = 'none';
    const { createTask } = await import('../agentApi');
    expect(failure(() => createTask({ objective: 'Research the battery regulation', kind: 'research', internet: true })).status).toBe(409);
  });

  it('creates a research task with the research profile and its options; with no model it fails without sending a search', async () => {
    process.env.CORTEXCHAT_SEARXNG_URL = 'http://searx.invalid';
    const { createTask, presentTask } = await import('../agentApi');
    const { researchLimitsFor } = await import('../research');
    const created = createTask({ objective: 'What changed in the EU battery regulation?', kind: 'deep_research', internet: true, maxSearches: 3, maxSources: 5, profile: 'coding' });
    expect(created.kind).toBe('deep_research');
    expect(created.profile).toBe('research');
    expect(created.options).toEqual({ internet: true, maxSearches: 3, maxSources: 5 });
    expect(created.allowCloud).toBe(false);
    expect(researchLimitsFor(created)).toEqual({ maxSearches: 3, maxSources: 5 });
    expect((presentTask(created) as { kind: string }).kind).toBe('deep_research');

    const task = await waitForRest(created.id);
    expect(task.state).toBe('FAILED');
    expect(task.usage.searches ?? 0).toBe(0);
    expect(requested.some((url) => url.includes('searx.invalid'))).toBe(false);
  });

  it('search and source limits: the request is bounded by the schema, and nothing stored runs above the ceiling', async () => {
    const { createTaskSchema } = await import('../agentApi');
    const { RESEARCH_LIMITS, researchLimitsFor } = await import('../research');
    const { maxSearches, maxSources } = RESEARCH_LIMITS.ceiling;
    const base = { objective: 'Research the battery regulation', kind: 'research', internet: true };
    expect(createTaskSchema.safeParse({ ...base, maxSearches, maxSources }).success).toBe(true);
    expect(createTaskSchema.safeParse({ ...base, maxSearches: maxSearches + 1 }).success).toBe(false);
    expect(createTaskSchema.safeParse({ ...base, maxSources: maxSources + 1 }).success).toBe(false);
    expect(createTaskSchema.safeParse({ ...base, maxSearches: 0 }).success).toBe(false);
    expect(createTaskSchema.safeParse({ ...base, maxSources: 2.5 }).success).toBe(false);
    expect(createTaskSchema.safeParse({ ...base, kind: 'unlimited_research' }).success).toBe(false);
    expect(createTaskSchema.safeParse({ ...base, internet: 'yes' }).success).toBe(false);

    // Defaults per kind.
    expect(researchLimitsFor({ kind: 'research', options: {} })).toEqual({ maxSearches: RESEARCH_LIMITS.research.maxSearches, maxSources: RESEARCH_LIMITS.research.maxSources });
    expect(researchLimitsFor({ kind: 'deep_research', options: {} })).toEqual({ maxSearches: RESEARCH_LIMITS.deep_research.maxSearches, maxSources: RESEARCH_LIMITS.deep_research.maxSources });
    expect(RESEARCH_LIMITS.deep_research.maxSearches).toBeLessThanOrEqual(maxSearches);
    expect(RESEARCH_LIMITS.deep_research.maxSources).toBeLessThanOrEqual(maxSources);
    // A stored value above the ceiling (an edited database, an older version) is still clamped when the task runs.
    expect(researchLimitsFor({ kind: 'deep_research', options: { maxSearches: 100_000, maxSources: 100_000 } })).toEqual({ maxSearches, maxSources });
    expect(researchLimitsFor({ kind: 'research', options: { maxSearches: 2, maxSources: 1 } })).toEqual({ maxSearches: 2, maxSources: 1 });
  });

  it('an ordinary agent task needs no search service and gets no internet unless asked', async () => {
    const { createTask } = await import('../agentApi');
    const task = createTask({ objective: 'What is 2 + 2?' });
    expect(task.kind).toBe('agent');
    expect(task.options).toEqual({});
    await waitForRest(task.id);
  });

  it('a collection that does not exist is refused; a project’s collections are the task’s by default', async () => {
    const { createTask } = await import('../agentApi');
    const { getDocumentStore } = await import('../knowledge');
    const { getProjectStore } = await import('../memory');
    expect(failure(() => createTask({ objective: 'Read the handbook', collectionIds: ['nope'] })).status).toBe(404);
    const project = getProjectStore().create({ name: 'Nordwind' });
    const own = getDocumentStore().createCollection({ name: 'Handbook', projectId: project.id });
    const picked = getDocumentStore().createCollection({ name: 'Picked' });
    getDocumentStore().createCollection({ name: 'Unrelated' });
    const task = createTask({ objective: 'Read the handbook', projectId: project.id, collectionIds: [picked.id, picked.id] });
    expect(task.options.collectionIds).toEqual([picked.id, own.id]);
    await waitForRest(task.id);
  });
});
