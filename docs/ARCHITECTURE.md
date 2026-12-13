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
  ├─ packages/agent       (tools, workspace guard, permission engine, task store, runner, MCP client)
  │    ├─ packages/core
  │    └─ packages/db
  ├─ packages/documents   (type detection, parsers, isolated parsing, OCR, chunker, store, retrieval, folders)
  │    ├─ packages/core
  │    └─ packages/db
  ├─ packages/research    (search providers, URL policy, SafeFetcher, page extraction, outbound check)
  │    └─ packages/core
  ├─ packages/artifacts   (file generators, validation, versioned store, exact data analysis)
  │    ├─ packages/core
  │    └─ packages/db
  ├─ packages/providers
  │    └─ packages/core
  ├─ packages/system      (Node built-ins only)
  ├─ packages/db
  └─ packages/core

packages/eval  ── packages/core, packages/providers   (developer tool; the app does not import it)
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
3. **Routing**: `Router.route(history, options)`
   (`packages/core/src/router.ts`) runs the classifier on the **latest
   user message only** (English and Estonian patterns), determines the
   minimum tier the category requires, escalates on low confidence, and
   picks a model from the live registry (see "Runtime layer" below)
   according to the mode: Auto and Fast take the cheapest capable model,
   Balanced a mid-size one, Deep Think the strongest, Coding the best for
   code, Private offline only local ones. A model the user chose
   explicitly is used or refused with a reason. The size of the stored
   conversation plays no part: what is sent is bounded later. Pure and
   synchronous — no network I/O.
3a. **Scheduling and resource guard**: the turn takes a slot in the
   `InferenceScheduler` at `user` priority, then `prepareCall()` checks
   that the model fits the memory budget (unloading other models first if
   needed), chooses the context window and passes the thread limit and
   idle-unload time to the runtime.
4. **Memory**: `TurnMemory` (`lib/server/memoryTurn.ts`) first carries
   out an explicit memory instruction in the message, if there is one
   ("Remember that…"), subject to the conversation's privacy state. Then
   `MemoryRetriever.recall()` selects what to supply: keyword, identifier,
   meaning (when a query embedding is available), graph, project and time
   signals fused by rank, so memories without a vector are still found.
   A greeting skips the search. A short question for one stored value
   that a single current memory clearly holds (`decideExactAnswer`,
   `packages/core`) is answered by the application from that memory,
   quoted with its source, and the turn ends without a model call; no
   prompt is built for it. See [MEMORY.md](MEMORY.md).
5. **Context assembly**: `assembleContext()` (`packages/memory`) builds
   the prompt from a budget computed by `planContextBudget()`
   (`packages/core`): system text, conversation summary, memories,
   document excerpts, tool definitions, recent messages and the reply
   reserve all count against the window the model actually runs with. For
   local models that window is the one the resource guard chose from free
   memory, sent to Ollama as `num_ctx`. Recent messages
   are one unbroken run ending at the latest; older ones are represented
   by the stored summary, or by short excerpts until a summary exists;
   every omission is marked in the prompt and reported to the UI.
6. **Generation**: the resolved `ProviderAdapter.chat()` streams
   `StreamChunk`s, re-emitted as NDJSON events (`meta` → `context` →
   `delta`* → `done` | `error` | `stopped`). The call is cancelled when
   the user presses Stop or when the model produces nothing for
   `CORTEXCHAT_STALL_TIMEOUT_MS`. The client (`lib/client/chatStream.ts`)
   turns every possible ending into one definite outcome.
6a. **Recovery and review**: if a local call fails for lack of memory the
   turn is retried once with half the context, then with another local
   model; a hosted model is never substituted. In Deep Think mode the
   finished draft is checked once by the same model, for the kinds of
   request where a second look catches real errors; if the check produces
   a corrected answer it replaces the draft (`revision` event). Text a
   model marks as thinking is streamed separately (`thinking` events) and
   is not stored as part of the answer; nothing is invented when a model
   has none.
6b. **Thinking is decided by the app** (`decideThinking`, `packages/core`),
   never left to a model's default: off in Fast, for greetings, short
   questions, translations, summaries and plain calculations; in Auto and
   Private on only for an explicit, substantial reasoning request or a
   large math/programming/planning task; in Balanced only for a long
   reasoning request; in Coding only for a substantial task; always on in
   Deep Think. When on, reasoning may use a share of the reply budget (half,
   Deep Think three quarters) and a time limit (45 s, Deep Think 240 s,
   counted from the first reasoning text). If it reaches either limit
   without answer text the call is stopped and the model is asked once
   more with thinking off; the answer carries a note saying so. A reply
   that is reasoning only is never saved as an empty message. A stop by
   the user or a stall is never retried. Background calls (summaries,
   extraction, agents, file revisions) always send thinking off.
7. **Persistence**: the assistant's text and routing metadata are written
   to `messages`. A reply that was stopped, cut off or failed mid-way is
   still saved, with `status` `partial` or `error`.
8. **Background work**: if messages fell outside the window without a
   summary, a summarization job is queued — never run inside the request.
   A memory-extraction job is queued for the conversation (unless it is
   temporary, memory is not in Normal mode, or learning is off for it).
   Jobs (`packages/db/src/jobQueue.ts`, handlers in `lib/server/jobs.ts`)
   live in SQLite, retry with backoff and resume after a restart.
   `ConversationSummarizer` works in bounded chunks with a checkpoint per
   chunk and rolls summaries up hierarchically; each row records the
   messages it covers. A second job type builds missing embeddings.

## Runtime layer (Phase 2)

`apps/web/lib/server/runtime.ts` owns everything that depends on the
machine. State lives in `processState()` so that the copies of a module
Next creates share it.

- **Hardware** (`packages/system/src/hardware.ts`): CPU, RAM, GPUs and
  video memory. Windows: one PowerShell 5.1 call (CIM classes plus the
  display-class registry key for 64-bit video memory) and `nvidia-smi`
  when present; no elevation. Linux: `/proc`, `lspci`, `nvidia-smi`.
  macOS: `system_profiler`. Every probe is optional and time-limited.
- **Budget** (`resources.ts`): total memory minus a reserve for the
  operating system; pressure levels from free memory.
- **Fit** (`modelFit.ts`): memory a model needs = file size + context
  cache (from the architecture Ollama reports, else from parameter count)
  + overhead; verdict and placement (GPU / split / CPU); the largest
  context window that fits, on a fixed ladder.
- **Dynamic registry** (`modelRegistry.ts`): merges `/api/tags`,
  `/api/show` and `/api/ps` from Ollama, the llama.cpp server's model
  list, the catalog, stored measurements (`model_stats`) and the user's
  per-model settings into one list with availability, health and fit for
  each model. Cloud-backed Ollama models are marked hosted.
- **Scheduler** (`scheduler.ts`): priorities `user`, `agent`, `context`,
  `memory`, `embedding`, `summary`, `background`; a concurrency limit;
  background work held while a user reply runs and when paused.
- **Health**: successes and failures per model are stored; two failures
  in a row put a model on a 10-minute cool-down.

What is enforced and what is only requested is listed in
`app/api/system/route.ts` and shown in Settings. The operating system does
not cap the runtime's memory or CPU; the guard is a check before loading.

Settings changed at run time (`settings` table, validated by
`settingsSchema.ts`): mode, default model, context target, limits,
background pause, per-model overrides. Secrets are never settings.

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
- **Long-term memory** (Phase 3, [MEMORY.md](MEMORY.md)) — in
  `packages/memory`:
  - `SqliteMemoryStore`: memories with layer, provenance, confirmation,
    status, versions, sources and events; an FTS5 index over stemmed text;
    vectors as blobs, tagged with the model that produced them and ignored
    across models until `indexPendingEmbeddings` has rebuilt them.
  - `MemoryIngestor.ingest`: the single gate every new memory passes
    (manual, command, extraction, import). Refuses secrets,
    instruction-like text, forgotten information and duplicates; decides
    whether a statement replaces, contradicts or repeats an existing one.
  - `extraction.ts`: builds the extraction request, parses the model's
    JSON with zod and checks each proposal against the stored messages.
  - `MemoryRetriever.recall`: weighted rank fusion over keyword,
    identifier, meaning, entity, graph, project, time and topic signals,
    then a relevance gate, trust and currency ordering, and a token
    budget.
  - `MemoryGraph`, `ProjectStore`, `consolidateMemories` (no model),
    `recallMessages` (FTS over stored messages), `portability.ts`
    (export / import).
  - Pure text logic — stemming, memory commands, recall intent, secret
    detection — is in `packages/core` (`memoryText.ts`,
    `memoryCommands.ts`, `memoryIntent.ts`, `sensitive.ts`), synchronous
    and without I/O.
  - `apps/web/lib/server/memoryTurn.ts` connects it to the chat turn:
    privacy state per conversation, command handling before the model
    call, recall, and the record of what was placed in the prompt.
    `jobs.ts` runs extraction, embedding and consolidation from the
    durable queue through the scheduler.
- **Keyword-only mode** — when no `EmbeddingProvider` resolves (no Ollama
  embedding model, or local-only mode without one), retrieval uses the
  keyword ranking alone (Estonian and English stopwords) rather than
  returning nothing or throwing.

Importance scoring (`scoreMemoryItem`) is deterministic and unit-tested —
a preference or goal starts above a summary. The app does not forget by
decay: `prune()` still exists on the store but nothing calls it. Stale
memories are archived only if the user sets a period, never when pinned
or confirmed, and archiving can be undone.

## Agent layer (Phase 4)

`packages/agent` holds everything that decides and records what an agent
task does. It depends on `core` (types, `assessRequest`, the context
budget) and `db` (tables), on zod and on the official MCP SDK. It does not
import a provider: the model is handed to it as a function.

```
apps/web/lib/server/agents.ts        wiring: model choice, scheduler, memory, queue of tasks
        │
        ▼
AgentRunner (runner.ts)              one task through its state machine
  ├─ assessRequest (core)            intent, complexity, needs — rules, no model
  ├─ fitTranscript (transcript.ts)   prompt for the model's real window, via planContextBudget
  ├─ ToolRegistry (registry.ts)      validate name + arguments (zod, strict)
  ├─ decide (permissions.ts)         read / workspace write / restricted execution / high impact
  ├─ tools/*                         fs, search, math, terminal, git — through workspace.ts and process.ts
  ├─ McpManager (mcp.ts)             local stdio servers; their tools enter the same registry
  └─ AgentStore (taskStore.ts)       tasks, steps, approvals, grants, workspaces, MCP servers (SQLite)
```

Design decisions:

- **The model proposes; the application disposes.** A model reply is
  parsed into requests. Each is validated, classified by the permission
  engine from its real arguments, and either run, refused or turned into an
  approval request for the user. No text a model produces or reads can
  change that decision.
- **The record is the state.** Every step is written before and after it
  runs. `run()` continues from the stored record, so a pause, an approval
  that arrives an hour later and a restart are the same code path. On
  start-up, anything left "running" becomes `INTERRUPTED` and unfinished
  non-read steps become "outcome unknown" — never replayed.
- **Facts and claims are kept apart.** The outcome of a task is built from
  tool results (files written with their hashes, commands with exit codes,
  commits). The model's closing text is stored beside it and labelled.
  Verification uses only the facts.
- **One model, called in turn.** Planner, executor and reviewer are roles;
  the reviewer's verdict is shown as the same model's opinion.
- **Agent prompts do not go through `assembleContext`.** That assembler
  builds a chat turn (summary, recent window, recalled memories). An agent
  step has a different shape — objective, rules, a transcript of calls and
  results — so it has its own fitter, `fitTranscript`, built on the same
  `planContextBudget`, with the same guarantees: fits the real window,
  newest steps unbroken, omissions marked.
- **Not a sandbox.** `process.ts` starts a program with an argument array,
  no shell, a filtered environment, bounded output and a kill of the whole
  process tree. It does not confine the program. This is stated in the UI,
  in `GET /api/system` and in the docs.

Full behaviour: [`AGENTS.md`](AGENTS.md), [`TOOLS.md`](TOOLS.md),
[`PERMISSIONS.md`](PERMISSIONS.md).

## Knowledge layer (Phase 5)

Three packages, none of which imports a provider, the agent package or
each other. `apps/web` wires them: `lib/server/knowledge.ts` (stores,
pipeline, OCR, processing queue, document embeddings),
`documentTurn.ts` (scope and evidence for a chat turn), `research.ts`
(the research pipeline) and `appTools.ts` (the agent tools `kb_search`,
`doc_read`, `data_analyze`, `finance_calc`, `artifact_create`,
`artifact_export`, `web_search`,
`web_fetch`). All three are loaded by Node rather than bundled
(`NODE_LOADED` in `next.config.mjs`), because they use worker threads,
WebAssembly and native modules.

```
upload / attachment / approved folder
        │
        ▼
detect.ts            type from the bytes; programs, archives, unknown binary refused
        ▼
DocumentStore        file on disk under the data folder; row with status `queued`
        ▼
processing queue     in-process, one document at a time; status is the durable state
        ▼
isolated.ts          worker thread, time + memory limit ── parsers/* ── ocr.ts (own worker)
        ▼
chunker.ts           passages with locators (page / slide / sheet+range / lines / heading)
        ▼
document_chunks + document_fts (FTS5)      ──►  embeddings job (local model only, later)

chat turn
  TurnDocumentSource.scope()      attachments + project collections + picked collections
        ▼
  DocumentRetriever               keyword (stems, irregular forms, identifiers) + same-model vectors, fused
        ▼
  assembleContext `documents`     numbered evidence [S1]… inside the documents budget
        ▼
  model reply ──► checkCitations ──► message_sources (supplied / cited)
```

Design decisions:

- **Separate from memory.** Documents have their own tables, store,
  retriever and deletion. Memory extraction never reads them. The only
  shared code is in `core`: stemming, the context budget and
  `checkCitations`.
- **Status is the queue.** Processing is in-process, but a document's
  `status` row is the durable record; on start, anything `queued` or
  `processing` is queued again. A cancelled or failed document has no
  chunks.
- **Parsing is isolated for availability, not security.** A worker thread
  with resource limits ends a runaway parser. It is not a sandbox, and
  `GET /api/system` reports when the memory limit is not in force.
- **Scope before search.** The set of readable documents is computed
  before any query and passed into the retriever; there is no unscoped
  search.
- **Evidence has one door.** Document passages, OCR text and web pages
  all reach a prompt as numbered excerpts through the assembler. Agent
  steps receive them as tool results through `fitTranscript`.
- **Pictures are a routing requirement, not a category.** A turn with an
  image attachment passes `requirement` to the router (the model's vision
  feature and the adapter's `supports.images`). The classifier's
  `image_understanding`, `ocr` and `audio` categories are still listed as
  not routable on their own in the registry test; audio remains
  unavailable.
- **Research is an agent task with a fixed pipeline.** `runResearch` uses
  the task store, steps and limits of `packages/agent`, but the model is
  never given free tools: it plans queries and writes the report; the
  application searches, fetches, extracts and validates citations.
- **One fetcher.** Every outside address goes through `SafeFetcher`; the
  URL policy is pure and unit-tested, and the connection is pinned to the
  address that was checked.
- **Files are compiled, not written by a model.** A generator takes a
  zod-validated specification; `validate.ts` reopens the result with
  independent readers; the store never overwrites.
- **Arithmetic belongs to the application.** `analysis/*` computes with
  exact decimals from a structured request.

Execution places for programs (`packages/agent/src/execution.ts`) are
described in [`SECURITY.md`](SECURITY.md): built-in, local process (not
confined), network-isolated process (Linux only, probed at start), and a
reserved remote container with no implementation.

Full behaviour: [`KNOWLEDGE.md`](KNOWLEDGE.md),
[`DOCUMENTS.md`](DOCUMENTS.md), [`VISION.md`](VISION.md),
[`RESEARCH.md`](RESEARCH.md), [`ARTIFACTS.md`](ARTIFACTS.md),
[`DATA-ANALYSIS.md`](DATA-ANALYSIS.md).

### Boundaries kept for later phases

Nothing cloud-related was built. What keeps a later move possible: every
agent table carries `owner_id` and `AgentStore` filters by it; the runner
takes its model, store and registry as arguments (a remote worker could
supply others); tools are data (`ToolSpec`) behind one registry; task
execution is behind `pumpAgents()` in one file. SQLite, single user and no
network dependency remain as they are.

## Known gaps / explicit non-goals of this milestone

- **The `image_understanding`, `ocr` and `audio` categories are not
  routable on their own.** A test
  (`packages/core/src/__tests__/registryIntegration.test.ts`) keeps that
  list explicit. Since Phase 5 a picture is handled through an attachment
  and a routing requirement (see the knowledge layer above), and OCR runs
  in the application; audio is not available.
- **Folder synchronisation is manual.** The `sync` flag stored with an
  approved folder is not acted on by any timer or watcher.
- **No image generation yet.** Only the provider interface exists
  (`ImageGenerationProvider`, `packages/core/src/imageGeneration.ts`);
  the approved plan is in `docs/adr/0004-image-generation.md`. No video
  generation.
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
and failed streams; the request policy is tested as a pure function.
Hardware detection is tested against recorded probe output from Windows,
Linux and macOS, never against the machine running the tests. No live API
calls, deterministic. Every fixed defect has a regression test.

Tests and the stand-in (`scripts/dev/mock-ollama.mjs`) prove the app's
logic. Behaviour of a real runtime and a real model is checked separately
by `scripts/verify-runtime.mjs` and `pnpm eval`, on a computer that has
Ollama.
