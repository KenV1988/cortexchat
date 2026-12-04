import { route } from '../../../lib/server/http';
import { researchReport } from '../../../lib/server/research';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whether internet research can be used right now, through which search service, and the limits that apply. No key is returned. */
export const GET = route('api/research', async (): Promise<Response> => Response.json(researchReport()));
