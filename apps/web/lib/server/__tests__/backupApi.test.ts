import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeProcessDatabase, resetProcessState } from '../processState';

// Backup and restore through the API routes: real SQLite and real files in
// a temporary data folder. The "restart" is a fresh process state.
describe('backup API', () => {
  let dir: string;
  let dataDir: string;
  const saved = { ...process.env };
  const json = (body: unknown, method = 'POST') => new Request('http://localhost/api/backup', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cortexchat-backupapi-')));
    dataDir = path.join(dir, 'data');
    mkdirSync(dataDir);
    process.env.DATABASE_PATH = path.join(dataDir, 'b.sqlite');
    process.env.DB_MIGRATIONS_DIR = path.resolve(__dirname, '../../../../../packages/db/drizzle');
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
    process.env.OPENAI_API_KEY = 'sk-test-never-in-a-backup';
    resetProcessState();
  });
  afterAll(() => {
    closeProcessDatabase();
    resetProcessState();
    process.env = saved;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  it('creates, lists, verifies, previews, restores after a restart, and deletes', async () => {
    const { getDb } = await import('../db');
    const { conversations, messages } = await import('@cortexchat/db');
    const now = Date.now();
    getDb().insert(conversations).values({ id: 'keep', title: 'Kept', createdAt: now, updatedAt: now }).run();
    getDb().insert(conversations).values({ id: 'temp', title: 'Temp', createdAt: now, updatedAt: now, temporary: true }).run();
    getDb().insert(messages).values({ id: 'm1', conversationId: 'keep', role: 'user', content: 'tere', createdAt: now }).run();
    mkdirSync(path.join(dataDir, 'artifacts', 'a1'), { recursive: true });
    writeFileSync(path.join(dataDir, 'artifacts', 'a1', 'f.txt'), 'fail');

    const root = await import('../../../app/api/backup/route');
    const created = await root.POST(json({}));
    expect(created.status).toBe(201);
    const { backup } = (await created.json()) as { backup: { id: string; counts: { conversations: number } } };
    expect(backup.counts.conversations).toBe(1);

    const overview = (await (await root.GET()).json()) as { backups: Array<{ id: string; kind: string }>; settings: { scheduleEnabled: boolean }; pendingRestore: unknown };
    expect(overview.backups.map((b) => b.id)).toEqual([backup.id]);
    expect(overview.settings.scheduleEnabled).toBe(false);
    expect(JSON.stringify(overview)).not.toContain('sk-test-never-in-a-backup');

    const verifyRoute = await import('../../../app/api/backup/[id]/verify/route');
    expect(await (await verifyRoute.POST(json({}), params(backup.id))).json()).toMatchObject({ ok: true });
    expect((await verifyRoute.POST(json({}), params('../../x'))).status).toBe(400);
    expect((await verifyRoute.POST(json({}), params('20200101-000000-abcd'))).status).toBe(404);

    getDb().delete(conversations).run();
    writeFileSync(path.join(dataDir, 'artifacts', 'a1', 'f.txt'), 'changed');

    const previewRoute = await import('../../../app/api/backup/[id]/preview/route');
    const preview = (await (await previewRoute.GET(new Request('http://localhost/'), params(backup.id))).json()) as { restorable: boolean; confirm: string; current: { conversations: number } };
    expect(preview).toMatchObject({ restorable: true, current: { conversations: 0 } });

    const restoreRoute = await import('../../../app/api/backup/restore/route');
    expect((await restoreRoute.POST(json({ id: backup.id, confirm: 'not-the-token' }))).status).toBe(409);
    expect((await restoreRoute.POST(json({ id: backup.id }))).status).toBe(400);
    const staged = await restoreRoute.POST(json({ id: backup.id, confirm: preview.confirm }));
    expect(staged.status).toBe(202);
    expect(await staged.json()).toMatchObject({ status: 'staged', restartRequired: true });
    // Still the current data until the restart.
    expect(getDb().select().from(conversations).all()).toHaveLength(0);

    // Restart.
    (getDb() as unknown as { $client: { close(): void } }).$client.close();
    resetProcessState();
    vi.resetModules();
    const restarted = (await import('../db')).getDb;
    const after = restarted().select().from(conversations).all();
    expect(after.map((c) => c.id)).toEqual(['keep']);
    expect(readFileSync(path.join(dataDir, 'artifacts', 'a1', 'f.txt'), 'utf-8')).toBe('fail');
    const { backupOverview } = await import('../backup');
    const afterOverview = backupOverview();
    expect(afterOverview.lastRestore).toMatchObject({ outcome: 'restored', backupId: backup.id });
    expect(afterOverview.backups.map((b) => b.kind).sort()).toEqual(['manual', 'pre-restore']);

    const idRoute = await import('../../../app/api/backup/[id]/route');
    expect((await idRoute.DELETE(new Request('http://localhost/', { method: 'DELETE' }), params(backup.id))).status).toBe(200);
    expect(backupOverview().backups.map((b) => b.kind)).toEqual(['pre-restore']);
  });

  it('keeps the schedule off by default, validates settings and makes a scheduled backup only when due', async () => {
    const { runScheduledBackup, backupOverview } = await import('../backup');
    expect(await runScheduledBackup()).toBeUndefined();
    const settingsRoute = await import('../../../app/api/backup/settings/route');
    expect((await settingsRoute.PUT(json({ intervalHours: 0 }, 'PUT'))).status).toBe(400);
    expect((await settingsRoute.PUT(json({ directory: 'relative' }, 'PUT'))).status).toBe(400);
    expect((await settingsRoute.PUT(json({ directory: path.join(dataDir, 'artifacts', 'x') }, 'PUT'))).status).toBe(400);
    expect((await settingsRoute.PUT(json({ unknown: true }, 'PUT'))).status).toBe(400);
    const chosen = path.join(dir, 'elsewhere');
    const ok = await settingsRoute.PUT(json({ scheduleEnabled: true, intervalHours: 24, keepCount: 1, directory: chosen }, 'PUT'));
    expect(await ok.json()).toMatchObject({ settings: { scheduleEnabled: true, keepCount: 1, directory: chosen } });

    const t0 = Date.now();
    const next = await runScheduledBackup(t0);
    expect(next).toBe(t0 + 24 * 3_600_000);
    expect(backupOverview().backups.map((b) => b.kind)).toEqual(['scheduled']);
    // Not due yet: nothing new.
    await runScheduledBackup(t0 + 3_600_000);
    expect(backupOverview().backups).toHaveLength(1);
    await settingsRoute.PUT(json({ scheduleEnabled: false, directory: null }, 'PUT'));
  });
});
