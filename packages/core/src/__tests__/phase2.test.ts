import { describe, expect, it } from 'vitest';
import { classify } from '../classifier.js';
import { parseModelRegistry } from '../config.js';
import { ProviderError, classifyProviderError, providerErrorKind } from '../errors.js';
import { detectLanguage } from '../language.js';
import { Router, type ModelAssessment } from '../router.js';
import { NoCapableModelError, type Category, type Message, type ModelInfo } from '../types.js';

const user = (content: string): Message[] => [{ role: 'user', content }];

const ALL: Category[] = [
  'greeting', 'small_talk', 'simple_question', 'complex_reasoning', 'programming', 'math', 'research',
  'translation', 'planning', 'writing', 'document_analysis', 'long_context',
];
const SIMPLE: Category[] = ['greeting', 'small_talk', 'simple_question'];

function model(id: string, over: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id,
    provider: 'ollama',
    tier: 'medium_local',
    contextWindow: 8192,
    capabilities: ALL,
    local: true,
    costPerMTokIn: 0,
    costPerMTokOut: 0,
    ...over,
  };
}

const tiny = model('tiny', { tier: 'tiny_local', capabilities: SIMPLE, parametersB: 1 });
const mid = model('mid', { parametersB: 8, suitability: { general: 0.6, coding: 0.4, estonian: 0.3 } });
const coder = model('coder', { parametersB: 7, suitability: { general: 0.4, coding: 0.8, estonian: 0.2 } });
const eesti = model('eesti', { parametersB: 12, suitability: { general: 0.55, coding: 0.3, estonian: 0.8 } });
const thinker = model('thinker', { parametersB: 14, features: ['thinking'], suitability: { reasoning: 0.8 } });
const cloud = model('cloud', { provider: 'openrouter', tier: 'open_cloud', local: false, contextWindow: 128000 });

const router = (models: ModelInfo[], assess?: (m: ModelInfo) => ModelAssessment) =>
  new Router(models, { isAvailable: () => true, ...(assess ? { assess } : {}) });

describe('language detection', () => {
  it.each([
    ['Kuidas ma saaksin oma arvuti kiiremaks teha ja mida selleks vaja on?', 'et'],
    ['Palun selgita, miks taevas on sinine ja kuidas see tekib.', 'et'],
    ['How can I make my computer faster and what do I need for that?', 'en'],
    ['Please explain why the sky is blue and how that happens.', 'en'],
  ])('%s → %s', (text, expected) => {
    expect(detectLanguage(text).language).toBe(expected);
  });

  it('does not guess from too little or from code', () => {
    expect(detectLanguage('ok').language).toBe('unknown');
    expect(detectLanguage('```\nconst a = 1;\n```').language).toBe('unknown');
    expect(detectLanguage('').language).toBe('unknown');
  });

  it('judges the prose around a code block, not the code', () => {
    const text = 'Miks see funktsioon ei tööta nii nagu peab?\n```js\nfunction the(and, is) { return of + to; }\n```';
    expect(detectLanguage(text).language).toBe('et');
  });
});

describe('Estonian classification matches English', () => {
  it.each<[string, Category]>([
    ['Tere!', 'greeting'],
    ['Tere hommikust', 'greeting'],
    ['Aitäh sulle!', 'small_talk'],
    ['Kuidas sul läheb?', 'small_talk'],
    ['Mis on Eesti pealinn?', 'simple_question'],
    ['Kas Tartu on Tallinnast lõunas?', 'simple_question'],
    ['Kirjuta funktsioon, mis sorteerib massiivi', 'programming'],
    ['Miks mu Pythoni skript annab veateate?', 'programming'],
    ['Arvuta 15 protsenti 240 eurost', 'math'],
    ['Lahenda võrrand 2x + 3 = 11', 'math'],
    ['Tõlgi see lause inglise keelde: mul on külm', 'translation'],
    ['Koosta mulle nädala tegevuskava trenni jaoks', 'planning'],
    ['Kirjuta mulle lühike luuletus sügisest', 'writing'],
    ['Tee sellest dokumendist kokkuvõte', 'document_analysis'],
    ['Mis on viimased uudised Eesti majanduse kohta?', 'research'],
    ['Tuvasta tekst pildilt', 'ocr'],
    ['Transkribeeri see helifail', 'audio'],
  ])('%s → %s', (text, category) => {
    expect(classify(user(text)).category).toBe(category);
  });

  it('treats an Estonian request for an argument as complex reasoning', () => {
    const c = classify(
      user('Selgita palun põhjalikult, miks Eesti rahvaarv on viimastel aastakümnetel muutunud ja millised tegurid seda kõige rohkem mõjutavad.'),
    );
    expect(c.category).toBe('complex_reasoning');
    expect(c.language).toBe('et');
  });

  it('does not match an Estonian stem inside another word', () => {
    // "koodi" must not fire inside "dekoodimata"-like words, nor "plaan" inside "aeroplaan".
    expect(classify(user('Kas aeroplaan on vana sõna?')).category).toBe('simple_question');
  });

  it('classifies the latest message only in a mixed-language conversation', () => {
    const history: Message[] = [
      { role: 'user', content: 'Write a Python function that parses a CSV file and returns the rows.' },
      { role: 'assistant', content: 'def parse(path): ...' },
      { role: 'user', content: 'Aitäh!' },
    ];
    const c = classify(history);
    expect(c.category).toBe('small_talk');
    expect(c.language).not.toBe('en');

    const back: Message[] = [...history, { role: 'assistant', content: 'Palun!' }, { role: 'user', content: 'What is the capital of Estonia?' }];
    expect(classify(back).category).toBe('simple_question');
    expect(classify(back).language).toBe('en');
  });

  it('a long stored conversation never changes the category of a short message', () => {
    const long: Message[] = [];
    for (let i = 0; i < 400; i++) {
      long.push({ role: 'user', content: `Küsimus number ${i}: ${'pikk tekst '.repeat(60)}` });
      long.push({ role: 'assistant', content: 'vastus '.repeat(80) });
    }
    long.push({ role: 'user', content: 'Tere' });
    expect(classify(long).category).toBe('greeting');
    expect(router([tiny, mid]).route(long).model.id).toBe('tiny');
  });
});

describe('intelligence modes', () => {
  const models = [tiny, mid, coder, eesti, thinker];

  it('auto keeps simple requests on the smallest model, deterministically', () => {
    const r = router(models);
    const a = r.route(user('Mis on Eesti pealinn?'));
    const b = r.route(user('Mis on Eesti pealinn?'));
    expect(a.model.id).toBe('tiny');
    expect(b.model.id).toBe(a.model.id);
    expect(a.mode).toBe('auto');
    expect(a.language).toBe('et');
  });

  it('prefers the model that is better at Estonian for an Estonian request', () => {
    const r = router(models);
    expect(r.route(user('Kirjuta mulle lühike luuletus sügisest ja vihmast')).model.id).toBe('eesti');
    expect(r.route(user('Write me a short poem about autumn and the rain')).model.id).toBe('mid');
  });

  it('fast takes the lightest capable model and does not escalate on low confidence', () => {
    const r = router(models);
    const d = r.route(user('hmm'), { mode: 'fast' });
    expect(d.model.id).toBe('tiny');
    expect(d.escalated).toBe(false);
  });

  it('fast prefers the model measured fastest on this machine', () => {
    const r = router([mid, coder], (m) => ({ fit: 'ok', healthy: true, tokensPerSecond: m.id === 'coder' ? 40 : 12 }));
    expect(r.route(user('Kirjuta funktsioon, mis sorteerib massiivi'), { mode: 'fast' }).model.id).toBe('coder');
  });

  it('deep picks the strongest fitting model and prefers one that can think', () => {
    const d = router(models).route(user('Explain the trade-offs between two database designs for a booking system in detail.'), { mode: 'deep' });
    expect(d.model.id).toBe('thinker');
  });

  it('deep does not wake the largest model for a greeting', () => {
    expect(router(models).route(user('Tere!'), { mode: 'deep' }).model.id).toBe('tiny');
  });

  it('coding uses the best programming model even when the message does not look like code', () => {
    const d = router(models).route(user('Miks see ei tööta nii nagu ma tahan, mis võiks valesti olla?'), { mode: 'coding' });
    expect(d.model.id).toBe('coder');
  });

  it('private mode never selects a hosted model', () => {
    const r = router([tiny, mid, cloud]);
    const text = 'Explain in detail why one of these two approaches to organising a small company is better than the other in the long run.';
    expect(r.route(user(text)).model.id).toBe('cloud');
    const d = r.route(user(text), { mode: 'private' });
    expect(d.model.local).toBe(true);
    expect(d.reasoning.join(' ')).toContain('local-only');
  });

  it('local-only with only hosted models fails with a privacy reason instead of using the cloud', () => {
    const r = router([cloud]);
    try {
      r.route(user('Tere'), { localOnly: true });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(NoCapableModelError);
      expect((error as NoCapableModelError).reason).toBe('privacy');
    }
  });
});

describe('explicit model selection', () => {
  const models = [tiny, mid, cloud];

  it('honours the choice, by id or provider:id', () => {
    const r = router(models);
    const d = r.route(user('Tere'), { explicitModel: 'mid' });
    expect(d.model.id).toBe('mid');
    expect(d.explicit).toBe(true);
    expect(r.route(user('Tere'), { explicitModel: 'openrouter:cloud' }).model.id).toBe('cloud');
  });

  it('never lets an explicit hosted model bypass local-only; falls back with a visible notice', () => {
    const d = router(models).route(user('Tere'), { explicitModel: 'cloud', mode: 'private' });
    expect(d.model.local).toBe(true);
    expect(d.explicit).toBeUndefined();
    expect(d.notice).toContain('hosted');
  });

  it('falls back with a notice when the model is unknown, does not fit, or is paused', () => {
    expect(router(models).route(user('Tere'), { explicitModel: 'nope' }).notice).toContain('not installed');
    const noFit = router(models, (m) => ({ fit: m.id === 'mid' ? 'no' : 'ok', healthy: true }));
    const d = noFit.route(user('Tere'), { explicitModel: 'mid' });
    expect(d.model.id).toBe('tiny');
    expect(d.notice).toContain('memory');
    const paused = router(models, (m) => ({ fit: 'ok', healthy: m.id !== 'mid' }));
    expect(paused.route(user('Tere'), { explicitModel: 'mid' }).notice).toContain('paused');
  });
});

describe('resource and health awareness', () => {
  it('skips a model that does not fit and falls back to a smaller capable one', () => {
    const big = model('big', { parametersB: 32 });
    const r = router([big, mid], (m) => ({ fit: m.id === 'big' ? 'no' : 'ok', healthy: true }));
    const d = r.route(user('Kirjuta funktsioon, mis sorteerib massiivi'));
    expect(d.model.id).toBe('mid');
    expect(d.reasoning.join(' ')).toContain('skipped for memory');
  });

  it('prefers a comfortable fit over a tight one in the same tier', () => {
    const r = router([mid, coder], (m) => ({ fit: m.id === 'mid' ? 'tight' : 'ok', healthy: true }));
    expect(r.route(user('Write me a short poem about autumn')).model.id).toBe('coder');
  });

  it('reports "resources" when nothing fits, rather than loading a model that would exhaust memory', () => {
    const r = router([mid], () => ({ fit: 'no', healthy: true }));
    expect(() => r.route(user('Write me a short poem about autumn'))).toThrowError(NoCapableModelError);
    try {
      r.route(user('Write me a short poem about autumn'));
    } catch (error) {
      expect((error as NoCapableModelError).reason).toBe('resources');
      expect((error as NoCapableModelError).blocked).toEqual(['mid']);
    }
  });

  it('routes around a model in cool-down and reports "unhealthy" when it was the only one', () => {
    const r = router([mid, coder], (m) => ({ fit: 'ok', healthy: m.id !== 'mid' }));
    expect(r.route(user('Write me a short poem about autumn')).model.id).toBe('coder');
    const only = router([mid], () => ({ fit: 'ok', healthy: false }));
    try {
      only.route(user('Write me a short poem about autumn'));
      expect.unreachable();
    } catch (error) {
      expect((error as NoCapableModelError).reason).toBe('unhealthy');
    }
  });

  it('a very long single request is still routed in every mode', () => {
    const text = 'analüüsi seda teksti '.repeat(6000);
    for (const mode of ['auto', 'fast', 'balanced', 'deep', 'coding', 'private'] as const) {
      expect(router([tiny, mid]).route(user(text), { mode, minContextWindow: 60000 }).model.id).toBe('mid');
    }
  });
});

describe('provider error classification', () => {
  it.each<[string, number | undefined, string]>([
    ['model requires more system memory (9.1 GiB) than is available (3.2 GiB)', 500, 'out_of_memory'],
    ['CUDA error: out of memory', 500, 'out_of_memory'],
    ['model "foo" not found, try pulling it first', 404, 'model_not_found'],
    ['fetch failed: connect ECONNREFUSED 127.0.0.1:11434', undefined, 'unreachable'],
    ['the request exceeds the available context size', 400, 'context_overflow'],
    ['Too Many Requests', 429, 'rate_limited'],
    ['invalid api key', 401, 'auth'],
    ['something odd', 500, 'server'],
    ['something odd', undefined, 'unknown'],
  ])('%s (%s) → %s', (message, status, kind) => {
    expect(classifyProviderError(message, status)).toBe(kind);
  });

  it('reads the kind from a ProviderError and from an abort', () => {
    expect(providerErrorKind(new ProviderError('ollama', 'out_of_memory', 'x'))).toBe('out_of_memory');
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(providerErrorKind(abort)).toBe('cancelled');
  });
});

describe('catalog metadata', () => {
  it('parses optional metadata and ignores unknown features', () => {
    const [m] = parseModelRegistry(`
models:
  - id: example:8b
    provider: ollama
    tier: medium_local
    context_window: 8192
    max_context_window: 131072
    capabilities: [greeting]
    local: true
    family: example
    parameters_b: 8
    quantization: Q4_K_M
    size_gb: 4.9
    features: [tools, telepathy]
    suitability: { general: 0.5, estonian: 0.3 }
    license: Apache-2.0
    source: https://example.com
    verified_at: 2026-12-04
`);
    expect(m).toMatchObject({
      parametersB: 8,
      quantization: 'Q4_K_M',
      sizeBytes: 4_900_000_000,
      maxContextWindow: 131072,
      features: ['tools'],
      license: 'Apache-2.0',
      origin: 'catalog',
    });
    expect(m?.verifiedAt).toContain('2026');
  });
});

describe('best-effort fallback and exclusion', () => {
  it('answers with a smaller local model, and says so, when no rated model can run', () => {
    const d = router([tiny, mid], (m) => ({ fit: m.id === 'mid' ? 'no' : 'ok', healthy: true })).route(
      user('Kirjuta funktsioon, mis sorteerib massiivi'),
    );
    expect(d.model.id).toBe('tiny');
    expect(d.notice).toMatch(/less reliable/);
  });

  it('never uses a hosted model as a best-effort fallback', () => {
    const hostedOnlyForCode = model('cloud-code', { provider: 'openrouter', tier: 'open_cloud', local: false, capabilities: ['programming'] });
    expect(() => router([hostedOnlyForCode]).route(user('Tere!'))).toThrowError(NoCapableModelError);
  });

  it('does not choose a model that already failed in this turn', () => {
    const r = router([mid, coder]);
    const text = 'Write me a short poem about autumn';
    const first = r.route(user(text));
    const second = r.route(user(text), { excludeModels: [`ollama:${first.model.id}`] });
    expect(second.model.id).not.toBe(first.model.id);
    expect(() => r.route(user(text), { excludeModels: ['ollama:mid', 'ollama:coder'] })).toThrowError(NoCapableModelError);
  });

  it('prefers a model whose usable window can hold a long request', () => {
    const small = model('small-window', { contextWindow: 8192, usableContextWindow: 8192 });
    const grows = model('grows', { contextWindow: 8192, usableContextWindow: 32768 });
    const d = router([small, grows]).route(user('Write me a short poem about autumn'), { minContextWindow: 20000 });
    expect(d.model.id).toBe('grows');
  });
});
