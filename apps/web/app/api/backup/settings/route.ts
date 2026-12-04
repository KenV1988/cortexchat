import { backupSettingsPatchSchema, getBackupSettings, updateBackupSettings } from '../../../../lib/server/backup';
import { readJson, route } from '../../../../lib/server/http';
import { scheduleBackups } from '../../../../lib/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route('api/backup/settings', async (): Promise<Response> => Response.json({ settings: getBackupSettings() }));

/** Changes the schedule, the retention or the backup folder. Only the fields sent are changed. */
export const PUT = route('api/backup/settings', async (req: Request): Promise<Response> => {
  const patch = await readJson(req, backupSettingsPatchSchema);
  const settings = updateBackupSettings(patch);
  scheduleBackups();
  return Response.json({ settings });
});
