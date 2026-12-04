# ADR 0003: Brute-force SQLite vector search, embedding-optional

## Status

Accepted.

## Context

The spec asks for "unlimited long-term memory," semantic search,
"automatic memory scoring," "automatic forgetting of low-value
information," and full inspection/editing/export — while also demanding
the whole system "run locally whenever possible" and "continue
functioning offline" with graceful degradation. A dedicated vector
database (Qdrant, pgvector, etc.) is the standard answer for semantic
memory but is a heavyweight dependency for what is, for a single user,
a small dataset — and it would break the zero-external-infra,
`sqlite`-file self-hosting story the rest of the app relies on.

## Decision

`SqliteMemoryStore` (`packages/memory/src/sqliteMemoryStore.ts`) stores
`MemoryItem`s in the same SQLite database as conversations, with
embeddings as a JSON-encoded `number[]` column. `search()` loads every
item with a non-null embedding and computes cosine similarity in-process,
sorting and slicing to the requested limit. This is genuinely correct
semantic search — not an approximation or a stub — and fast enough for a
single user's memory (tens of thousands of items score in low
single-digit milliseconds on commodity hardware; a person accumulates
memory items far slower than that ceiling).

Embeddings themselves come from a resolvable `EmbeddingProvider`
(`packages/memory/src/embeddings/resolve.ts`), tried in local-first order:
Ollama's `/api/embed` (free, private, offline) first, then OpenAI's
`/v1/embeddings` if a key is configured, then explicit degraded mode. In
degraded mode, `searchByKeyword()` (a SQL `LIKE` query) stands in for
semantic search — memory still works, just less precisely, and the app
never silently pretends to have semantic recall it doesn't have.

Scoring (`scoreMemoryItem`) is a deterministic function of memory kind
(preferences/goals score higher than passing summaries) and content
length. Pruning (`prune(minScore)`) applies an exponential recency decay
(`decayedScore`, 90-day half-life) on top of the base score before
comparing against the threshold, so unused memories fade even if they
were once important — "automatic forgetting" without any ML model in the
loop.

## Alternatives considered

- **A dedicated vector database from day one.** Rejected for this
  milestone: adds an external service dependency that contradicts
  "runs locally whenever possible" for what is, in practice, a small
  dataset. `MemoryStore` is an interface specifically so this can be
  swapped in later (Qdrant, pgvector, sqlite-vec) without touching any
  caller — see `packages/core/src/types.ts`.
- **Requiring an embedding provider.** Rejected — would make semantic
  memory (and by extension, a chunk of the app) fail entirely for a user
  with no Ollama and no OpenAI key, violating "continue functioning
  offline, gracefully degrade."
- **ML-based importance scoring** (e.g. asking a model to rate memory
  importance). Rejected for the same cost/latency reasoning as ADR 0002 —
  a deterministic kind+recency function is legible, testable, and free.

## Consequences

- Semantic search quality is bounded by brute-force cosine similarity's
  practical scale — fine today, would need the vector-DB swap mentioned
  above if a single user's memory somehow reached millions of items.
- Two different users of the same deployment get meaningfully different
  memory quality depending on whether they have Ollama running — this is
  visible in the settings page's provider status, not hidden.
- The 90-day half-life and score weights (`packages/memory/src/scoring.ts`)
  are guesses, not tuned against real usage data; they're isolated in one
  file specifically so they're easy to revisit.

## Addendum (2026-12, Phase 1 repair)

Three parts of the original design did not hold up and were replaced; the
layering above is unchanged.

- **Retrieval is hybrid, not either/or.** Using vector search whenever an
  embedding backend existed made every memory without a vector (anything
  added by hand, anything whose embedding failed) unfindable. `retrieve()`
  now ranks by keyword and by vector and fuses the rankings (reciprocal
  rank fusion). Missing vectors are built by a background job; each vector
  records the model that produced it, and a model change triggers a
  batch-by-batch reindex.
- **Summaries are their own table, built incrementally.** Summarizing
  "whatever was trimmed" in one request overflowed the summarizing model on
  long conversations. `ConversationSummarizer` works in bounded chunks with
  a checkpoint per chunk and hierarchical roll-ups
  (`conversation_summaries`), in the durable job queue. The latest summary
  is still mirrored into a `summary`-kind memory item so it stays visible
  in Settings.
- **The context window is assembled from a budget.** `buildWorkingMemory`'s
  "half the context window" rule is replaced by `planContextBudget` +
  `assembleContext`, which account for every part of the prompt and never
  leave a gap in the recent messages.


## Addendum (2026-12, Phase 3 intelligent memory)

The store stays in SQLite; no vector database was added.

- **Keyword search moved to FTS5** over stemmed text (Estonian and
  English), replacing the row scan. Measured at 1,000 / 10,000 / 100,000
  memories; figures in `docs/MEMORY.md`.
- **Vectors are still compared by brute force**, now from an in-memory
  cache of blobs. Measured to 10,000 memories; a vector index is deferred
  until a measurement shows it is needed.
- **A memory is a record with provenance**, not a bare string: layer,
  source message, confirmation, status, versions and events. Replaced
  facts are kept as history rather than deleted or decayed away.
- **One ingestion gate** (`MemoryIngestor.ingest`) for every way a memory
  can arrive, so the rules about secrets, instruction-like text,
  suppression and supersession exist once.
- **Extraction is model-proposed, application-verified.** The model
  returns JSON; the application accepts only what it can tie to a stored
  message. This was chosen over trusting the model's own labels because a
  small local model's labels are the least reliable part of the system.
- **Consolidation uses no model**, so tidying can never invent a fact and
  costs no inference.
- **The knowledge graph is two tables** (`entities`, `relations`) in the
  same database, linked to memories; no graph database.
- Recency decay and `prune()` from the original decision are no longer
  used for forgetting: archiving is opt-in, reversible, and never applies
  to pinned or confirmed memories.
