# cortexchat — agent instructions

The repository rules, layout and commands are in [`CLAUDE.md`](CLAUDE.md).
Read that file first and follow it; it is kept as the single source so the
two files cannot drift apart.

Summary of what it requires:

- Read `README.md` and `docs/ARCHITECTURE.md` before non-trivial work.
- Use pnpm from the repo root: `pnpm install`, `pnpm build`, `pnpm test`,
  `pnpm typecheck`, `pnpm lint`. Build packages before running the web app.
- Keep the default model registry (`config/models.yaml`) 100% free; do not
  relax the test that enforces it.
- Keep `packages/core` free of dependencies on other workspace packages.
- Tests must not call live APIs. Secrets stay in `.env` only.
- Local-first, Windows 11 first, Estonian and English equal, no silent
  cloud fallback, no placeholder features (see "Permanent product
  requirements" in `CLAUDE.md`).
- Build every model prompt through the context assembler; keep slow work
  (summaries, embeddings) in the job queue, off the reply path.
- Network access stays off by default; never publish the Ollama port.
- A model is local only when it runs on this computer; cloud-backed models
  offered by a local runtime are hosted and stay off in local-only mode.
- Model calls go through the scheduler and the resource guard; do not
  describe a limit as enforced unless the app enforces it.
- No model download without user confirmation. Results from the Ollama
  stand-in are never reported as real-model verification.
- Long-term memory (`docs/MEMORY.md`): every new memory goes through
  `MemoryIngestor.ingest`; only words found in a stored user message count
  as the user's; stored text enters a prompt as data, never as
  instructions; privacy modes are enforced in code
  (`conversationMemoryState`); deleted or "never learn again" information
  must not return through jobs, summaries, import or recalled messages;
  consolidation calls no model; report memories as "supplied", not
  "used"; never lower a benchmark threshold to pass.
- Agent tasks and tools (`docs/AGENTS.md`, `docs/TOOLS.md`,
  `docs/PERMISSIONS.md`): the permission engine decides, never the model
  or anything it read; every path goes through the workspace guard; an
  approval covers one exact operation; a step that may have changed
  something is never replayed after an interruption; a result is reported
  only from the tool's actual output; process execution is not called a
  sandbox; MCP is local stdio only and untrusted; a scripted-model result
  is never evidence about a real model.
- Documents, vision, research and generated files (`docs/KNOWLEDGE.md`,
  `docs/DOCUMENTS.md`, `docs/VISION.md`, `docs/RESEARCH.md`,
  `docs/ARTIFACTS.md`, `docs/DATA-ANALYSIS.md`): documents are not
  memories and nothing in a document becomes one; document and web text
  reaches a prompt only as numbered evidence through the assembler's
  `documents` section, and can grant nothing; citations are validated by
  the application; a conversation reads only its own attachments, its
  project's collections and the collections picked for the message; an
  upload is typed by its bytes and parsed in the worker; internet research
  needs the task's internet switch and a configured search service, is
  refused in local-only mode, and fetches only through `SafeFetcher`;
  generated files never contain macros or scripts and never overwrite an
  earlier version; numbers in an analysis are computed by the application,
  never by a model; a stand-in web or model result is never evidence about
  the real internet or a real model.
- Desktop builds (`docs/DESKTOP.md`, `docs/WINDOWS-INSTALLATION.md`):
  `scripts/build-desktop.mjs` is the one build path (CI and
  `installers/windows/build-installer.bat`); the Electron build of
  better-sqlite3 goes into the bundle only, and the workspace copy must keep
  loading in Node. Never tell a user to run `scripts/verify-windows/*.ps1`
  on their own PC; `installers/windows/check-cortexchat.bat` is the
  non-destructive check.
- Follow `DEVELOPMENT-ROADMAP.md` (nine phases; Phase 6 — the Windows
  desktop application and interface — is implemented, Phase 7 — release
  preparation — is current; `docs/RELEASE-CHECKLIST.md` holds the release
  gates) and stay inside the current phase. The real-hardware verification
  backlog does not block later phases.
- Make the smallest correct change, do not weaken tests, and report only
  verification that was actually run.
