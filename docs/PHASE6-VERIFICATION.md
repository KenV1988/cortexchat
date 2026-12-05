# Phase 6 and 7 verification record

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

## Phase 7 (release preparation), 2026-12-05 — final integrated tree

All of this ran in the Linux build environment. **Nothing ran on Windows.**

### Automated checks

| Check | Result |
|---|---|
| `pnpm build` (packages and web) | pass |
| `pnpm lint`, `pnpm typecheck` | pass |
| `pnpm test` | **1,604 passed, 2 skipped, 0 failed**: core 346, web 355, agent 243, memory 156, documents 137, research 134, artifacts 85, providers 53, system 44, db 38, eval 13 |
| Skipped | agent: real container isolation (no Docker daemon here); web: opt-in search-latency benchmark (`SEARCH_BENCH`). The bubblewrap isolation test, skipped earlier, **ran and passed** after bubblewrap was installed |
| Desktop shell tests | 40 passed |
| `pnpm audit --prod` | no known vulnerabilities |
| `pnpm bench:memory --all` | pass; recall 0.995 / 0.998 / 0.999 at 1k / 10k / 100k memories; irregular Estonian 0.875 (precision 0.70); p95 8.2 / 19.2 / 175 ms |
| `pnpm bench:documents --all` | pass; recall@5 0.984 at 200 and 2,000 distractors (English 1, Estonian 0.973); unanswerable → nothing 32/40 |
| `pnpm bench:agent`, `bench:research`, `bench:artifacts` | pass (scripted model / local fixtures; criteria unchanged) |
| `node scripts/e2e/phase5.mjs --ui` on the built app | **94 of 94** (stand-in model runtime and web) |

Two defects were found by this run and fixed with regression tests: the
execution router reported network isolation for MCP servers on a machine
where only bubblewrap works (it then failed to start them with a misleading
message); the task outcome showed a failed command's exit code twice.

### Desktop build and Electron (real Electron 42.11.18, Linux, virtual display)

`node scripts/build-desktop.mjs --dir --skip-install` on the final tree:
bundle created with no symbolic links outside `.bin`; ready-made
better-sqlite3 for Electron 42 placed in the bundle; bundle loads in
Electron **and** the workspace copy still loads in Node; unpacked app built.

Self-test of the unpacked app, twice (write, then read), in a separate
profile (`--cortexchat-profile`):

| Item | Result |
|---|---|
| Window shown; `contextIsolation` on, `sandbox` on, `nodeIntegration` off | pass |
| Page, sidebar, status bar, `cortexDesktop` bridge | pass |
| Menu (File, Edit, View, Help); tray on and off | pass |
| Backend `/api/health` 200, database ok | pass |
| Canary secret in the data folder | none |
| Start to exit (self-test cycle) | about 5.2 s each; no process left, port released |
| Secure storage | refused (Linux without keyring offers only `basic_text`) — expected; DPAPI not verified |
| All data in the separate profile folder | yes |

### Screenshots

Built app, stand-in model, 13 pages (chat, home, knowledge, memory,
settings, models, conversations, files, projects, a project, agents, an
agent task, agent setup) at 1920×1080, 1440×900, 1366×768, 1024×768 and
390×844, light/English and dark/Estonian: **130 page loads, no horizontal
overflow, no script errors**, page language correct in every pass.

### Performance (Linux, not Windows)

| Measurement | Result | How |
|---|---|---|
| Conversation with 2,000 messages | about 917 page elements instead of 68,281; first rows 0.36–0.43 s instead of 4.9–8.4 s | development server, Chromium; rough (machine under load) |
| Conversation with 500 messages | about 900 elements instead of 17,281; 0.27–0.39 s instead of 1.9–2.2 s | same |
| Desktop app start to exit | about 5.2 s per self-test cycle | Electron 42, Xvfb |
| Memory search p95 | 8.2 ms (1k), 19.2 ms (10k), 175 ms (100k) | `bench:memory` |
| Document search p95 | 9.2 ms (200 distractors), 34 ms (2,000) | `bench:documents` |

No figure here is a Windows measurement or a model speed. The installation
check (`check-cortexchat.bat`) measures start-up, idle memory and processor
use, and shutdown on Windows; it has not been run.

### Not run

- Anything on Windows: the local build launcher, the installer, the
  installation check, the diagnostics script, DPAPI, tray and start-up there.
- Any real model, real website or real search service.
- `check-cortexchat.ps1` was never parsed by PowerShell (not available here).

## Phase 7 release candidate preparation, 2026-12-05

Run in the Linux build container (Node 22). Nothing here ran on Windows or
against a real model.

### Supported Electron and the database module

- Electron 42.11.18 (end of support) → **45.6.1** (Node 24.23.0, Node-API
  10). better-sqlite3 12.11.1 → **13.2.0**: Node-API binaries for every
  platform ship inside the npm package (`prebuilds/win32-x64.node`, …); the
  same binary loaded in Node 22 and in Electron 45.6.1. No Electron-specific
  rebuild, no `prebuild-install`, no C++ compiler. Node 22 is the minimum
  (better-sqlite3 13 requires it).
- Tests after the change: db 38, memory 157, agent 245 (+1 skipped), web
  358 (+1 skipped), desktop 40 — all passed. `pnpm typecheck` and
  `pnpm lint` passed.
- `node scripts/build-desktop.mjs --dir --skip-install`: completed; the
  bundle's better-sqlite3 loaded in Electron 45.6.1 and the workspace copy
  in Node.
- Packaged app self-test (write, then read, temporary profile, Xvfb,
  `--no-sandbox` for the container): window visible, context isolation and
  renderer sandbox on, Node integration off, backend HTTP 200 with database
  ok in both starts. `ok: false` only because secure storage is not
  available on Linux without a keyring (expected; DPAPI is Windows-only and
  unverified).

### Windows installer from Linux (cross-build)

`node scripts/build-desktop.mjs --win --skip-install`: the bundle received
the Windows variants (`@img/sharp-win32-x64` 0.35.6 with its libvips DLLs,
`@napi-rs/canvas-win32-x64-msvc` 1.2.1) and holds better-sqlite3
`prebuilds/win32-x64.node` (a PE32+ x86-64 DLL). electron-builder produced
`dist/win-unpacked` (Electron 45.6.1 for win32-x64, `resources/web`,
`resources/tools` with the check scripts) and then stopped: it needs Wine
to write the program's icon and version (rcedit) and — also in
electron-builder 26.18 — runs the NSIS installer under Wine to create the
uninstaller. Wine 9.0 was installed in the container, but every Wine
program aborted at start (`free(): invalid pointer`). No Docker daemon is
available for electron-builder's Wine image. **No installer was produced;
no installer file exists.** The script now checks Wine first and stops with
that explanation. GitHub Actions remains blocked by the billing lock.

### Interface corrections

- Agent plan steps still pending or active when a task ends become
  "untracked" (shown as "Not tracked" / "Ei jälgitud" with a pointer to the
  timeline); none is marked done without evidence. Two regression tests
  fail without the fix (checked by removing the fix and running them).
- Project summary: keyed sections (`projectSummarySections`), headings
  translated in the interface, stored memory text unchanged (test).
- Application-written agent timeline lines translated by a pure client
  function (`lib/client/stepSummary.ts`, 3 tests; i18n key parity passed).
- Browser check that Pause and Resume work from the task page added to
  `scripts/e2e/phase5-ui.cjs`.
  Result: `node scripts/e2e/phase5.mjs --ui` on the built app (stand-in
  model and web) — 97 of 97 checks passed, including "clicking Pause stops
  the task: it stays paused after a reload and runs no further tool calls",
  "clicking Resume continues the task to the end without repeating finished
  calls" and "after completion no plan step is still shown as not started".
  Stand-in results are not evidence about a model.

### Diagnostics and checks (written, not run against a real model)

- `verify-runtime.mjs`: cold/warm start, load time, time to first output,
  prompt and generation speed, context use, peak memory and graphics
  memory, CPU/GPU placement, reasoning and tool-definition cost,
  suggestions computed from the measurements; PASS/FAIL/SKIPPED/
  UNAVAILABLE; two-phase memory evaluation (`--memory-eval write|read`).
  Run against the stand-in model only, to check the script itself:
  - per-model measurements on `mock-small:1b` and `mock-mid:8b`: every
    step ran (cold/warm start, prompt processing, tool-call and reasoning
    overhead, suggestions); the numbers are the stand-in's and mean nothing
    about a model.
  - memory evaluation through the built app with a real restart between the
    halves: all deterministic checks PASS (preference saved by an English
    command and supplied in a new conversation; Estonian project decision
    stored in its project; not supplied in an isolated conversation of
    another project; "Update my preference: …" moves the old value to
    history and only the new one is supplied; a deleted memory is neither
    found nor supplied; after the restart the preference, the decision, the
    conversations and the deletion all held). Model checks were SKIPPED
    (stand-in). Found on the way: a second plain "Remember that …" with a
    new value adds a second memory instead of replacing the first; only the
    documented update command replaces (`docs/MEMORY.md`). The evaluation
    uses the update command.
- `check-cortexchat.ps1`: rewritten with per-check statuses, a restart in
  the same temporary profile and a grouped summary. Not parsed or run by
  PowerShell (not available here).

## First Windows build on the owner's PC, 2026-12-05

Windows 11 Pro (build 26300), x64, Node.js 26.13.0, branch
`ccr-677f3a7e-5snbhh` from commit `0ebc167`, launcher
`installers\windows\build-installer.bat`.

### Defects found and fixed

| Step | What happened | Fix | Regression test |
| --- | --- | --- | --- |
| 1 Prerequisites | Node 25+ ships no corepack; "pnpm 9.12.0 is not available" | `scripts/lib/pnpm.mjs`: PATH, then corepack, then `npx --yes pnpm@<pinned>` | `buildconfig.test.js` (pnpm) |
| 2 Install | pnpm ran `node-gyp rebuild` for better-sqlite3 (it has a `binding.gyp`, despite `"gypfile": false` and its shipped `prebuilds/`); MSVC lacked the ClangCL toolset Node 26 headers ask for | `pnpm.neverBuiltDependencies: ["better-sqlite3"]`; lockfile unchanged | `buildconfig.test.js` (fails without the fix) |
| 8 Package | electron-builder could not unpack winCodeSign: two macOS symbolic links need administrator rights or Developer Mode | `scripts/lib/win-code-sign.mjs`: same URL, same SHA-512 as app-builder, unpacked without `darwin/` into electron-builder's cache | `buildconfig.test.js` (6 tests) |
| 8 Package | makensis `-WX`: Estonian.nsh has no MultiUser strings | `nsis.warningsAsErrors: false` | `buildconfig.test.js` (NSIS) |

No Windows setting, Developer Mode, administrator right or security policy
was changed.

### How the installer that exists was produced

- Steps 1–7 ran in the launcher (run 3/4); step 8 was then repeated alone
  (`npx --no-install electron-builder --win nsis --x64 --publish never`,
  as the script runs it) after the NSIS fix, and `SHA256SUMS.txt` was
  written as the script writes it. The full launcher has not yet run end to
  end with all four fixes in one pass.
- winCodeSign for this installer came from a cache entry unpacked **by
  hand** (7-Zip, `-xr!darwin`) from an archive electron-builder had
  downloaded and verified. The automated preparation was tested
  separately: a real download into an empty temporary cache, SHA-512
  matched, unpacked without error, second run downloaded nothing; it was
  not the path this installer was built with.
- The npx pnpm fallback was tested with global pnpm and corepack both
  absent from PATH: it found pnpm 9.12.0.

### Result

- `apps\desktop\dist\CortexChat-Setup-0.6.0.exe`, 310,843,721 bytes
  (296.4 MB), SHA-256
  `e7750ae43cff328f847d0efbeef3b83e2e7d9bc05f788a5d7295f92a87eeac62`
  (Node and `certutil` agree; matches `SHA256SUMS.txt`). Unsigned.
- Installer stub is x86 (normal for NSIS); `CortexChat.exe` is x64
  (PE machine 0x8664).
- Contents read from the installer itself (7-Zip): 30,966 files, 1.46 GB
  unpacked; `resources\app.asar`, the web bundle with `.next`, Next.js and
  the nine `@cortexchat` packages, better-sqlite3 `prebuilds\win32-x64.node`
  and **no** compiled `build\Release` copy, sharp `win32-x64`, and
  `resources\tools\` with `check-cortexchat.bat`, `check-cortexchat.ps1`,
  `cortexchat-diagnostics.ps1`, `verify-runtime.mjs`.
- The build step loaded the bundle's better-sqlite3 in Electron 45.6.1 and
  the workspace copy in Node 26.
- NSIS warnings, from recompiling the recorded script with the same
  defines and a dummy payload (makensis output is not kept on success):
  exactly 5 in each pass, all `MULTIUSER_*` strings missing for Estonian
  (English text used on the "Choose Users" page). No other warning.
- Cosmetic: the bundle contains an empty `web\dist-deploy\web\node_modules`
  folder tree (no files) left by an earlier failed install.
- Desktop tests: 50 of 50 pass (`node --test apps/desktop/test/*.test.js`).

Not yet done at this point: installation, first start, the installation
check, real-model checks.
