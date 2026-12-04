import { describe, expect, it } from 'vitest';
import { Router } from '../router.js';
import { NoCapableModelError, type Message, type ModelInfo } from '../types.js';

const MODELS: ModelInfo[] = [
  {
    id: 'tiny-local',
    provider: 'ollama',
    tier: 'tiny_local',
    contextWindow: 32768,
    local: true,
    capabilities: ['greeting', 'small_talk', 'simple_question'],
    costPerMTokIn: 0,
    costPerMTokOut: 0,
  },
  {
    id: 'medium-local',
    provider: 'ollama',
    tier: 'medium_local',
    contextWindow: 32768,
    local: true,
    capabilities: ['programming', 'math', 'simple_question'],
    costPerMTokIn: 0,
    costPerMTokOut: 0,
  },
  {
    id: 'open-cloud-cheap',
    provider: 'openrouter',
    tier: 'open_cloud',
    contextWindow: 64000,
    local: false,
    capabilities: ['complex_reasoning', 'research', 'programming', 'long_context'],
    costPerMTokIn: 0.3,
    costPerMTokOut: 1.0,
    requiresEnv: 'OPENROUTER_API_KEY',
  },
  {
    id: 'premium-expensive',
    provider: 'openai',
    tier: 'premium',
    contextWindow: 128000,
    local: false,
    capabilities: ['complex_reasoning', 'research', 'programming', 'multi_agent_task'],
    costPerMTokIn: 5,
    costPerMTokOut: 15,
    requiresEnv: 'OPENAI_API_KEY',
  },
];

function userMsg(content: string): Message[] {
  return [{ role: 'user', content }];
}

describe('Router', () => {
  it('picks the tiny local model for a greeting when everything is available', () => {
    const router = new Router(MODELS, { isAvailable: () => true });
    const decision = router.route(userMsg('hello!'));
    expect(decision.model.id).toBe('tiny-local');
    expect(decision.escalated).toBe(false);
  });

  it('never picks a premium model for a greeting even if only premium is configured', () => {
    // premium doesn't even declare "greeting" capability, so this should throw.
    const router = new Router(MODELS, { isAvailable: (m) => m.id === 'premium-expensive' });
    expect(() => router.route(userMsg('hello!'))).toThrow(NoCapableModelError);
  });

  it('escalates past an unconfigured local tier to the cheapest configured capable model', () => {
    // local models unavailable (e.g. no Ollama running); only cloud tiers configured.
    const router = new Router(MODELS, {
      isAvailable: (m) => m.tier === 'open_cloud' || m.tier === 'premium',
    });
    const decision = router.route(userMsg('fix this ```js\nfunction() {}\n```'));
    expect(decision.model.id).toBe('open-cloud-cheap'); // cheaper of the two configured capable options
    expect(decision.escalated).toBe(true);
  });

  it('prefers the cheapest capable model at the required tier, not just the first match', () => {
    const router = new Router(MODELS, { isAvailable: () => true });
    const decision = router.route(userMsg('I have a null pointer exception in my code, help'));
    expect(decision.model.id).toBe('medium-local'); // programming's min tier, free and capable
  });

  it('routes multi_agent_task straight to premium', () => {
    const router = new Router(MODELS, { isAvailable: () => true });
    const decision = router.route(userMsg('step 1: research this, step 2: write code for it, step 3: test it'));
    expect(decision.model.id).toBe('premium-expensive');
  });

  it('throws NoCapableModelError when no model at all declares the needed capability', () => {
    const router = new Router(MODELS, { isAvailable: () => true });
    expect(() => router.route(userMsg('translate this into french'))).toThrow(NoCapableModelError);
  });

  it('escalates tier when classifier confidence is low', () => {
    // A bare, ambiguous short message defaults to small_talk with confidence 0.4,
    // below the 0.6 escalation threshold, so it should escalate one tier up.
    const router = new Router(MODELS, { isAvailable: () => true });
    const decision = router.route(userMsg('mmk'));
    expect(decision.escalated).toBe(true);
  });

  // ---- Regression: long conversations (previously unroutable past ~16k tokens) ----

  function longHistory(tokens: number): Message[] {
    const history: Message[] = [];
    for (let t = 0; t < tokens; t += 500) {
      history.push({ role: 'user', content: 'q'.repeat(1000) }, { role: 'assistant', content: 'a'.repeat(1000) });
    }
    return history;
  }

  it.each([16_000, 65_000, 100_000])('routes a greeting after %i tokens of history to the tiny local model', (tokens) => {
    const router = new Router(MODELS, { isAvailable: (m) => m.local });
    const decision = router.route([...longHistory(tokens), { role: 'user', content: 'hello!' }]);
    expect(decision.category).toBe('greeting');
    expect(decision.model.id).toBe('tiny-local');
  });

  it('answers a single over-long request locally when no long-context model is available, and says so', () => {
    const router = new Router(MODELS, { isAvailable: (m) => m.local });
    const decision = router.route(userMsg('x'.repeat(80_000)));
    expect(decision.category).toBe('long_context');
    expect(decision.model.local).toBe(true);
    expect(decision.reasoning.join(' ')).toMatch(/largest context window/);
  });

  it('still prefers a model tagged for long_context when one is available', () => {
    const router = new Router(MODELS, { isAvailable: () => true });
    expect(router.route(userMsg('x'.repeat(80_000))).model.id).toBe('open-cloud-cheap');
  });

  it('prefers a model whose window fits the request over a cheaper one that does not', () => {
    const models: ModelInfo[] = [
      { ...MODELS[1]!, id: 'small-window', contextWindow: 4096 },
      { ...MODELS[1]!, id: 'big-window', contextWindow: 32768, costPerMTokIn: 1, costPerMTokOut: 1 },
    ];
    const router = new Router(models, { isAvailable: () => true });
    expect(router.route(userMsg('fix this bug in my function'), { minContextWindow: 10_000 }).model.id).toBe('big-window');
    expect(router.route(userMsg('fix this bug in my function'), { minContextWindow: 2_000 }).model.id).toBe('small-window');
  });

  it('never refuses a request for being too long: with no fitting model it picks the largest window and explains', () => {
    const router = new Router(MODELS, { isAvailable: (m) => m.local });
    const decision = router.route(userMsg('fix this bug in my function'), { minContextWindow: 500_000 });
    expect(decision.model.id).toBe('medium-local');
    expect(decision.reasoning.join(' ')).toMatch(/will be condensed/);
  });

  it('falls back to the strongest available model below the required tier, not the weakest', () => {
    // complex_reasoning needs open_cloud; only the two local tiers are available here.
    const models = MODELS.map((m) => (m.local ? { ...m, capabilities: [...m.capabilities, 'complex_reasoning' as const] } : m));
    const router = new Router(models, { isAvailable: (m) => m.local });
    const long = 'Explain in depth '.repeat(20) + 'why democracies sometimes elect authoritarian leaders and what structural factors contribute to it';
    const decision = router.route(userMsg(long));
    expect(decision.category).toBe('complex_reasoning');
    expect(decision.model.id).toBe('medium-local');
  });
});

describe('Router: a requirement of the request (an attached image)', () => {
  const vision: ModelInfo = { ...MODELS[1]!, id: 'vision-local', features: ['vision'], capabilities: ['simple_question'] };
  const acceptsImages = { label: 'image input', test: (m: ModelInfo) => m.features?.includes('vision') === true };

  it('considers only models that meet it, whatever the message was classified as', () => {
    const router = new Router([...MODELS, vision], { isAvailable: () => true });
    const decision = router.route(userMsg('hello!'), { requirement: acceptsImages });
    expect(decision.model.id).toBe('vision-local');
    expect(decision.reasoning.join(' ')).toContain('image input');
  });

  it('continues without it and says so when no usable model meets it', () => {
    const router = new Router(MODELS, { isAvailable: () => true });
    const decision = router.route(userMsg('hello!'), { requirement: acceptsImages });
    expect(decision.model.id).toBe('tiny-local');
    expect(decision.reasoning.join(' ')).toContain('no usable model has image input');
  });

  it('never lifts local-only: a hosted model that meets it is not considered', () => {
    const hostedVision: ModelInfo = { ...MODELS[2]!, id: 'hosted-vision', features: ['vision'] };
    const router = new Router([...MODELS, hostedVision], { isAvailable: () => true });
    const decision = router.route(userMsg('hello!'), { requirement: acceptsImages, localOnly: true });
    expect(decision.model.local).toBe(true);
  });
});
