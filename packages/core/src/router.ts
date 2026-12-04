import { classify } from './classifier.js';
import {
  TIER_ORDER,
  type Category,
  type IntelligenceMode,
  type Message,
  type ModelInfo,
  type ModelSuitability,
  type RoutingDecision,
  type Tier,
} from './types.js';
import { NoCapableModelError } from './types.js';

/** Minimum tier required to handle each category, absent any escalation. */
const CATEGORY_MIN_TIER: Record<Category, Tier> = {
  greeting: 'tiny_local',
  small_talk: 'tiny_local',
  simple_question: 'tiny_local',
  translation: 'medium_local',
  programming: 'medium_local',
  math: 'medium_local',
  writing: 'medium_local',
  planning: 'medium_local',
  document_analysis: 'medium_local',
  image_understanding: 'medium_local',
  ocr: 'medium_local',
  audio: 'medium_local',
  complex_reasoning: 'open_cloud',
  research: 'open_cloud',
  long_context: 'open_cloud',
  multi_agent_task: 'premium',
};

/** Below this confidence, the router escalates one tier as a safety margin. */
const CONFIDENCE_ESCALATION_THRESHOLD = 0.6;

function tierIndex(tier: Tier): number {
  return TIER_ORDER.indexOf(tier);
}

/**
 * What the host knows about running one model on this machine right now.
 * The router stays pure: it is handed this verdict, it never measures.
 */
export interface ModelAssessment {
  /** `ok`: fits the memory budget. `tight`: runs, but close to the limit. `no`: would not fit. */
  fit: 'ok' | 'tight' | 'no';
  /** False while the model is in a cool-down after repeated failures. */
  healthy: boolean;
  /** Generation speed measured on this machine, when known. */
  tokensPerSecond?: number;
}

export interface RouterOptions {
  /** Predicate for whether a given model's underlying provider is currently usable (key present, endpoint reachable). */
  isAvailable: (model: ModelInfo) => boolean;
  /** Resource and health verdict for a model. Omitted: every model is assumed to fit and be healthy. */
  assess?: (model: ModelInfo) => ModelAssessment;
}

export interface RouteOptions {
  /**
   * Smallest context window (in tokens) that can hold the parts of this
   * request that cannot be trimmed: system instructions, the latest user
   * message and the reply reserve. Models that fit are preferred; if none
   * fits, the router still picks one and says so, and the context assembler
   * condenses the input — a request is never refused for being long.
   */
  minContextWindow?: number;
  /** How the user wants this turn answered. Default `auto`. */
  mode?: IntelligenceMode;
  /** A model the user picked by hand (`id` or `provider:id`). Honoured unless privacy, availability, memory or health rules it out. */
  explicitModel?: string;
  /** Hosted models are off limits (also implied by mode `private`). */
  localOnly?: boolean;
  /** Models (`provider:id`) that already failed in this turn and must not be chosen again. */
  excludeModels?: string[];
  /**
   * Something the request needs from the model beyond its category — an
   * attached image needs a model that accepts images. When a usable model
   * passes the test, only such models are considered; when none does,
   * routing continues without the requirement and says so. The caller must
   * then not pretend the requirement was met.
   */
  requirement?: { label: string; test: (model: ModelInfo) => boolean };
}

const byCost = (a: ModelInfo, b: ModelInfo) => a.costPerMTokIn + a.costPerMTokOut - (b.costPerMTokIn + b.costPerMTokOut);

const TIER_DEFAULT_SUITABILITY: Record<Tier, number> = {
  tiny_local: 0.2,
  medium_local: 0.5,
  open_cloud: 0.7,
  premium: 0.9,
  moe: 0.9,
};

function suitability(model: ModelInfo, kind: keyof ModelSuitability): number {
  return model.suitability?.[kind] ?? model.suitability?.general ?? TIER_DEFAULT_SUITABILITY[model.tier];
}

/** Categories that are answered the same way in every mode: a greeting does not need the largest model. */
const TRIVIAL: readonly Category[] = ['greeting', 'small_talk'];

const REASONING_CATEGORIES: readonly Category[] = ['complex_reasoning', 'math', 'planning', 'research', 'multi_agent_task'];

export class Router {
  constructor(
    private readonly models: ModelInfo[],
    private readonly options: RouterOptions,
  ) {}

  private assess(model: ModelInfo): ModelAssessment {
    return this.options.assess?.(model) ?? { fit: 'ok', healthy: true };
  }

  route(messages: Message[], routeOptions: RouteOptions = {}): RoutingDecision {
    const classification = classify(messages);
    const mode: IntelligenceMode = routeOptions.mode ?? 'auto';
    const localOnly = routeOptions.localOnly === true || mode === 'private';
    const language = classification.language ?? 'unknown';
    const category = classification.category;
    const reasoning: string[] = [
      `classified as "${category}" (confidence ${classification.confidence.toFixed(2)}): ${classification.signals.join('; ')}`,
    ];
    if (mode !== 'auto') reasoning.push(`mode "${mode}"`);
    if (localOnly) reasoning.push('local-only: hosted models are excluded');

    const excluded = new Set(routeOptions.excludeModels ?? []);
    const allowed = (m: ModelInfo) => (!localOnly || m.local) && !excluded.has(`${m.provider}:${m.id}`);
    /** The window a model can be given for this request. */
    const windowOf = (m: ModelInfo) => Math.max(m.usableContextWindow ?? 0, m.contextWindow);
    const fitRank = (m: ModelInfo) => (this.assess(m).fit === 'ok' ? 0 : 1);
    const finish = (chosen: ModelInfo, escalated: boolean, extra: Partial<RoutingDecision> = {}): RoutingDecision => {
      reasoning.push(`selected "${chosen.id}" (${chosen.provider}, tier "${chosen.tier}")`);
      if (this.assess(chosen).fit === 'tight') {
        reasoning.push('this model is close to the memory budget; the context window is kept small');
      }
      return {
        model: chosen,
        category,
        confidence: classification.confidence,
        tier: chosen.tier,
        escalated,
        reasoning,
        mode,
        language,
        ...extra,
      };
    };

    // ---- 1. A model the user picked by hand ----------------------------
    let notice: string | undefined;
    if (routeOptions.explicitModel) {
      const wanted = routeOptions.explicitModel;
      const model = this.models.find((m) => m.id === wanted || `${m.provider}:${m.id}` === wanted);
      let refusal: string | undefined;
      if (!model) refusal = `"${wanted}" is not installed or configured`;
      else if (!allowed(model)) refusal = `"${model.id}" is a hosted model and local-only mode is on`;
      else if (!this.options.isAvailable(model)) refusal = `"${model.id}" is not available right now`;
      else if (this.assess(model).fit === 'no') refusal = `"${model.id}" does not fit this computer's memory budget`;
      else if (!this.assess(model).healthy) refusal = `"${model.id}" failed repeatedly and is paused for a few minutes`;

      if (model && !refusal) {
        reasoning.push(`the user selected "${model.id}" explicitly`);
        return finish(model, false, { explicit: true });
      }
      // Never bypass privacy or resource protection for an explicit choice:
      // fall back to automatic selection and say so visibly.
      notice = `${refusal}; a model was chosen automatically instead.`;
      reasoning.push(`explicit selection not honoured: ${refusal}`);
    }

    // ---- 2. Required tier ------------------------------------------------
    const trivial = TRIVIAL.includes(category);
    const effectiveMode: IntelligenceMode = trivial && (mode === 'deep' || mode === 'coding') ? 'balanced' : mode;
    let requiredTier = CATEGORY_MIN_TIER[category];
    let escalated = false;

    if (effectiveMode !== 'fast' && classification.confidence < CONFIDENCE_ESCALATION_THRESHOLD) {
      const nextIndex = Math.min(tierIndex(requiredTier) + 1, TIER_ORDER.length - 1);
      const escalatedTier = TIER_ORDER[nextIndex];
      if (escalatedTier && escalatedTier !== requiredTier) {
        reasoning.push(
          `confidence ${classification.confidence.toFixed(2)} is below the ${CONFIDENCE_ESCALATION_THRESHOLD} threshold, escalating minimum tier from "${requiredTier}" to "${escalatedTier}"`,
        );
        requiredTier = escalatedTier;
        escalated = true;
      }
    }

    // What the request itself needs to fit. Lifetime conversation history is
    // NOT part of this: it is summarized and trimmed to whatever window the
    // chosen model has, so it can never make a request unroutable.
    const minContextWindow = Math.max(routeOptions.minContextWindow ?? 0, 0);

    // ---- 3. Candidate pool -----------------------------------------------
    // Coding mode answers with a programming model whatever the message looks like.
    const skill: Category = effectiveMode === 'coding' ? 'programming' : category;
    let declaring = this.models.filter((m) => m.capabilities.includes(skill));
    if (declaring.length === 0) {
      throw new NoCapableModelError(category);
    }

    const usable = (m: ModelInfo) => allowed(m) && this.options.isAvailable(m);
    const runnable = (m: ModelInfo) => this.assess(m).fit !== 'no' && this.assess(m).healthy;

    // A feature the request cannot do without (an image needs a model that
    // accepts images) narrows the pool — whatever the message was classified as.
    const requirement = routeOptions.requirement;
    if (requirement) {
      const meeting = this.models.filter((m) => requirement.test(m) && usable(m) && runnable(m));
      if (meeting.length) {
        declaring = meeting;
        reasoning.push(`the request needs ${requirement.label}: only models that have it are considered`);
      } else {
        reasoning.push(`no usable model has ${requirement.label}; continuing without it`);
      }
    }
    const reachable = declaring.filter(usable);
    let pool = reachable.filter(runnable);

    if (reachable.length > pool.length) {
      const memory = reachable.filter((m) => this.assess(m).fit === 'no').map((m) => m.id);
      const paused = reachable.filter((m) => this.assess(m).fit !== 'no' && !this.assess(m).healthy).map((m) => m.id);
      if (memory.length) reasoning.push(`skipped for memory: ${memory.join(', ')}`);
      if (paused.length) reasoning.push(`skipped after repeated failures: ${paused.join(', ')}`);
    }

    // No model rated for this kind of request can run right now. Any other
    // usable local model still answers — said openly — rather than failing a
    // request the machine could attempt. "long_context" in particular
    // describes the size of the input, not a skill.
    let sizeFallback = false;
    if (pool.length === 0) {
      // Local models only: a hosted model is never used for something it was not listed for.
      const others = this.models.filter((m) => m.local && usable(m) && runnable(m) && !m.features?.includes('embedding'));
      if (others.length > 0) {
        pool = others;
        if (category === 'long_context') {
          sizeFallback = true;
        } else {
          notice = [
            notice,
            `No installed model that is rated for this kind of request can run right now, so a smaller one answered. The answer may be less reliable.`,
          ]
            .filter(Boolean)
            .join(' ');
          reasoning.push(`no usable model is rated for "${skill}"; best effort with another usable model`);
          requiredTier = 'tiny_local';
        }
      }
    }

    if (pool.length === 0) {
      // Say why, most specific reason first.
      const candidates = this.models.filter((m) => this.options.isAvailable(m) && !excluded.has(`${m.provider}:${m.id}`));
      const local = candidates.filter(allowed);
      if (local.length === 0 && localOnly && candidates.some((m) => !m.local)) {
        throw new NoCapableModelError(category, 'privacy', candidates.filter((m) => !m.local).map((m) => m.id));
      }
      const tooLarge = local.filter((m) => this.assess(m).fit === 'no');
      if (local.length > 0 && tooLarge.length === local.length) {
        throw new NoCapableModelError(category, 'resources', tooLarge.map((m) => m.id));
      }
      const paused = local.filter((m) => !this.assess(m).healthy);
      if (paused.length > 0) throw new NoCapableModelError(category, 'unhealthy', paused.map((m) => m.id));
      throw new NoCapableModelError(category);
    }

    const fitting = pool.filter((m) => windowOf(m) >= minContextWindow);
    const candidates = fitting.length > 0 ? fitting : pool;
    if (fitting.length === 0 && minContextWindow > 0) {
      reasoning.push(
        `no available model has a context window of ~${minContextWindow} tokens; the input will be condensed to fit the model chosen`,
      );
    }

    // ---- 4. Choice ---------------------------------------------------------
    const estonian = (m: ModelInfo) => (language === 'et' ? suitability(m, 'estonian') : 0);
    const skillKind: keyof ModelSuitability =
      skill === 'programming' ? 'coding' : REASONING_CATEGORIES.includes(skill) ? 'reasoning' : 'general';
    /** Within one tier: fits comfortably, cheapest, best at the language, best at the kind of work. */
    const withinTier = (a: ModelInfo, b: ModelInfo) =>
      fitRank(a) - fitRank(b) ||
      byCost(a, b) ||
      estonian(b) - estonian(a) ||
      suitability(b, skillKind) - suitability(a, skillKind);

    let chosen: ModelInfo | undefined;

    if (sizeFallback || fitting.length === 0) {
      // Size is the binding constraint: take the largest window, breaking ties toward the stronger tier.
      chosen = [...candidates].sort(
        (a, b) => windowOf(b) - windowOf(a) || tierIndex(b.tier) - tierIndex(a.tier) || byCost(a, b),
      )[0];
      if (chosen && sizeFallback) {
        reasoning.push(
          `no available model is tagged for "long_context"; using the available model with the largest context window`,
        );
      }
    } else if (effectiveMode === 'fast') {
      // The lightest capable model; among equals the one measured fastest here, then the smallest.
      chosen = [...candidates].sort(
        (a, b) =>
          tierIndex(a.tier) - tierIndex(b.tier) ||
          fitRank(a) - fitRank(b) ||
          (this.assess(b).tokensPerSecond ?? 0) - (this.assess(a).tokensPerSecond ?? 0) ||
          (a.parametersB ?? Infinity) - (b.parametersB ?? Infinity) ||
          byCost(a, b),
      )[0];
      reasoning.push('fast mode: the lightest capable model');
    } else if (effectiveMode === 'deep') {
      // The strongest model that fits, preferring one that can think before answering.
      const thinks = (m: ModelInfo) => (m.features?.includes('thinking') ? 1 : 0);
      chosen = [...candidates].sort(
        (a, b) =>
          tierIndex(b.tier) - tierIndex(a.tier) ||
          fitRank(a) - fitRank(b) ||
          thinks(b) - thinks(a) ||
          suitability(b, 'reasoning') - suitability(a, 'reasoning') ||
          estonian(b) - estonian(a) ||
          (b.parametersB ?? 0) - (a.parametersB ?? 0) ||
          byCost(a, b),
      )[0];
      reasoning.push('deep think: the strongest model that fits this computer');
      escalated = chosen ? tierIndex(chosen.tier) > tierIndex(CATEGORY_MIN_TIER[category]) : escalated;
    } else if (effectiveMode === 'coding') {
      const floor = Math.max(tierIndex('medium_local'), 0);
      const strongEnough = candidates.filter((m) => tierIndex(m.tier) >= floor);
      chosen = [...(strongEnough.length > 0 ? strongEnough : candidates)].sort(
        (a, b) =>
          fitRank(a) - fitRank(b) ||
          suitability(b, 'coding') - suitability(a, 'coding') ||
          tierIndex(b.tier) - tierIndex(a.tier) ||
          byCost(a, b),
      )[0];
      reasoning.push('coding mode: the best available programming model');
    } else {
      // Walk tiers upward from requiredTier until we find an available model.
      for (let i = tierIndex(requiredTier); i < TIER_ORDER.length; i++) {
        const tier = TIER_ORDER[i];
        const atThisTier = candidates.filter((m) => m.tier === tier).sort(withinTier);
        if (atThisTier.length > 0) {
          chosen = atThisTier[0];
          if (tier !== requiredTier) {
            reasoning.push(
              `no configured model available at required tier "${requiredTier}", escalated further to "${tier}"`,
            );
            escalated = true;
          }
          break;
        }
      }

      // Last resort: an available capable model below the required tier is
      // better than failing the request outright.
      if (!chosen) {
        chosen = [...candidates].sort((a, b) => tierIndex(b.tier) - tierIndex(a.tier) || withinTier(a, b))[0];
        if (chosen) {
          reasoning.push(
            `no configured model met the required tier; falling back to the best available configured model ("${chosen.tier}")`,
          );
        }
      }
    }

    if (!chosen) {
      throw new NoCapableModelError(category);
    }

    return finish(chosen, escalated, notice ? { notice } : {});
  }
}
