import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { detectType } from '../detect.js';
import { DEFAULT_LIMITS, type DocumentLimits } from '../limits.js';
import { parseBytes, type ParseOutput } from '../parse.js';
import { DocumentPipeline } from '../pipeline.js';
import { DocumentRetriever } from '../retrieval.js';
import { DocumentStore } from '../store.js';
import type { OcrEngine } from '../ocr.js';

// fileURLToPath (not URL.pathname) so the paths are valid on Windows too.
const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));
export const FIXTURES = fileURLToPath(new URL('../../fixtures', import.meta.url));

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(FIXTURES, name)));
}

export async function parseFixture(name: string, limits: DocumentLimits = DEFAULT_LIMITS): Promise<ParseOutput> {
  const bytes = fixture(name);
  return parseBytes(bytes, await detectType(bytes, name, limits), limits, { name });
}

export interface TestEnv {
  dir: string;
  dataDir: string;
  db: ReturnType<typeof createDb>['db'];
  store: DocumentStore;
  retriever: DocumentRetriever;
  pipeline: DocumentPipeline;
  /** Stores and processes a fixture; returns the document id. */
  add(name: string, where?: { collectionId?: string; conversationId?: string; temporary?: boolean; filename?: string }): Promise<string>;
  close(): void;
}

export function createEnv(options: { ocr?: OcrEngine; limits?: DocumentLimits } = {}): TestEnv {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-documents-test-'));
  // On Windows the temporary folder is inside AppData, which the folder policy refuses on purpose (credentials,
  // browser data). The test's home folder is its own "home" folder instead; restored when the test closes.
  const savedHome = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = process.env.HOME = path.join(dir, 'home');
  const ctx = createDb(path.join(dir, 'data', 'test.sqlite'));
  migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  const dataDir = path.join(dir, 'data');
  const store = new DocumentStore(ctx.db, { dataDir });
  const pipeline = new DocumentPipeline({ store, limits: options.limits ?? DEFAULT_LIMITS, ...(options.ocr ? { ocr: options.ocr } : {}) });
  return {
    dir,
    dataDir,
    db: ctx.db,
    store,
    retriever: new DocumentRetriever(store),
    pipeline,
    async add(name, where = {}) {
      const { filename, ...scope } = where;
      const { document } = await pipeline.ingest({ bytes: fixture(name), filename: filename ?? name, ...scope });
      await pipeline.process(document.id);
      return document.id;
    },
    close() {
      ctx.sqlite.close();
      for (const [k, v] of Object.entries(savedHome)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
