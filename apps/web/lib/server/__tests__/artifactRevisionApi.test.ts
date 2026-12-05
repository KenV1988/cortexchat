import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// POST /api/artifacts/<id>/revise: input validated with zod through
// readJson, errors through route(). Real SQLite and a real artifact store in
// a temporary folder; no model is reachable (the Ollama address is a closed
// port), so no revision can succeed here — and none may be stored.
describe('POST /api/artifacts/[id]/revise', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-revise-api-')));
    const dataDir = path.join(dir, 'data');
    mkdirSync(dataDir);
    process.env.DATABASE_PATH = path.join(dataDir, 'r.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    process.env.CORTEXCHAT_LOCAL_ONLY = '1';
    for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[name];
    resetProcessState();
  });
  afterAll(() => {
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const call = async (id: string, body: unknown, contentType = 'application/json') => {
    const { POST } = await import('../../../app/api/artifacts/[id]/revise/route');
    return POST(new Request(`http://localhost/api/artifacts/${id}/revise`, { method: 'POST', headers: { 'content-type': contentType }, body: typeof body === 'string' ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  };

  const stored = async () => {
    const { getArtifactStore } = await import('../knowledge');
    return getArtifactStore().create({ filename: 'notes', format: 'docx', spec: { kind: 'document', title: 'Notes', blocks: [{ type: 'paragraph', text: 'Hello.' }] } });
  };

  it('refuses a body that does not fit the schema, before anything else', async () => {
    const a = await stored();
    expect((await call(a.id, { instruction: '' })).status).toBe(400);
    expect((await call(a.id, { instruction: '   ' })).status).toBe(400);
    expect((await call(a.id, { instruction: 'x'.repeat(2001) })).status).toBe(400);
    expect((await call(a.id, { instruction: 'Add a summary', spec: {} })).status).toBe(400);
    expect((await call(a.id, { instruction: 'Add a summary' }, 'text/plain')).status).toBe(415);
    expect((await call(a.id, '{not json')).status).toBe(400);
  });

  it('an unknown file is 404', async () => {
    const res = await call('00000000-0000-4000-8000-000000000000', { instruction: 'Add a summary' });
    expect(res.status).toBe(404);
  });

  it('without a usable model nothing is stored and the reason is given', async () => {
    const a = await stored();
    const res = await call(a.id, { instruction: 'Add a summary' });
    expect(res.status).not.toBe(201);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.error).toBeTruthy();
    expect(body.code).toMatch(/^revision_/);
    const { getArtifactStore } = await import('../knowledge');
    expect(getArtifactStore().versions(a.id)).toHaveLength(1);
  }, 30_000);
});
