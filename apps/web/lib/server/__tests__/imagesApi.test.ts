import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// POST /api/images and GET /api/images/<id> end to end against the stand-in
// picture generator (scripts/dev/mock-sdserver.mjs: flat-coloured PNGs, NO
// model): real SQLite, the real job queue, scheduler, resource guard and
// artifact store. Says nothing about a real model or about speed.
const MOCK = path.resolve(__dirname, '../../../../../scripts/dev/mock-sdserver.mjs');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

describe('picture API (stand-in generator)', () => {
  let dir: string;
  let mock: ChildProcess | undefined;
  const saved = { ...process.env };

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-images-api-')));
    const dataDir = path.join(dir, 'data');
    mkdirSync(dataDir);
    process.env.DATABASE_PATH = path.join(dataDir, 'i.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    process.env.CORTEXCHAT_LOCAL_ONLY = '1';
    for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[name];
    // The memory check reads this computer's free memory; pin it so the wiring is tested, not the machine.
    (await import('../imageGenerationRuntime')).setImagePrepareForTests(async () => ({ notes: [] }));
    const port = await freePort();
    mock = spawn(process.execPath, [MOCK, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mock sd-server did not start')), 10_000);
      mock!.stdout!.on('data', (d: Buffer) => {
        if (d.toString().includes('mock sd-server')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    process.env.CORTEXCHAT_SDSERVER_URL = `http://127.0.0.1:${port}`;
    resetProcessState();
  }, 60_000);
  afterAll(() => {
    mock?.kill();
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const post = async (body: unknown) => {
    const { POST } = await import('../../../app/api/images/route');
    return POST(new Request('http://localhost/api/images', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  };
  const status = async (id: string) => {
    const { GET } = await import('../../../app/api/images/[id]/route');
    return GET(new Request(`http://localhost/api/images/${id}`), { params: Promise.resolve({ id }) });
  };
  const waitFor = async (id: string, timeoutMs = 30_000) => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const body = (await (await status(id)).json()) as { status: string; artifact?: Record<string, unknown> };
      if (!['queued', 'generating'].includes(body.status) || Date.now() > until) return body;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  it('refuses a body that does not fit the schema', async () => {
    expect((await post({ prompt: '' })).status).toBe(400);
    expect((await post({ prompt: 'x'.repeat(2001) })).status).toBe(400);
    expect((await post({ prompt: 'a cat', steps: 50 })).status).toBe(400);
    expect((await post({ prompt: 'a cat', width: 10 })).status).toBe(400);
  });

  it('queues a picture, makes it through the job queue and stores a checked PNG', async () => {
    const res = await post({ prompt: 'a red boat on a lake', width: 300, height: 260, seed: 7 });
    expect(res.status).toBe(202);
    const queued = (await res.json()) as { id: string; width: number; height: number; seed: number };
    expect(queued).toMatchObject({ width: 320, height: 256, seed: 7 });
    const done = await waitFor(queued.id);
    expect(done.status).toBe('ready');
    expect(done.artifact).toMatchObject({ id: queued.id, format: 'png', spec: { kind: 'picture', prompt: 'a red boat on a lake', width: 320, height: 256, seed: 7, model: 'sdcpp:mock-sd-v1-5', local: true } });

    const { GET } = await import('../../../app/api/artifacts/[id]/file/route');
    const file = await GET(new Request(`http://localhost/api/artifacts/${queued.id}/file`), { params: Promise.resolve({ id: queued.id }) });
    expect(file.status).toBe(200);
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  }, 40_000);

  it('a picture made from an earlier one is its next version', async () => {
    const first = (await (await post({ prompt: 'a lighthouse', seed: 1 })).json()) as { id: string };
    expect((await waitFor(first.id)).status).toBe('ready');
    const second = (await (await post({ prompt: 'a lighthouse at night', seed: 2, previousId: first.id })).json()) as { id: string };
    const done = await waitFor(second.id);
    expect(done.artifact).toMatchObject({ version: 2, lineageId: first.id });
  }, 40_000);

  it('refuses a temporary conversation and leaves no job behind', async () => {
    const { getDb } = await import('../db');
    const { conversations } = await import('@cortexchat/db');
    const { getJobQueue } = await import('../jobs');
    const id = 'temporary-picture-chat';
    getDb().insert(conversations).values({ id, title: 'Temporary chat', createdAt: Date.now(), updatedAt: Date.now(), temporary: true }).run();
    const before = getJobQueue().list().length;
    const res = await post({ prompt: 'a cat', conversationId: id });
    expect(res.status).toBe(409);
    expect(getJobQueue().list().length).toBe(before);
  });

  it('refuses to make a "new version" of a file that is not a generated picture', async () => {
    const { getArtifactStore } = await import('../knowledge');
    const doc = await getArtifactStore().create({ filename: 'notes', format: 'md', spec: { kind: 'document', title: 'Notes', blocks: [{ type: 'paragraph', text: 'Hi.' }] } });
    expect((await post({ prompt: 'a cat', previousId: doc.id })).status).toBe(400);
  });

  it('stores a picture the memory check refused as failed, with the reason, and no retry', async () => {
    const { setImagePrepareForTests } = await import('../imageGenerationRuntime');
    const { ProviderError } = await import('@cortexchat/core');
    setImagePrepareForTests(async () => {
      throw new ProviderError('sdcpp', 'out_of_memory', 'Not enough free memory to generate this picture.');
    });
    try {
      const res = await post({ prompt: 'a red boat on a lake' });
      const done = await waitFor((await res.json()).id);
      expect(done.status).toBe('failed');
      expect(JSON.stringify(done)).toMatch(/Not enough free memory/);
    } finally {
      setImagePrepareForTests(async () => ({ notes: [] }));
    }
  });

  it('is unknown for an id that is neither a picture nor a picture job', async () => {
    expect((await status('00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('answers 503 with the reason when no picture generator is set up', async () => {
    delete process.env.CORTEXCHAT_SDSERVER_URL;
    const { resetImageProviderForTests } = await import('../imageGenerationRuntime');
    resetImageProviderForTests();
    const res = await post({ prompt: 'a cat' });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toMatch(/CORTEXCHAT_SDSERVER_URL/);
  });

  it('uses an app-managed sd-server when the program and model are named, without starting it to answer', async () => {
    const { getImageProvider, resetImageProviderForTests } = await import('../imageGenerationRuntime');
    const { writeFileSync } = await import('node:fs');
    const exe = path.join(dir, process.platform === 'win32' ? 'sd-server.exe' : 'sd-server');
    const model = path.join(dir, 'model.gguf');
    writeFileSync(exe, '');
    writeFileSync(model, '');
    delete process.env.CORTEXCHAT_SDSERVER_URL;
    process.env.CORTEXCHAT_SDSERVER_EXE = exe;
    process.env.CORTEXCHAT_SDSERVER_MODEL = model;
    resetImageProviderForTests();
    const provider = getImageProvider() as (ReturnType<typeof getImageProvider> & { running(): boolean }) | undefined;
    expect(provider?.local).toBe(true);
    expect(await provider?.availability()).toEqual({ available: true });
    expect(provider?.running()).toBe(false);

    process.env.CORTEXCHAT_SDSERVER_MODEL = path.join(dir, 'missing.gguf');
    resetImageProviderForTests();
    const res = await post({ prompt: 'a cat' });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toMatch(/model file/);
    delete process.env.CORTEXCHAT_SDSERVER_EXE;
    delete process.env.CORTEXCHAT_SDSERVER_MODEL;
    resetImageProviderForTests();
  });
});
