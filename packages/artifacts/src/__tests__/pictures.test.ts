import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PICTURE_SPEC_KIND, isPictureSpec } from '../pictures.js';
import { ArtifactStore } from '../store.js';

const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));

async function png(width: number, height: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer());
}

const meta = { prompt: 'a red boat', model: 'sdcpp:sd-v1-5', local: true, seed: 42 };

let dir: string;
let ctx: ReturnType<typeof createDb>;
let store: ArtifactStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-pictures-test-'));
  ctx = createDb(path.join(dir, 'test.sqlite'));
  migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  store = new ArtifactStore(ctx.db, { dataDir: dir });
});
afterEach(() => {
  ctx.sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('generated pictures in the artifact store', () => {
  it('stores a checked PNG with its prompt, model, seed and origin', async () => {
    const bytes = await png(64, 48);
    const picture = await store.storePicture({ ...meta, bytes, width: 64, height: 48 });
    expect(picture).toMatchObject({ status: 'ready', format: 'png', mime: 'image/png', version: 1, validation: { ok: true } });
    expect(picture.filename).toMatch(/\.png$/);
    expect(isPictureSpec(picture.spec)).toBe(true);
    expect(picture.spec).toEqual({ kind: PICTURE_SPEC_KIND, prompt: 'a red boat', width: 64, height: 48, model: 'sdcpp:sd-v1-5', local: true, seed: 42 });
    expect(store.read(picture.id).bytes).toEqual(bytes);
  });

  it('uses a given id, so a job and its picture share one id', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const picture = await store.storePicture({ ...meta, id, bytes: await png(32, 32), width: 32, height: 32 });
    expect(picture.id).toBe(id);
    expect(store.get(id)?.status).toBe('ready');
  });

  it('a new picture from an earlier one is a new version; the earlier file stays', async () => {
    const first = await store.storePicture({ ...meta, bytes: await png(32, 32), width: 32, height: 32 });
    const before = store.read(first.id).bytes;
    const second = await store.storePicture({ ...meta, seed: 43, previousId: first.id, bytes: await png(32, 32), width: 32, height: 32 });
    expect(second).toMatchObject({ version: 2, lineageId: first.id, filename: first.filename });
    expect(store.read(first.id).bytes).toEqual(before);
  });

  // A stand-in picture must never be offered in place of a broken one.
  it('refuses bytes that are not a readable PNG and keeps no file', async () => {
    const fake = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    const picture = await store.storePicture({ ...meta, bytes: fake, width: 64, height: 64 });
    expect(picture.status).toBe('failed');
    expect(existsSync(path.join(dir, 'artifacts', picture.id))).toBe(false);
    expect(() => store.read(picture.id)).toThrow();
  });

  it('refuses a PNG whose real size differs from the size reported for it', async () => {
    const picture = await store.storePicture({ ...meta, bytes: await png(64, 64), width: 512, height: 512 });
    expect(picture.status).toBe('failed');
    expect(picture.error).toMatch(/size/i);
  });

  it('records a failed generation with its reason and no file', () => {
    const failed = store.recordPictureFailure({ prompt: 'a cat', width: 512, height: 512, seed: 1 }, 'Not enough free memory');
    expect(failed).toMatchObject({ status: 'failed', format: 'png', error: 'Not enough free memory' });
    expect(() => store.read(failed.id)).toThrow();
  });

  it('is never regenerated from the store (only the picture generator makes pictures)', async () => {
    const picture = await store.storePicture({ ...meta, bytes: await png(32, 32), width: 32, height: 32 });
    await expect(store.regenerate(picture.id)).rejects.toThrow(/picture generator/);
  });
});
