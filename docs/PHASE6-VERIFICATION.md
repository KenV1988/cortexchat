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

## Installation, real-model checks and corrections on the owner's PC, 2026-12-05

Hardware as detected (diagnostics script, nvidia-smi, Ollama): Intel Core
i7-10750H (6 cores, 12 threads), 32,514 MB memory, NVIDIA GeForce GTX 1650
Ti with 4,096 MB (CUDA) plus Intel UHD Graphics, Windows 11 Pro build 26300.
Ollama 0.40.21 with `qwen3.5:4b` (4.2B, Q4_K_M) and, from this session,
`embeddinggemma:300m-qat-q8_0` (322 MB, downloaded with the owner's approval).

### Installation of 0.6.0 (with the owner's approval)

Silent per-user install, exit 0, 363 s; first start 40.6 s cold, no console
windows; desktop shortcut and Start menu entry present.

### Installation check (`check-cortexchat.bat`, installed copy), 38.5 minutes

First half 42 PASS, 1 FAIL, 5 SKIPPED; after restart 15 PASS, 3 FAIL,
6 SKIPPED; 0 UNAVAILABLE. Passed among others: self-test with DPAPI written
and read back, context isolation and sandbox, start 6.7 s, idle 707 MB and
0.5 % CPU, Ollama detection, cold load 15.7 s and warm first output 191 ms,
27.5 tokens/s short and 14.1 sustained, prompt 147 tokens/s, Estonian,
JSON schema, tool call, cancel, documents, OCR (est+eng), memory store,
recall, update, deletion, project isolation, DOCX, XLSX, one agent task,
restart persistence, normal shutdown with nothing left running.

| Result | Cause | Outcome |
| --- | --- | --- |
| FAIL thinking output separate from the answer | `qwen3.5:4b` reasons by default: 600 tokens, 54–70 s for "17 × 23" (1.1–1.3 s without) | The check deliberately calls the model with its default; the app no longer does (below). Still reported, as a fact about the model |
| SKIPPED memory extraction | `verify-runtime.mjs` only looked for the source tree | Fixed: also the installed layout. Run with Electron-as-Node from a copy of the installed `resources` layout: **PASS** |
| FAIL diagnostics report written | `[switch]$ProcessTest` reassigned as `$processTest` (PowerShell names are case-insensitive) | Fixed; regression test |
| (crash at the end, no summary) "Argument types do not match" | Windows PowerShell 5.1 refuses `@($genericList)` assigned into a dictionary entry | Fixed (`ToArray()`); regression tests (static rule and the behaviour itself) |
| FAIL after restart: model answers with the project decision | See "Estonian recall" | Model limitation, check kept unchanged |
| FAIL extraction from an ordinary English / Estonian sentence | See "Automatic extraction" | Two app defects fixed; model limits remain |

### Estonian project-decision recall after a restart

Reproduced against the corrected source (scratch data folder, logging
pass-through to Ollama). Every application stage was correct: the memory
"projekti otsus on avaldada uued versioonid päeval reede79527" was stored,
confirmed, in its project, found by keyword, supplied, and the prompt sent
to Ollama contained it verbatim twice (project summary and memory list),
with `think:false`, `num_ctx` 8192, 276 prompt tokens. The model then wrote
"reede" (Friday) and a number, or a date, instead of the code: 0 of 6
replays repeated it, with or without an added "repeat codes exactly"
sentence (1 of 6), with thinking off, and again with the embedding model
installed. Not an application defect; the check is left as it is, since a
different code word would hide the behaviour.

Found on the way and fixed: background extraction had turned the same
message into an **English** memory "…release new versions on Friday 79527"
(`inferred`), which was then supplied next to the real one. Extraction now
drops a proposal that changes a code or number (`identifier_changed`) or is
written in another language than its message (`other_language`).

### Automatic extraction

With the real model and the app's own prompt: an ordinary statement
followed by the assistant's usual reply produced no memory ("I drink
rooibos tea every morning": 3 of 3 with the reply "Okay.", 0 of 3 with a
normal reply). Prompt wording variants did not help; leaving assistant
replies the user did not agree to out of the excerpt did: 5 of 6 statements
extracted instead of 3 of 6, 0 of 4 negatives (question, hypothetical,
tired-today, request) in both. Remaining model limits, measured: an
excerpt whose assistant reply ends with a question still yields nothing for
the English rooibos sentence; Estonian extraction is weaker (the model wrote
Estonian statements as English sentences, now dropped).

### Embedding model (`embeddinggemma:300m-qat-q8_0`)

Discovered without configuration ("auto-selected Ollama (local, free)"),
index tagged `ollama:embeddinggemma:300m-qat-q8_0`; 768 dimensions;
5 memories indexed in 5.4 s; 16 short texts embedded in 0.46–0.63 s.
Both models stayed loaded (chat model 1,794 MB, embedder 384 MB of graphics
memory); no unload of the chat model was observed during indexing, reindex
or chat. Through the chat path: English paraphrase found by meaning,
exact identifier (`nas-hel-03`) by keyword and identifier, project memory
supplied in its project and not in an isolated other project, deletion
removed the memory and its index entry (8 → 6), memories and vectors
survived a restart, reindex of 6 completed with 0 failures (79 s, queued
behind extraction at lower priority). Estonian paraphrase and
cross-language recall are **weak**: similarities 0.27–0.50, overlapping
unrelated questions (up to 0.39), so the 0.55 threshold was not lowered;
EmbeddingGemma's task prompts made Estonian worse (4/11 vs 5/11) and are
not used. The check script's own pair (same meaning ET/EN) scored 0.81
against 0.21.

### Context size (`qwen3.5:4b`, 1,491-token prompt, thinking off)

| num_ctx | Total / graphics memory | Cold load | Cold prompt | Generation | Warm first token |
| --- | --- | --- | --- | --- | --- |
| 2048 | 3,501 / 1,821 MB (52 %) | 9.1 s | 168 tok/s | 11–14 tok/s | 0.31 s |
| 4096 | 3,570 / 1,793 MB (50 %) | 9.4 s | 157 tok/s | 10.5–13 tok/s | 0.33 s |
| 8192 | 3,708 / 1,794 MB (48 %) | 9.8 s | 164 tok/s | 9.4–12 tok/s | 0.37 s |

All three answered correctly. Ollama places about 1.8 GB on the GPU at any
of these sizes (the rest of the 4 GB card is in use by the display and
the projector); 8192, which the app already chooses from the detected
hardware, costs about 10 % generation speed and is kept. Nothing was
forced onto the GPU.

### Adaptive thinking, real model, through the app

| Request (mode) | Sent | Time | Result |
| --- | --- | --- | --- |
| 17 × 23, capital, translation, greeting, summary (Auto); capital (Balanced) | `think:false` | 1.5–2.5 s (17 × 23: 14.6 s, a worked answer) | answers |
| Long comparison (Fast) | `think:false` | first token 1.0 s | full answer |
| What does `map` do? (Coding) | `think:false` | first token 1.0 s | answer |
| Train timing puzzle (Deep Think) | `think:true` | reasoning 156 s, then answer | correct (17:45) |
| Long comparison (Auto) | `think:true` | reasoning visible from 16 s, stopped at 61 s (45 s limit), answer from 62 s, done 193 s | answer with the note |

Before: the installed 0.6.0 left thinking to the model (54 s for 17 × 23),
and in Auto reasoning could run ~2 minutes before it was cut. The 45 s
limit was added after this measurement; Deep Think has 240 s because a
correct Deep answer needed 156 s here. Ollama stopped generating as soon as
the app aborted the reasoning call (the answer call started 0.5 s later).

### Test runs on this PC

- `@cortexchat/core` 353 (+ thinking tests), `@cortexchat/memory` 160,
  desktop `node --test` 55: pass. Chat-turn suites 61: pass.
- `@cortexchat/web` **365 passed, 1 skipped, 0 failed**;
  `@cortexchat/db` **38 passed, 1 skipped, 0 failed** — after the
  corrections below. Before them, 10 web tests and 2 db test files failed on
  this PC while Linux CI passed. Each was classified:

| Failure | Class | What it was | Done |
| --- | --- | --- | --- |
| Ten test files built folder paths with `new URL().pathname` (`/C:/...`); `packages/db/src/migrate.ts` likewise | Windows compatibility defect (application code in `migrate.ts`) | wrong path on Windows | `fileURLToPath` |
| Folder watching, 6 tests: nothing indexed | Test fixture defect | Windows puts `%TEMP%` inside `AppData`, which the folder policy refuses on purpose (credentials, browser data). The application was right | the test's home folder is its own temporary folder; all 10 tests now pass on Windows, including real change events |
| EPERM removing temporary folders in 12 web files and `messageVersions` | Test fixture defect | Windows cannot delete a folder while the SQLite file in it is open; the tests never closed it | `closeProcessDatabase()` (tests only) closes every connection the process opened at the end of a file |
| `providers.test`: "no model can answer" got `qwen3.5:4b` | Test fixture defect | the test assumed no Ollama on this computer and so called the real one | the test uses a closed port |
| `appToolsPermissions`: expected `out
ote.txt` | Test fixture defect | the workspace guard reports relative paths with `/` on every system, by design | expectation corrected |
| 4 tests over 5 s (agent API, research API, backup API, file lifecycle) | Test environment (timing) | each passes alone in 3.7–7 s: the first test in a file also loads the server modules and opens a migrated database; with the suite in parallel this exceeded vitest's 5 s default | web test timeout 20 s; no assertion changed |
| Backup "does not follow links": EPERM creating a symbolic link | Missing environmental capability | file symbolic links need Developer Mode or administrator rights, which were not changed | skipped only where links cannot be made; a new test with a folder junction (no rights needed) runs on Windows and fails if the backup follows links |

No application defect was found among them; the only application change
is the `migrate.ts` path above.

## Desktop 0.6.1 installer (built on this PC, 2026-12-05)

`node scripts/build-desktop.mjs --fast-compression`

| | 0.6.0 | 0.6.1 |
| --- | --- | --- |
| File | `CortexChat-Setup-0.6.0.exe` | `apps\desktop\dist\CortexChat-Setup-0.6.1.exe` |
| Size | 310,843,721 bytes (296.4 MB) | 416,517,038 bytes (397.2 MB) |
| 7-Zip level | 9 (default) | 3 (`--fast-compression`) |
| SHA-256 | `e7750ae4…` | `092711c5ad0f079fc39aba4cf6ed54da6070d84e9ccfb5090c5846392c6ceb04` (matches `SHA256SUMS.txt`, `certutil`) |

- Whole build 10 min 47 s (dependencies, packages, web build, bundle,
  checks, installer). The NSIS step itself was not timed on its own;
  the 0.6.0 build's total was not recorded either, so no like-for-like
  total is claimed.
- Compression alone, measured with the same 7-Zip on the same unpacked
  application without rebuilding: level 3 **38 s, 366.1 MB**; level 9
  **216 s, 296.1 MB**. Level 3 saves about 3 minutes per build for about
  70 MB more.
- `7z t`: everything OK, 31,017 files; `CortexChat.exe` x64; better-sqlite3
  `prebuilds/win32-x64.node` present and no `build/Release`; sharp
  `win32-x64`; the nine `@cortexchat` packages; tools scripts with the
  fixes; the thinking time limit present in the web bundle. Unsigned.
- NSIS: makensis output is not kept on a successful build. The only NSIS
  warnings known for this configuration are the 5 Estonian "Choose Users"
  strings (see above); the compression level does not change the NSIS
  script. Other build warnings: a Node deprecation (DEP0190), 2 CSS
  optimisation warnings, a pnpm bin it could not create.
- Integrity is unchanged by the level: NSIS CRC, 7-Zip per-file CRC and
  `SHA256SUMS.txt` all apply as before.

## Desktop 0.6.1 installed and checked; 0.6.2 corrections (owner's PC, 2026-12-05)

### Installation of 0.6.1 (with the owner's approval)

The running app was closed normally, the installer's SHA-256 checked, and
0.6.1 installed silently over 0.6.0: exit 0 after **645.5 s**; version
0.6.1 in the program and the uninstall entry. The real data folder was not
modified by the installer. A separate test profile filled by 0.6.0 (one
project, an English and an Estonian memory, a context setting, two saved
conversations, 7 migrations) was identical after the upgrade; its
temporary chat was removed at start, as designed.

### Installation check on 0.6.1 (`check-cortexchat.bat`, installed copy)

80 PASS, 2 FAIL, 7 SKIPPED, 1 UNAVAILABLE.

- FAIL "thinking off by default": the check calls the model directly,
  where the model's own default applies; through the app thinking is
  decided by the application (by design, not a defect).
- FAIL "extraction from an ordinary Estonian sentence — nothing stored
  within 3 minutes": a defect, found and fixed for 0.6.2 (below).
- UNAVAILABLE: cold start (the model was already loaded). SKIPPED: research
  (no search service configured, ×2), offline program isolation (×2),
  duplicate document and agent opt-ins.
- PASS includes DPAPI secret storage, start 6.6 s, documents with OCR and
  citations, DOCX and XLSX, an agent task, the memory evaluation (isolation,
  update, delete, persistence over a restart), diagnostics, clean shutdown,
  restart 6 s, English extraction (`user_stated`). Runtime: load 13.1 s,
  31.9 tok/s short, 15.5 tok/s sustained, prompt 168 tok/s, warm first
  token 146 ms, `num_ctx` honoured.

### Estonian extraction (defect, fixed in 0.6.2)

Replaying the app's extraction prompt against `qwen3.5:4b` (temperature
0, the app's excerpt): the model wrote every Estonian statement as an
English memory ("Ma olen taimetoitlane juba kümme aastat." → "The user has
been a vegetarian for ten years."; "Ma joon igal õhtul kakaod." → "The
user will have cocoa tonight."), and the 0.6.1 language rule dropped each
one: **0 of 4 kept** (a fifth sentence produced no proposal). With the
fix the user's quoted words are kept: **4 of 5**, character for character;
English **2 of 2** before and after. Regression test in
`packages/memory/src/__tests__/memorySystem.test.ts`.

### Reply language (measured; no prompt change)

10 Estonian and 4 English prompts against `qwen3.5:4b`, thinking off, the
app's system prompt as it is and with an extra "answer in the user's
language" line: the reply was in the user's language **14 of 14 in both
variants**. The extra line showed no benefit and was not added. Wrong or
invented Estonian words occurred in several replies ("Tere õhtust"
translated as "Hea õhtu", invented words, a stray Cyrillic letter); these
are limits of the 4B model, not of the prompt.

### Exact-value recall on 0.6.1 (before the feature)

Through the installed app: an English identifier question was answered
exactly; an Estonian question about an English memory was not supplied
and the model invented an answer; an Estonian project decision was
answered correctly with an invented addition. 0.6.2 answers such questions
from the memory itself (`docs/MEMORY.md` → Exact values); tests in
`packages/core/src/__tests__/exactRecall.test.ts` and
`apps/web/lib/server/__tests__/chatTurnMemory.test.ts`.

### Start-up

First start of 0.6.1 after installation: 51.8 s to ready, with the health
page briefly reporting Ollama "unreachable" and the embedding model found
only after about 60 s (30 s recheck). A later warm start was ready in
12.5 s with everything found. The cause of the early unreachable answer was
not reproduced on demand and is not claimed; 0.6.2 retries a failed check
after 2 s instead of 15 s, looks for the embedding model every 10 s, and
reports "still connecting" during the first 90 s
(`apps/web/lib/server/__tests__/runtimeStartup.test.ts`).

### Installer file count

Of the 31,017 files, 29,852 are the web bundle's `node_modules` (largest:
`next` 7,278, `lucide-react` 5,060, `drizzle-orm` 2,690, `highlight.js`
and `lowlight` about 1,570 each). By kind: 7,120 source maps (119 MB) and
5,820 TypeScript declarations, none loaded at run time. Copying the bundle
folder on this PC with `robocopy`: **30,940 files, 1,147 MB, 38.6 s**;
without maps and declarations **18,781 files, 1,005 MB, 26.2 s**. The
copy is far shorter than the 645.5 s installation, so most of that time
is spent elsewhere (the installer's own unpacking and the removal of the
previous version were not timed separately). Defender real-time
protection is on; its share was not measured and is not claimed. 0.6.2
leaves maps and declarations out (`electron-builder.yml` filter); whole
packages were not removed, since the server build may load them.

### Agent test suite on Windows (first run)

14 of 246 agent tests failed on this PC (they pass on Linux). Classified:

| Failure | Class | Done |
| --- | --- | --- |
| A command argument `/etc` (absolute on the current drive) was not seen as leaving the workspace: `run_command npm --prefix /etc test` was `restricted_exec`, allowed by a grant, instead of `high_impact` (2 tests) | **Windows security defect** in `referencesOutside` | drive-root (`/x`, `\x`) and drive-relative (`D:x`) arguments count as outside; two-letter switches such as `/s` do not; regression test |
| Git tools refused every repository: "starts above the approved workspace" (7 tests) | **Windows defect** in the lexical drive check: git prints `C:/…`, compared with `C:\` | drives compared with backslashes; regression test |
| File symbolic links: EPERM (4 tests) | Missing environmental capability (Developer Mode / administrator rights, not changed) | directory links use a junction on Windows (no rights needed) and run; file-link tests skip only where a file link cannot be made |
| "Stopped by the user": EPERM deleting the workspace (1 test) | Test fixture timing | the task is reported cancelled when the stop arrives, while Windows still finishes the stopped process; no process was left behind (checked). Cleanup retries; no assertion changed |

After the corrections: 243 passed, 4 skipped (container isolation ×2, file links ×2).

### Documents test suite on Windows (first run)

14 of 137 failed. 13 were folder-sync tests whose folders lay under
`%TEMP%`, inside `AppData`, which the folder policy refuses on purpose — the
application was right; the shared test helper now uses the test's own home
folder (as the web folder tests already did). One was an **application
defect on Windows**: the temporary folder of a stopped parse was not removed
(the just-ended process still held it as its working directory), so each
time-out or cancel left an empty `cortexchat-parse-*` folder in `%TEMP%`;
removal now retries. 227 such folders from earlier runs are in `%TEMP%` on
this PC; they were not deleted. After the corrections: 137 passed.

Agent and git tests: a git commit test took 5.8 s against vitest's 5 s
default when every package ran in parallel (1.1 s alone); the agent suite's
time limit is 20 s, as the web suite's. No assertion depends on time.

### Focused Windows check of the agent's path and permission rules

A script against the built agent package, real folders on this PC and real
git (no model): **41 PASS, 0 FAIL**.

- Command arguments that leave the workspace — `/etc`, `\Windows`,
  `C:\Windows\System32`, `D:x`, `..\..`, `%USERPROFILE%`, another temporary
  folder — are high impact and ask, even with a grant for the program; the
  same command inside the workspace is allowed by the grant; a two-letter
  switch (`/s`) is not taken as a path. Without a grant or an approved
  command list a program start asks; after the task read outside content a
  grant no longer applies; deleting a file and `git_push` ask every time.
- File tools refuse `/Windows/win.ini`, `\Windows\win.ini`, `C:\…`, `C:/…`,
  a relative escape, another folder's absolute path, a directory
  **junction** pointing outside (read and write), `.env`, `D:x.txt`,
  `\?\…`, `\localhost\C$\…`, an alternate data stream and `CON`; a file
  inside is read, also by its absolute `C:/` path.
- Workspace roots refused: the drive root, `C:\Windows`, `C:\Program
  Files`, the home folder, `AppData`, `.ssh`, a network path; a junction
  as root is judged by its target.
- Git: a repository that starts above the workspace is refused; the
  repository folder itself works.
- Backup link protection: the `packages/db` junction test passes on
  Windows (the backup does not follow a folder junction).

Not run on this PC, by environment (Developer Mode and administrator rights
were not changed): tests that need file symbolic links (agent ×2, backup
×1); container isolation (agent ×2, no Docker); the opt-in search-latency
benchmark (web ×1).

## Desktop 0.6.2 installed on the owner's PC, 2026-12-05

### Installer (`node scripts/build-desktop.mjs --fast-compression`, commit `747e2c4`)

| | 0.6.1 | 0.6.2 |
| --- | --- | --- |
| Size | 416,517,038 bytes (397.2 MB) | **385,064,894 bytes (367.2 MB)** |
| Files in the package | 31,017 | **18,871** (−12,146, −39 %) |
| Whole build | 10 min 47 s | **9 min 7 s** (547 s) |
| Installation over the previous version | 645.5 s | **345.1 s** (−47 %) |
| SHA-256 | `092711c5…` | `7f12c50e858b25977749719f91b7f00d31064d146c73b440adf655abaeff820c` (matches `SHA256SUMS.txt`) |

`7z t` OK; `CortexChat.exe` x86-64; better-sqlite3 `win32-x64` prebuild, no
`build/Release`, loads in Electron 45.6.1 (build check); sharp and canvas
`win32-x64`; OCR data est and eng; the nine `@cortexchat` packages; no
source maps or type declarations; the exact-recall, extraction, agent path
and parse-cleanup changes present in the bundle. Unsigned. 18,873 files
installed (with the uninstaller).

### Upgrade (with the owner's approval)

The app was not running. Before installing, both databases were copied
with SQLite's backup API (integrity "ok", row counts equal): the real
profile to `%USERPROFILE%\CortexChat-backups\before-0.6.2-20261205-190622`.
Silent install, exit 0, version 0.6.2 in the program and the uninstall
entry. Real profile and the 0.6.0-filled test profile: memories, projects,
conversations, messages, settings and migrations identical before and
after.

First start of the test profile after the upgrade: health answered at
37.8 s with Ollama already reachable (0.6.1: "unreachable" first), the chat
model usable at 43.2 s, EmbeddingGemma selected at 53.2 s (0.6.1: about
60 s). Normal close: 0.5 s, backend exit code 0, nothing left running.

### Exact-value acceptance through the installed app (test profile, real model)

18 of 19. Answered by the application, word for word with source, in
15–76 ms: URL, commit hash, command, Windows path (EN); project code,
database port, release decision (ET); a superseded version (only the
current one shown); another project's code named in an Estonian question;
a conflict (both values shown, none chosen). Sent to the model as before:
a missing value (the model said it is not in the saved memory), a deleted
memory (not repeated), Estonian questions in an isolated conversation about
two other projects (neither code given), general knowledge, an Estonian
greeting, an explanation request. The failure was automatic Estonian
extraction — see below.

### Installed check (`check-cortexchat.ps1`, temporary profile), 0.6.2

78 PASS, 4 FAIL, 7 SKIPPED, 1 UNAVAILABLE (574 s). PASS includes DPAPI,
documents with OCR and citations, an agent task, the memory evaluation's
isolation, update, deletion and restart, diagnostics, clean shutdown and
restart. FAIL: thinking when the model is called directly (by design);
the model did not repeat a supplied project decision after restart (model);
**English and Estonian extraction**: nothing stored. A second run with the
profile kept showed the extraction jobs ran without error; replaying those
exact conversations, the model proposed nothing in 3 of 3 runs whenever the
assistant's unanswered closing question was in the excerpt, and the
statement in 3 of 3 without it. Fixed in the source with a regression test,
together with a duplicate created from an Estonian memory command (found in
the acceptance run) — **not in the 0.6.2 installer**.

### The four installed-check failures on 0.6.2, classified

| Check | Exact failure | Root cause | Kind | Correction | Blocks the beta |
| --- | --- | --- | --- | --- | --- |
| Thinking output separate from the answer | the check calls the model directly with thinking on and finds no separate thinking field | the check bypasses the app; in the app, thinking is decided by the app (0.6.1) | check design, not an app defect | none; assertion kept and reported | no |
| After restart: model answers with the project decision | the model's reply did not repeat the decision | the decision **was supplied** in the prompt (the deterministic "supplied" check passed); qwen3.5:4b did not use it | model limitation | none; exact values are answered by the app without a model (0.6.2) | no |
| English extraction | nothing stored within the check's wait | jobs were scheduled and ran without error (`-KeepProfile` rerun, job rows inspected); the excerpt contained the assistant's unanswered closing question and the model proposed nothing (3 of 3 replays), with the question left out it proposed the statement (3 of 3) | app defect (what the app put in the excerpt) | closing question only when the user's answer follows (`ff5930a`), regression test | yes → fixed for 0.6.3 |
| Estonian extraction | same | same, plus the model rewrites Estonian in English (dropped by the language rule before 0.6.2's own-words fallback) | app defect | same | yes → fixed for 0.6.3 |

A clean profile on 0.6.2 stored both sentences within 63 s because its
replies did not end with a question — that is why the same build passed
there and failed in the full check. Not the cause: the queue (jobs ran),
the scheduler or another model task (no contention seen in job timing),
validation, persistence or the check's detection (nothing was proposed).

### Focused extraction scenarios (real model, source after `ff5930a`)

`qwen3.5:4b`, temperature 0, thinking off, fresh SQLite per run, the real
`extractConversationMemories` + `MemoryIngestor`; 14 scenarios × 2 runs.

- Before the memory-command fix: 24 of 28. An English memory command was
  stored a second time by extraction (2 of 2, **app defect**); one
  Estonian sentence ("Muide, ma joon igal õhtul kakaod.") produced no
  proposal (2 of 2, **model limitation**).
- After the fix (a memory-command message is never an extraction source):
  **26 of 28**. Passing: English statement after a question reply, English
  stays English, identifiers unchanged (`staging-02.kenshop.ee`, 8443,
  `Emajõe82819`), hypotheticals not stored (EN, ET), a confirmed proposal
  kept, Estonian statements kept in Estonian, commands not duplicated (EN,
  ET), an Estonian project decision kept in its project, no project
  invented. Failing: the kakao sentence (model proposes nothing).
- Seen, not counted as a failure: in the confirmed-proposal scenario the
  model also proposes an `inferred` paraphrase beside the `user_confirmed`
  memory.

Full test run on Windows after the fix: 1,666 passed, 6 skipped, 0 failed;
typecheck, lint and the package build pass.

## Desktop 0.6.3 installed on the owner's PC, 2026-12-06

### Installer (`node scripts/build-desktop.mjs --fast-compression`, commit `369068f`)

`apps/desktop/dist/CortexChat-Setup-0.6.3.exe`, 385,119,409 bytes, SHA-256
`04818473a48ab01328d7c2b9c47411b6a228327ed266206664c4e67622edf648`; `7za t`
OK, 18,866 files (1.43 GB unpacked); PE32+ x64; `better-sqlite3`
`prebuilds/win32-x64.node` present, no `build/Release` copy; the
memory-command fix present in the bundled `@cortexchat/memory`. Build 547 s.

### Upgrade (owner's approval)

Backup of `%APPDATA%\CortexChat` (SQLite backup API, integrity ok, counts
equal) to `%USERPROFILE%\CortexChat-backups\before-0.6.3-20261206-075324`.
CortexChat was not running. Silent install 294.1 s; 0.6.3.0; 18,868 files.
Real data compared with the backup: memories, projects, conversations,
messages, settings, migrations identical. Upgrade test profile (0.6.2-era
data): identical before and after; start-up to health 42 s, model found
47 s, embeddings 66 s (one health probe timed out at 62 s, during embedding
detection); clean shutdown in 0.8 s.

**Test-procedure error (mine), with a consequence for the app:** a start
with `--cortexchat-profile=<folder that did not exist yet>` opened the real
profile, as documented ("anything else is ignored"). Nothing was sent to it
by a script; the owner typed "tere" in the window that opened (that is the
real profile's one conversation, kept). Fixed in 0.6.4: such a start now
stops, and a test profile's window title says "TEST PROFILE (…)". The
synthetic projects the owner saw (Northstar CRM, Kask, Muide) were in test
profile windows; the real profile holds no project, no memory and no
synthetic conversation (checked).

### Focused acceptance on the installed 0.6.3 (test profile, real model)

- Exact values, deletion, isolation, routing: 18 of 18 (URL, commit, command,
  path, ET identifier, ET setting, ET decision, superseded value, ET question
  naming another project, conflict shown, missing value not invented,
  deleted memory not repeated, two isolation checks, general knowledge,
  ordinary Estonian, explanation request).
- Extraction, commands, identifiers, responsiveness: 5 of 6. Estonian
  sentence stored in Estonian; host `staging-35723.kenshop.ee` and port 8443
  kept exactly; English and Estonian commands stored once each; ordinary
  chat answered in 1.3 s and 1.4 s while five extraction jobs were queued.
  **English sentence not stored** (job ran, no error). Replayed 3 of 3 times
  through the same pipeline and settings with the same conversation: stored
  each time. Not reproduced; recorded as a model/runtime limitation (most
  likely output variance while Ollama served other requests at the same
  time — not proven, extraction runs do not keep their drop reasons).

### "tere" answered in Dutch (owner's report) — defect, fixed in 0.6.4

The detector already classified "tere" as Estonian; the model was only told
"reply in the language the user writes in". Fixed by an application-decided
reply language (`docs/LOCALIZATION.md` → Reply language). Regression tests:
`packages/core/src/__tests__/replyLanguage.test.ts` (every short message
below, continuity, technical text, explicit requests, translation,
preference, reply check) and `apps/web/lib/server/__tests__/chatTurnLanguage.test.ts`
(3 of 8 fail without the instruction). Full suite 1,723 + 58 desktop tests
pass; typecheck, lint, memory benchmark (thresholds unchanged) pass.

Real model (`qwen3.5:4b`, source build on a temporary database, 2026-12-06):

| Group | Correct language |
| --- | --- |
| Short Estonian (tere, hei, tsau, hommikust, tere hommikust, tere õhtust, aitäh, palun, jah, ei, kuidas läheb?, mis sa arvad?, aita mind, jätkame) | 14 / 14 |
| Short English (hi, hello, hey, good morning, thank you, yes, no, help me, continue) | 9 / 9 |
| Longer Estonian conversation incl. "ok" and "thanks" | 4 / 4 |
| Estonian with English technical terms, a bare git command | 3 / 3 |
| English technical, then "jah" | 2 / 2 |
| Explicit switches (ET → EN, stays EN, back to ET) | 4 / 4 |
| Translation ET→EN and EN→ET | 2 / 2 |
| Preference "Estonian" stored, survives restart, applied; explicit request wins | 3 / 3 |

41 of 41; the automatic rewrite was never needed. Latency: short messages
median 4.0 s for the whole reply (2.6–16.7 s; the first includes loading the
model); long technical answers 1–2.7 min, set by reply length at about
10 tokens/s. No A/B against the old prompt was run; the added rule is about
100 tokens of system text.

Not fixed by this, and not claimed: the quality of the model's Estonian.
Replies were in Estonian but often ungrammatical ("Terde! Kuidas ma saan
sind tänema?"), and facts can be wrong ("Eesti pealinn on Tartu", "Eesti
pealinna on Helsinki" for Finland's capital). These are limits of the 4B
model.

## Desktop 0.6.4 installed on the owner's PC, 2026-12-06 — personal beta

### Installer (`node scripts/build-desktop.mjs --fast-compression`, commit `2a55d76`)

`apps/desktop/dist/CortexChat-Setup-0.6.4.exe`, 386,355,213 bytes, SHA-256
`c091cc98da102f924cedd45dffbd333de818f7c44e53186c6fb969ef1264fc7d`; `7za t`
OK, 18,885 files; x64; `prebuilds/win32-x64.node` present, no
`build/Release`; `replyLanguage.js` and the profile guard present in the
bundle. Build 539 s.

### Upgrade (owner's standing approval)

Backup to `%USERPROFILE%\CortexChat-backups\before-0.6.4-20261206-091401`
(integrity ok). Silent install 378.5 s; 0.6.4.0. Real data identical to the
backup after the install and again after all checks.

### Installed checks (fresh test profile, real model)

| Check | Result |
| --- | --- |
| `--cortexchat-profile` naming a missing folder | refused, exit 2, nothing started, real profile untouched |
| Test profile window title | "CortexChat - TEST PROFILE (accept064-profile)" |
| Start-up (fresh profile) | health, model and embeddings at 52 s; restart 10 s |
| Reply language, 23 short ET/EN messages | 23 / 23, no rewrite needed, median 3.4 s |
| Exact values, deletion, isolation, routing | 18 / 18 (application answers 18–53 ms, no model) |
| Automatic extraction EN, ET | stored, both; ET in the second script stored as an English paraphrase labelled `inferred` (known limit, see 0.6.2) |
| Identifier (host, port) | kept exactly |
| Memory commands EN, ET | each stored once |
| Ordinary chat while 5 extraction jobs queued | 1.5 s and 1.9 s (idle 1.7 s) |
| Shutdown and restart | clean (0.6 s, backend exit 0); 17 / 17 memories and the setting kept |
| Ollama | listening on 127.0.0.1:11434 only |

Personal beta accepted on this record. Model limitations that remain are
listed in `CHANGELOG.md` (0.6.3, 0.6.4) and above: the quality of the 4B
model's Estonian, wrong facts, an occasional missed extraction, and Estonian
statements sometimes stored as English paraphrases (`inferred`).

## Desktop 0.6.6 installed on the owner's PC, 2026-12-13

Branch `feature/chat-pictures` (pictures asked for in chat). Run on the
owner's PC (Windows 11, NVIDIA card, real Ollama with qwen3.5:4b, real
sd-server with SD 1.5 Q8_0 started by the app):

- `pnpm build`, `lint`, `typecheck`, `test`, desktop `node --test`,
  `pnpm audit --prod` ("No known vulnerabilities found"): all passed.
- The first installer was 463.6 MB: the desktop build copied Next's compiler
  cache, including a development copy left by a dev server run in the same
  folder. `build-desktop.mjs` now leaves `.next/cache/webpack` out (`next
  start` never reads it). Rebuilt: `CortexChat-Setup-0.6.6.exe`, 270.4 MB,
  SHA-256 `b7f487f4cc7f2097b45f67350725f4363e3f129032b1fb8661ae30fc738008db`.
- Backup of the data folder first; installed silently over 0.6.5 (316 s),
  version 0.6.6.0. Database row counts and integrity identical to the backup.
- In a test profile of the installed app, through `/api/chat`: "create me an
  image of pig flying in the sky above sydney opera house" — reply written by
  the app, no chat model in the stream, picture ready in 25.5 s. "tee mulle
  pilt punasest puumajast lumises metsas" — translated to "a red wooden house
  in a snowy forest", picture ready in 37.4 s, and it shows that. Closing the
  window ended CortexChat and sd-server; no state file left.
- The owner's real app restarted on 0.6.6: picture generation configured and
  available.
- Not verified: the picture shown in the installed app's own window (it was
  seen in the browser against the development build), a hard kill.

## Desktop 0.6.5 installed on the owner's PC, 2026-12-13 — local pictures

### Installer (`node scripts/build-desktop.mjs --fast-compression`, branch `release/0.6.5`)

`apps/desktop/dist/CortexChat-Setup-0.6.5.exe`, 310,966,732 bytes, SHA-256
`088fa725dd0d78a4b2467cfade278122f2de03d6055cd7208b6c9bc2e8bad2cb`. Build
710 s. Before it, on the same branch: build, lint, typecheck, desktop node
tests, `pnpm audit --prod` (no known vulnerabilities) and every package's
tests (documents and web each had one time-limit failure while a game used
5 GB of memory; both passed when run again, and the code involved was not
changed).

### Upgrade (owner's approval, 2026-12-13)

Backup to `%USERPROFILE%\CortexChat-backups\before-0.6.5-20261213-140100` (integrity ok).
Silent install 577.5 s; 0.6.5.0. Real data identical to the backup after the
install. After the first start: conversations, messages, memories, projects
and documents unchanged; start-up housekeeping removed old finished jobs
(8 → 3) and the regular consolidation added one `memory_events` row.

### Installed checks

| Check | Result |
| --- | --- |
| Test profile with `CORTEXCHAT_SDSERVER_EXE` / `_MODEL` in its `.env` | `imageGeneration`: configured, available, local; sd-server not started |
| A picture through `POST /api/images` (512×512) | ready in 28.7 s including sd-server start-up; PNG downloaded; the picture matches the description (looked at, not scored) |
| Closing the window while sd-server ran | app gone in 1 s; sd-server gone; no `sd-server.json` left |
| Owner's real profile with the two settings | starts in 10 s; `imageGeneration` available; sd-server not running until a picture is asked for |

Not checked: a hard kill of the installed app (the clean-up at the next
start is tested with a stand-in only), and the Files page of the installed
app by hand (the same page was checked in the development build).
