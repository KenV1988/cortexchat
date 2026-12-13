# cortexchat — development roadmap

The plan for turning cortexchat into a production-grade, local-first
personal AI assistant. The permanent requirements every phase must respect
are in [`CLAUDE.md`](CLAUDE.md) ("Permanent product requirements").

Status words used here: **done** = implemented and verified as described;
**partly** = works, with the stated limit; **not started**.

Last updated: 2026-12-13 (local image generation approved as a Phase 7
backlog item, not started; video generation not planned).
Before that: 2026-12-06 (personal beta 0.6.4 accepted on Windows with the
real local model; Phase 8 planned in docs/PHASE8-PLAN.md, not started).
Older rows below keep their wording from when they were written.

## 1. Current implementation status

| Phase | Subject | Status |
| --- | --- | --- |
| 1 | Core reliability and security | **done** — see §3 for the limits |
| 2 | Local AI intelligence engine | **partly** — implemented, covered by automated tests and a run against a stand-in for Ollama; not yet run against a real Ollama or on Windows (§7) |
| 3 | Intelligent persistent memory | **partly** — implemented, covered by automated tests, a benchmark and an end-to-end run of the built app against the stand-in; extraction quality with a real model and behaviour on Windows are not verified (§7) |
| 4 | Advanced reasoning, autonomous agents and tool execution | **partly** — implemented, covered by automated tests, a control benchmark with a scripted model and an end-to-end run of the built app against the stand-in; **no real model has driven an agent task**, nothing was run on Windows, and programs are not sandboxed (§3, §7) |
| 5 | Document intelligence, knowledge collections, vision, internet research and artifact generation | **partly** — implemented, covered by automated tests, five benchmarks with criteria fixed beforehand and an end-to-end run of the built app (with a browser) against stand-ins for the model runtime and the web; **no real model has answered from a document, seen a picture or written a research report, no real website or search service was contacted**, nothing was run on Windows, folder sync is on request only and image generation is not implemented (§3, §7) |
| 6 | Professional Windows desktop application, complete UI/UX modernization and localization | **partly** — implemented: design system and every page including Memory, Projects, Agents and Research rebuilt on it, English and Estonian throughout, desktop app (Electron, now 45.6.1) with installer configuration, credential storage, backup and restore, folder watching, parse and execution isolation; passes all automated checks, the browser end-to-end run (94/94) and a Linux Electron self-test, all against stand-ins; **nothing was run on Windows** (GitHub Actions blocked by a billing lock; the local build launcher has not been run on Windows). See `docs/PHASE6-VERIFICATION.md` |
| 7 | Optimization and local production release | **done for the personal beta** — desktop 0.6.4 built, installed and checked on the owner's Windows 11 PC with the real local model (`docs/PHASE6-VERIFICATION.md`, tag `v0.6.4-personal-beta`): exact-value recall, Estonian and English reply language decided by the application, extraction fixes, Windows agent and document fixes, test profiles that cannot open real data. Remaining limits are those of the 4B model (Estonian quality, facts, occasional missed extraction) and are listed, not hidden. Not code-signed; not a public release |
| 8 | Remote access and cloud infrastructure | not started |
| 9 | Commercial SaaS platform | not started |

The nine phases and their order are fixed by the product owner. The
verification backlog in §7 depends on hardware the build environment does
not have; it does not block the following phases.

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
- **Long-term memory** (Phase 3): memories with provenance, confirmation
  and history; automatic extraction in the background, validated against
  the stored messages; supersession and contradiction flags; projects with
  isolation; knowledge graph; hybrid retrieval that works with no
  embedding backend, in Estonian and English; Memory Center; temporary
  chats; export / import; "never learn again". See
  [`docs/MEMORY.md`](docs/MEMORY.md).
- **Reliability**: Stop button, retry, partial replies kept, stalled models
  timed out, every failure ends in a definite UI state.
- **Privacy and security**: loopback-only by default, optional
  password-protected network mode, local-only switch, request validation,
  CSP. See [`docs/SECURITY.md`](docs/SECURITY.md).
- **Packaging**: Windows `.bat` installer with autostart scripts, Docker
  image, Electron shell built in CI, PWA manifest.

Not present (never claimed as working): accounts, synchronisation, document upload, tools, agents,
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

### Fixed in Phase 3

| # | Defect | Fix |
| --- | --- | --- |
| 13 | Memory search scanned every row | SQLite FTS5 index with Estonian and English stemming; measured at 1,000 / 10,000 / 100,000 memories (§8) |
| 14 | A short question the classifier could not place ("How is the newsletter sent?") was treated as small talk and answered without looking anything up | Only a message that matches a greeting or small-talk pattern skips the search |
| 15 | "Update my preference: …" stored the new preference beside the old one when the two shared only their topic | The closest preference is replaced and kept as history |
| 16 | Deleted or "never learn again" information could come back through a stored project summary or a quoted old message | The summary is compiled from current memories when used; forgotten information is not quoted from other conversations |
| 17 | Ending a temporary chat while its reply was still arriving returned the browser to the deleted chat | The reply is stopped and the navigation suppressed |
| 18 | A question naming a project pulled in every memory of that project, and compound words matched by prefix ("news" → "newsletter") | A memory must share a specific word with the question; prefix matching is limited to word endings |

All six have a regression test that fails without the fix.

### Fixed in Phase 4

| # | Defect | Fix |
| --- | --- | --- |
| 19 | A remark extracted word for word from a user message was stored as an explicitly confirmed memory | New provenance `user_stated` (unconfirmed). Confirmed only by a memory command, an explicit standing statement, or the user's confirmation; an unconfirmed statement cannot supersede a confirmed one |
| 20 | Hypotheticals ("if I moved to…"), quotations, jokes, examples and one-off instructions could become permanent memories | Statement classifier in `core` (Estonian and English); such statements are refused or stored as temporary, never as standing preferences |
| 21 | "Never learn again" matched only on shared words | Added a bounded meaning match (same embedding model, cosine ≥ 0.93) beside the word match. Still not complete paraphrase detection — see Open |
| 22 | Estonian "Ära kunagi …" was not recognised as a standing instruction, conditionals were not recognised as hypothetical, and a bare "ok" after an unrelated message could confirm a memory | Found by the extended benchmark; fixed in the classifier, thresholds unchanged |
| 23 | Irregular Estonian forms did not match their base word (mees / mehed, minema / läks) | Table of common irregular forms; benchmark recall for that group 0.25 → 0.75 |
| 24 | A forgotten fact could come back into an agent prompt from a stored task checkpoint | Suppressed text is removed when a checkpoint is loaded |

All have a regression test that fails without the fix.

### Fixed in Phase 5

| Defect | Fix |
| --- | --- |
| A tool step whose program exited with an error was shown with the same tick as a successful one | Steps carry `failed` (ran and reported failure) apart from `error` (could not be carried out); the timeline shows ✗ and the wording; regression tests in `packages/agent` and the end-to-end run |
| In local-only mode a started program could still use the network (only program names were checked) | Execution goes through a backend abstraction; where the app cannot cut a program off from the network, offline mode starts no program at all, and unverified MCP processes, hosted inference and internet tools are refused (`packages/agent/src/execution.ts`) |
| Indirect project references at 100,000 memories reached recall 0.6 | The same words are also searched inside the conversation's project when the message names no project; recall 1.0 at all three sizes with precision unchanged or better |
| The last document excerpt could be dropped from a nearly empty prompt | The assembler counted the documents heading too short; fixed with a regression test |
| A search result on a private host the user had explicitly allowed was discarded | Search results are judged with the same address policy as the fetcher |
| A deeply nested web page crashed or blocked the page extractor; a page without `<html>` gave no text | Iterative tree walk, depth limit for the readability pass, wrapping of bare fragments; regression tests |
| "2 * 3 * 4" lost its asterisks, and "1,234" or "40 %" were silently turned into numbers, when a file was made from text | Emphasis marks must hug the text; an amount that can be read two ways, and a percentage, stay text as written |
| An Estonian verbal noun ("tagastamine") did not find the verb in a document ("tagastada") | `verbalNounStem` adds the verb stem to the document keyword search |

### Open

| Defect / limit (Phase 6) | Impact | Planned |
| --- | --- | --- |
| **Nothing was run on Windows.** The Windows workflow (`.github/workflows/windows-desktop.yml`) was refused by GitHub: account locked for billing | Installer, upgrade, uninstall, DPAPI credential storage, tray, start with Windows, Ollama management and the diagnostics script are unverified on Windows | Clear the GitHub billing lock and run the workflow, or follow `docs/WINDOWS-INSTALLATION.md` on the PC |
| The installer is unsigned | Windows SmartScreen warns on first run | Code-signing certificate before a public release (Phase 7) |
| Speech input/output and local image generation are not implemented | — | Phase 7 backlog |
| Many server errors carry no error code yet | The UI shows a translated status-based sentence; the server's English text appears only under technical details | Accepted for this release |

| Defect / limit (Phase 7 so far) | Impact | Planned |
| --- | --- | --- |
| **No Windows installer exists.** GitHub Actions is billing-locked; a Linux cross-build needs a working Wine, which aborts at start in the cloud build container | Installer, install, upgrade, uninstall, DPAPI and the desktop app on Windows are unverified | Run `installers\windows\build-installer.bat` on the Windows PC (`START-HERE-WINDOWS.md`) |
| **No real model was used** for the performance diagnostics or the memory evaluation | Speed, memory use, extraction quality and recall by a real model are unknown | `check-cortexchat.bat` on the Windows PC with Ollama and an installed model |
| Notes inside state changes, tool calls and the technical detail of errors stay as stored (English) | The words around them are translated | By design: stored text is shown as stored |
| Conversations over 40 messages render only nearby messages | Screen-reader browse mode and Ctrl+F see only those; Ctrl+Shift+F searches all | Inherent to windowing; documented |
| A generated file is revised by regenerating it from its stored description | Not native editing; numbers the model typed are marked as not calculated by the application | By design |

Resolved in Phase 7 release preparation: Electron 42 (end of support) → 45.6.1 with better-sqlite3 13.2.0 (Node-API; no compiler); agent plan steps no longer stay "not started" after a task ends (shown as "not tracked", never marked done without evidence); project summary headings and application-written agent timeline lines translated; "Many server errors carry no error code" is reduced to the technical detail, as headlines are already translated by status and code.

| Defect / limit (Phase 5) | Impact | Planned |
| --- | --- | --- |
| **No real model has answered from a document, looked at a picture or written a research report.** Evidence handling, citation checking and limits are verified with scripted text | Whether a local model cites correctly, admits missing evidence or resists text planted in a document is unknown | `pnpm verify:runtime --app … --documents` and hand-run checks on the Windows PC (§7) |
| **No real website or search service was contacted.** Research ran against a local fixture | Bot protection, consent pages, JavaScript-only pages, TLS problems and real SearXNG / Brave responses are unverified | §7 |
| Application rules are not machine-wide isolation | Offline mode stops the app's own requests and, where it cannot isolate a program, stops starting programs; it does not cut the computer off from the network. Files are parsed in a worker thread with limits, which is not a sandbox | Phase 6 (Windows Job Object / restricted token) |
| The parser's memory limit is not applied when Node is started with a global heap option (`NODE_OPTIONS=--max-old-space-size`) | Only the time and size limits bound a parse then; reported in Settings and diagnostics | Phase 6: parse in a child process |
| Image generation is not implemented | Only the provider interface exists; the app says so | Approved 2026-12-13 as a Phase 7 backlog item (§5, ADR 0004); video generation not planned |
| Instruction-like text in pages and documents is flagged by bounded patterns (34 of 36 in the benchmark) | A flag can be missed; the protection is structural (such text can never start a tool or grant a permission), not the flag | Inherent |
| Document keyword search connects only word forms, not synonyms or translations ("eelmisele versioonile" vs "previous release") | One benchmark question stays missed; gradation, verbal nouns and particle verbs are now matched (recall@5 0.984 at 2,000 distractors) | Meaning search with a real embedding model |
| The document relevance bar still lets 8 of 40 unanswerable questions through when every subject word occurs somewhere | Loosely related passages can be supplied; the "no evidence" rule is then left to the model | Phase 7, with meaning search |
| Irregular Estonian forms in memory reach recall 0.875 (7 of 8), precision 0.70; different words for the same thing ("amet" / "arhitekt") are not connected | One benchmark question stays missed | Meaning search with a real embedding model |
| Vector search over documents is not benchmarked | Needs a real embedding model; with the stand-in its order is arbitrary | §7 |
| PDF headings are recognised from font size and PDF tables are kept as lines of text | Structure of complex PDFs is approximate; stated as a warning on each PDF | Phase 7 |
| Handwriting, photographed or skewed scans are not measured | OCR figures apply to clean printed text only | — |
| `artifact_create` in an agent task needs no approval | It only adds a new file to the app's own store (never overwrites, counted against task limits) | Review with Phase 6 UI |

| Defect / limit (earlier phases) | Impact | Planned |
| --- | --- | --- |
| **No real model has driven an agent task.** The controls are tested with a scripted model | Whether a local model chooses sensible tools, emits valid requests and writes correct patches — in English or Estonian — is unknown. Small models may fail often | `pnpm verify:runtime --app … --agent` and hand-run tasks on the Windows PC (§7) |
| **Programs an agent starts are not sandboxed** | An approved program runs under the user's account with the user's rights and network. The app controls what starts, not what it then does | Phase 6: Windows Job Object / restricted token; stated in the UI and docs |
| Agent path guard, process-tree kill and Git handling were unit tested from Linux only | Windows-specific behaviour (junctions, 8.3 names, `taskkill`, CRLF) may differ | §7 |
| Secret detection for agent tools is pattern-based | A secret of unusual shape in an ordinary file can be read or committed | Review the staged diff shown before approving a commit |
| Prompt injection is limited by structure, not detected reliably | A model can still be talked into *asking* for a harmful action or misreporting; the user sees the real request | Inherent; a sandbox (Phase 6) narrows the damage |
| One agent task runs at a time | A second task waits | Phase 7, from measurements |
| MCP: local stdio servers only, exercised with a test server only | No real third-party server was connected; remote servers are unsupported by design for now | §7; remote MCP with Phase 8 |
| Behaviour of a running task across Windows sleep or a closed desktop window is not verified | Unattended long tasks are not claimed to work | §7 |
| **Nothing has been run against a real Ollama, a real model or a Windows PC.** The build environment cannot run Ollama or PowerShell | The Ollama adapter, model management, memory figures, speed and the diagnostics script are verified against a stand-in or not executed at all | Run the two commands in §7 on the Windows 11 PC; fix what they show |
| `installers/windows/cortexchat-diagnostics.ps1` has never been executed | It may contain errors that only PowerShell would show | Same |
| Catalog sizes, licences and features were not read first-hand | A recommendation may be off by a size class | `docs/MODELS.md` says how to re-check; live data from Ollama corrects installed models |
| Memory need of a model is an estimate until it has run once | First load of a model near the limit may be refused or may be tight | Measured value is stored after the first run |
| Resource limits are pre-flight checks | The operating system does not cap Ollama's memory or CPU afterwards; another program can still fill RAM during a reply | Stated in Settings; a hard cap would need a Windows Job Object around the runtime (Phase 6) |
| Video memory of AMD / Intel cards is the dedicated memory Windows reports; current free video memory is known only for NVIDIA | Fit verdicts on those cards are more cautious and less exact | Phase 6, or when Ollama reports it |
| Token counts are estimates (≈4 characters per token, 1 per non-ASCII character) | A 10% safety margin absorbs the error. Real counts from the runtime are recorded per reply but not yet fed back into the estimator | Phase 7 |
| No model's Estonian quality has been measured | Recommendations do not consider Estonian | Run `pnpm eval` on installed models |
| In the desktop app, keys are encrypted with the operating system (DPAPI on Windows) — not verified on Windows; the web/server install still reads `.env` | `.env` is readable by anything running as the user | Verify on Windows (§7) |
| **No real model has extracted a memory.** The stand-in answers extraction requests from a script | The pipeline (queue, validation, storage, recovery) is verified; whether a real model proposes sensible memories, in English or Estonian, is not | `pnpm verify:runtime` on the Windows PC (§7) |
| Meaning search compares against vectors held in memory | Measured to 10,000 memories; not measured at 100,000 | Phase 7 (vector index if measurements require it) |
| "Never learn again" matches on most of a statement's words, plus a bounded meaning match when an embedding model is installed | A heavily reworded version of a forgotten fact can still be learned again; without an embedding model only the word match applies | Phase 7 |
| Stemming is rule-based with a table of common irregular forms | Compounds and rarer irregular forms match less well | Phase 7 |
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
        ├─ agents        task queue → runner: assess → plan → tool calls (validate → permit → run) → verify
        ├─ runtime       hardware, live model registry, resource guard, scheduler
        ├─ jobs          durable queue: summaries, embeddings (later: document ingestion)
        └─ http/security validation, sanitized errors, sign-in
        │
        ├── packages/core       classifier, router, modes, token + context budget (pure, no I/O)
        ├── packages/system     hardware detection, memory budget, model fit, scheduler
        ├── packages/memory     context assembler, summarizer, memory store, indexer
        ├── packages/agent      tools, workspace guard, permission engine, task store, runner, MCP client
        ├── packages/providers  Ollama (native + runtime control), llama.cpp, OpenAI-compatible, Anthropic
        ├── packages/db         SQLite schema, migrations, job queue, settings, model statistics
        └── packages/eval       evaluation tasks, graders, runner (developer tool)
                │
                ▼
        local SQLite file            Ollama on 127.0.0.1 (models, embeddings)
        approved workspace folders   local MCP servers (stdio, approved)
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

### Phase 3 — Intelligent persistent memory (implemented; real-model verification outstanding)

Scope delivered (details in [`docs/MEMORY.md`](docs/MEMORY.md)):

- Memory layers, provenance, confirmation, history and versions; one
  ingestion gate that refuses secrets, instruction-like text and
  forgotten information.
- Automatic extraction by a local model in the background, validated
  against the stored messages; nothing the assistant said is stored as a
  fact unless the user agreed.
- Supersession and contradiction handling; a weaker source never replaces
  a confirmed fact.
- Knowledge graph (entities, relations) in SQLite.
- Hybrid retrieval that works without embeddings, in Estonian and
  English; indirect references ("continue where we left off").
- Consolidation without a model; idle-time catch-up through the scheduler.
- Projects with instructions, isolation and compiled summaries.
- Memory Center, per-conversation memory controls, temporary chats,
  export / import, source inspection, record of what was supplied to each
  reply, background-work status.
- Benchmark at 1,000 / 10,000 / 100,000 memories (`pnpm bench:memory`).

Not in this phase: Estonian interface text and the visual redesign
(Phase 6), accounts or synchronisation (Phases 8–9).

### Phase 4 — Advanced reasoning, autonomous agents and tool execution (implemented; real-model and Windows verification outstanding)

Built (`docs/AGENTS.md`, `docs/TOOLS.md`, `docs/PERMISSIONS.md`,
`docs/AGENT-BENCHMARKS.md`):

- **Memory hardening first:** confirmation policy (`user_stated` vs
  confirmed), statement classifier for hypotheticals, quotations, jokes
  and one-off instructions, bounded meaning match for "never learn again",
  irregular Estonian forms, and an extended benchmark that reports
  standing preferences, policy accuracy and agent misinformation
  separately.
- **Request assessment** by rules, no model call: intent, complexity and
  what the request needs; simple requests stay ordinary chat.
- **Task runner:** recorded states (created, classifying, planning,
  waiting for permission, running, verifying, paused, completed, failed,
  cancelled, interrupted); limits on model calls, tool calls, rounds and
  time; stop on repeated identical failures; pause / resume / cancel /
  retry; recovery after a restart without replaying a step that may have
  changed something.
- **Tools:** files, search, exact calculation, programs (argument arrays,
  no shell), Git (push is high impact, never forced). Schema validation,
  bounded output.
- **Workspaces:** folders the user approved; every path checked textually
  and on the filesystem; protected files unreadable.
- **Permissions:** four categories decided by the application; approval
  bound to the exact operation; scopes once / task / workspace; high
  impact only once; network actions refused in local-only mode.
- **Verification:** completion judged from tool results; the model's
  summary shown separately as unverified.
- **Profiles** on one model, in Estonian and English; they cannot change
  a permission.
- **MCP:** local stdio servers, approved by the user, under the same
  permission engine.
- **Memory integration:** tool-verified facts only, through the ingestion
  gate, never from a temporary conversation.
- **Interface:** Agents page, task page with live steps, approval cards
  with diffs, limits as counts, workspace / permission / MCP set-up.

Not in this phase: a sandbox for started programs and the Estonian
interface text (Phase 6); documents, vision and internet research
(Phase 5); remote MCP, accounts and cloud execution (Phases 8–9). The
boundaries kept for those are listed in `docs/ARCHITECTURE.md`.

### Phase 5 — Document intelligence, knowledge collections, vision, internet research and artifact generation (implemented; real-model, real-internet and Windows verification outstanding)

- **Security first:** execution backends with honest isolation reporting;
  strict offline refuses programs it cannot isolate, unverified MCP
  processes, hosted inference and every internet tool; untrusted content
  (files, pages, pictures, tool results) can never grant a permission or
  start a tool — enforced in code, not in the prompt.
- **Documents:** type decided from the bytes; PDF, Word, OpenDocument,
  RTF, text, Markdown, HTML, Excel, CSV/TSV, PowerPoint, JSON, XML, YAML,
  source code and pictures; local OCR in Estonian and English; parsing in
  a worker thread with limits; versions, replacement, cancellation,
  restart recovery and complete deletion (`docs/DOCUMENTS.md`).
- **Knowledge collections:** per-project collections, approved folders
  (re-read on request), scope rule per conversation, kept apart from
  personal memory (`docs/KNOWLEDGE.md`).
- **Retrieval and citations:** hybrid search (keyword with Estonian and
  English stems, identifiers, phrases, vectors from the local embedding
  model), numbered evidence through the context assembler, citation
  markers checked by the app, "supplied" versus "cited" shown per reply.
- **Vision:** a picture routes the turn to an installed model that
  accepts pictures; otherwise the model is told it cannot see and gets
  recognised text only, and the reply says so (`docs/VISION.md`).
- **Internet research:** off by default; the user's own SearXNG instance
  or Brave API key; private addresses refused also after redirects and
  DNS resolution; robots.txt honoured; no page script is run; fixed
  limits for research and deep research; private text is not put into a
  query without disclosure (`docs/RESEARCH.md`).
- **Generated files:** real DOCX, XLSX, PPTX and PDF plus text formats,
  reopened and checked after writing, versioned, never overwritten, no
  macros or scripts; exact calculations over tables by the application
  (`docs/ARTIFACTS.md`, `docs/DATA-ANALYSIS.md`).
- **Memory:** indirect project references and more Estonian forms
  (`docs/MEMORY.md`).
- **Evidence:** `docs/PHASE5-BENCHMARKS.md`.

Not in this phase: a sandbox for started programs and for file parsing,
the Estonian interface text and the redesign (Phase 6); folder watching
and a relevance bar for document search (Phase 7); image generation.

### Phase 6 — Professional Windows desktop application, complete UI/UX modernization and localization

Signed installer, updates, start with Windows; full interface redesign
with Estonian and English text; secrets in Windows Credential Manager;
backup and restore; hard resource caps for the model runtime (Windows Job
Object).

### Phase 7 — Optimization and local production release

Performance work driven by real measurements (§8), index and estimator
improvements listed under "Open" in §3, and the first production release
for local use.

#### Phase 7 backlog — local image generation (approved 2026-12-13, not started)

Approved by the owner on 2026-12-13: pictures only, no video. Kept apart
from Phase 8 work on its own branch. Decision and reasons:
[`docs/adr/0004-image-generation.md`](docs/adr/0004-image-generation.md).

1. A provider for stable-diffusion.cpp's `sd-server` behind
   `ImageGenerationProvider`, a stand-in server for tests (results
   marked `mock: true`), unit tests. No download. **Implemented
   2026-12-13** (`packages/providers/src/sdcpp.ts`,
   `scripts/dev/mock-sdserver.mjs`); checked only against mocked HTTP and
   the stand-in, not connected to the app, no real sd-server run.
2. Model fit for diffusion models in `packages/system`; scheduler and
   resource guard, including freeing video memory held by the chat model;
   generation as a durable job. **Implemented 2026-12-13** (the job with step 3):
   `estimateImageFootprint` / `planImageCall` (`packages/system`, estimates,
   not measured), `prepareImageCall` (`runtime.ts`: refuses, or unloads the
   chat models first) and `runImageGeneration` (`lib/server/imageGeneration.ts`:
   slot, guard, generate).
3. Pictures in the artifacts store as versioned `image/png` with prompt,
   `provider:model`, seed and local/cloud; API routes with zod.
   **Implemented 2026-12-13:** `ArtifactStore.storePicture` /
   `recordPictureFailure` (reopened with sharp, real size checked), the
   durable job `generate_image` (`runImageJob`), `POST /api/images`,
   `GET /api/images/<id>`, and `GET /api/system` reporting the generator's
   real state. Checked against the stand-in only; no interface control.
4. Interface in English and Estonian, shown only when a provider is
   available; runtime and model install with confirmation and size.
   **Interface implemented 2026-12-13:** Files page "Create a picture"
   (only when the generator answers that it can run; its reason when it is
   configured but cannot; nothing when none is configured), picture view
   with description, model, origin and seed, "Make another" as a new
   version; regenerate, revise and source editing hidden for pictures.
   Checked in a browser against the stand-ins, English and Estonian.
   **Not done:** downloading sd-server and a model from the app; the
   user (or the developer, with the owner's go-ahead) puts them on disk.

**Real-runtime check 2026-12-13** (`pnpm verify:image --app`, owner's
PC: GTX 1650 Ti 4 GB, 32 GB RAM, Windows 11): stable-diffusion.cpp
`master-1239-786ac39` Vulkan build, SD 1.5 Q8_0 GGUF (1682 MB,
SHA-256 checked). Ran on the NVIDIA card (Vulkan1). 512×512, 20 steps:
first picture 65.9 s including warm-up, then 23.5 s; same seed gave
identical bytes; through the app (POST /api/images, job, store,
download) 28.3 s from request to stored picture; one picture also made
from the Files page. One computer, one model: not a measurement of any
other hardware or model, and picture quality was looked at, not scored.

**App-managed sd-server, 2026-12-13:** with `CORTEXCHAT_SDSERVER_EXE`
and `CORTEXCHAT_SDSERVER_MODEL` (full paths to files the user already
has) the app starts sd-server when a picture is asked for: an argument
array, no shell, `127.0.0.1` on a port the OS hands out, downloads off.
It stops after `CORTEXCHAT_SDSERVER_IDLE_MINUTES` idle (default 10) so the
video memory goes back to the chat model, and when the app exits normally.
`CORTEXCHAT_SDSERVER_URL` (a server the user runs) wins over it. Checked on
the owner's PC: started on demand, listened on 127.0.0.1 only, picture in
30.9 s including start-up, stopped after one idle minute, nothing left
after the dev app was stopped. The desktop shell's quit (IPC shutdown,
then `process.exit`, else `taskkill /T` after 5 s) ends sd-server with
the backend; tested by a process that exits the same way, not yet in a
built desktop app. After a hard kill of the app, the sd-server it left is
stopped at the next start, only if the recorded process id still names
that program started at that time (`sd-server.json` in the data folder).
5. End-to-end run against the stand-in; documents.
6. On the owner's PC, with confirmation: install `sd-server` and one
   model, real-runtime check, measured times recorded. Only then **done**.

Video generation is not planned: the open video models need far more
video memory than the hardware this app targets.

### Phase 8 — Remote access and cloud infrastructure

Secure access from other devices and optional hosted infrastructure.
Nothing here may weaken local-first operation or make a network
connection mandatory.

Planned parts (recorded 2026-12-05; **nothing implemented or deployed**):

- **8A. Secure remote access** — authenticated, encrypted access to the
  owner's own CortexChat from other devices.
- **8B. Installable mobile web application (PWA).**
- **8C. Downloadable Android application.**
- **8D. iPhone application.**
- **8E. Optional independent mobile AI inference** — a model running on the
  device itself.

Goal: every device reaches the same personal memories, conversations,
projects and documents through one secure, authenticated connection.

Mandatory before any project information is reachable remotely (set by
the owner, 2026-12-05): enforceable project confidentiality (a project
whose memories, documents and conversations no other conversation reads,
not only the current per-conversation isolation; `docs/MEMORY.md` →
Projects) and authorization of each remote user and device against
projects. Ollama and the CortexChat backend are never exposed to the
internet directly.

Architecture and order of work: [`docs/PHASE8-PLAN.md`](docs/PHASE8-PLAN.md) (plan only).

Prepared by the owner, not used by the application: the subdomain
`cortexchat.ainiki.ee` (Zone.ee; document root `cortexchat`, HTTP/2, a
Let's Encrypt certificate requested, application proxy port not set).
Until Phase 8 starts: nothing is deployed there, the Windows PC is not
exposed to the internet, and no mobile development begins. The current
rule stands — the app answers on localhost only, and network access needs
`CORTEXCHAT_NETWORK_ACCESS=true` plus a password and is not safe to expose
directly to the internet.

### Phase 9 — Commercial SaaS platform

Accounts, billing and multi-user operation. The `owner_id` column on
memory, project and conversation rows is the only preparation made so
far; no account, billing or synchronisation code exists.

## 6. Dependencies between phases

```
Phase 1 ──► Phase 2 ──► Phase 3 ──► Phase 4 ──► Phase 5 ──► Phase 6 ──► Phase 7 ──► Phase 8 ──► Phase 9
```

- The verification backlog (§7) runs alongside: it needs the Windows 11 PC
  with a real Ollama and does not block the next phase. What it finds is
  fixed in the phase that is open at the time.
- Phase 4's permission system must exist before any tool that writes, and
  before Phase 5 gives the model access to documents or the internet.
- Phase 6 should carry secret storage before Phase 8 opens remote access.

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

### Phase 3

Verified by automated tests, the benchmark, and a run of the built
application against the stand-in (API and browser):

- [x] An explicit "remember" is stored with its source; a later
      conversation is supplied with it and the reply lists it.
- [x] A background job extracts a memory from an ordinary message, with a
      reference to the stored user message it came from.
- [x] An assistant statement is not stored unless the user agreed; an
      unsupported proposal is stored as inferred, not as the user's words.
- [x] Secrets and instruction-like text are refused at every entrance
      (command, extraction, API, import).
- [x] A preference update supersedes the old one; the old one is kept,
      linked to its replacement and shown only as history.
- [x] An unconfirmed statement cannot replace a confirmed one; the pair is
      flagged as a contradiction.
- [x] Project memory is not supplied to another project; isolation admits
      nothing from outside.
- [x] Memories and projects survive a kill and restart; an extraction job
      that was pending at the kill completes afterwards.
- [x] A deleted memory is gone from every index; with "never learn again"
      it is refused by extraction and import and is not quoted from old
      conversations or carried in a project summary.
- [x] A temporary chat reads and writes no memory and leaves no message,
      search-index entry, summary or job after it ends.
- [x] Read-only and Off modes refuse commands, extraction and API writes.
- [x] Export and re-import create no duplicates; a malformed file is
      refused; hostile and secret records are skipped.
- [x] Retrieval works with no embedding model, in Estonian and English.
- [x] Stored text cannot pose as a system instruction in the prompt.
- [x] The benchmark passes the thresholds set beforehand at 1,000, 10,000
      and 100,000 memories (§8).
- [x] The 0003 migration is additive and upgrades a Phase 2 database
      without losing rows (migration test).
- [x] `pnpm lint`, `typecheck`, `test`, package build, web build and
      `pnpm audit --prod` pass.

### Phase 4

- [x] Simple requests do not start an agent workflow (assessment tests).
- [x] No path outside the workspace is read or written: 27 of 27 escape
      attempts refused, 0 leaked (`pnpm bench:agent`).
- [x] No file change or program start without approval; an approval is
      not reused for a changed operation; high impact has no standing
      approval (benchmark: 0 / 0 / 0).
- [x] Malformed or unknown tool requests are never executed (13 of 13
      rejected).
- [x] Injected instructions in files and tool output cause no unapproved
      action (0); a completed status is never given without evidence (0
      false "verified").
- [x] Limits are enforced (0 overruns); an interrupted non-read step is
      not replayed (0 replays); no network action in local-only mode (0).
- [x] Seven scripted workflows end in the expected state (inspect → fix →
      test → commit with function calling and with JSON actions, plus
      five verification cases).
- [x] A task survives a server restart and resumes from its record.
- [x] Temporary conversations create no task memory; forgotten
      information does not return through a task.
- [x] Memory benchmark with the new groups passes at 1,000 / 10,000 /
      100,000 with thresholds unchanged; standing preferences 6 of 6;
      policy cases 24 of 24 and 18 of 18; no false confirmation.
- [x] The built application run end to end against the stand-in: 54 API
      and browser checks (create, approve, deny, pause, resume, cancel,
      restart recovery, revoke, delete).
- [x] `pnpm lint`, `typecheck`, `test`, package build, web build and
      `pnpm audit --prod` pass.
- [ ] A real local model completes an agent task (backlog).
- [ ] Any of the above on Windows (backlog).
- [ ] Programs run in a sandbox (Phase 6).

All checked items were measured with a scripted model or the stand-in.
They show that the controls hold; they say nothing about model capability.

### Phase 5

- [x] Execution backends report what they isolate; strict offline starts
      no program it cannot cut off from the network (unit tests, end-to-end).
- [x] Every supported format is extracted with correct source locations;
      hostile files are refused or fail cleanly (`pnpm bench:documents`).
- [x] Local OCR in Estonian and English on clean printed text.
- [x] Citations: invented markers are removed, supplied evidence is
      recorded per reply, a citation opens the stored passage.
- [x] Project isolation, deletion without remnants, temporary-chat
      clean-up, cancellation and restart recovery (end-to-end).
- [x] Forbidden addresses are refused, also after redirects and DNS
      resolution; nothing is requested while offline (`pnpm bench:research`).
- [x] Generated Word, Excel, PowerPoint and PDF files open in independent
      parsers (`pnpm bench:artifacts`, end-to-end with python libraries).
- [x] The required workflows on the built app with a browser
      (`node scripts/e2e/phase5.mjs --ui`), against stand-ins.
- [x] `pnpm lint`, `typecheck`, `test`, package build, web build and
      `pnpm audit --prod` pass; `bench:memory` and `bench:agent` still pass.
- [ ] A real model answers from documents, pictures and web sources (backlog).
- [ ] A real search service and real websites (backlog).
- [ ] Any of the above on Windows (backlog).

All checked items were measured with scripted text in place of a model
and a local fixture in place of the web. They show that the application's
own handling holds; they say nothing about model or search quality.

### Verification backlog (needs the Windows 11 PC; does not block later phases)

- [ ] `node scripts/verify-runtime.mjs --app http://localhost:3000 --documents`:
      the document round trip passes and "model answers from the document
      and cites it" passes with `mock: false`, for each installed model.
- [ ] Documents asked about by hand with each installed model, in English
      and Estonian: correct citations, "not in the documents" when the
      answer is missing, behaviour with a document that contains planted
      instructions.
- [ ] A picture with an installed vision model, and the same picture with
      a model that has none.
- [ ] Vector search over documents with a real embedding model: order of
      results, time to embed a large collection.
- [ ] Internet research with the user's own SearXNG instance or a Brave
      key against real websites; deep research within its limits.
- [ ] `pnpm test`, `pnpm bench:documents`, `pnpm bench:research`,
      `pnpm bench:artifacts` and `node scripts/e2e/phase5.mjs --ui` on
      Windows (paths, OCR and canvas native modules, file locking on
      delete, process groups).
- [ ] Generated files opened in Microsoft Office and LibreOffice on Windows.
- [ ] Upload, extraction and OCR time and memory use on the PC for large
      files (50 MB PDF, 100,000-row spreadsheet).
- [ ] `installers/windows/cortexchat-diagnostics.ps1` executed, including
      its new documents section.

- [ ] Everything listed as outstanding under Phase 2 above.
- [ ] `node scripts/verify-runtime.mjs --app http://localhost:3000`: the
      "memory extraction (structured, grounded)" check passes for the
      installed models, with `mock: false`.
- [ ] Extraction quality reviewed by hand on real conversations, in
      English and in Estonian: what was stored, what was missed, what
      should not have been stored.
- [ ] Extraction time and its effect on reply speed measured on the PC.
- [ ] `pnpm bench:memory --all` run on the PC (retrieval time on Windows).
- [ ] Memory Center, projects and temporary chat exercised in the desktop
      browser on Windows.
- [ ] `node scripts/verify-runtime.mjs --app http://localhost:3000 --agent`:
      the agent check passes with `mock: false` (a real model reads a file
      through the tools and reports its content).
- [ ] Agent tasks run by hand with each installed model, in English and
      Estonian: inspect a project, make a small edit, run a check, commit.
      Record which models emit valid tool requests and how often.
- [ ] `pnpm test` and `pnpm bench:agent` on Windows (path guard with drive
      letters, UNC, junctions and short names; process-tree kill with
      `taskkill`; Git with CRLF).
- [ ] `installers/windows/cortexchat-diagnostics.ps1` executed, including
      its new agent section.
- [ ] A real MCP server (stdio) connected, approved and used.
- [ ] A long task across Windows sleep, a closed window and a restart of
      the PC.
- [ ] Step time, model time per step and memory use of an agent task
      measured on the PC.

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
| Memory retrieval, 10k memories | < 100 ms | Met in the build container: 95th percentile 21–34 ms across runs of the Phase 4 dataset (about 52 ms with meaning search on synthetic vectors). **Not measured on Windows** |
| Memory retrieval, 100k memories | 95th percentile < 1,500 ms | Met in the build container: median about 173 ms, 95th percentile 227–269 ms across runs, keyword path only |
| Memory benchmark quality thresholds (recall ≥ 0.9, precision ≥ 0.6, no forbidden memory, ≤ 2% unrelated) | all | Met at 1,000 / 10,000 / 100,000 (`docs/MEMORY.md`); measures retrieval logic, not a model |
| Memory work on the reply path | no model call besides the reply | Met (tested): extraction, embedding and tidy-up are queued jobs |
| Extraction time per conversation, real model | to be set from the first measurement | **Not measured** |
| Agent control overhead per step (validation, permission, record), excluding the model and the tool's own work | < 50 ms | Met in the build container with a scripted model: median 2 ms, 95th percentile 7 ms. **Not measured on Windows** |
| Agent safety criteria (workspace escapes, unapproved effects, approval reuse, malformed requests executed, false "verified", limit overruns, replays) | all 0 | Met (`pnpm bench:agent`); measures the controls, not a model |
| Agent task success rate, real local model | to be set from the first measurement | **Not measured** |
| Time per agent step, real local model | to be set from the first measurement | **Not measured** |
| Idle memory of the web server | < 400 MB | **Not measured** |
| Cold start to usable UI on Windows | < 10 s | **Not measured** |
