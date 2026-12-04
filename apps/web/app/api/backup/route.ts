import { z } from 'zod';
import { backupOverview, runBackup } from '../../../lib/server/backup';
import { readJson, route } from '../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Backups in the backup folder (newest first), the schedule, and any restore waiting for a restart. */
export const GET = route('api/backup', async (): Promise<Response> => Response.json(backupOverview()));

const createSchema = z.object({}).strict();

/** Makes a backup now. Secrets are never included. */
export const POST = route('api/backup', async (req: Request): Promise<Response> => {
  await readJson(req, createSchema);
  const manifest = await runBackup('manual');
  return Response.json(
    { backup: { id: manifest.id, kind: manifest.kind, createdAt: manifest.createdAt, counts: manifest.counts, fileCount: manifest.files.length, totalBytes: manifest.totalBytes } },
    { status: 201 },
  );
});
