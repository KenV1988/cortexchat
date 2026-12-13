import { conversations } from '@cortexchat/db';
import { loadSecurityConfig } from '../../../lib/security/config';
import { getDb } from '../../../lib/server/db';
import { describeEmbeddings } from '../../../lib/server/healthEmbeddings';
import { getJobQueue } from '../../../lib/server/jobs';
import { getEmbeddingResolution } from '../../../lib/server/memory';
import { getModels, getProviders, isLocalOnly, isLocalOnlyByEnv, localContextCap } from '../../../lib/server/providers';
import { getRegistry, getRuntimeSnapshot, getSettings } from '../../../lib/server/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** In production only the error message is reported; stack traces and paths stay in the server log. */
function errorDetail(err: unknown, context: string): string {
  console.error(`[api/health] ${context}:`, err);
  if (process.env.NODE_ENV === 'production') return err instanceof Error ? err.name : 'error';
  return err instanceof Error ? err.message : String(err);
}

/**
 * Self-diagnosis endpoint: open /api/health in a browser and every
 * subsystem reports ok or what is wrong. Exists so a self-hosting user
 * can screenshot one page instead of digging through server logs.
 */
/** The first minute and a half after the server started: services may still be connecting. */
const STARTING_SECONDS = 90;
const uptime = () => Math.round(process.uptime());
const starting = () => process.uptime() < STARTING_SECONDS;

export async function GET(): Promise<Response> {
  const security = loadSecurityConfig();
  const checks: Record<string, unknown> = {
    node: process.version,
    platform: process.platform,
    access: security.networkAccess ? 'network (password required)' : 'this computer only',
    cloudModels: isLocalOnly()
      ? `disabled (${isLocalOnlyByEnv() ? 'CORTEXCHAT_LOCAL_ONLY' : 'Private offline mode'})`
      : 'allowed when a provider key is configured',
    localContextWindow: `${localContextCap()} tokens (upper bound from RAM; each model is sized to free memory, see /api/models)`,
  };

  try {
    checks.mode = getSettings().mode;
  } catch (err) {
    checks.mode = `ERROR: ${errorDetail(err, 'settings')}`;
  }

  try {
    const db = getDb();
    await db.select().from(conversations).limit(1);
    checks.database = 'ok';
  } catch (err) {
    checks.database = `ERROR: ${errorDetail(err, 'database')}`;
  }

  try {
    checks.modelRegistry = `ok (${getModels().length} models)`;
    checks.providers = [...getProviders().values()].map((p) => ({
      id: p.id,
      configured: p.isConfigured(),
    }));
  } catch (err) {
    checks.modelRegistry = `ERROR: ${errorDetail(err, 'model registry')}`;
  }

  try {
    checks.backgroundJobs = getJobQueue().counts();
  } catch (err) {
    checks.backgroundJobs = `ERROR: ${errorDetail(err, 'jobs')}`;
  }

  try {
    // Bounded: the desktop app waits for this answer before it opens its window.
    checks.embeddings = await describeEmbeddings(getEmbeddingResolution, { uptimeSeconds: uptime(), starting: starting() });
  } catch (err) {
    checks.embeddings = `ERROR: ${errorDetail(err, 'embeddings')}`;
  }

  // Through the same validated endpoint the app uses: an untrusted OLLAMA_BASE_URL is reported, not contacted.
  try {
    const snapshot = await getRuntimeSnapshot();
    const { ollama } = snapshot;
    if (ollama.invalidReason) {
      checks.ollama = `not used: ${ollama.invalidReason}`;
    } else if (!ollama.reachable) {
      // Right after start-up one probe can time out on a busy computer; it is repeated every 2 s, so do not send the user to install Ollama yet.
      checks.ollama = starting()
        ? `not answering yet — the app started ${uptime()} s ago and is still connecting to Ollama (checked again every 2 s)`
        : 'unreachable — is Ollama installed and running? (https://ollama.com)';
    } else {
      const names = ollama.installed.map((m) => `${m.name}${m.cloud ? ' (cloud-backed, not local)' : ''}`);
      checks.ollama = names.length
        ? `reachable${ollama.version ? ` (version ${ollama.version})` : ''}, ${names.length} model(s): ${names.join(', ')}`
        : 'reachable, but NO models installed yet — open /setup to choose one that fits this computer';
    }
    if (snapshot.llamacpp) checks.llamacpp = snapshot.llamacpp.reachable ? `reachable: ${snapshot.llamacpp.models.join(', ')}` : 'configured but unreachable';
    const registry = await getRegistry();
    checks.usableLocalModels = registry.entries.filter((e) => e.available && !e.hosted).map((e) => `${e.model.id} (context ${e.model.contextWindow})`);
  } catch (err) {
    checks.ollama = `ERROR: ${errorDetail(err, 'ollama')}`;
  }

  return Response.json(checks);
}
