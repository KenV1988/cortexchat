# cortexchat

An open-source, local-first AI chat app that automatically routes every
message to the smallest model capable of handling it — a tiny local model
for "hello", escalating through bigger local models up to the strongest
free open-source cloud models for genuinely hard tasks.

**The default setup is 100% free.** Every model in the shipped registry
costs $0: local Ollama models (free, private, offline) plus OpenRouter's
free-tier open-source models (free account, no payment method needed). A
test enforces that no paid model can sneak into the default registry. Paid
providers (OpenAI/Anthropic) are supported by the adapters for anyone who
explicitly opts in via `config/models.yaml`, but nothing requires them.

cortexchat adapts to the computer it runs on: it detects memory and
graphics hardware, suggests local models that fit, sizes each model's
context to the memory that is free, and keeps a reserve for Windows and
your other programs. That makes the best of the models your hardware can
run — it does not make a small local model equal to the largest hosted
ones, and nothing here claims that.

Status: the hardware-aware layer (Phase 2) is implemented and covered by
automated tests, but **has not yet been run against a real Ollama or on a
Windows PC** — see [Known gaps](#known-gaps) and
[DEVELOPMENT-ROADMAP.md](DEVELOPMENT-ROADMAP.md). The same holds for
memory, agent tasks, documents, pictures and internet research: built and
tested against stand-ins, not yet used with a real model. Voice and image
generation are not built; see [Roadmap](#roadmap).

## Why

Every serious AI chat product defaults to routing 100% of traffic through
the most expensive model available. That's wasteful: a huge fraction of
real usage is greetings, small talk, and simple factual questions that a
500MB model running on a laptop CPU answers just as well as GPT-5 or Claude
Opus. cortexchat's router classifies every request and escalates only when
the task genuinely needs more capability — maximizing intelligence per
dollar and per watt instead of assuming more compute is always better.

## Quickstart

On Windows and want the desktop app? Start with
[`START-HERE-WINDOWS.md`](START-HERE-WINDOWS.md).

Requirements: Node.js 22+, pnpm 9+. [Ollama](https://ollama.com) is
optional but recommended — cortexchat works with zero API keys if it's
running locally.

```bash
git clone https://github.com/KenV1988/cortexchat.git
cd cortexchat
pnpm install

cp .env.example .env   # optionally add a FREE OpenRouter key (openrouter.ai/keys) for the big cloud models

pnpm build              # builds packages/* once so apps/web can import their compiled output
pnpm --filter @cortexchat/web dev
```

Open http://localhost:3000/setup first: it shows what was detected on your
computer and which local models fit, and downloads the one you choose
(nothing is downloaded before you confirm). Then ask a question — the routing badge under each
reply shows exactly which model answered it, which tier it came from, and
why (click it for the full reasoning trail).

**Installing on desktop, Android, and iOS** (as a PWA from this same
codebase): see [docs/RUNNING.md](docs/RUNNING.md) for step-by-step
instructions per platform.

### Docker

```bash
docker compose up
```

Starts cortexchat plus a local Ollama sidecar. Add API keys via a `.env`
file in the repo root (same variables as `.env.example`) to enable cloud
escalation; omit them and it runs entirely offline against Ollama.

## Features

- **Hardware-aware local models** — detects CPU, memory and graphics card
  (NVIDIA, AMD, Intel or none) without administrator rights; recommends
  models that fit; refuses to load one that does not; sizes the context
  window to free memory; recovers from an out-of-memory failure with a
  smaller context or another local model.
- **Models read live from Ollama** — whatever you have installed is found
  and described automatically (size, context length, tools / vision /
  thinking support). Download, test, unload, disable and remove models from
  Settings. A llama.cpp server can be used alongside.
- **Modes** — Auto, Fast, Balanced, Deep Think, Coding and Private
  offline, chosen next to the message box.
- **Resource limits you can see** — memory reserve, CPU threads,
  concurrent model calls, idle unload, maximum context; Settings says for
  each whether the app enforces it or only passes it to the runtime.
- **Estonian and English routing** — the classifier understands both, and
  messages that mix them.
- **Evaluation and diagnostics** — `pnpm eval` scores an installed model
  on Estonian and English tasks; a verification script and a Windows
  diagnostics script report what really happens on your computer.

- **Intelligent routing** — a deterministic, zero-cost rule-based
  classifier (no LLM call spent just to decide which LLM to call) sorts
  every message into one of 16 categories and picks the cheapest configured
  model that can handle it, escalating tiers on low confidence or an
  under-provisioned deployment. See [ADR 0002](docs/adr/0002-routing-strategy.md).
- **Provider-agnostic adapters** — OpenAI, Anthropic, Ollama, and
  OpenRouter today, all behind one `ProviderAdapter` interface. A new
  OpenAI-compatible endpoint (vLLM, llama.cpp server, LM Studio, ...) is a
  ~10 line adapter, not a new subsystem. See [ADR 0001](docs/adr/0001-provider-interface.md).
- **Real streaming chat** — streamed from every provider and rendered
  incrementally with markdown + syntax highlighting. A reply can be
  stopped or retried; whatever had arrived when a reply was stopped or
  failed is kept and marked as incomplete.
- **Persistence** — conversations, messages, and routing metadata in local
  SQLite (via Drizzle ORM); folders, pinning, rename, delete.
- **Long-term memory** — cortexchat remembers what you tell it between
  conversations: say "Remember that…" / "Jäta meelde, et…", or let it
  pick up facts, decisions, tasks and preferences in the background with
  a local model. Every memory records where it came from and whether you
  confirmed it; a newer statement replaces the old one and keeps it as
  history; nothing the assistant said is stored as fact unless you agreed.
  Passwords, keys and tokens are never stored. Search combines keywords
  (Estonian and English), exact identifiers and embeddings, and works with
  no embedding model at all.
- **Projects** — group conversations and memories; a project's memory is
  not supplied to another project, and a conversation can be limited to
  its project's memory only.
- **Memory Center** (`/memory`) — see, search, correct, confirm, pin,
  archive, delete, export and import everything that is remembered, see
  the message each memory came from, and see which memories were placed
  in each reply's prompt. "Delete and never learn again" keeps a forgotten
  fact from being learned back.
- **Temporary chats** — read no memory, save none, and are deleted when
  ended. Memory can also be set to read-only or off.
  See [docs/MEMORY.md](docs/MEMORY.md) and
  [ADR 0003](docs/adr/0003-memory-design.md). Extraction quality with a
  real model has not been verified yet (see the roadmap).
- **Conversations of any length** — each prompt is assembled to fit the
  context window the chosen model actually runs with: the most recent
  messages word for word, older ones as a running summary. Summaries are
  built in the background in small steps, so a long conversation never
  blocks or breaks a reply, and nothing stored is deleted.
- **Private by default** — the app answers only on this computer unless
  you turn on password-protected network access. Private offline mode, or
  `CORTEXCHAT_LOCAL_ONLY=true`, guarantees nothing is sent to a hosted
  model — including the cloud-backed models Ollama itself can list, which
  cortexchat treats as hosted. See [docs/SECURITY.md](docs/SECURITY.md).
- **Model catalog in one file** — `config/models.yaml` describes local
  models worth downloading and the hosted ladder; see
  [docs/MODELS.md](docs/MODELS.md) for sources and what is and is not
  verified.
- **Local-first, offline-capable** — with Ollama running and no API keys
  configured, cortexchat works fully offline for greetings, small talk,
  simple questions, code, math, writing, and planning. It degrades
  transparently (not silently) when a request needs a capability that
  isn't configured.
- **Agent tasks with tools** — a task works in steps inside a folder you
  approved: it reads and searches files, proposes edits as diffs, runs
  checks, uses Git and a calculator, and asks before anything that changes
  a file or starts a program. Permissions are decided by the application,
  not the model; every step and its real result is recorded; completion is
  checked from tool results. Local MCP servers (stdio) can add tools after
  you approve them. Built and tested against a scripted stand-in — **not
  yet run with a real model**. Programs run as ordinary processes under
  your account; this is not a sandbox.
  ([docs/AGENTS.md](docs/AGENTS.md), [docs/TOOLS.md](docs/TOOLS.md),
  [docs/PERMISSIONS.md](docs/PERMISSIONS.md))
- **Documents and knowledge collections** — attach a file to a message or
  keep collections of documents the assistant can look things up in. PDF,
  Word, Excel, PowerPoint, OpenDocument, CSV, Markdown, HTML, JSON, YAML,
  XML and source code are read on this computer; the type is decided from
  the file's bytes, not its name. Replies cite the passages they were
  given as `[S1]`, `[S2]`; the app checks every marker, removes invented
  ones, and shows which passages were supplied and which were cited. A
  conversation reads only its own attachments, its project's collections
  and the collections you picked. Documents are not memories.
  ([docs/KNOWLEDGE.md](docs/KNOWLEDGE.md),
  [docs/DOCUMENTS.md](docs/DOCUMENTS.md))
- **Pictures and OCR** — attach, drop or paste a picture. Text in pictures
  and scanned PDF pages is recognised locally in Estonian and English. A
  turn with a picture goes to an installed model that accepts pictures;
  if there is none, the reply says the model could not see the picture and
  had only the recognised text. No handwriting recognition.
  ([docs/VISION.md](docs/VISION.md))
- **Internet research, off by default** — with a search service you
  configured (your own SearXNG, or a Brave Search API key) and after you
  confirm it for that one task, a research task searches, reads the pages
  and writes a report with numbered sources and their dates. Private and
  internal addresses are refused, page text is treated as untrusted data,
  runs stop at fixed limits, and it is refused entirely in local-only
  mode. Checked against a local fixture — **not against the real
  internet**. ([docs/RESEARCH.md](docs/RESEARCH.md))
- **Real files out** — save a reply as Word, PDF, PowerPoint, Excel,
  Markdown or text. The application builds the file itself, reopens it to
  check it, never puts a macro or script in it, and never overwrites an
  earlier version. ([docs/ARTIFACTS.md](docs/ARTIFACTS.md))
- **Exact calculations on spreadsheets** — totals, groups, filters,
  duplicates and data-quality checks over an Excel or CSV table, computed
  by the application in decimal arithmetic, with Estonian and English
  number formats understood. No model does the arithmetic and no generated
  code is run. ([docs/DATA-ANALYSIS.md](docs/DATA-ANALYSIS.md))
- **Dark/light theme, markdown, code highlighting, conversation
  history/folders/pinning** — the baseline ChatGPT-like UX.
- **Installable on desktop, Android, and iOS** — a PWA manifest, icons,
  and a phone-friendly drawer layout make the one codebase usable as an
  installed app on all four platforms ([docs/RUNNING.md](docs/RUNNING.md)).

## Scope

The full ambition for this project (see the original spec this milestone
was scoped from) includes native desktop/iOS/Android apps sharing one
codebase, a multi-agent system with specialized experts, RAG over
arbitrary file types including CAD formats, browser/terminal/Docker tool
use, MCP integration, prompt-injection defenses and sandboxed execution,
self-optimizing routing from collected metrics, and a plugin marketplace.
That is realistically a multi-year, multi-team product. This milestone
deliberately builds one thing all the way to "real, tested, and running"
rather than forty things as stubs. See [Roadmap](#roadmap) for the
honest list of what's next and in what order.

## Known gaps

- **Not yet verified on real hardware.** No real model has been run by the
  developers of this phase: Ollama cannot run in the build environment.
  Model management, memory figures and speed are tested against a
  stand-in, and the Windows diagnostics script has never been executed.
  Run the two commands in
  [installers/windows/README.md](installers/windows/README.md) to verify
  your installation.
- **Agent tasks have not been driven by a real model.** The controls
  (workspace guard, permissions, limits, verification, recovery) are
  tested and benchmarked with a scripted model; whether your local model
  picks sensible tools and writes correct patches is unknown until you run
  `pnpm verify:runtime --app http://127.0.0.1:3000 --agent`. Windows
  behaviour of the path guard and process handling is unit tested from
  Linux, not run on Windows. See
  [docs/AGENT-BENCHMARKS.md](docs/AGENT-BENCHMARKS.md).
- **Commands an agent runs are not sandboxed.** A program you approve runs
  under your account and can do what you can do.
- **Documents, pictures and research have not been used with a real
  model.** Reading files, OCR, search, citation checking, file generation
  and calculations are measured without a model; the end-to-end run uses
  stand-ins for the model runtime and for the internet. How well a real
  model answers from documents, understands a picture or writes a research
  report is unknown. See
  [docs/PHASE5-BENCHMARKS.md](docs/PHASE5-BENCHMARKS.md).
- **Offline mode is a rule of the app, not a firewall.** It stops the
  app's own requests; it does not cut the computer off from the network.
- **Folders are synchronised only when you ask;** there is no background
  watcher.
- **No image generation, audio or video.**
- **Model sizes in the catalog are not first-hand** and memory needs are
  estimates until a model has run once. See [docs/MODELS.md](docs/MODELS.md).
- **Limits are checks before loading, not a hard cap.** Windows does not
  stop Ollama from using more memory or CPU afterwards.
- **The interface is English-only** for now.

- **Pictures reach a model only through Ollama.** The llama.cpp and
  hosted adapters send text only; a model behind them gets the recognised
  text, and the reply says so. Audio transcription is classified by the
  router but not available.
- **Single user, one password.** By default the app is reachable only
  from the computer it runs on. Network access is opt-in and protected by
  one shared password — there are no accounts and no built-in HTTPS, so
  don't expose it directly to the open internet; use a private network
  such as Tailscale. See [docs/SECURITY.md](docs/SECURITY.md).
- **API keys live in `.env` only**, never in the database or the browser.
  The settings page shows configuration *status*, not an editable key
  form — that's a deliberate simplicity/security tradeoff for this
  milestone, not an oversight.
- **The router doesn't meter electricity.** Local models are treated as
  "free" for cost-routing purposes; a real energy-per-token model is
  future work.

## Product documentation

- [Product Requirements Document (English)](docs/PRD.md)
- [Tootenõuete dokument (eesti keeles)](docs/PRD.et.md)
- [Running on web / desktop / Android / iOS](docs/RUNNING.md)
- [Always-on: 24/7 server + phone access from anywhere](docs/ALWAYS-ON.md)
- [Security model and network access](docs/SECURITY.md)
- [Local models: catalog, sources, what is verified](docs/MODELS.md)
- [Long-term memory](docs/MEMORY.md)
- [Knowledge collections](docs/KNOWLEDGE.md) ·
  [Documents and formats](docs/DOCUMENTS.md) ·
  [Pictures and vision](docs/VISION.md)
- [Internet research](docs/RESEARCH.md)
- [Generated files](docs/ARTIFACTS.md) ·
  [Data analysis](docs/DATA-ANALYSIS.md)
- [Phase 5 benchmarks](docs/PHASE5-BENCHMARKS.md)
- [Agent tasks](docs/AGENTS.md) · [Tools](docs/TOOLS.md) ·
  [Permissions and MCP](docs/PERMISSIONS.md) ·
  [Agent benchmarks](docs/AGENT-BENCHMARKS.md)
- [Development roadmap](DEVELOPMENT-ROADMAP.md)
- Desktop app: [Desktop application](docs/DESKTOP.md) ·
  [Installing on Windows](docs/WINDOWS-INSTALLATION.md) ·
  [Backup and restore](docs/BACKUP-RESTORE.md) ·
  [Execution isolation](docs/EXECUTION-ISOLATION.md)
- Interface: [Design system](docs/DESIGN-SYSTEM.md) ·
  [Localization](docs/LOCALIZATION.md) ·
  [Accessibility](docs/ACCESSIBILITY.md)
- [Phase 6 and 7 verification record](docs/PHASE6-VERIFICATION.md) ·
  [Release checklist](docs/RELEASE-CHECKLIST.md) · [Changelog](CHANGELOG.md)
- [User guide](docs/USER-GUIDE-EN.md) · [Kasutusjuhend](docs/USER-GUIDE-ET.md)
- [Windows one-click installer](installers/windows/README.md) — a
  double-click `.bat` that installs Node, downloads cortexchat, builds it,
  and creates a Desktop shortcut
- [Native Windows .exe pipeline](apps/desktop/README.md) — the Electron
  desktop app. Build the installer on your own Windows PC by double-clicking
  `installers\windows\build-installer.bat` (or `node scripts/build-desktop.mjs`),
  or with the GitHub Actions workflow. Neither has run on Windows yet
  (Actions is locked on this account); no installer exists yet.
  After installing, `resources\tools\check-cortexchat.bat` checks the app
  in a temporary profile without touching your data.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full system
design, module boundaries, and data flow. Short version:

```
apps/web            Next.js chat UI + API routes (the only app so far)
packages/core        Provider-agnostic types, the classifier, the router, modes
packages/system       Hardware detection, memory budget, model fit, scheduler
packages/providers    OpenAI / Anthropic / Ollama / llama.cpp / OpenRouter adapters
packages/db           SQLite schema + migrations (Drizzle ORM), settings
packages/memory       Context assembly, summaries, long-term memory
packages/agent        Agent tasks: tools, permissions, runner
packages/documents    File type detection, parsers, OCR, chunking, document search
packages/research     Search providers, safe fetcher, page extraction
packages/artifacts    Generated files (Word, Excel, PowerPoint, PDF, …) and exact data analysis
packages/eval         Evaluation tasks and runner (`pnpm eval`)
config/models.yaml    The model catalog; installed models are read live
```

Every subsystem is an interface in `packages/core` with one or more
implementations elsewhere — swap SQLite for Postgres, or OpenAI embeddings
for a local model, by writing a new implementation of an existing
interface, not by touching the router or the UI.

## Development

```bash
pnpm install
pnpm build          # build packages/* (required before `next dev` will resolve them)
pnpm test           # every package: real SQLite + mocked HTTP, no live API calls
pnpm typecheck
pnpm lint
pnpm --filter @cortexchat/web dev
pnpm eval --model <installed model>     # needs a real Ollama
pnpm verify:runtime                     # needs a real Ollama
pnpm verify:runtime --app http://127.0.0.1:3000 --agent   # plus one small real agent task
pnpm bench:memory --all                 # memory retrieval benchmark, no model needed
pnpm bench:agent                        # agent control benchmark, scripted model, no model needed
pnpm bench:documents                    # extraction, OCR, hostile files, keyword retrieval; no model
pnpm bench:research                     # address rules, fetch limits, page safety; local fixtures only
pnpm bench:artifacts                    # generated files reopened by independent readers; exact analysis
node scripts/e2e/phase5.mjs --ui        # end to end on the built app; stand-in model runtime and web
```

Internet research is configured in `.env` (all optional, all empty by
default): `CORTEXCHAT_SEARCH_PROVIDER`, `CORTEXCHAT_SEARXNG_URL`,
`BRAVE_SEARCH_API_KEY`, `CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS`.
`CORTEXCHAT_MAX_UPLOAD_BYTES` lowers the largest accepted file. See
`.env.example`.

Generating a new DB migration after changing `packages/db/src/schema.ts`:

```bash
pnpm --filter @cortexchat/db run generate
```

## Roadmap

The current plan, with status, acceptance criteria and known defects, is
in [DEVELOPMENT-ROADMAP.md](DEVELOPMENT-ROADMAP.md). The original outline
is kept below for context.

Rough order, each phase assumed to land with the same bar (real, tested,
running — not stubbed):

(Superseded by the nine-phase list in DEVELOPMENT-ROADMAP.md. Phase 3,
intelligent persistent memory, and Phase 4, advanced reasoning and
autonomous agents with tools, are implemented and awaiting verification
with a real model on Windows; Phase 5 — documents, vision, internet
research, generated files and data analysis — is built, with the same
verification outstanding. Phase 6, the professional Windows desktop
application with a modernised, localised interface, is next and not
started. Items 1 to 4 below are what Phases 4 and 5 built, without a
sandbox and without audio.)

1. **Multimodal**: image upload, a vision-capable adapter, OCR, audio
   transcription — closing the gap noted above.
2. **RAG over files**: PDF/Word/Excel/CSV/git-repo ingestion into semantic
   memory, cited in responses.
3. **Tool use**: MCP client support, function calling, a sandboxed
   terminal/filesystem tool with a real permission system.
4. **Multi-agent**: Planner/Programmer/Researcher/Reviewer roles composed
   on top of the existing router, activated only when a request actually
   classifies as `multi_agent_task`.
5. **Desktop + mobile**: Tauri or Electron for desktop, Expo/React Native
   for iOS/Android, sharing `packages/core` and `packages/providers`
   as-is.
6. **Self-optimization**: collect real latency/cost/success metrics per
   routing decision (the schema already stores category/tier/model on
   every message) and use them to tune the classifier's thresholds instead
   of the fixed constants it uses today.
7. **Auth + multi-user + plugin SDK.**

## License

MIT — see [LICENSE](LICENSE).
