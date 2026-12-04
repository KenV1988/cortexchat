# cortexchat — development roadmap

The plan for turning cortexchat into a production-grade, local-first
personal AI assistant. The permanent requirements every phase must respect
are in [`CLAUDE.md`](CLAUDE.md) ("Permanent product requirements").

Status words used here: **done** = implemented and verified as described;
**partly** = works, with the stated limit; **not started**.

Last updated: 2026-12-04 (end of Phase 1).

## 1. Current implementation status

| Phase | Subject | Status |
| --- | --- | --- |
| 1 | Repair: long conversations, memory, summaries, streaming, lint, security | **done** — see §3 for the limits |
| 2 | Local inference on real hardware (Windows 11) | not started |
| 3 | Estonian / English parity | not started (groundwork only) |
| 4 | Documents (local RAG) | not started (budget accounting only) |
| 5 | Tools and agents with a permission system | not started |
| 6 | Voice and images | not started |
| 7 | Desktop product: installer, updates, backup, secret storage | not started |

Phases 2–7 are a proposal. Their order and scope are to be confirmed
before each one starts.

## 2. Existing functionality

Verified by the automated suite (208 tests) and, where noted, by running
the built server against a stand-in for Ollama.

- **Chat** with streaming replies, markdown and code highlighting;
  conversations, folders, pinning, rename, delete — stored in local SQLite.
- **Routing**: a deterministic classifier and router pick the cheapest
  available model for each message from `config/models.yaml` (all free:
  local Ollama models and OpenRouter free models). Live detection of which
  Ollama models are installed.
- **Providers**: Ollama (native API), OpenRouter, OpenAI, Anthropic.
- **Conversations of any length**: every prompt is assembled to fit the
  window the model actually runs with (checked at 16k, 65k and 100k tokens
  of history against 4k, 8k and 32k windows).
- **Conversation summaries**: built in the background, in bounded chunks,
  hierarchically, with checkpoints and source references.
- **Long-term memory**: add / view / delete in Settings; hybrid keyword +
  vector retrieval; embeddings built in the background and rebuilt when the
  embedding model changes; works with no embedding backend at all.
- **Reliability**: Stop button, retry, partial replies kept, stalled models
  timed out, every failure ends in a definite UI state.
- **Privacy and security**: loopback-only by default, optional
  password-protected network mode, local-only switch, request validation,
  CSP. See [`docs/SECURITY.md`](docs/SECURITY.md).
- **Packaging**: Windows `.bat` installer with autostart scripts, Docker
  image, Electron shell built in CI, PWA manifest.

Not present (never claimed as working): document upload, tools, agents,
voice, image understanding, Estonian UI text.

## 3. Known defects

### Fixed in Phase 1

Each was confirmed against the source first and has a regression test.

| # | Defect | Cause found | Fix |
| --- | --- | --- | --- |
| 1 | Chat stopped working once a conversation passed ~16k tokens (Ollama-only) or ~65k (with cloud) | The router classified on the size of the whole stored conversation and demanded a model with a window that large | Router classifies the latest message only; prompt is built by a token-budget manager (`planContextBudget` + `assembleContext`) |
| 1b | Local models silently lost the start of long prompts | Ollama's default context window was never overridden | Native `/api/chat` with `num_ctx`; window chosen from installed RAM (`OLLAMA_NUM_CTX` overrides) |
| 2 | Memories added by hand were never found | They had no vector, and vector search ignored such rows once an embedding backend existed | Hybrid retrieval (reciprocal rank fusion); background embedding queue; per-vector model tag; controlled reindex |
| 3 | Summarization failed on long histories | The whole trimmed history was sent to the summarizing model in one request | Incremental hierarchical summarizer: bounded chunks, durable checkpoints, retries, source references, oversized messages summarized in parts |
| 4 | The model saw conversations with holes | An oversized message was skipped while older ones were kept | The recent window is one contiguous run; oversized messages are condensed with a visible marker; everything else is summarized or excerpted |
| 5 | A failed or interrupted reply was lost and could leave the UI stuck | No cancellation, no partial persistence, summarization awaited inside the request | AbortController end to end, stall timeout, partial replies saved with a status, retry, background jobs |
| 5b | In-stream provider errors became silently truncated answers | Error objects inside a 200 stream were ignored | Adapters throw on in-stream errors and malformed chunks |
| 6 | `pnpm lint` did not run | ESLint 9 with a legacy `.eslintrc` | Flat config, lint in CI; documentation and test counts corrected |
| 7 | Any website or device could drive the local API | Server bound to all interfaces; no Host/Origin checks; Ollama port published; `SESSION_SECRET` unused | See `docs/SECURITY.md` |
| 7b | The root `.env` documented everywhere was never read | Next only loads `.env` from `apps/web` | Loaded by the launcher and `next.config.mjs` |
| 7c | Known-vulnerable dependencies (incl. critical Next.js advisories) | Outdated versions | Next 15.5.29, drizzle-orm 0.45, zod 4, patched transitive packages; `pnpm audit --prod` clean |

### Open

| Defect / limit | Impact | Planned |
| --- | --- | --- |
| Nothing has been run against a real Ollama or a real model in this phase (the build environment could not download one) | The Ollama adapter, `num_ctx` behaviour and summary quality are verified against a stand-in only | First task of Phase 2, on Windows 11 |
| Token counts are estimates (≈4 characters per token, 1 per non-ASCII character) | A 10% safety margin absorbs the error; Estonian text is over- rather than under-counted | Phase 2: per-model tokenizer counts where available |
| API keys and the access password are plain text in `.env` | Readable by anything running as the user | Phase 7: Windows credential store (DPAPI) |
| Classifier patterns are English-only | Estonian messages route by length and code detection only, so they more often land on a small model | Phase 3 |
| UI text is English-only | — | Phase 3 |
| Memory search scans every row | Fine to tens of thousands of memories | Phase 4: SQLite FTS5 / vector index |
| Remote images in replies do not load | Intended (CSP), but visible as a broken image | Phase 3: show a placeholder with the link |
| Docker image build and the Windows `.bat` were changed but not executed in this phase | Compose file parses; the launcher itself was run on Linux | Verify in CI / on Windows |
| One `messages.status` value for all interruptions | Cannot tell "stopped by user" from "length limit" after a reload | Minor; Phase 2 |

## 4. Target architecture

```
Browser / Electron window (React)
        │  NDJSON stream, same-origin only
        ▼
apps/web  ── middleware: Host, Origin, content type, size, session
        │
        ├─ chatTurn      route → retrieve → assemble context → stream → persist
        ├─ jobs          durable queue: summaries, embeddings (later: document ingestion)
        └─ http/security validation, sanitized errors, sign-in
        │
        ├── packages/core       classifier, router, token + context budget (pure, no I/O)
        ├── packages/memory     context assembler, summarizer, memory store, indexer
        ├── packages/providers  Ollama (native), OpenAI-compatible, Anthropic
        └── packages/db         SQLite schema, migrations, job queue
                │
                ▼
        local SQLite file            Ollama on 127.0.0.1 (models, embeddings)
```

Principles the later phases build on:

1. **One prompt builder.** Everything that enters a model's context — and
   later documents and tool results — is budgeted in one place.
2. **One background mechanism.** Anything slow or retryable is a job in the
   SQLite queue: recoverable after a crash, visible in `/api/health`.
3. **Interfaces in `core`, implementations elsewhere.** New providers,
   stores, embedders and (later) tools plug in without touching the router.
4. **Local by default, cloud by explicit choice,** visible per reply.
5. **Hardware decides.** Model choice, context size and concurrency come
   from what the machine has, with manual overrides.

## 5. Implementation phases

### Phase 1 — Repair (done)

Scope: the seven defect areas in §3. Out of scope: any new capability.

### Phase 2 — Local inference on real hardware

- Verify the whole pipeline against real Ollama on Windows 11 (CPU-only,
  integrated GPU, discrete GPU); fix what the stand-in could not show.
- Hardware detection (RAM, VRAM, CPU threads) → recommended model set,
  context size, concurrency; shown in Settings, overridable.
- Model provisioning from the app: list, pull with progress, remove;
  an offline-ready check ("everything needed is installed").
- Accurate token counts from the runtime where available.
- Measure and record the performance objectives in §8.

### Phase 3 — Estonian / English parity

- Estonian classifier patterns with tests mirroring the English ones.
- UI text in both languages, switchable; Estonian error messages.
- Per-language evaluation set for routing and summaries; pick local models
  that actually handle Estonian.

### Phase 4 — Documents (local RAG)

- Ingest PDF, DOCX, TXT, Markdown locally (job queue), chunk, embed.
- SQLite FTS5 + vector index; retrieval with citations in replies.
- Uses the `documents` budget already present in the context planner.

### Phase 5 — Tools and agents

- Tool interface in `core`; tool-call sequences kept valid by the
  assembler (already preserved in window selection).
- Permission system: every tool declares what it can touch; destructive or
  outward-facing actions need confirmation; full audit log.
- MCP client; a planner/worker loop only where a task needs it.

### Phase 6 — Voice and images

- Local speech-to-text and text-to-speech (Estonian and English).
- Image understanding with a local vision model; closes the
  image/OCR/audio gap the router already reports.

### Phase 7 — Desktop product

- Signed Windows installer, auto-update, start with Windows.
- Secrets in the Windows credential store; encrypted backup / restore and
  export of all data.
- Optional encrypted database.

## 6. Dependencies between phases

```
Phase 1 ──► Phase 2 ──► Phase 3
               │
               ├──────► Phase 4 ──► Phase 5
               │                      ▲
               └──────► Phase 6 ──────┘ (voice/vision as tools)
Phase 7 can start any time after Phase 2; secret storage should land before Phase 5.
```

- Phase 2 before everything: later phases need real measurements and the
  right models installed.
- Phase 4 before Phase 5: tools reuse the ingestion queue, retrieval and
  citation plumbing.
- Phase 5 requires the permission system before any tool that writes.

## 7. Acceptance criteria

### Phase 1 (met unless marked)

- [x] A conversation with 16k, 65k and 100k tokens of history gets an
      answer on a local-only install, with the prompt inside the model's
      window (unit tests at 4k/8k/32k windows; live run at 100k / 4k).
- [x] The prompt never has a gap: recent messages contiguous, older ones
      summarized or excerpted, omissions marked.
- [x] A memory added by hand is found on the next message, with or without
      an embedding backend; embedding failures lose nothing.
- [x] Summarization calls are bounded, checkpointed and resumable; a
      failure mid-way keeps completed work.
- [x] Stop, provider error, dropped connection, stall and empty reply each
      end in a defined state with partial text kept (tests + browser run).
- [x] No summarization or embedding call on the reply path.
- [x] `pnpm lint`, `typecheck`, `test`, package build and web build pass.
- [x] Cross-site, DNS-rebinding, wrong-content-type, oversized and
      unauthenticated requests are refused (tests + live requests).
- [x] `pnpm audit --prod` reports no known vulnerabilities.
- [ ] Verified against a real Ollama on Windows 11 — **not done**, carried
      into Phase 2.
- [ ] Docker image built and run with the new launcher — **not done here**
      (no Docker daemon); CI builds the image.

### Later phases

Written when each phase is confirmed. Every phase must end with: all of
the above still passing, a regression test per fixed defect, documentation
in sync, and this file's status section updated.

## 8. Measurable performance objectives

| Objective | Target | Status |
| --- | --- | --- |
| Prompt fits the model window | 100% of turns; prompt + reply reserve ≤ window | Met in tests at 4k / 8k / 32k windows |
| Context assembly time for a 100k-token conversation | < 50 ms | Not formally benchmarked; the 100k-token assembler tests run in a few ms each |
| Model calls on the reply path | exactly 1 per turn | Met (tested) |
| Summarizer input per call | ≤ 1,900 tokens, any history length | Met (tested) |
| Active summary size injected into a prompt | bounded regardless of history length | Met (tested at 100k tokens) |
| Time to first token, small local model, warm | < 2 s on a 16 GB CPU-only PC | **Not measured** (needs real hardware; Phase 2) |
| Stop → generation actually cancelled | < 1 s | Observed in the live run against the stand-in; to be confirmed with real Ollama |
| Stalled model detected | within `CORTEXCHAT_STALL_TIMEOUT_MS` | Met (tested) |
| Memory retrieval, 10k memories | < 100 ms | **Not measured** (Phase 4 revisits the index) |
| Idle memory of the web server | < 400 MB | **Not measured** |
| Cold start to usable UI on Windows | < 10 s | **Not measured** |
