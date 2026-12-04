# Architecture

## Goals this design optimizes for

1. **No provider lock-in.** Every external dependency (LLM, embeddings,
   database) sits behind an interface defined in `packages/core`, with zero
   knowledge of which implementation is in use.
2. **Cheapest capable model wins.** Routing is a deterministic, explainable
   decision — not a black box — and never itself costs an inference call.
3. **Correctness over completeness.** A small number of subsystems that
   are genuinely real beats a large number that are stubbed. See the
   README's "Known gaps" section for exactly what's out of scope right now.

## Package graph

```
apps/web
  ├─ packages/memory
  │    ├─ packages/core
  │    └─ packages/db
  ├─ packages/providers
  │    └─ packages/core
  ├─ packages/db
  └─ packages/core
```

`packages/core` has zero dependencies on any other workspace package — it
defines the vocabulary (`Message`, `ModelInfo`, `ProviderAdapter`,
`MemoryStore`, `Category`, `RoutingDecision`, ...) that every other package
implements or consumes. Nothing in `core` imports `fetch`, a database
driver, or React. This is what "plug-in architecture" concretely means
here: `providers`, `db`, and `memory` are three independent, swappable
implementations of interfaces `core` defines, and `apps/web` is the one
place that wires a specific choice of each together (`lib/server/*.ts`).

## Request lifecycle

0. **Admission**: `apps/web/middleware.ts` applies the request policy
   (`lib/security/policy.ts`) — Host, Origin, content type, body size and,
   in network mode, the session cookie — before any route runs. See
   [SECURITY.md](SECURITY.md).
1. Browser POSTs `{ conversationId?, message }` (or `{ conversationId,
   regenerate: true }` for Retry) to `/api/chat`. The body is validated
   against a schema.
2. The route handler persists the user message and calls
   `streamAssistantReply()` (`apps/web/lib/server/chatOrchestrator.ts`),
   which wires the process singletons into `runChatTurn()`
   (`lib/server/chatTurn.ts`) — the pipeline itself, with every dependency
   injected so it is tested without Next, a network or a model.
3. **Routing**: `Router.route(history, { minContextWindow })`
   (`packages/core/src/router.ts`) runs the classifier on the **latest
   user message only**, determines the minimum tier the category requires,
   escalates on low confidence, and picks the cheapest *available* model
   at or above that tier from `config/models.yaml`. The size of the stored
   conversation plays no part: what is sent is bounded in the next step.
   Pure and synchronous — no network I/O.
4. **Memory retrieval**: `SqliteMemoryStore.retrieve()` combines a keyword
   ranking with a vector ranking (when a query embedding is available) by
   reciprocal rank fusion, so memories without a vector are still found.
5. **Context assembly**: `assembleContext()` (`packages/memory`) builds
   the prompt from a budget computed by `planContextBudget()`
   (`packages/core`): system text, conversation summary, memories,
   document excerpts, tool definitions, recent messages and the reply
   reserve all count against the window the model actually runs with. For
   local models that window is capped by installed RAM
   (`localContextCap`) and sent to Ollama as `num_ctx`. Recent messages
   are one unbroken run ending at the latest; older ones are represented
   by the stored summary, or by short excerpts until a summary exists;
   every omission is marked in the prompt and reported to the UI.
6. **Generation**: the resolved `ProviderAdapter.chat()` streams
   `StreamChunk`s, re-emitted as NDJSON events (`meta` → `context` →
   `delta`* → `done` | `error` | `stopped`). The call is cancelled when
   the user presses Stop or when the model produces nothing for
   `CORTEXCHAT_STALL_TIMEOUT_MS`. The client (`lib/client/chatStream.ts`)
   turns every possible ending into one definite outcome.
7. **Persistence**: the assistant's text and routing metadata are written
   to `messages`. A reply that was stopped, cut off or failed mid-way is
   still saved, with `status` `partial` or `error`.
8. **Background work**: if messages fell outside the window without a
   summary, a summarization job is queued — never run inside the request.
   Jobs (`packages/db/src/jobQueue.ts`, handlers in `lib/server/jobs.ts`)
   live in SQLite, retry with backoff and resume after a restart.
   `ConversationSummarizer` works in bounded chunks with a checkpoint per
   chunk and rolls summaries up hierarchically; each row records the
   messages it covers. A second job type builds missing embeddings.

## The router in detail

See [ADR 0002](adr/0002-routing-strategy.md) for the reasoning; this is the
mechanical summary.

- `classify()` is pure pattern matching (regexes, keyword lists, message
  length, code-fence detection) against the latest user message — no model
  call. It returns a `Category`, a confidence in `[0,1]`, and human-readable
  signals surfaced in the UI's routing badge.
- `CATEGORY_MIN_TIER` maps each of the 16 categories to a minimum tier
  (`tiny_local → medium_local → open_cloud → premium → moe`).
- Confidence below `0.6` escalates the required tier by one step — a
  cheap safety margin against misclassification.
- The router walks tiers upward from the requirement until it finds a
  *configured* model with the needed capability tag, picking the cheapest
  one at that tier. If nothing at or above the required tier is
  configured, it falls back to the best configured option below it rather
  than failing outright.
- If literally no configured model declares the needed capability, it
  throws a typed `NoCapableModelError` — this is how the image/OCR/audio
  gap surfaces (see README).

## Memory design

See [ADR 0003](adr/0003-memory-design.md). Three layers, each independently
optional/degradable:

- **Recent window** — `selectRecentWindow()`: the newest messages, word
  for word, as one contiguous run. Pure and synchronous.
- **Conversation summaries** — the `conversation_summaries` table:
  level-0 rows summarize consecutive chunks of messages, higher levels
  merge them. Built by background jobs; the messages themselves are never
  modified or deleted.
- **Long-term memory** — `SqliteMemoryStore` (`packages/memory`) ranks by
  keyword overlap and by cosine similarity over embeddings stored as JSON
  in SQLite, and fuses the two rankings. A full scan, which is correct and
  fast enough for one user's memory (tens of thousands of items); swap in
  FTS5/`sqlite-vec` behind the same `MemoryStore` interface when volume
  demands it. Each vector is tagged with the model that produced it;
  vectors from another model are ignored until the background indexer
  (`indexPendingEmbeddings`) has rebuilt them.
- **Keyword-only mode** — when no `EmbeddingProvider` resolves (no Ollama
  embedding model, or local-only mode without one), retrieval uses the
  keyword ranking alone (Estonian and English stopwords) rather than
  returning nothing or throwing.

Importance scoring (`scoreMemoryItem`) and recency decay (`decayedScore`)
are simple, deterministic, and unit-tested — a preference or goal starts
above a summary, and everything decays toward zero if unaccessed for
~90-day half-lives, so `prune()` naturally forgets stale trivia.

## Known gaps / explicit non-goals of this milestone

- **Multimodal capabilities are classified but not routable** — see
  README. This is enforced by a test
  (`packages/core/src/__tests__/registryIntegration.test.ts`) that fails
  loudly if the registry and the documented gap list drift apart.
- **No standalone Docker trace output.** The Docker image ships the full
  monorepo (source + `node_modules`) rather than Next's minimal
  `output: 'standalone'` trace, because the app reads
  `config/models.yaml` and `packages/db/drizzle/*.sql` at runtime — files
  Next's dependency tracer can't see since they're never `import`-ed as
  JS. Correctness over image size for a self-hosted single-user app.
- **`better-sqlite3` requires matching the runtime's libc.** The Docker
  build and runtime stages deliberately share the same Debian base image;
  don't switch either stage to Alpine without rebuilding the native addon
  for musl.
- **No energy metering.** Local (Ollama) models are treated as
  zero-cost for routing purposes. A real joules-per-token model is future
  work (see README Roadmap item 6).

## Testing philosophy

Every package has unit tests that exercise real logic against real
dependencies where feasible: `packages/db` and `packages/memory` run
migrations against a real (temp-file) SQLite database rather than mocking
the ORM; `packages/providers` mocks only the network boundary (`fetch`)
and exercises the actual SSE-parsing and request-shaping code; the router
and classifier are pure functions tested with plain assertions. The chat
pipeline (`runChatTurn`) is tested with a scripted model against real
SQLite, including conversations of 16k, 65k and 100k tokens, cancelled
and failed streams; the request policy is tested as a pure function. 208
tests, no live API calls, deterministic. Every fixed defect has a
regression test.
