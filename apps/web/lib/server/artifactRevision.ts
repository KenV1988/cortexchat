import { randomUUID } from 'node:crypto';
import {
  ArtifactError,
  asksForChange,
  describeSpecChanges,
  extractSpecJson,
  formulaCellCount,
  isPictureSpec,
  isRevisableFormat,
  mostRecentCandidate,
  newLiteralNumbers,
  parseSpec,
  resolveRevisionTarget,
  restorePictures,
  revisionInstructions,
  validateRevisedSpec,
  withoutPictures,
  type Artifact,
  type ArtifactSpec,
  type ArtifactStore,
  type RevisionCandidate,
  type SpecChange,
} from '@cortexchat/artifacts';
import {
  NoCapableModelError,
  detectLanguage,
  estimateMessageTokens,
  estimateTokens,
  type IntelligenceMode,
  type Message,
  type RoutingDecision,
  type StreamChunk,
} from '@cortexchat/core';
import { conversations as conversationsTable, messages as messagesTable } from '@cortexchat/db';
import { assembleContext, type HistoryMessage } from '@cortexchat/memory';
import { eq } from 'drizzle-orm';
import { revisionReplyText, whichFileText } from '../../components/knowledge/revisionText';
import { createTranslator, type Lang } from '../i18n';
import type { ChatStreamEvent, ChatTurnDeps, PreparedModelCall } from './chatTurn';

/**
 * Revising a generated file from a request in words — in a chat message
 * ("add VAT calculations to the spreadsheet") or from the Files page.
 *
 * Specification-based regeneration, not editing of an Office file: the
 * stored specification of one version is supplied to a model as data, the
 * model answers with a complete revised specification, the application
 * validates it like any other (schema, kind, format, every formula through
 * `checkFormula`) and the artifact store generates, reopens and checks a NEW
 * version beside the old one. The earlier version is never touched.
 *
 * The model call goes through the same machinery as a chat reply: the
 * router (local-only respected, no fallback to a hosted model), the
 * resource guard (`prepare`), the context assembler (the specification is
 * placed in its `documents` section and must fit whole), and the caller's
 * inference slot.
 */

/** What a revision needs from the model side; the chat turn's own dependencies satisfy it. */
export type RevisionModelDeps = Pick<
  ChatTurnDeps,
  'route' | 'chat' | 'prepare' | 'tokenScale' | 'recordSuccess' | 'recordFailure'
> & { stallTimeoutMs?: number };
export type RevisionStore = Pick<ArtifactStore, 'get' | 'versions' | 'regenerate'>;

export interface RevisionRequest {
  artifactId: string;
  /** The request in words. In a chat turn it is the latest message of `history`. */
  instruction: string;
  /** The conversation, oldest first, ending with the request. Absent: the request alone. */
  history?: HistoryMessage[];
  localOnly: boolean;
  mode?: IntelligenceMode;
  explicitModel?: string;
  signal?: AbortSignal;
}

export interface RevisionModelInfo {
  id: string;
  provider: string;
  local: boolean;
}

export type RevisionFailureCode =
  | 'not_found'
  | 'not_revisable'
  | 'no_model'
  | 'too_large'
  | 'model_failed'
  | 'invalid_spec'
  | 'unchanged'
  | 'generation_failed'
  | 'stopped';

export type RevisionOutcome =
  | {
      ok: true;
      artifact: Artifact;
      previous: Artifact;
      versions: Artifact[];
      /** Counted from the two specifications by the application. */
      changes: SpecChange[];
      /** Numbers in the new specification that were not in the previous one: written by the model, not calculated. */
      newNumbers: { count: number; examples: string[] };
      /** Spreadsheet formula cells in the new version (calculated by the spreadsheet program when the file is opened). */
      formulaCells: number;
      model: RevisionModelInfo;
      /** Model calls made (at most MAX_ATTEMPTS). */
      attempts: number;
    }
  | {
      ok: false;
      code: RevisionFailureCode;
      message: string;
      model?: RevisionModelInfo;
      previous?: Artifact;
      failed?: Artifact;
    };

export type RevisionProgress = Extract<ChatStreamEvent, { type: 'meta' | 'status' }>;

/** At most this many model calls per revision: the first answer, and one more if it was refused. */
export const MAX_REVISION_ATTEMPTS = 2;
/** A specification larger than this is not sent to a model for revision. */
const MAX_SPEC_TOKENS = 24_000;
const MAX_INPUT_TOKENS = 48_000;
const MIN_CONTEXT = 2048;
const DEFAULT_STALL_MS = 180_000;
const SPEC_TITLE = 'Current specification';

const fail = (
  code: RevisionFailureCode,
  message: string,
  extra: { model?: RevisionModelInfo; previous?: Artifact; failed?: Artifact } = {},
): RevisionOutcome => ({ ok: false, code, message, ...extra });
const info = (decision: RoutingDecision): RevisionModelInfo => ({
  id: decision.model.id,
  provider: decision.model.provider,
  local: decision.model.local,
});

/**
 * Asks a model for a revised specification of one stored file, checks it
 * and generates the new version. Yields routing and progress events (the
 * same shapes as a chat turn's) and returns the outcome; never throws for
 * a refusal, a model failure or a file that failed its checks.
 *
 * The caller holds the inference slot.
 */
export async function* reviseArtifact(
  deps: RevisionModelDeps,
  store: RevisionStore,
  req: RevisionRequest,
): AsyncGenerator<RevisionProgress, RevisionOutcome> {
  const source = store.get(req.artifactId);
  if (!source) return fail('not_found', 'That file does not exist.');
  if (source.status !== 'ready')
    return fail('not_revisable', 'Only a file that was generated successfully can be revised.', {
      previous: source,
    });
  if (!isRevisableFormat(source.format))
    return fail('not_revisable', 'An archive is not revised; revise the files in it instead.', {
      previous: source,
    });
  if (isPictureSpec(source.spec))
    return fail('not_revisable', 'A generated picture is not revised in words; generate a new picture instead.', {
      previous: source,
    });
  let original: ArtifactSpec;
  try {
    original = parseSpec(source.spec);
  } catch {
    return fail(
      'not_revisable',
      'The stored specification of this file cannot be read, so it cannot be revised.',
      { previous: source },
    );
  }

  const { spec: shown, kept } = withoutPictures(original);
  const specJson = JSON.stringify(shown);
  const specTokens = estimateTokens(specJson);
  if (specTokens > MAX_SPEC_TOKENS)
    return fail(
      'too_large',
      `This file is too large to be revised by a model (its specification is about ${specTokens} tokens; the limit is ${MAX_SPEC_TOKENS}).`,
      { previous: source },
    );

  const history: HistoryMessage[] = req.history?.length
    ? req.history
    : [{ id: 'revision-request', role: 'user', content: req.instruction }];
  const latest = history[history.length - 1]!;
  // The revised specification is about as long as the current one, plus what the request adds.
  const outputTokens = Math.ceil(specTokens * 1.4) + 512;
  let refused: string | undefined;
  let lastModel: RevisionModelInfo | undefined;

  for (let attempt = 1; attempt <= MAX_REVISION_ATTEMPTS; attempt++) {
    const system = revisionInstructions(original.kind, source.format, refused);
    const needed =
      Math.ceil((estimateTokens(system) + specTokens + estimateMessageTokens(latest) + 96) / 0.9) +
      outputTokens;
    let routing: RoutingDecision;
    try {
      routing = deps.route(history, {
        minContextWindow: needed,
        ...(req.mode ? { mode: req.mode } : {}),
        ...(req.explicitModel ? { explicitModel: req.explicitModel } : {}),
        ...(req.localOnly ? { localOnly: true } : {}),
      });
    } catch (err) {
      if (err instanceof NoCapableModelError)
        return fail('no_model', 'No model is available to revise the file right now.', {
          previous: source,
        });
      throw err;
    }
    const model = routing.model;
    lastModel = info(routing);
    yield {
      type: 'meta',
      routing: {
        model: model.id,
        provider: model.provider,
        local: model.local,
        category: routing.category,
        tier: routing.tier,
        confidence: routing.confidence,
        escalated: routing.escalated,
        reasoning: [
          ...routing.reasoning,
          `revising the generated file "${source.filename}" (version ${source.version}) from its specification`,
        ],
        ...(routing.mode ? { mode: routing.mode } : {}),
        ...(routing.language ? { language: routing.language } : {}),
        ...(routing.explicit ? { explicit: true } : {}),
        ...(routing.notice ? { notice: routing.notice } : {}),
      },
    };

    // ---- Resource guard ----
    let prepared: PreparedModelCall = { contextWindow: model.contextWindow, notes: [] };
    if (deps.prepare) {
      try {
        prepared = await deps.prepare(model, needed);
      } catch (err) {
        deps.recordFailure?.(model, err);
        return fail(
          'no_model',
          err instanceof Error
            ? err.message.slice(0, 400)
            : `${model.id} cannot be loaded right now.`,
          { model: lastModel, previous: source },
        );
      }
    }

    // ---- The prompt, through the context assembler; the specification must be in it whole ----
    const scale = Math.min(Math.max(deps.tokenScale?.(model) ?? 1, 1), 1.6);
    // The whole conversation when it fits beside the specification; otherwise the request alone
    // (the assembler marks what it leaves out). The specification itself is never shortened.
    const assemble = (run: HistoryMessage[]) =>
      assembleContext({
        contextWindow: Math.max(Math.floor(prepared.contextWindow / scale), MIN_CONTEXT),
        systemPrompt: system,
        history: run,
        documents: [
          {
            title: `${SPEC_TITLE} of "${source.filename}" (version ${source.version}, ${original.kind})`,
            content: specJson,
          },
        ],
        desiredOutputTokens: outputTokens,
        maxInputTokens: MAX_INPUT_TOKENS,
      });
    const isWhole = (c: ReturnType<typeof assembleContext>) =>
      c.report.documentsIncluded === 1 && c.messages.some((m) => m.content.includes(specJson));
    let context = assemble(history);
    if (!isWhole(context) && history.length > 1) context = assemble([latest]);
    const whole = isWhole(context);
    if (!whole || context.report.plan.reservedOutput < Math.ceil(specTokens * 1.05) + 64) {
      return fail(
        'too_large',
        `This file is too large to revise with ${model.id} in a context window of ${prepared.contextWindow} tokens: its whole specification (about ${specTokens} tokens) and the complete revised one must both fit. A model with a larger context window, or a shorter file, is needed.`,
        { model: lastModel, previous: source },
      );
    }

    yield {
      type: 'status',
      message:
        attempt === 1
          ? `Asking ${model.id} for a revised specification of ${source.filename}…`
          : `Asking ${model.id} once more…`,
    };

    // ---- One model call, with stall detection and cancellation ----
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    if (req.signal?.aborted) onAbort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        abort.abort();
      }, deps.stallTimeoutMs ?? DEFAULT_STALL_MS);
    };
    let text = '';
    let finish: StreamChunk['finishReason'];
    let usage: StreamChunk['usage'];
    let failure: unknown;
    const startedAt = Date.now();
    let ttftMs: number | undefined;
    try {
      arm();
      const messages: Message[] = context.messages;
      for await (const chunk of deps.chat(model, {
        model: model.id,
        messages,
        options: {
          signal: abort.signal,
          format: 'json',
          temperature: 0.2,
          ...(model.local
            ? {
                contextWindow: prepared.contextWindow,
                maxTokens: Math.floor(context.report.plan.reservedOutput * scale),
              }
            : {}),
          ...(prepared.threads ? { threads: prepared.threads } : {}),
          ...(prepared.keepAliveSeconds !== undefined
            ? { keepAliveSeconds: prepared.keepAliveSeconds }
            : {}),
          ...(model.features?.includes('thinking') ? { think: false } : {}),
        },
      })) {
        if (abort.signal.aborted) break;
        arm();
        if (chunk.delta) {
          ttftMs ??= Date.now() - startedAt;
          text += chunk.delta;
        }
        if (chunk.usage) usage = chunk.usage;
        if (chunk.finishReason) finish = chunk.finishReason;
        if (chunk.done) break;
      }
    } catch (err) {
      failure = err;
    } finally {
      if (timer) clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    }
    if (req.signal?.aborted)
      return fail('stopped', 'Stopped. No new version was made.', {
        model: lastModel,
        previous: source,
      });
    if (stalled) {
      deps.recordFailure?.(
        model,
        Object.assign(new Error('no output before the stall timeout'), { name: 'TimeoutError' }),
      );
      return fail(
        'model_failed',
        `${model.id} produced no output for a long time, so the request was stopped. No new version was made.`,
        { model: lastModel, previous: source },
      );
    }
    if (failure) {
      deps.recordFailure?.(model, failure);
      return fail(
        'model_failed',
        `${model.id} could not answer: ${(failure instanceof Error ? failure.message : String(failure)).slice(0, 300)}`,
        { model: lastModel, previous: source },
      );
    }
    deps.recordSuccess?.(model, { ...(ttftMs !== undefined ? { ttftMs } : {}) });
    void usage;
    if (finish === 'length') {
      return fail(
        'too_large',
        `${model.id} reached its length limit before the revised specification was complete. No new version was made.`,
        { model: lastModel, previous: source },
      );
    }

    // ---- Validate: nothing is repaired; a refused answer may be asked for once more ----
    let revised: ArtifactSpec;
    try {
      revised = validateRevisedSpec(
        original,
        restorePictures(extractSpecJson(text), kept),
        source.format,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const code: RevisionFailureCode =
        err instanceof ArtifactError && err.code === 'unchanged' ? 'unchanged' : 'invalid_spec';
      if (attempt < MAX_REVISION_ATTEMPTS) {
        refused = reason;
        yield { type: 'status', message: `The answer was refused (${reason.slice(0, 160)}).` };
        continue;
      }
      return fail(
        code,
        `The model's revised specification was refused, so no new version was made: ${reason}`,
        { model: lastModel, previous: source },
      );
    }

    yield { type: 'status', message: 'Generating the new version and reopening it to check it…' };
    const artifact = await store.regenerate(source.id, revised);
    if (artifact.status !== 'ready') {
      return fail(
        'generation_failed',
        artifact.error ?? 'The new version did not pass its checks.',
        { model: lastModel, previous: source, failed: artifact },
      );
    }
    return {
      ok: true,
      artifact,
      previous: source,
      versions: store.versions(artifact.id),
      changes: describeSpecChanges(original, revised),
      newNumbers: newLiteralNumbers(original, revised),
      formulaCells: formulaCellCount(revised),
      model: lastModel,
      attempts: attempt,
    };
  }
  return fail('invalid_spec', 'No acceptable revised specification was received.', {
    ...(lastModel ? { model: lastModel } : {}),
    previous: source,
  });
}

// ---------------------------------------------------------------------------
// In a chat turn
// ---------------------------------------------------------------------------

export interface ArtifactTurnInput {
  deps: ChatTurnDeps;
  conversationId: string;
  /** The conversation's active messages, oldest first, ending with the user's latest message. */
  history: HistoryMessage[];
  rows: ReadonlyArray<{ id: string; role: string; content: string; createdAt: number }>;
  localOnly: boolean;
  mode?: IntelligenceMode;
  explicitModel?: string;
  signal?: AbortSignal;
}

/** Handles the turn (and returns true) when the latest message asks to change a file generated in this conversation. */
export type ArtifactTurnHandler = (
  input: ArtifactTurnInput,
) => AsyncGenerator<ChatStreamEvent, boolean>;

const toCandidate = (a: Artifact): RevisionCandidate => ({
  id: a.id,
  lineageId: a.lineageId,
  filename: a.filename,
  format: a.format,
  version: a.version,
  createdAt: a.createdAt,
});

export function replyLanguage(text: string): Lang {
  return detectLanguage(text).language === 'et' ? 'et' : 'en';
}

/**
 * The chat hook. Cheap when it does not apply: one query for the
 * conversation's files, and word matching on the message. A request that
 * could mean more than one file is answered with the list of files — no
 * file is guessed and no model is called.
 */
export function createArtifactTurnHandler(
  store: RevisionStore & Pick<ArtifactStore, 'list'>,
  options: { now?: () => number } = {},
): ArtifactTurnHandler {
  const now = options.now ?? Date.now;
  return async function* handle(input) {
    const latest = input.history[input.history.length - 1];
    if (!latest || latest.role !== 'user' || !asksForChange(latest.content)) return false;
    const candidates = store
      .list({ conversationId: input.conversationId, latestOnly: true, limit: 200 })
      .filter((a) => a.status === 'ready' && isRevisableFormat(a.format))
      .map(toCandidate);
    if (candidates.length === 0) return false;
    const latestRow = input.rows.find((r) => r.id === latest.id);
    const previous = [...input.rows]
      .reverse()
      .find(
        (r) =>
          r.role === 'assistant' &&
          r.id !== latest.id &&
          (!latestRow || r.createdAt <= latestRow.createdAt),
      );
    const target = resolveRevisionTarget({
      text: latest.content,
      candidates,
      recent: mostRecentCandidate(
        candidates,
        previous ? { createdAt: previous.createdAt, content: previous.content } : undefined,
      ),
    });
    if (target.kind === 'none') return false;

    const lang = replyLanguage(latest.content);
    const t = createTranslator(lang);
    const persist = (content: string, model?: RevisionModelInfo): string => {
      const id = randomUUID();
      const at = now();
      input.deps.db.transaction((tx) => {
        tx.insert(messagesTable)
          .values({
            id,
            conversationId: input.conversationId,
            role: 'assistant',
            content,
            model: model?.id ?? null,
            provider: model?.provider ?? null,
            category: 'file_revision',
            tier: null,
            escalated: false,
            status: null,
            createdAt: at,
            parentId: latest.id,
          })
          .run();
        tx.update(conversationsTable)
          .set({ updatedAt: at })
          .where(eq(conversationsTable.id, input.conversationId))
          .run();
      });
      return id;
    };

    if (target.kind === 'ambiguous') {
      const text = whichFileText(t, target.candidates);
      yield { type: 'delta', text };
      yield { type: 'done', messageId: persist(text), status: 'complete' };
      return true;
    }

    const outcome: RevisionOutcome = yield* reviseArtifact(input.deps, store, {
      artifactId: target.candidate.id,
      instruction: latest.content,
      history: input.history,
      localOnly: input.localOnly,
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.explicitModel ? { explicitModel: input.explicitModel } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!outcome.ok && outcome.code === 'stopped') {
      yield { type: 'stopped' };
      return true;
    }
    const text = revisionReplyText(t, outcome, target.candidate);
    yield { type: 'delta', text };
    yield { type: 'done', messageId: persist(text, outcome.model), status: 'complete' };
    return true;
  };
}
