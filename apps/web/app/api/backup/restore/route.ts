import { z } from 'zod';
import { cancelRestore, prepareRestore } from '../../../../lib/server/backup';
import { readJson, route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const restoreSchema = z
  .object({
    id: z.string().regex(/^\d{8}-\d{6}-[0-9a-f]{4}$/),
    /** The `confirm` value the preview of this backup returned. */
    confirm: z.string().min(8).max(64),
  })
  .strict();

/**
 * Prepares a restore. The data in use is not changed by this call: the
 * backup is copied, checked and upgraded in a staging folder, and replaces
 * the current data when the application is started again. The replaced data
 * is kept as a "pre-restore" backup.
 */
export const POST = route('api/backup/restore', async (req: Request): Promise<Response> => {
  const body = await readJson(req, restoreSchema);
  const pending = await prepareRestore(body.id, body.confirm);
  return Response.json(
    {
      status: 'staged',
      restartRequired: true,
      pendingRestore: pending,
      message: 'The restore is prepared. Close and start CortexChat again to apply it. Until then the current data stays in use; anything added before the restart will be in the "pre-restore" backup, not in the restored data.',
    },
    { status: 202 },
  );
});

/** Withdraws a prepared restore before the restart. */
export const DELETE = route('api/backup/restore', async (): Promise<Response> => Response.json({ cancelled: cancelRestore() }));
