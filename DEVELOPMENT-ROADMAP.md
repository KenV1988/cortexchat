# cortexchat — development roadmap

The plan for turning cortexchat into a production-grade, local-first
personal AI assistant. The permanent requirements every phase must respect
are in [`CLAUDE.md`](CLAUDE.md) ("Permanent product requirements").

Status words used here: **done** = implemented and verified as described;
**partly** = works, with the stated limit; **not started**.

Last updated: 2026-12-04 (end of Phase 2 development; real-hardware
verification outstanding).

## 1. Current implementation status

| Phase | Subject | Status |
| --- | --- | --- |
| 1 | Repair: long conversations, memory, summaries, streaming, lint, security | **done** — see §3 for the limits |
| 2 | Maximum local AI intelligence: hardware detection, resource protection, dynamic model registry, modes, scheduler, model management, evaluation | **partly** — implemented and covered by automated tests and a run against a stand-in for Ollama; **not yet run against a real Ollama or on Windows** (see §7) |
| 3 | Intelligent persistent memory | not started (next) |
| 4 | Documents (local RAG) | not started (budget accounting only) |
| 5 | Tools and agents with a permission system | not started |
| 6 | Full UI modernization, including Estonian UI text | not started |
| 7 | Voice and images | not started |
| 8 | Desktop product: installer, updates, backup, secret storage | not started |

Phases 3 and 6 are fixed by the product owner. The order and scope of 4, 5,
7 and 8 are a proposal to be confirmed before each one starts.

## 2. Existing functionality

Verified by the automated suite and, where noted, by running the server
against a stand-in for Ollama (`scripts/dev/mock-ollama.mjs`). A stand-in
proves the app's own logic, not the behaviour of a real model.

- **Chat** with streaming replies, markdown and code highlighting;
  conversations, folders, pinning, rename, delete — stored in local SQLite.
- **Routing**: a deterministic classifier and router pick the cheapest
  available model for each message from `config/models.yaml` (all free:
  local Ollama models and OpenRouter free models). Live detection of which
  Ollama models are installed.
- **Providers**: Ollama (native API), llama.cpp server, OpenRouter, OpenAI,
  Anthropic.
- **Hardware awareness** (Phase 2): CPU, RAM, GPU and video memory are
  detected without administrator rights (Windows via CIM and the display
  registry key, `nvidia-smi` when present; Linux and macOS equivalents).
- **Dynamic model registry** (Phase 2): the models installed in Ollama are
  read live — size, context length, tools / vision / thinking — and combined
  with the catalog in `config/models.yaml`. A model not in the catalog still
  works. Cloud-backed Ollama models are classed as hosted.
- **Resource protection** (Phase 2): a memory reserve for the operating
  system, a per-model fit check before loading, a context window sized to
  free memory, a thread limit, one model call at a time by default, idle
  unload, and recovery from out-of-memory (smaller context, then another
  local model — never a hosted one). Settings states for each limit whether
  the app enforces it or only passes it to the runtime.
- **Modes** (Phase 2): Auto, Fast, Balanced, Deep Think (strongest
  installed model plus one review pass of the draft), Coding, Private
  offline (hosted models off, shown in the composer).
- **Inference scheduler** (Phase 2): user replies before background work;
  summaries and embeddings wait, and can be paused.
- **Model management** (Phase 2): Settings → Models and a first-run page
  (`/setup`): hardware, what fits, download with size confirmation and
  progress, test, unload, disable, per-model context, remove.
- **Evaluation** (Phase 2): `pnpm eval --model <name>` runs 34 Estonian and
  English tasks with deterministic graders; a judge model must differ from
  the model under test.
- **Diagnostics** (Phase 2): `scripts/verify-runtime.mjs` and
  `installers/windows/cortexchat-diagnostics.ps1` produce machine-readable
  reports from a real computer.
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
voice, image understanding, Estonian UI text, GPU memory figures for
non-NVIDIA cards beyond what Windows reports as dedicated memory, hard
operating-system caps on the runtime's memory or CPU.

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

### Fixed in Phase 2

| # | Defect | Fix |
| --- | --- | --- |
| 8 | A cloud-backed model listed by Ollama counted as local and could receive a private conversation | Classed as hosted from `remote_host` / `remote_model` / the `:cloud` name; off until allowed per model; never in local-only (regression test) |
| 9 | Estonian messages were classified by length only | Estonian patterns in the classifier, with mixed-language tests |
| 10 | Memory indexing probed one fixed embedding model name and did not apply the runtime address check | Uses any installed embedding model; refuses an untrusted runtime address |
| 11 | A stalled model was recorded as a generic failure | Recorded as a timeout, counted towards the model's cool-down |
| 12 | The window for local models came from installed RAM alone | Sized per model from free memory, model size and architecture; measured footprint replaces the estimate after the first run |

### Open

| Defect / limit | Impact | Planned |
| --- | --- | --- |
| **Nothing has been run against a real Ollama, a real model or a Windows PC.** The build environment cannot run Ollama or PowerShell | The Ollama adapter, model management, memory figures, speed and the diagnostics script are verified against a stand-in or not executed at all | Run the two commands in §7 on the Windows 11 PC; fix what they show |
| `installers/windows/cortexchat-diagnostics.ps1` has never been executed | It may contain errors that only PowerShell would show | Same |
| Catalog sizes, licences and features were not read first-hand | A recommendation may be off by a size class | `docs/MODELS.md` says how to re-check; live data from Ollama corrects installed models |
| Memory need of a model is an estimate until it has run once | First load of a model near the limit may be refused or may be tight | Measured value is stored after the first run |
| Resource limits are pre-flight checks | The operating system does not cap Ollama's memory or CPU afterwards; another program can still fill RAM during a reply | Stated in Settings; a hard cap would need a Windows Job Object around the runtime (Phase 8) |
| Video memory of AMD / Intel cards is the dedicated memory Windows reports; current free video memory is known only for NVIDIA | Fit verdicts on those cards are more cautious and less exact | Phase 8, or when Ollama reports it |
| Token counts are estimates (≈4 characters per token, 1 per non-ASCII character) | A 10% safety margin absorbs the error. Real counts from the runtime are recorded per reply but not yet fed back into the estimator | Phase 3 |
| No model's Estonian quality has been measured | Recommendations do not consider Estonian | Run `pnpm eval` on installed models |
| UI text is English-only | — | Phase 6 |
| API keys and the access password are plain text in `.env` | Readable by anything running as the user | Phase 8: Windows Credential Manager (approach in `docs/SECURITY.md`) |
| Memory search scans every row | Fine to tens of thousands of memories | Phase 3 / 4: SQLite FTS5 / vector index |
| Remote images in replies do not load | Intended (CSP), but visible as a broken image | Phase 6 |
| Docker image build and the Windows `.bat` files were changed but not executed | Compose file parses; the launcher itself was run on Linux | CI / on Windows |
| One `messages.status` value for all interruptions | Cannot tell "stopped by user" from "length limit" after a reload | Minor |
| llama.cpp support is chat only | Its models cannot be downloaded, unloaded or measured from the app | As needed |

## 4. Target architecture

```
Browser / Electron window (React)
        │  NDJSON stream, same-origin only
        ▼
apps/web  ── middleware: Host, Origin, content type, size, session
        │
        ├─ chatTurn      route → guard → assemble context → stream → (review) → persist
        ├─ runtime       hardware, live model registry, resource guard, scheduler
        ├─ jobs          durable queue: summaries, embeddings (later: document ingestion)
        └─ http/security validation, sanitized errors, sign-in
        │
        ├── packages/core       classifier, router, modes, token + context budget (pure, no I/O)
        ├── packages/system     hardware detection, memory budget, model fit, scheduler
        ├── packages/memory     context assembler, summarizer, memory store, indexer
        ├── packages/providers  Ollama (native + runtime control), llama.cpp, OpenAI-compatible, Anthropic
        ├── packages/db         SQLite schema, migrations, job queue, settings, model statistics
        └── packages/eval       evaluation tasks, graders, runner (developer tool)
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

### Phase 2 — Maximum local AI intelligence (implemented; real-hardware verification outstanding)

Scope delivered: hardware detection, resource protection, model research
and catalog, dynamic registry, llama.cpp provider, Estonian-aware router,
modes, adaptive context sizing, inference scheduler, model management and
first-run setup, evaluation framework, verification and diagnostics
scripts. What remains is in §3 "Open" and §7.

### Phase 3 — Intelligent persistent memory (next)

To be specified by the product owner before work starts. What Phase 2
leaves ready for it:

- Hybrid keyword + vector retrieval, background embedding queue, per-vector
  model tags and controlled re-indexing (Phase 1).
- An embedding model chosen automatically from what is installed.
- A `memory` priority in the inference scheduler, below user replies.
- A memory budget in the context planner.
- Evaluation tasks for long-context recall, in both languages.

Open questions for the specification: automatic extraction of memories from
conversations (which model, when, with what confirmation), deduplication
and contradiction handling, user review and correction, an index that does
not scan every row (SQLite FTS5 / vector index), and feeding real token
counts back into the estimator.

### Phase 4 — Documents (local RAG) (proposal)

- Ingest PDF, DOCX, TXT, Markdown locally (job queue), chunk, embed.
- Retrieval with citations in replies.
- Uses the `documents` budget already present in the context planner.

### Phase 5 — Tools and agents (proposal)

- Tool interface in `core`; tool-call sequences kept valid by the
  assembler (already preserved in window selection).
- Permission system: every tool declares what it can touch; destructive or
  outward-facing actions need confirmation; full audit log. Model output
  alone can never grant a permission.
- MCP client; a planner/worker loop only where a task needs it.

### Phase 6 — Full UI modernization

- Redesign of the chat, settings and model pages.
- UI text in Estonian and English, switchable; Estonian error messages.
- Placeholder for blocked remote images.

### Phase 7 — Voice and images (proposal)

- Local speech-to-text and text-to-speech (Estonian and English).
- Image understanding with a local vision model; closes the
  image/OCR/audio gap the router already reports.

### Phase 8 — Desktop product (proposal)

- Signed Windows installer, auto-update, start with Windows.
- Secrets in Windows Credential Manager; encrypted backup / restore and
  export of all data. Optional encrypted database.
- Hard resource caps for the model runtime (Windows Job Object).

## 6. Dependencies between phases

```
Phase 1 ──► Phase 2 ──► Phase 3 ──► Phase 4 ──► Phase 5
               │                                  ▲
               ├──────► Phase 7 ──────────────────┘ (voice/vision as tools)
               └──────► Phase 6 (any time; best after 3 so memory screens are designed once)
Phase 8 can start any time after Phase 2; secret storage should land before Phase 5.
```

- Phase 2's real-hardware verification should be finished before Phase 3
  builds on its measurements.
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
- [ ] Verified against a real Ollama on Windows 11 — **not done**, see
      Phase 2 below.
- [ ] Docker image built and run with the new launcher — **not done here**
      (no Docker daemon); CI builds the image.

### Phase 2

Met in the build environment (automated tests; where noted, a browser run
against the stand-in):

- [x] Hardware is detected without administrator rights; Windows, Linux and
      macOS probe output is parsed (tests use recorded sample output, not
      this build machine's hardware).
- [x] A model that does not fit the memory budget is not loaded; the context
      window is sized to the budget; limits shown in Settings say whether
      they are enforced.
- [x] Installed models are discovered live; a model outside the catalog is
      usable; a cloud-backed Ollama model is hosted, off by default and
      refused in local-only mode.
- [x] Runtime addresses that are not this computer are refused unless
      trusted explicitly; this also covers memory indexing.
- [x] Each mode routes as described; Private offline can never reach a
      hosted model; an explicitly chosen model is honoured or refused with
      a reason, never silently replaced by a hosted one.
- [x] Out-of-memory, stall and repeated failure: smaller context, then
      another local model, then a clear error; a failing model cools down.
- [x] Estonian, English and mixed-language messages are classified
      (tests); the long-conversation failure of Phase 1 stays fixed in
      Estonian too.
- [x] User replies run before background work; background work can be
      paused.
- [x] Model download needs confirmation with the size shown; removal needs
      confirmation (browser run against the stand-in).
- [x] The evaluation runner refuses a judge that is the model under test.
- [x] `pnpm lint`, `typecheck`, `test`, package build, web build and
      `pnpm audit --prod` pass.

Outstanding — needs the Windows 11 PC:

- [ ] `powershell -NoProfile -ExecutionPolicy Bypass -File installers\windows\cortexchat-diagnostics.ps1`
      runs to the end and its figures match the machine.
- [ ] `node scripts/verify-runtime.mjs --app http://localhost:3000` reports
      `realRuntimeVerified: true` with no failed check.
- [ ] Download, test, unload and remove a real model from Settings → Models.
- [ ] Time to first token and tokens per second recorded for the
      recommended model (§8).
- [ ] `pnpm eval --model <recommended model>` run, Estonian tasks included.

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
| Time to first token, small local model, warm | < 2 s on a 16 GB CPU-only PC | **Not measured** — unverified target. The app now records it per reply and the diagnostics script measures it |
| Generation speed of the recommended model | to be set from the first measurement | **Not measured** |
| A model that does not fit is never loaded | 100% | Met in tests (estimates); to be confirmed with real memory figures |
| Stop → generation actually cancelled | < 1 s | Observed in the live run against the stand-in; to be confirmed with real Ollama |
| Stalled model detected | within `CORTEXCHAT_STALL_TIMEOUT_MS` | Met (tested) |
| Memory retrieval, 10k memories | < 100 ms | **Not measured** (Phase 3 revisits the index) |
| Idle memory of the web server | < 400 MB | **Not measured** |
| Cold start to usable UI on Windows | < 10 s | **Not measured** |
