# Phase 6 verification record

What was run for Phase 6, on what, and with what result. Nothing here was
run on Windows: the Windows checks are written (`.github/workflows/windows-desktop.yml`,
`scripts/verify-windows/`) but GitHub refused to start them (see "Windows").

Status words: **real runtime** = run on the real thing named; **stand-in** =
run against `scripts/dev/mock-ollama.mjs` / `mock-web.mjs`, which says
nothing about a model or the internet; **not run**.

## Automated checks (Linux build environment, final integrated tree)

| Check | Result |
|---|---|
| `pnpm build` (all packages) | pass |
| `pnpm lint` | pass |
| `pnpm typecheck` | pass |
| `pnpm test` | 1,509 passed, 3 skipped, 0 failed (core 336, agent 237, web 308, memory 151, research 134, documents 130, artifacts 65, providers 53, system 44, db 38, eval 13) |
| Desktop shell tests (`node --test "test/*.test.js"` in `apps/desktop`) | 39 passed |
| Web production build | pass |
| `pnpm audit --prod` | no known vulnerabilities |
| `pnpm bench:memory --all`, `bench:agent`, `bench:documents`, `bench:research`, `bench:artifacts` | all pass with criteria unchanged; the document benchmark adds two new criteria for unanswerable questions (see below) |
| `node scripts/e2e/phase5.mjs --ui` on the built app | 94 of 94 checks (stand-ins for the model runtime and the web; Chromium through Playwright) |

## Electron (real Electron 33, Linux, virtual display)

The desktop app was started unpackaged under Xvfb with
`--cortexchat-selftest`. Real runtime, but Linux, not Windows:

| Item | Result |
|---|---|
| Main window shown, title, sandboxed renderer (`contextIsolation` on, `nodeIntegration` off, `sandbox` on) | pass |
| Page loaded from the backend it started; sidebar and status bar present; `window.cortexDesktop` bridge present | pass |
| Application menu (File, Edit, View, Help) | pass |
| Tray created when switched on and removed when switched off | pass |
| Backend started, `/api/health` 200 with database ok; backend process ended and port released after quit | pass |
| Minimise / maximise | not judged: the virtual display has no window manager |
| Notifications | not supported in that environment |
| Secure storage | correctly **refused**: Linux without a keyring offers only `basic_text`, which the app does not accept. DPAPI on Windows is not verified |

## Windows

Written and pushed, not executed: GitHub answered every job with
*"The job was not started because your account is locked due to a billing
issue."* (run 47484457736, 2026-12-05). When Actions is available again, the
workflow runs on a push whose commit message contains `[win-ci]`, or by hand.
It would verify:

- **build:** dependencies, packages, web build, desktop tests, Electron
  rebuild of `better-sqlite3`, installer for 0.6.0 plus an older 0.5.99 for
  the upgrade test, SHA-256 checksum, artifact upload;
- **installer test** (`scripts/verify-windows/installer-test.ps1`): silent
  per-user install, registry entry, Start menu and desktop shortcuts, self-test
  of the installed app (window, menu, tray, backend, DPAPI write), user data,
  silent upgrade (version, data, conversation kept, single registration),
  self-test reading the secret written before the upgrade, single instance,
  loopback-only backend, diagnostics script parsed and run with a planted
  secret that must not appear in its output, graceful close, uninstall keeping
  data, reinstall with `--no-desktop-shortcut`, and an unrelated process that
  must survive everything;
- **real Ollama test** (`scripts/verify-windows/ollama-test.ps1`): portable
  Ollama, `qwen2.5:0.5b` pulled on the runner only, then: an Ollama the app did
  not start is used, not claimed and not stopped; `verify-runtime.mjs` with the
  real model (streaming, cancellation, app round trip with a document);
  an installed-but-stopped Ollama is started and owned by the app and stopped
  on exit; with management off and Ollama down the app reports it and recovers
  when Ollama comes back.

## Retrieval changes (benchmark, 200 distractors, no model)

| | Phase 5 | Phase 6 |
|---|---|---|
| recall@5 | 0.962 | 0.969 |
| Estonian recall@5 / MRR | 0.926 / 0.907 | 0.946 / 0.946 |
| Unanswerable questions returning nothing | 1 of 6 | 32 of 40 (held-out half 16 of 20) |
| Passages per unanswerable question | 3.33 | 0.47 |
| Search p95 | 1.4 ms | 9.97 ms |

The relevance-bar figures were chosen on half of the 40 unanswerable questions
and checked on the other half. The vector part of the bar was not measured
with a real embedding model.

## Screenshots

Taken of the built app (stand-in model) at 1920×1080, 1440×900, 1366×768,
1024×768 and 390×844, light/English and dark/Estonian, for chat, home,
knowledge, memory, settings, models, conversations and files: 80 page loads,
no horizontal overflow, no script errors. One defect found and fixed: at
phone width the conversation panel opened over the chat (regression check in
the UI end-to-end run).

## Not verified

- Anything on Windows (installer, DPAPI, tray, start with Windows, Ollama
  management, diagnostics script, process-tree ending with `taskkill`).
- Any real model answer through the app (Ollama could not run here).
- Screen-reader use and an automated accessibility scan (see `ACCESSIBILITY.md`).
