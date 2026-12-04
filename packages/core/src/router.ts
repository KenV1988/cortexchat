import { classify } from './classifier.js';
import {
  TIER_ORDER,
  type Category,
  type Message,
  type ModelInfo,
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

export interface RouterOptions {
  /** Predicate for whether a given model's underlying provider is currently usable (key present, endpoint reachable). */
  isAvailable: (model: ModelInfo) => boolean;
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
}

const byCost = (a: ModelInfo, b: ModelInfo) => a.costPerMTokIn + a.costPerMTokOut - (b.costPerMTokIn + b.costPerMTokOut);

export class Router {
  constructor(
    private readonly models: ModelInfo[],
    private readonly options: RouterOptions,
  ) {}

  route(messages: Message[], routeOptions: RouteOptions = {}): RoutingDecision {
    const classification = classify(messages);
    const reasoning: string[] = [
      `classified as "${classification.category}" (confidence ${classification.confidence.toFixed(2)}): ${classification.signals.join('; ')}`,
    ];

    let requiredTier = CATEGORY_MIN_TIER[classification.category];
    let escalated = false;

    if (classification.confidence < CONFIDENCE_ESCALATION_THRESHOLD) {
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

    const declaring = this.models.filter((m) => m.capabilities.includes(classification.category));
    if (declaring.length === 0) {
      throw new NoCapableModelError(classification.category);
    }

    let pool = declaring.filter((m) => this.options.isAvailable(m));

    // "long_context" describes the size of the input, not a skill. When no
    // model tagged for it is usable (typically: cloud models not configured),
    // any usable model can still answer — the one with the largest window
    // loses the least — instead of failing a request that is merely long.
    let sizeFallback = false;
    if (pool.length === 0 && classification.category === 'long_context') {
      pool = this.models.filter((m) => this.options.isAvailable(m));
      sizeFallback = pool.length > 0;
    }

    if (pool.length === 0) {
      throw new NoCapableModelError(classification.category);
    }

    const fitting = pool.filter((m) => m.contextWindow >= minContextWindow);
    const candidates = fitting.length > 0 ? fitting : pool;
    if (fitting.length === 0 && minContextWindow > 0) {
      reasoning.push(
        `no available model has a context window of ~${minContextWindow} tokens; the input will be condensed to fit the model chosen`,
      );
    }

    let chosen: ModelInfo | undefined;

    if (sizeFallback || fitting.length === 0) {
      // Size is the binding constraint: take the largest window, breaking ties toward the stronger tier.
      chosen = [...candidates].sort(
        (a, b) => b.contextWindow - a.contextWindow || tierIndex(b.tier) - tierIndex(a.tier) || byCost(a, b),
      )[0];
      if (chosen && sizeFallback) {
        reasoning.push(
          `no available model is tagged for "long_context"; using the available model with the largest context window`,
        );
      }
    } else {
      // Walk tiers upward from requiredTier until we find an available model.
      for (let i = tierIndex(requiredTier); i < TIER_ORDER.length; i++) {
        const tier = TIER_ORDER[i];
        const atThisTier = candidates.filter((m) => m.tier === tier).sort(byCost);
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
        chosen = [...candidates].sort((a, b) => tierIndex(b.tier) - tierIndex(a.tier) || byCost(a, b))[0];
        if (chosen) {
          reasoning.push(
            `no configured model met the required tier; falling back to the best available configured model ("${chosen.tier}")`,
          );
        }
      }
    }

    if (!chosen) {
      throw new NoCapableModelError(classification.category);
    }

    reasoning.push(`selected "${chosen.id}" (${chosen.provider}, tier "${chosen.tier}")`);

    return {
      model: chosen,
      category: classification.category,
      confidence: classification.confidence,
      tier: chosen.tier,
      escalated,
      reasoning,
    };
  }
}
