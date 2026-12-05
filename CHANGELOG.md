# Changelog

What changed, by phase. "Verified" names what was actually run; see
`docs/PHASE6-VERIFICATION.md` for the record. No version has been
published as a release.

## Unreleased — Phase 7 release preparation (desktop 0.6.0)

### Interface
- Memory Center rebuilt: search, kind and project filters, views for current,
  not confirmed, awaiting approval, contradictions, pinned, history and
  archived; provenance labels in words and icons (confirmed, you said it,
  inferred, from a task result, unverified, awaiting approval, history);
  edit, pin, confirm, restore, delete, "never learn again"; learning settings
  and maintenance (index, jobs, tidy-up, export/import) on their own tabs.
- Projects rebuilt: workspace with overview, conversations, memory,
  knowledge, tasks, files and settings; new and isolated chats in a project.
- Agents and Research rebuilt: environment strip (models, internet research,
  how programs run), task timeline with exit codes and diffs, approvals bound
  to an operation hash, limits as "N of M", research searches and sources
  with what was cited and what was only supplied, what left the computer.
- Chat: math formulas (KaTeX, `trust` off, size limits); titles from the
  first message without a model, updated when the first message is edited;
  conversations over 40 messages render only nearby messages (2,000 messages:
  about 900 page elements instead of 68,000 in a development measurement);
  copy buttons with a fallback and a visible failure message.
- Revising a generated file in words ("add VAT calculations"), in chat or
  from Files: a new validated version from a revised specification; the
  original is kept; numbers the model typed are pointed out.

### Retrieval
- Estonian word formation at question time (verbal nouns, `-us`/`-ja` nouns,
  verb forms, particle verbs such as "ülesütlemine"), shared by documents and
  memory. Document recall@5 0.953 → 0.984 at 2,000 distractors; irregular
  Estonian memory forms 0.75 → 0.875. Thresholds unchanged.

### Security
- Git tools refuse a repository whose own configuration names a program
  (filter drivers, textconv, gpg program and similar); any `.git` folder is
  write-protected for agent file tools. (High; regression tests.)
- Desktop shell moved from Electron 33 (out of support) to 42.11.18;
  better-sqlite3 11 → 12.11.1.
- Spreadsheet formulas refuse `INFO`, `CELL` and `INDIRECT`.
- KaTeX pinned to ≥ 0.19.1 (advisory GHSA-238p-pmpm-9mq7).
- An MCP server is refused up front in offline mode where only a
  workspace-bound isolation backend (bubblewrap) works, instead of failing
  later with a misleading message.

### Fixed
- A failed command's exit code was shown twice in a task's result.

### Windows build and checks
- `scripts/build-desktop.mjs` and `installers/windows/build-installer.bat`:
  build the installer on your own Windows PC without GitHub Actions; writes
  `SHA256SUMS.txt`. Fixed on the way: the Electron rebuild changed the
  database module the tests use; the bundle had 1,268 symbolic links; paths
  with spaces broke the Windows commands; newer Electron no longer fetches
  its binary at install.
- `installers/windows/check-cortexchat.bat`: checks an installed app in a
  temporary profile (self-test, start-up, idle use, real-runtime checks with
  the installed Ollama, shutdown) without touching your data; shipped in the
  installer under `resources\tools`.
- `--cortexchat-profile=<folder>` runs the desktop app with a separate data
  folder and lock.
- The installer/uninstaller test scripts refuse to run outside a throw-away
  GitHub-hosted runner.

### Not verified
- Nothing in this section has run on Windows; GitHub Actions is blocked by
  an account billing lock and the local launcher has run on Linux only.
- No real model was used; UI and revision checks ran against the stand-in
  model.

## Phase 6 — desktop application, interface, localization (0.6.0)
Design system, app shell, English and Estonian throughout, desktop shell and
installer configuration, credential storage, backup and restore, folder
watching, parse and execution isolation. See `docs/PHASE6-VERIFICATION.md`.

## Phase 5 — documents, knowledge, vision, research, generated files
See `docs/PHASE5-BENCHMARKS.md`.

## Phases 1–4
Repair; hardware-aware local models; persistent memory; agent tasks with a
permission engine. See `DEVELOPMENT-ROADMAP.md`.
