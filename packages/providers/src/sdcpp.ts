/**
 * Image generation through stable-diffusion.cpp's `sd-server`
 * (https://github.com/leejet/stable-diffusion.cpp, MIT), a runtime the user
 * installs and starts with a model. See docs/adr/0004-image-generation.md.
 *
 * It uses the server's A1111-compatible routes:
 *   GET  /sdapi/v1/sd-models   models the server knows; used to check it is up
 *   POST /sdapi/v1/txt2img     one picture, synchronously, base64 PNG
 * The OpenAI-compatible /v1/images/generations route takes no seed, so a run
 * could not be repeated through it.
 *
 * The address must be configured (`CORTEXCHAT_SDSERVER_URL`): no default port
 * is probed, because sd-server's default (1234) is also LM Studio's. The
 * address passes the same runtime URL policy as Ollama: loopback, or a host
 * the user listed in `CORTEXCHAT_TRUSTED_RUNTIME_HOSTS`.
 *
 * Checked only against mocked HTTP and scripts/dev/mock-sdserver.mjs, which
 * runs no model. Not yet verified against a real sd-server.
 */
import {
  classifyProviderError,
  IMAGE_GENERATION_LIMITS,
  normalizeImageSize,
  ProviderError,
  providerErrorKind,
  readImageSize,
  type GeneratedImage,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
} from '@cortexchat/core';
import { randomInt } from 'node:crypto';
import { trustedRuntimeHosts, validateRuntimeUrl } from './urlPolicy.js';

const PROVIDER = 'sdcpp';
/** A picture on a slow computer can take minutes; past this the call is given up. */
const GENERATE_TIMEOUT_MS = 15 * 60_000;
const PROBE_TIMEOUT_MS = 3_000;
/** Base64 text above this is refused rather than decoded (a 1024×1024 PNG is a few MB). */
const MAX_RESPONSE_CHARS = 64 * 1024 * 1024;

export interface SdCppEndpoint {
  configured: boolean;
  baseUrl?: string;
  loopback?: boolean;
  /** Why the endpoint cannot be used, in words a user can act on. */
  invalidReason?: string;
}

export function resolveSdCppEndpoint(env: NodeJS.ProcessEnv = process.env): SdCppEndpoint {
  const raw = env.CORTEXCHAT_SDSERVER_URL?.trim();
  if (!raw) {
    return {
      configured: false,
      invalidReason: 'No picture generator is set up. Start stable-diffusion.cpp sd-server with a model and set CORTEXCHAT_SDSERVER_URL to its address.',
    };
  }
  const verdict = validateRuntimeUrl(raw, trustedRuntimeHosts(env));
  if (!verdict.ok || !verdict.url) {
    return { configured: false, invalidReason: `CORTEXCHAT_SDSERVER_URL refused: ${verdict.reason}` };
  }
  return { configured: true, baseUrl: verdict.url, loopback: verdict.loopback === true };
}

interface SdModelEntry {
  title?: unknown;
  model_name?: unknown;
}

function modelNameOf(entries: unknown): string | undefined {
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  const first = entries[0] as SdModelEntry;
  const name = typeof first.model_name === 'string' ? first.model_name : typeof first.title === 'string' ? first.title : undefined;
  return name?.trim() || undefined;
}

function failure(kind: ConstructorParameters<typeof ProviderError>[1], message: string, status?: number): ProviderError {
  return new ProviderError(PROVIDER, kind, message, status);
}

export function createSdCppImageProvider(env: NodeJS.ProcessEnv = process.env): ImageGenerationProvider {
  const endpoint = resolveSdCppEndpoint(env);

  /** The loaded model's name, or the reason there is none. */
  async function currentModel(signal?: AbortSignal): Promise<{ model: string } | { reason: string }> {
    if (!endpoint.configured || !endpoint.baseUrl) return { reason: endpoint.invalidReason ?? 'not configured' };
    let res: Response;
    try {
      res = await fetch(`${endpoint.baseUrl}/sdapi/v1/sd-models`, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) : AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      return { reason: `The picture generator at ${endpoint.baseUrl} is not answering. Is sd-server running?` };
    }
    const text = await res.text().catch(() => '');
    if (res.status === 503 && /model_not_loaded|no current model/i.test(text)) {
      return { reason: 'The picture generator is running but has no model loaded. Start sd-server with a model.' };
    }
    if (!res.ok) return { reason: `The picture generator answered with HTTP ${res.status}.` };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const model = modelNameOf(parsed);
    if (!model) {
      return { reason: `The program at ${endpoint.baseUrl} does not answer like stable-diffusion.cpp sd-server with a model.` };
    }
    return { model };
  }

  return {
    id: PROVIDER,
    local: true,

    async availability() {
      const state = await currentModel();
      return 'model' in state ? { available: true } : { available: false, reason: state.reason };
    },

    async generate(request: ImageGenerationRequest): Promise<GeneratedImage> {
      const prompt = request.prompt.trim();
      if (!prompt) throw failure('bad_request', 'The picture description is empty.');
      if (prompt.length > IMAGE_GENERATION_LIMITS.maxPromptChars) {
        throw failure('bad_request', `The picture description is longer than ${IMAGE_GENERATION_LIMITS.maxPromptChars} characters.`);
      }
      if (!endpoint.configured || !endpoint.baseUrl) throw failure('unreachable', endpoint.invalidReason ?? 'not configured');

      const state = await currentModel(request.signal);
      if (!('model' in state)) throw failure('unreachable', state.reason);

      const { width, height } = normalizeImageSize(request.width, request.height);
      // A seed is always sent, so the same request can be repeated. Whether
      // the server reproduces a picture exactly is checked by the real-runtime
      // check, not assumed here.
      const seed = request.seed !== undefined && Number.isInteger(request.seed) && request.seed >= 0 ? request.seed : randomInt(0, 2 ** 31 - 1);
      const timeout = AbortSignal.timeout(GENERATE_TIMEOUT_MS);
      const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;

      let res: Response;
      try {
        res = await fetch(`${endpoint.baseUrl}/sdapi/v1/txt2img`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt, width, height, seed, batch_size: 1 }),
          signal,
        });
      } catch (error) {
        const kind = request.signal?.aborted ? 'cancelled' : providerErrorKind(error);
        throw failure(kind, error instanceof Error ? error.message : String(error));
      }
      const text = await res.text();
      if (!res.ok) {
        const detail = text.slice(0, 500);
        throw failure(classifyProviderError(detail, res.status), `sd-server failed (HTTP ${res.status}): ${detail}`, res.status);
      }
      if (text.length > MAX_RESPONSE_CHARS) throw failure('server', 'sd-server returned more data than a single picture can be.');
      let images: unknown;
      try {
        images = (JSON.parse(text) as { images?: unknown }).images;
      } catch {
        throw failure('server', 'sd-server returned an answer that is not JSON.');
      }
      const first = Array.isArray(images) ? images[0] : undefined;
      if (typeof first !== 'string' || !first) throw failure('server', 'sd-server returned no picture.');
      const bytes = new Uint8Array(Buffer.from(first.replace(/^data:image\/png;base64,/, ''), 'base64'));
      const size = readImageSize(bytes);
      if (!size) throw failure('server', 'sd-server returned data that is not a PNG picture.');
      return {
        mime: size.mime,
        bytes,
        width: size.width,
        height: size.height,
        model: `${PROVIDER}:${state.model}`,
        local: true,
        seed,
      };
    },
  };
}
