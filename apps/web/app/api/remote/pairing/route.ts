import { route } from '../../../../lib/server/http';
import { cancelPairing, startPairing } from '../../../../lib/server/remote/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Opens a pairing code (QR) for five minutes, replacing any earlier one. The
 * response holds the code's secret: it is meant for this screen only and is
 * never stored or logged.
 */
export const POST = route('api/remote/pairing', async (): Promise<Response> => {
  return Response.json(await startPairing(), { headers: { 'Cache-Control': 'no-store' } });
});

export const DELETE = route('api/remote/pairing', async (): Promise<Response> => {
  cancelPairing();
  return Response.json({ ok: true });
});
