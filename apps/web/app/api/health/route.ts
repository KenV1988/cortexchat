import { conversations } from '@cortexchat/db';
import { loadSecurityConfig } from '../../../lib/security/config';
import { getDb } from '../../../lib/server/db';
import { getJobQueue } from '../../../lib/server/jobs';
import { getEmbeddingResolution } from '../../../lib/server/memory';
import { getModels, getProviders, isLocalOnly, localContextCap } from '../../../lib/server/providers';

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
export async function GET(): Promise<Response> {
  const security = loadSecurityConfig();
  const checks: Record<string, unknown> = {
    node: process.version,
    platform: process.platform,
    access: security.networkAccess ? 'network (password required)' : 'this computer only',
    cloudModels: isLocalOnly() ? 'disabled (CORTEXCHAT_LOCAL_ONLY)' : 'allowed when a provider key is configured',
    localContextWindow: `${localContextCap()} tokens`,
  };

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
    checks.embeddings = (await getEmbeddingResolution()).reason;
  } catch (err) {
    checks.embeddings = `ERROR: ${errorDetail(err, 'embeddings')}`;
  }

  const ollamaBase = (process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434').replace(/\/$/, '');
  try {
    const res = await fetch(`${ollamaBase}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      const names = body.models?.map((m) => m.name) ?? [];
      checks.ollama = names.length
        ? `reachable, ${names.length} model(s) pulled: ${names.join(', ')}`
        : 'reachable, but NO models pulled yet — run: ollama pull qwen2.5:0.5b';
    } else {
      checks.ollama = `reachable but returned status ${res.status}`;
    }
  } catch {
    checks.ollama = `unreachable at ${ollamaBase} — is Ollama installed and running? (https://ollama.com)`;
  }

  return Response.json(checks);
}
