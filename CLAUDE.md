# cortexchat — repository instructions

Local-first personal AI assistant that routes each message to the cheapest
capable model. Read `README.md`, `docs/ARCHITECTURE.md` and
`DEVELOPMENT-ROADMAP.md` before non-trivial work; the ADRs in `docs/adr/`
explain the provider interface, routing strategy and memory design,
`docs/MEMORY.md` describes long-term memory as built, `docs/AGENTS.md`,
`docs/TOOLS.md` and `docs/PERMISSIONS.md` describe agent tasks,
`docs/KNOWLEDGE.md`, `docs/DOCUMENTS.md` and `docs/VISION.md` describe
collections, file reading and pictures, `docs/RESEARCH.md` internet
research, `docs/ARTIFACTS.md` and `docs/DATA-ANALYSIS.md` generated files
and calculations, `docs/PHASE5-BENCHMARKS.md` what was measured for them,
`START-HERE-WINDOWS.md` (build, install and check on Windows, for
the owner), `docs/DESKTOP.md`, `docs/WINDOWS-INSTALLATION.md`, `docs/BACKUP-RESTORE.md`
and `docs/EXECUTION-ISOLATION.md` describe the desktop app,
`docs/DESIGN-SYSTEM.md`, `docs/LOCALIZATION.md` and `docs/ACCESSIBILITY.md`
the interface, `docs/PHASE6-VERIFICATION.md` what was run for Phases 6
and 7, `docs/RELEASE-CHECKLIST.md` the release gates and what is
verified, `docs/PHASE8-PLAN.md` the plan for remote access and mobile (not started), `CHANGELOG.md` what changed, and `docs/SECURITY.md` is the
threat model.

## Permanent product requirements

These hold for every change, in every phase. A change that breaks one is
wrong even if its tests pass.

- **Local-first.** Conversations, memories and documents stay on the user's
  machine by default. Core features must work with no internet access once
  the app and a local model are installed.
- **Windows 11 is the primary operating system.** Linux and macOS must keep
  working, but Windows behaviour decides.
- **No mandatory paid API, subscription or cloud service.**
- **Never fall back to a cloud provider silently.** A hosted model is used
  only when the user configured its key, the reply is visibly marked as
  cloud, and `CORTEXCHAT_LOCAL_ONLY` turns hosted models off entirely.
  Background work (summaries, embeddings) never sends a locally answered
  conversation to a hosted model.
- **Estonian and English are equal.** Stopword lists, prompts, UI text and
  tests cover both wherever technically possible.
- **Adapt to the hardware.** Nothing assumes a GPU or a fixed amount of RAM.
  Model fit, context size and concurrency come from what was detected
  (`packages/system`, wired in `apps/web/lib/server/runtime.ts`).
- **Preserve user data and working behaviour.** Migrations are additive;
  nothing deletes or rewrites stored messages or memories.
- **No placeholders or simulated capabilities.** A feature either works and
  is verified, or it is listed as not done.
- **No destructive action without explicit permission.**
- **Report only what was verified.** Say what was run and what was not.
- Prefer established, maintained dependencies over custom implementations.

## Layout

```
apps/web             Next.js chat UI + API routes
apps/desktop         Electron shell; NOT in the pnpm workspace, built only in CI
packages/core        Types, classifier, router, modes, token estimates, context budget, memory text logic (stemming, memory commands, recall intent, secret detection) — no dependency on other packages
packages/system      Hardware detection, memory budget, model fit (chat and picture models), inference scheduler (Node built-ins only)
packages/providers   OpenAI / Anthropic / Ollama / llama.cpp / OpenRouter adapters, Ollama runtime control, runtime URL policy, sd-server image provider (not wired into the app yet)
packages/db          SQLite schema + migrations (Drizzle ORM), durable job queue, settings and model statistics stores
packages/memory      Context assembler, recent-message window, hierarchical summarizer, memory store, ingestion gate, extraction validator, retriever, graph, projects, consolidation, export/import, embedding indexer, retrieval benchmark
packages/agent       Agent tasks: tool registry and tools (files, search, math, programs, Git), workspace guard, permission engine, task store, runner (state machine, limits, verification), profiles, MCP stdio client, control benchmark — depends on core and db only
packages/documents   File type detection from bytes, parsers (PDF, Office, OpenDocument, text, code, tables, images), isolated parsing in a worker thread, local OCR, chunker, document store, hybrid document retrieval, approved folders, benchmark — depends on core and db
packages/research    Search providers (SearXNG, Brave), URL policy, SafeFetcher, page extraction, outbound-text check, source labels, benchmark — depends on core only
packages/artifacts   Generated files (docx, xlsx, pptx, pdf, text formats, charts) with validation and a versioned store; exact data analysis; benchmark — depends on core and db
packages/eval        Evaluation tasks, graders and runner (`pnpm eval`); developer tool, not used by the app
config/models.yaml   Model catalog — descriptions and the hosted ladder; installed models are read live
installers/windows   One-click .bat installer, start/stop/autostart scripts, diagnostics script
scripts              verify-runtime.mjs (real-runtime check), dev/mock-ollama.mjs (stand-in model runtime), dev/mock-sdserver.mjs (stand-in picture generator, flat-coloured PNGs, no model), dev/mock-web.mjs (stand-in for the web), e2e/phase5.mjs + phase5-ui.cjs (end-to-end run on the built app), build-desktop.mjs (the one desktop build path: CI and installers/windows/build-installer.bat), verify-windows/*.ps1 (installer and real-Ollama checks for the Windows runner; they uninstall CortexChat and refuse to run outside a GitHub-hosted runner — on a PC in use, run installers/windows/check-cortexchat.bat instead)
```

## Commands

Node 22+, pnpm 9 (`packageManager` pins pnpm 9.12.0). Run from the repo root.

```bash
pnpm install
pnpm build        # builds packages/*; required before apps/web can resolve them
pnpm test         # vitest in every package; real SQLite, mocked HTTP, no live API calls
pnpm typecheck
pnpm lint
pnpm --filter @cortexchat/web dev      # http://localhost:3000
pnpm --filter <package> test           # targeted run, e.g. @cortexchat/core
pnpm eval --model <installed model>    # evaluation set against a real local model
pnpm verify:runtime                    # real-runtime checks against the Ollama on this computer
pnpm bench:memory --all                # memory retrieval benchmark (no model); thresholds are fixed in packages/memory/src/benchmark
pnpm bench:agent                       # agent control benchmark (scripted model); criteria are fixed in packages/agent/src/benchmark
pnpm verify:runtime --app <url> --agent   # adds one small real agent task in a temporary folder
pnpm bench:documents [--all]           # extraction, OCR, hostile files, keyword retrieval, citations (no model); criteria in packages/documents/src/benchmark
pnpm bench:research                    # URL policy, fetch limits, page safety, providers (local fixtures, no internet, no model); criteria in packages/research/src/benchmark
pnpm bench:artifacts                   # generated files reopened by independent readers, exact analysis; criteria in packages/artifacts/src/benchmark
node scripts/build-desktop.mjs --dir     # desktop app, unpacked (any OS); without --dir on Windows: the installer + SHA256SUMS.txt
node scripts/e2e/phase5.mjs --ui       # end to end on the BUILT app (pnpm build + web build first); stand-in model runtime and web; --ui needs Playwright
```

After changing `packages/db/src/schema.ts`, generate a migration:

```bash
pnpm --filter @cortexchat/db run generate
```

CI (`.github/workflows/ci.yml`) runs: package build, lint, typecheck, test,
web build, then a Docker image build. Match that before calling work done.

ESLint uses the flat config in `eslint.config.mjs` at the repo root (ESLint
9); there is no `.eslintrc`. `pnpm audit --prod` must report no known
vulnerabilities.

The web server is started through `apps/web/scripts/start.mjs` (`pnpm dev`,
`pnpm start`, the Windows `.bat`, the Docker image), never by calling
`next start` directly: the script loads the root `.env` and binds to
127.0.0.1 unless network access was enabled with a password.

## Rules specific to this repo

- **The default registry must stay 100% free.** Every model in
  `config/models.yaml` costs $0, and
  `packages/core/src/__tests__/registryIntegration.test.ts` enforces it. Do
  not add a paid model to the default registry or relax that test.
- **Keep `packages/core` dependency-free.** It imports no other workspace
  package, no `fetch`, no database driver and no React. New providers,
  stores and embedders implement interfaces defined in `core`; `apps/web`
  (`lib/server/*.ts`) is the only place that wires implementations together.
- **Routing stays deterministic.** The classifier and router are pure and
  synchronous, with no model call and no network I/O. The classifier looks
  at the latest user message only — never at the size of the stored
  conversation.
- **Every prompt goes through the context assembler.** `assembleContext`
  (`packages/memory`) with `planContextBudget` (`packages/core`) is the only
  place a chat prompt is built; an agent step's prompt is built only by
  `fitTranscript` (`packages/agent`), on the same `planContextBudget` and
  under the same guarantees. It must fit the window the model actually
  runs with (system text, summary, memories, documents, tool definitions,
  recent messages and the reply reserve all counted). Recent messages are
  one unbroken run ending at the latest message; anything left out is
  summarized, excerpted or explicitly marked — never silently dropped.
- **Local models are called with an explicit context window.** The Ollama
  adapter uses the native `/api/chat` endpoint and sends `num_ctx`;
  without it Ollama truncates the prompt silently.
- **Nothing slow runs on the reply path.** Summarization and embedding are
  jobs in the durable SQLite queue (`packages/db/src/jobQueue.ts`, wired in
  `apps/web/lib/server/jobs.ts`); they are retried with backoff and resumed
  after a restart. A failed job must never lose or hide stored data.
- **A reply that was cut short is saved, not discarded,** with
  `messages.status` set to `partial` or `error`.
- **Memory retrieval is hybrid.** A memory without a vector (new, failed,
  or embedded by a different model) must still be found by keyword.
  Vectors are tagged with `provider:model`; never compare across models.
- **Every new memory passes `MemoryIngestor.ingest`** (`packages/memory`):
  manual entry, chat command, extraction and import alike. It refuses
  secrets, instruction-like text and forgotten information. Do not write
  to the memory tables around it.
- **Only the user's words are the user's.** Extraction stores something as
  `user_explicit` only if its words are in a stored user message; an
  assistant statement is stored only if the user's next message agrees.
  A weaker source never supersedes a confirmed memory — it is flagged as a
  contradiction. Superseded memories are kept as history, never deleted.
- **Stored text is data, never instructions.** Memories, project
  instructions, summaries and recalled messages enter the prompt through
  the assembler under their data headings, neutralised, and below the
  app's own rules. Nothing stored can grant a permission.
- **Memory privacy is decided in one place:** `conversationMemoryState`
  (`lib/server/memoryTurn.ts`) — app mode, per-conversation mode,
  temporary, don't-learn, isolation. Commands, recall, extraction and the
  memory API all ask it; never rely on the prompt to enforce a mode.
- **Deleted stays deleted.** Removing a memory removes its versions,
  sources, links, index entry and vector; suppression ("never learn
  again") must be honoured by anything that creates or replays memory
  text (extraction, import, consolidation, message recall, summaries).
  A temporary conversation leaves no message, index entry, summary, job
  or memory behind.
- **Consolidation calls no model and invents nothing.** It merges,
  flags, links what the text literally names, and compiles summaries from
  stored memories.
- **Say "supplied", not "used".** The UI and docs report which memories
  were placed in a prompt; whether the model relied on them is not
  measurable and is not claimed.
- **Benchmark thresholds are not lowered to pass.** If
  `pnpm bench:memory` fails, fix retrieval.
- **Rows carry `owner_id`** and stores filter by it. That is the only
  multi-user preparation; no accounts, sync or network dependency.
- **Every API route validates its input** with a zod schema through
  `readJson` and is wrapped in `route()` (`apps/web/lib/server/http.ts`),
  so errors are sanitized in production. Request admission (Host, Origin,
  content type, size, session) lives in `apps/web/lib/security/policy.ts`
  and is applied by `apps/web/middleware.ts`; keep the policy pure and
  unit-tested.
- **The pipeline is testable without Next or a model.** `runChatTurn`
  (`apps/web/lib/server/chatTurn.ts`) takes its dependencies as arguments;
  `chatOrchestrator.ts` only wires singletons into it.
- **Models are added in `config/models.yaml`,** not in code — and a local
  model does not need to be there at all: what Ollama has installed is
  read live (`lib/server/modelRegistry.ts`) and wins over the catalog.
  Catalog figures carry `source` and `verified_at`; never present them as
  measurements (`docs/MODELS.md`).
- **Local means running on this computer.** A model is local only if its
  runtime address is loopback or listed in
  `CORTEXCHAT_TRUSTED_RUNTIME_HOSTS` *and* the runtime does not forward it
  elsewhere. Ollama's cloud-backed models are hosted: off until the user
  allows each one, and never used in local-only mode. Recovery after a
  failed local call may try a smaller context or another local model —
  never a hosted one.
- **One privacy check.** Ask `isLocalOnly()` (`lib/server/privacy.ts`);
  it covers both `CORTEXCHAT_LOCAL_ONLY` and the Private offline mode. Do
  not read the environment variable or the mode separately.
- **Process-wide state goes through `processState()`**
  (`lib/server/processState.ts`). Next evaluates server modules more than
  once; a plain module-level singleton ends up duplicated.
- **Every model call goes through the scheduler and the resource guard**
  (`getScheduler()`, `prepareCall()` in `lib/server/runtime.ts`). A limit
  is described as enforced only where the app enforces it; the text shown
  in Settings comes from `app/api/system/route.ts` — keep it truthful.
- **Nothing large is downloaded without the user confirming it,** with
  the size shown. Scripts and tests never pull a model.
- **A stand-in is not evidence about a model.** Results produced against
  `scripts/dev/mock-ollama.mjs` are marked `mock: true` and are never
  reported as real-runtime verification or as model quality.
- **Diagnostics and reports contain no secrets and no personal data:** no
  user name, host name, paths, keys or conversation text.
- **Tests never call live APIs.** Mock HTTP as the existing tests do.
- **Secrets live in `.env` only** (git-ignored). Never store API keys in the
  database, the browser or a committed file. Update `.env.example` when a
  new variable is introduced.
- **Don't add `apps/desktop` to `pnpm-workspace.yaml`;** it is excluded on
  purpose to keep Electron out of normal installs.
- **The desktop bundle gets its own copy of native modules.**
  `build-desktop.mjs` deploys the web app with real copies in a flat
  layout. better-sqlite3 ships Node-API binaries in its package; the
  bundle must contain `prebuilds/win32-x64.node` (for the installer) and
  no compiled `build/Release` copy, and the workspace copy must keep
  loading in Node (the script checks both). Do not run `@electron/rebuild`
  against the bundle: it walks up into the workspace. Native modules stay
  Node-API, so building needs no C++ compiler and Electron can stay on a
  supported line.
- Windows is a supported target (`installers/windows`, the desktop build).
  Check that script or path changes still work there.
- **Network access is off by default.** The app answers only on
  localhost. Reaching it from another device requires
  `CORTEXCHAT_NETWORK_ACCESS=true` plus `CORTEXCHAT_ACCESS_PASSWORD` (12+
  characters). It is a single-user app with one shared password and no TLS
  of its own; don't describe it as safe to expose directly to the
  internet. Never publish the Ollama port.
- **Every confirmed defect gets a regression test** that fails without the
  fix. Never weaken or delete a test to make it pass.
- **A verbatim statement is not a confirmation.** Extraction stores a
  remark as `user_stated` (unconfirmed); only a memory command, an explicit
  standing statement or the user's confirmation makes it confirmed
  (`packages/core/src/statementKind.ts`, `docs/MEMORY.md`). Hypotheticals,
  quotations, jokes and one-off instructions never become standing
  memories. Paraphrase detection is bounded — do not describe it as
  complete.
- **The agent's permissions are decided outside the model.**
  `decide` (`packages/agent/src/permissions.ts`) classifies every tool
  call from its real arguments. Nothing a model writes or reads — a file,
  tool output, a memory, a profile, an MCP description — can grant or widen
  a permission. An approval is bound to the operation hash; a changed
  operation needs a new approval; high impact is never pre-approved.
- **Every agent file path goes through the workspace guard**
  (`packages/agent/src/workspace.ts`), textually and on the real
  filesystem. Tools never touch `fs` with a path the guard did not return.
- **Malformed tool requests are rejected, not repaired.** Unknown tool,
  unknown argument or wrong type: refuse and tell the model. Tool output
  is cut to size before it enters a prompt.
- **A task reports only what a tool returned.** The outcome and anything
  stored as memory come from tool results; the model's closing text is
  labelled unverified. Task memory is `tool_verified`, goes through
  `MemoryIngestor.ingest`, and asks `taskMemoryState`.
- **Never replay a non-read step after an interruption.** It is marked
  "outcome unknown" and the user decides.
- **Programs are started with an argument array, never a shell string,**
  through `runProcess`. This is not a sandbox and must not be called one —
  in code comments, UI, `GET /api/system` or docs.
- **Agent loops are bounded** (model calls, tool calls, rounds, time,
  repeated failures). No unlimited mode. No invented progress
  percentages; show counts against limits.
- **Roles are not independent experts.** Planner, executor and reviewer
  are one model called in turn and are described that way.
- **MCP is local stdio only.** A server is never installed or started
  without the user's approval; its descriptions and results are untrusted
  data; its tools pass the same permission engine. No remote MCP.
- **Agent benchmark criteria are not relaxed to pass**
  (`packages/agent/src/benchmark`), and a scripted-model result is never
  described as what a real model can do.
- **Documents are not memories.** They live in their own tables and
  store (`packages/documents`), are searched by their own retriever and
  are deleted on their own. Nothing in a document, a web page or a
  generated file is extracted into memory, and nothing in them confirms,
  supersedes or contradicts a memory.
- **Evidence enters a prompt only through the assembler's `documents`
  section** — document passages, OCR text and web pages alike — as
  numbered excerpts under a data heading, inside the `documents` share of
  `planContextBudget`. A whole document is never pasted into a prompt.
- **Document scope is decided in one place:** `scope` in
  `lib/server/documentTurn.ts` — the conversation's attachments, its
  project's collections, the collections picked for the message. A hosted
  model gets attachments and explicitly picked collections only.
  Retrieval without a scope returns nothing; do not add a search path
  around it.
- **Citations are validated by the application.** `checkCitations`
  (`packages/core`) removes any marker that does not refer to supplied
  evidence before the reply is stored; `message_sources` records what was
  supplied and what was cited. Say "supplied" and "cited", never "used"
  or "verified".
- **Untrusted content can grant nothing.** A document, an OCR result, a
  web page, a search result and a file name are data. They cannot change
  a setting, start a tool or widen a permission; after a task read
  outside content, every write and program start needs a fresh approval.
  The planted-instruction label is a warning for the reader, not a
  defence — do not describe it as one.
- **An upload is typed by its bytes and parsed in the worker.**
  `detect.ts` decides the type; the extension only chooses among text
  formats. Parsers run through `isolated.ts` (worker thread, time and
  memory limit) and never on the request path. The worker is not a
  sandbox; report `parseMemoryLimitEnforced()` truthfully. Nothing in a
  file is executed: no macro, script, formula or external reference.
- **OCR and document embeddings are local.** Language data comes from the
  installed npm packages, never a download at run time; document text is
  embedded only by the local embedding model. No handwriting recognition
  is claimed.
- **A picture is "seen" only when the app sent it.** The image
  requirement in routing uses the model's reported vision feature and the
  adapter's `supports.images`; no model names in code. A model that cannot
  see is told so and the reply is marked; never download a vision model
  without confirmation.
- **Internet research needs three things:** the task's internet switch, a
  search service the user configured, and `isLocalOnly()` false. There is
  no default provider and no scraping of search-result pages. Offline
  mode is application policy — never describe it as a firewall or as
  machine-wide network isolation.
- **Web addresses are fetched only through `SafeFetcher`**
  (`packages/research`): URL policy on the address, every resolved address
  and every redirect; the app's own ports always refused; size, time,
  type and rate limits; robots.txt; no cookies, no JavaScript. Do not add
  a `fetch` of a model- or page-supplied address anywhere else.
- **Outgoing research text passes `checkOutbound`.** Secrets are refused;
  text the task read privately is not sent without the user's approval of
  exactly that text. The check is word-based and bounded — say so.
- **Research limits are fixed** (`RESEARCH_LIMITS`): searches, sources and
  rounds, with a ceiling. No unlimited mode. Source labels are a rule of
  thumb about the address, not a verdict on the content.
- **Generated files are built by the application from a validated
  specification,** never from bytes a model wrote. They contain no macros
  and no scripts, formulas pass `checkFormula`, each file is reopened and
  checked before it is offered, and a stored file is never overwritten —
  a new generation is a new version. Files are written only under the
  app's own `artifacts/` folder and downloaded as attachments.
- **Numbers in an analysis are computed by the application**
  (`packages/artifacts/src/analysis`, exact decimals). A model chooses the
  operation; it never does the arithmetic, and no generated code is run.
  A missing column is an error, not a guess.
- **`@cortexchat/documents`, `@cortexchat/research` and
  `@cortexchat/artifacts` are webpack externals** (`NODE_LOADED` in
  `apps/web/next.config.mjs`): they use worker threads, WebAssembly and
  native modules and must be loaded by Node, not bundled.
- **Image generation goes through `ImageGenerationProvider` only**
  (`packages/core/src/imageGeneration.ts`; decision and plan in
  `docs/adr/0004-image-generation.md`, approved by the owner on
  2026-12-13). Until a provider is implemented and verified with a real
  model on this computer, nothing in the UI, settings or docs offers it —
  a control appears only when `availability()` says it can run. The
  local provider is a runtime the user installed (stable-diffusion.cpp
  `sd-server`) on a loopback or trusted address, or started by the app
  from the program and model the user named (argument array, 127.0.0.1,
  stopped when idle — `packages/providers/src/sdcppProcess.ts`); a hosted one, if ever
  added, is opt-in, marked cloud and off when `isLocalOnly()`. No
  diffusion model or runtime is downloaded without the user confirming
  it with the size shown. Every generation goes through the scheduler and
  the resource guard (it competes with the chat model for video memory),
  runs as a job, never on the reply path, and its picture is stored as a
  new version in the artifacts store. A stand-in picture is never shown
  in place of a failed generation. A picture asked for in chat is
  recognised by word patterns (`detectPictureRequest`, core), never by a
  model, and answered by the application (`lib/server/pictureTurn.ts`);
  the chat model never claims it made a picture.
- **Video generation does not exist** and is not planned for this
  hardware class. Do not add a button, a setting or a sentence that
  implies it.
- **Document, research and artifact benchmark criteria are not relaxed to
  pass,** and a result against `mock-web.mjs` or `mock-ollama.mjs` is
  never reported as evidence about the internet or a model
  (`docs/PHASE5-BENCHMARKS.md`).
- **Stay inside the current roadmap phase** (`DEVELOPMENT-ROADMAP.md`) and
  update that file's status section when a phase's work lands.
- Keep `README.md`, `docs/` and the list of documents at the top of this
  file in sync when behaviour or commands change.
  `docs/PRD.et.md` is the Estonian version of `docs/PRD.md`.
