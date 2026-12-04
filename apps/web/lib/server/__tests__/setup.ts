import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Tests must never read or write the developer's real database (the stored
// mode there could change what a test sees). Each test file gets an empty
// one in a temporary directory unless it sets its own.
const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-webtest-'));
process.env.DATABASE_PATH ??= path.join(dir, 'test.sqlite');
process.env.DB_MIGRATIONS_DIR ??= path.resolve(__dirname, '../../../../../packages/db/drizzle');

afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // still open on Windows; the OS temp cleaner takes it
  }
});
