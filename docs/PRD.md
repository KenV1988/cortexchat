# cortexchat — Product Requirements Document

| | |
|---|---|
| **Version** | 1.0 |
| **Date** | 2026-07-19 |
| **Status** | Milestone 1 shipped; roadmap approved |
| **Repository** | https://github.com/KenV1988/cortexchat |
| **License** | MIT (fully open source) |

---

## 1. Summary

cortexchat is an open-source, self-hosted AI chat application that feels
comparable to ChatGPT or Claude in daily use while costing **$0 to run**.
Its core innovation is an intelligent model router: every message is
classified (in microseconds, without any model call) and sent to the
smallest free model capable of answering it well — a tiny local model for
greetings, a mid-size local model for code and writing, and the strongest
free open-source cloud models only for genuinely hard reasoning. The user
never chooses a model; the system's choice and its reasoning are always
visible.

## 2. Problem & opportunity

Mainstream AI chat products route every message — including "hello" —
through frontier models that are expensive, energy-hungry, and
cloud-locked. Users pay subscriptions, surrender their conversation data,
and lose access entirely when offline. Meanwhile, open-source models
running on ordinary laptops now answer a large share of everyday requests
just as well.

The opportunity: a chat product whose *default* is free, private, and
local, escalating to bigger (still free, still open-source) models only
when a request genuinely demands it — maximum intelligence per watt and
per dollar.

## 3. Goals & success criteria

1. **Feel comparable to ChatGPT/Claude** in everyday use: streaming
   answers, markdown and code rendering, conversation history, memory of
   the user across sessions.
2. **Cost $0 by default.** Every model in the shipped registry is free —
   enforced by an automated test that fails if a paid model is added.
3. **Route intelligently.** ≥90% of greetings/small-talk/simple questions
   handled by a local model when Ollama is available; escalation only on
   classified need or low confidence; the routing decision always
   explainable in the UI.
4. **Work offline.** With local models installed, core chat works with no
   internet at all, degrading transparently (never silently).
5. **Run everywhere from one codebase.** Web natively; desktop, Android,
   and iOS via PWA install.
6. **No provider lock-in.** Every subsystem (LLM provider, embeddings,
   database, memory) sits behind an interface; swapping implementations
   requires configuration, not code changes.

## 4. Non-goals (current milestone)

- Native binaries (.exe/.dmg/.apk/.ipa) — planned via Tauri/Expo (§12).
- Multi-user accounts and authentication — single-user, self-hosted.
- Audio transcription and video — not available.
- Image generation — not implemented; only the provider interface exists.
  A local provider is planned (`docs/adr/0004-image-generation.md`).
  Video generation — not planned.
- A browser for research (JavaScript, sign-in, forms) and automatic
  folder synchronisation. (Documents, pictures, internet research and
  generated files were built in Phase 5, §7.5; tool use and agent tasks
  in Phase 4, §7.4.)
- A security sandbox for programs an agent starts — Phase 6.
- Monetization of any kind. The project is MIT-licensed and free.

## 5. Target users

- **Privacy-conscious individuals** who want AI chat without sending
  every keystroke to a US cloud provider.
- **Cost-sensitive users** (students, hobbyists) who want ChatGPT-class
  utility with no subscription.
- **Self-hosters and tinkerers** who run home servers and want a modular,
  hackable AI stack.
- **Developers** who want a clean reference architecture for
  provider-agnostic LLM routing.

## 6. Product principles

1. **Free first.** The default experience must never cost money.
2. **Local first.** Prefer the user's own hardware; the cloud is an
   escalation, not a dependency.
3. **Transparent, not magical.** Every routing decision shows which model
   answered and why. Degraded modes are visible, never silent.
4. **Real or absent.** Features ship working and tested, or they are
   documented as not-yet-built. No stubs pretending to work.
5. **Replaceable everything.** Interfaces over implementations; YAML over
   code changes.

## 7. Functional requirements

### 7.1 Implemented (Milestone 1)

| ID | Requirement | Status |
|----|-------------|--------|
| F1 | Streaming chat with markdown + syntax-highlighted code | ✅ |
| F2 | Rule-based request classification into 16 categories, zero model calls | ✅ |
| F3 | Tiered routing (tiny local → medium local → open cloud → flagship → MoE), cheapest capable model wins, confidence-based escalation | ✅ |
| F4 | Provider adapters: Ollama, OpenRouter, OpenAI, Anthropic behind one interface | ✅ |
| F5 | Config-driven model registry (YAML) — add/remove/re-tier models with no code | ✅ |
| F6 | Conversation persistence: history, rename, pin, folders, delete | ✅ |
| F7 | Long-term memory: semantic (embedding) search with keyword fallback, importance scoring, recency-decay forgetting | ✅ |
| F8 | Context window that always fits the model, with background hierarchical summarization of older messages | ✅ |
| F9 | Memory inspection UI: view, add, delete, export everything remembered | ✅ |
| F10 | Routing transparency badge on every answer (model, tier, category, reasoning) | ✅ |
| F11 | Dark/light theme, responsive mobile layout, PWA install on 4 platforms | ✅ |
| F12 | Provider/model status page | ✅ |

### 7.2 Hardware-aware local AI (Phase 2 — implemented; not yet verified on real hardware)

| ID | Requirement | Status |
|----|-------------|--------|
| H1 | Detect CPU, RAM, GPU and video memory without administrator rights (Windows 11 first) | Built; tested on recorded probe output |
| H2 | Recommend local models that fit; never download without confirmation | Built |
| H3 | Read installed models live from Ollama; a model outside the catalog works | Built |
| H4 | Resource protection: memory reserve, fit check, context sized to memory, thread limit, concurrency, idle unload, out-of-memory recovery; each limit labelled enforced or passed on | Built |
| H5 | Modes: Auto, Fast, Balanced, Deep Think, Coding, Private offline | Built |
| H6 | Cloud-backed models from a local runtime are hosted, opt-in, never used offline | Built |
| H7 | Model management and first-run setup inside the app | Built |
| H8 | Estonian and English classification, including mixed messages | Built |
| H9 | Evaluation set (Estonian + English) with an independent judge rule | Built |
| H10 | Verification and Windows diagnostics scripts with machine-readable reports | Built; **not yet run on a real PC** |

"Built" means implemented and covered by automated tests. Verification
with a real Ollama on Windows 11 is outstanding.

### 7.3 Intelligent persistent memory (Phase 3 — implemented; not yet verified with a real model)

| ID | Requirement | Status |
|----|-------------|--------|
| M1 | Memories record their kind, source message, provenance, confirmation and history | Done |
| M2 | "Remember / update / forget" in the chat, in Estonian and English, carried out by the application | Done |
| M3 | Automatic extraction in the background by a local model, validated against the stored messages; assistant statements are not stored as facts | Done; **extraction quality with a real model not verified** |
| M4 | Secrets are never stored; sensitive details wait for approval and never reach a hosted model | Done |
| M5 | A newer statement replaces the old one and keeps it as history; an unconfirmed statement cannot replace a confirmed one | Done |
| M6 | Projects with their own memory, instructions, isolation and compiled summary | Done (basic controls; redesign in Phase 6) |
| M7 | Retrieval by keyword, exact identifier, meaning, graph, project and time; works without embeddings; resolves indirect references | Done |
| M8 | Memory Center: inspect, correct, confirm, pin, archive, delete, "never learn again", export / import, sources, what each reply was given | Done (English interface text) |
| M9 | Privacy modes: read-only, off, temporary chat, don't-learn, project isolation — enforced in code | Done |
| M10 | Tidy-up without a model: duplicates, contradictions, links, index | Done |
| M11 | Retrieval benchmark at 1,000 / 10,000 / 100,000 memories with thresholds set beforehand | Done; passes (figures in `docs/MEMORY.md`) |

"Done" means implemented and covered by automated tests and a run of the
built application against a stand-in for Ollama. See `docs/MEMORY.md`.

### 7.4 Agent tasks and tools (Phase 4 — implemented; not yet verified with a real model or on Windows)

| ID | Requirement | Status |
|----|-------------|--------|
| A1 | A request is assessed by rules (intent, complexity, needs) before any model call; simple requests stay ordinary chat | Done |
| A2 | Tasks run through recorded states (created … completed / failed / cancelled / interrupted), survive a restart, and can be paused, resumed, cancelled and retried | Done |
| A3 | Limits on model calls, tool calls, rounds and time; repeated identical failures stop the task | Done |
| A4 | Tools for files, search, calculation, programs and Git; requests validated against a schema; unknown tools and bad arguments rejected; output bounded | Done |
| A5 | File access only inside workspaces the user approved; traversal, links, absolute and UNC paths and protected files refused | Done (Windows path forms unit tested from Linux only) |
| A6 | Permission decided by the application: read / workspace write / restricted execution / high impact; approval bound to the exact operation; high impact never pre-approved | Done |
| A7 | No automatic replay of a step that may have changed something after an interruption | Done |
| A8 | Completion checked from tool results; the model's summary shown separately as unverified | Done |
| A9 | Profiles (planner, programmer, tester, reviewer, …) on one loaded model, in Estonian and English | Done |
| A10 | Local MCP servers over stdio, approved by the user, tools under the same permission engine; remote MCP not supported | Done (tested with a test server only) |
| A11 | Task results become memory only as tool-verified facts through the ingestion gate; temporary conversations store nothing | Done |
| A12 | Memory confirmation policy: a remark made in passing is stored as stated, not confirmed; hypotheticals, quotations, jokes and one-off instructions are not stored as standing memories | Done |
| A13 | Agent control benchmark and extended memory benchmark with thresholds set beforehand | Done; both pass (`docs/AGENT-BENCHMARKS.md`, `docs/MEMORY.md`) |
| A14 | Programs run in a security sandbox | **Not done** — ordinary processes under the user's account (Phase 6) |

"Done" means implemented and covered by automated tests, a benchmark with
a scripted model and a run of the built application against a stand-in
for Ollama. **No real model has driven an agent task.** No claim is made
about how capable a local model is as an agent, or that it matches a
hosted frontier model. See `docs/AGENTS.md`.

### 7.5 Documents, vision, internet research and generated files (Phase 5 — implemented; not yet verified with a real model, on the real internet or on Windows)

| ID | Requirement | Status |
|----|-------------|--------|
| K1 | Knowledge collections that can be associated with a project; a conversation reads only its own attachments, its project's collections and the collections picked for the message | Done |
| K2 | Files are typed by their bytes, not their name; programs, archives, old Office formats, encrypted files and unknown binary data are refused | Done |
| K3 | Local reading of PDF, Word, Excel, PowerPoint, OpenDocument, RTF, CSV/TSV, Markdown, HTML, JSON, YAML, XML and source code, with page / slide / sheet / line locators | Done (PDF headings are a guess from font size; PDF tables are not reconstructed) |
| K4 | Parsing isolated from the app with time and memory limits; hostile files contained | Done — a worker thread, **not a sandbox**; the memory limit is not in force under a global Node heap option, and the app reports this |
| K5 | Local OCR in Estonian and English for pictures and scanned pages, marked as OCR, nothing downloaded at run time | Done (print only; **no handwriting recognition**) |
| K6 | Hybrid document retrieval: keyword search with Estonian and English stemming and irregular forms, plus vectors from a local embedding model only | Done (vector half not measured: needs a real embedding model) |
| K7 | Evidence supplied as numbered excerpts through the context assembler; citations validated by the application; supplied and cited sources stored and shown per reply | Done |
| K8 | Documents kept apart from memory; deleting a document removes file, versions, text, index entries, vectors and stored citations; temporary chats leave nothing | Done |
| K9 | Approved folders with refusal of system, home and secret locations | Done — synchronised **on request only**; no background watcher |
| K10 | Pictures routed to an installed model that accepts images, with no hard-coded model names; otherwise the model is told it cannot see and the reply says only recognised text was supplied | Done (pictures pass through the Ollama adapter only) |
| K11 | Internet research as a per-task, user-confirmed capability with a user-configured search service (own SearXNG or Brave Search API); refused in local-only mode; fixed limits on searches, sources and rounds | Done |
| K12 | Safe retrieval: http/https only; private, loopback, metadata and internal addresses refused on the address, its DNS answers and redirects; size, time, type and rate limits; robots.txt; no JavaScript, cookies or credentials | Done (application policy, **not a firewall**) |
| K13 | Web and document text treated as untrusted data that can grant nothing; after outside content is read, writes and program starts need fresh approval | Done |
| K14 | Outgoing queries checked: secrets refused; private text not sent without approval | Done (word-based; reworded private facts are not recognised) |
| K15 | Research reports with numbered sources, stated publication dates, retrieval dates, and invented citations removed | Done (the report text is the model's and is labelled as not verified) |
| K16 | Generated Word, Excel, PowerPoint, PDF and text files built by the application from a validated specification, reopened and checked, versioned, never overwritten, with no macros or scripts | Done (not opened in Microsoft Office by any automated check) |
| K17 | Exact data analysis over spreadsheet and CSV tables in decimal arithmetic, Estonian and English number formats, no generated code | Done |
| K18 | Benchmarks with criteria fixed beforehand for documents, research, generated files; end-to-end run of the built application | See `docs/PHASE5-BENCHMARKS.md` for results |
| K19 | Image generation | **Not done** — provider interface only; local provider planned (ADR 0004) |
| K20 | Audio transcription, video | **Not done** |
| K21 | Automatic folder synchronisation | **Not done** |

"Done" means implemented and covered by automated tests, a benchmark
without a model, and a run of the built application against stand-ins for
the model runtime and for the internet. **No real model has answered from
a document, looked at a picture or written a research report, and no real
website was contacted.** No claim is made about answer quality, about
picture understanding, about real search results, or that a local model
matches a hosted frontier model. Offline mode is a rule of the
application and is not described as machine-wide network isolation. See
`docs/KNOWLEDGE.md`, `docs/DOCUMENTS.md`, `docs/VISION.md`,
`docs/RESEARCH.md`, `docs/ARTIFACTS.md`, `docs/DATA-ANALYSIS.md`.

### 7.6 Planned (in roadmap order)

| ID | Requirement | Phase |
|----|-------------|-------|
| P3 | Professional Windows Desktop Application, Complete UI/UX Modernization and Localization: installer, updates, redesigned interface in Estonian and English, secrets in Windows Credential Manager, backup — **next; not started** | 6 |
| P4 | Optimization and local production release | 7 |
| P5 | Remote access and cloud infrastructure | 8 |
| P6 | Commercial SaaS platform: accounts, billing, multi-user | 9 |

The order is fixed by the product owner (see `DEVELOPMENT-ROADMAP.md`).

## 8. Non-functional requirements

- **Cost:** default registry 100% free (test-enforced). Free cloud tier
  requires an OpenRouter account but no payment method.
- **Privacy:** conversations and memory stored only in a local SQLite
  file; nothing leaves the machine unless a request routes to a cloud
  model. API keys live in `.env`, never in the database or browser.
- **Performance:** classification adds <1ms; first token from local tiny
  models typically <1s on modern laptops.
- **Offline:** full functionality for locally-covered categories with no
  network; visible degradation otherwise.
- **Quality:** strict TypeScript everywhere; 70+ automated tests across
  every package; CI runs typecheck, tests, web build, and Docker build.
- **Portability:** Node 22+, any OS; Docker image provided; SQLite means
  zero external infrastructure.

## 9. Platforms & distribution

One codebase. The server runs on the user's PC/home server/cloud box;
clients connect from any device.

| Platform | Delivery | Install path |
|----------|----------|--------------|
| Web | Next.js app | open in any browser |
| Desktop (Win/macOS/Linux) | PWA | Chrome/Edge address-bar install button |
| Android | PWA | Chrome → Add to Home screen |
| iOS/iPadOS | PWA | Safari → Share → Add to Home Screen |

Distribution today is source (git clone / release archive) + Docker.
Native store distribution is out of scope until P5 (Phase 8).

## 10. Architecture overview

Monorepo of five workspaces: `packages/core` (types, classifier, router —
zero dependencies), `packages/providers` (LLM adapters),
`packages/db` (SQLite/Drizzle), `packages/memory` (working + semantic
memory), `apps/web` (Next.js UI + API). Full detail in
[ARCHITECTURE.md](ARCHITECTURE.md) and three ADRs.

## 11. Metrics of success

- % of requests served by each tier (target: majority local when Ollama
  present) — routing metadata is already persisted per message.
- Zero dollars billed across normal usage (structurally guaranteed).
- Time-to-first-token per tier.
- Test suite green on every commit.

## 12. Risks & mitigations

| Risk | Mitigation |
|------|------------|
| OpenRouter retires/limits free models | Registry is YAML-editable in seconds; local tiers unaffected; test suite catches capability gaps |
| Misclassification routes hard question to weak model | Confidence-based escalation; visible routing badge; roadmap P6 tunes from real data |
| PWA limits vs native apps (no push, iOS quirks) | Acceptable for M1; native shells planned (Phase 8) |
| Ollama not installed → degraded local story | App remains functional via free cloud tier; clear status page + docs |
| Single-user assumption held too long | Auth/multi-user explicitly on roadmap (P6, Phase 9) before any public-hosting story |

## 13. Milestones

- **M1 (shipped):** everything in §7.1 — working, tested, documented.
- **M2–M9:** one roadmap phase each (§7.2–7.6), nine phases in all, each
  landing fully working with tests before the next begins. Phases 2–5 are
  implemented and await verification on the Windows PC with a real model.
  Phase 6 — Professional Windows Desktop Application, Complete UI/UX
  Modernization and Localization — is next and has not been started.
