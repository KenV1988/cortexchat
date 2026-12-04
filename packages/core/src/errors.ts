/**
 * A normalized description of why a model call failed, so the rest of the
 * system can react to the kind of failure (retry smaller, try another model,
 * tell the user what to do) instead of matching provider-specific strings
 * in many places.
 */
export type ProviderErrorKind =
  | 'unreachable' // the runtime/endpoint did not answer at all
  | 'model_not_found' // the model is not installed / unknown to the provider
  | 'out_of_memory' // the model (or its context) does not fit in RAM/VRAM
  | 'context_overflow' // the prompt exceeds the model's context window
  | 'timeout'
  | 'cancelled'
  | 'rate_limited'
  | 'auth'
  | 'bad_request'
  | 'server' // the provider failed internally (5xx, crashed runner)
  | 'unknown';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly provider: string;
  readonly status: number | undefined;

  constructor(provider: string, kind: ProviderErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.kind = kind;
    this.status = status;
  }
}

const PATTERNS: Array<[ProviderErrorKind, RegExp]> = [
  // Order matters: the first match wins.
  ['out_of_memory', /out of memory|out of device memory|requires more system memory|unable to load full model|too large for system memory|cudamalloc failed|not enough memory|insufficient memory|cuda error.*memory|failed to allocate|unable to allocate|memory layout cannot be allocated|oom\b|vk_error_out_of_device_memory/i],
  ['context_overflow', /context (length|window|size)|exceeds? .*context|too many tokens|maximum context|prompt is too long|input length/i],
  ['model_not_found', /model .*not found|no such model|try pulling it|unknown model|model .*does not exist|pull model manifest/i],
  ['rate_limited', /rate limit|too many requests|quota|server busy|maximum pending requests/i],
  ['auth', /unauthori[sz]ed|invalid api key|forbidden|authentication|cloud is disabled/i],
  ['timeout', /timed? ?out|timeout|deadline exceeded/i],
  ['cancelled', /abort|cancell?ed/i],
  ['unreachable', /fetch failed|econnrefused|enotfound|ehostunreach|econnreset|socket hang up|network error|terminated|other side closed/i],
  ['server', /unexpectedly stopped|runner process|internal server error|llama runner|exit status|server error/i],
];

const STATUS_KINDS: Record<number, ProviderErrorKind> = {
  401: 'auth',
  403: 'auth',
  404: 'model_not_found',
  408: 'timeout',
  413: 'context_overflow',
  429: 'rate_limited',
};

/**
 * Maps an HTTP status and/or error text to a failure kind. Text wins over
 * status when it is specific (Ollama reports an out-of-memory load as a
 * plain 500 with the reason in the body).
 */
export function classifyProviderError(message: string, status?: number): ProviderErrorKind {
  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(message)) return kind;
  }
  if (status !== undefined) {
    const byStatus = STATUS_KINDS[status];
    if (byStatus) return byStatus;
    if (status >= 500) return 'server';
    if (status >= 400) return 'bad_request';
  }
  return 'unknown';
}

/** The failure kind of any thrown value. */
export function providerErrorKind(error: unknown): ProviderErrorKind {
  if (error instanceof ProviderError) return error.kind;
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'cancelled';
    if (error.name === 'TimeoutError') return 'timeout';
    return classifyProviderError(error.message);
  }
  return 'unknown';
}
