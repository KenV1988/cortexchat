# Changelog

What changed, by phase. "Verified" names what was actually run; see
`docs/PHASE6-VERIFICATION.md` for the record. No version has been
published as a release.

## 0.6.6 — pictures from chat, installed on the owner's PC 2026-12-13 (branch `feature/chat-pictures`)

- The owner asked in chat "create me an image of pig flying in the sky above
  sydney opera house" and the chat model answered that it cannot make
  pictures. Now, when a picture generator is set up, a message that asks
  for a picture (Estonian or English word patterns, `detectPictureRequest`
  in core; questions about pictures are not requests) is answered by the
  application: the picture is queued, the reply says what is drawn, and the
  picture appears under the reply when ready. The chat model is not called
  for it. An Estonian description is translated by a local model first,
  because the picture model understands English; the reply shows the text
  it was given. A temporary conversation gets no picture; a generator that
  cannot run is reported with its reason; with none set up, nothing
  changes. Regression tests use the owner's sentence.
- Translation is given the whole request, with examples: given only the
  extracted words ("punasest puumajast lumises metsas") qwen3.5:4b,
  qwen2.5-coder:7b and gemma4:12b all lost the house; with the whole
  request qwen3.5:4b got five test requests right. A spot check on one PC.
- Checked in a browser on the owner's PC with the real chat model and
  sd-server (throw-away database): the owner's English sentence gave a
  picture under the reply with no model call; "tee mulle pilt punasest
  puumajast lumises metsas" was translated to "a red wooden house in a snowy
  forest" and drawn so. The small picture model draws some subjects poorly
  (the pig was small and unclear).
- The desktop build no longer ships Next's compiler cache (`.next/cache/webpack`):
  installer 270.4 MB instead of 463.6 MB. Record: `docs/PHASE6-VERIFICATION.md`.

## 0.6.5 — installed on the owner's PC 2026-12-13 (branch `release/0.6.5`)

Combines the two branches below. Built, installed over 0.6.4 and checked:
`docs/PHASE6-VERIFICATION.md`. Pushed and on main (2026-12-13).

To use pictures in the desktop app after installing it, add to the
settings file `%APPDATA%\CortexChat\.env` (full paths to files already on
disk): `CORTEXCHAT_SDSERVER_EXE=` the sd-server program and
`CORTEXCHAT_SDSERVER_MODEL=` the model file. Without them the app shows
nothing about pictures.

### Local image generation (branch `feature/local-image-generation`)

- Owner-approved plan (pictures only, no video): `docs/adr/0004-image-generation.md`;
  `CLAUDE.md` rule and roadmap entry updated.
- `createSdCppImageProvider` (`packages/providers`): a local
  stable-diffusion.cpp sd-server behind `ImageGenerationProvider`, with the
  runtime URL policy, a required `CORTEXCHAT_SDSERVER_URL`, size limits, a
  seed always sent, and the returned bytes checked as a PNG of a sane size
  before anything is returned (`readImageSize`, `normalizeImageSize` in
  `packages/core`).
- `scripts/dev/mock-sdserver.mjs`: stand-in server returning flat-coloured
  PNGs; it runs no model.
- Step 2 (partly): `estimateImageFootprint` and `planImageCall`
  (`packages/system`) decide from estimates whether a picture fits and whether
  the chat models must be unloaded first; `prepareImageCall` (`runtime.ts`)
  enforces that; `runImageGeneration` takes a scheduler slot, runs the guard
  and then the provider.
- Step 3: generated pictures in the artifact store (`storePicture`, reopened
  with sharp and checked against the reported size; `recordPictureFailure`;
  never regenerated or revised from the store), durable job `generate_image`,
  `POST /api/images` and `GET /api/images/<id>`, `JobQueue.get`.
  `GET /api/system` now asks the configured generator whether it can run.
- Step 4 (interface): "Create a picture" on the Files page, in English and
  Estonian, shown only when the generator can run; picture view with
  description, model, origin and seed; "Make another" makes the next
  version. Not done: installing sd-server or a model from the app.
- `pnpm verify:image`: real-runtime check. Run once on the owner's PC
  (GTX 1650 Ti 4 GB, Vulkan build, SD 1.5 Q8_0): 512×512 in 23.5 s warm
  (65.9 s first), same seed identical, 28.3 s through the app.
- App-managed sd-server: `CORTEXCHAT_SDSERVER_EXE` + `CORTEXCHAT_SDSERVER_MODEL`
  let the app start sd-server on 127.0.0.1 when a picture is asked for and
  stop it after `CORTEXCHAT_SDSERVER_IDLE_MINUTES` (default 10). Checked on
  the owner's PC. Ends with the backend on quit; after a hard kill the
  left-over sd-server is stopped at the next start when provably the same
  process. Not yet checked in a built desktop app.
- Verified: unit tests and the provider against the stand-in over local HTTP.
  Not verified: any real sd-server or model.

### Desktop start-up fix (branch `fix/desktop-startup-window`)

- Starting the app a second time while it was still starting opened a window onto a service that did not answer yet: it stayed black beside the real window. Such a request now waits for start-up (`lib/startup.js`, regression test).
- A small "Starting CortexChat…" window (EN/ET, static text, no script) is shown at once and closes when the app has painted.
- The window background follows the system theme, so a light theme no longer flashes black.
- `/api/health`, which the desktop waits for before opening its window, no longer waits for the embedding check (up to a minute after the computer starts); it reports "still checking" after 1.5 s.
- Verified: desktop unit tests, web server tests, typecheck, package build. The installed app was not rebuilt or reinstalled; not checked in a built desktop app.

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
- Desktop shell moved from Electron 33 (out of support) to 45.6.1 (a
  supported line); better-sqlite3 11 → 13.2.0, whose Node-API binaries ship
  in the npm package, so one binary serves Node and Electron and building
  needs no C++ compiler. Node.js 22 is now the minimum.
- Spreadsheet formulas refuse `INFO`, `CELL` and `INDIRECT`.
- KaTeX pinned to ≥ 0.19.1 (advisory GHSA-238p-pmpm-9mq7).
- An MCP server is refused up front in offline mode where only a
  workspace-bound isolation backend (bubblewrap) works, instead of failing
  later with a misleading message.

### Fixed
- A failed command's exit code was shown twice in a task's result.
- Agent plan steps stayed "not started" after a task ended; they are now
  shown as "not tracked" and never marked done without evidence.
- Project summary headings were English in the Estonian interface; the
  summary is now returned as keyed sections and the headings translated.
- Agent timeline lines written by the application (state changes, "Task
  created", "Plan with N steps", "Needs approval: …") are shown in the
  interface language; notes and tool calls stay as stored.

### Diagnostics
- `scripts/verify-runtime.mjs`: cold and warm start, load time, time to first
  output, prompt and generation speed, context use, peak memory and graphics
  memory, CPU or GPU, reasoning and tool-definition cost, and suggestions
  computed from those numbers; results are PASS, FAIL, SKIPPED or
  UNAVAILABLE; never unloads a model another program loaded.
- Two-phase memory evaluation (`--memory-eval write|read`) around an app
  restart: save, recall, update, delete, project isolation, English and
  Estonian; deterministic and model results reported apart.

### Windows build and checks
- `scripts/build-desktop.mjs` and `installers/windows/build-installer.bat`:
  build the installer on your own Windows PC without GitHub Actions; writes
  `SHA256SUMS.txt`. Fixed on the way: the Electron rebuild changed the
  database module the tests use; the bundle had 1,268 symbolic links; paths
  with spaces broke the Windows commands; newer Electron no longer fetches
  its binary at install.
- `installers/windows/check-cortexchat.bat`: checks an installed app in a
  temporary profile (self-test, start-up, idle use, real-runtime checks with
  the installed Ollama, memory evaluation, shutdown, restart) without
  touching your data; every check is PASS, FAIL, SKIPPED or UNAVAILABLE with
  a reason; shipped in the installer under `resources\tools`.
- Build launcher checks Node 22 x64, Git branch and commit, free disk and the
  download hosts; `--win` cross-builds from Linux only where Wine runs.
- `START-HERE-WINDOWS.md`: build, install and check on Windows, step by step.
- `--cortexchat-profile=<folder>` runs the desktop app with a separate data
  folder and lock.
- The installer/uninstaller test scripts refuse to run outside a throw-away
  GitHub-hosted runner.
- Fixed on the first real Windows 11 build (Node 26): pnpm compiled
  better-sqlite3 from source despite its shipped Node-API binary and failed
  without a matching C++ toolset (now `pnpm.neverBuiltDependencies`);
  Node 25+ no longer ships corepack, so pnpm is also started through
  `npx pnpm@<pinned>`; electron-builder's winCodeSign archive holds two macOS
  symbolic links Windows cannot create without administrator rights or
  Developer Mode, so the build now unpacks it itself, after the same SHA-512
  check, without them (`scripts/lib/win-code-sign.mjs`); NSIS's Estonian
  language file lacks the "Choose Users" page strings, which electron-builder's
  warnings-as-errors made fatal (`nsis.warningsAsErrors: false`; the English
  text is used on that page, the warning still printed). Regression tests in
  `apps/desktop/test/buildconfig.test.js`.
- Desktop 0.6.1, from the first installation and real-model check on the
  owner's Windows 11 PC (`docs/PHASE6-VERIFICATION.md`):
  - Thinking is decided by the application for every request
    (`decideThinking`), never left to the model's default: off for ordinary
    requests, on for substantial reasoning, always in Deep Think; bounded by
    a share of the reply budget and a time limit (45 s, Deep Think 240 s).
    Reasoning that reaches its limit without an answer is stopped and the
    model answers once more without it, with a note; a reasoning-only reply
    is never saved empty; a stop or stall is not retried.
  - Memory extraction drops a proposal that changes a code or number from
    the user's words or is written in another language than the message;
    assistant replies the user did not agree to are left out of the
    extraction excerpt (with them, the local model missed the user's own
    statements).
  - Installation check: the diagnostics step failed on every run (a
    PowerShell variable named like a switch parameter) and the check ended
    without its summary in Windows PowerShell 5.1; diagnostics notes could
    contain the user's profile path. `verify-runtime.mjs` finds the memory
    package in the installed layout.
  - `build-desktop.mjs --fast-compression` for personal beta builds.
  - Tests that built paths with `new URL().pathname` failed on Windows;
    `packages/db/src/migrate.ts` likewise.
  - The web and database test suites now pass on Windows: tests close
    their databases before deleting temporary folders, folder-watching
    tests no longer use a folder under `AppData` (refused by design), the
    provider tests no longer reach a real Ollama, a path expectation was
    corrected, and the web test timeout is 20 s. A new backup test with a
    folder junction checks on Windows that links are not followed.

- Desktop 0.6.2, the last planned personal beta before Phase 8:
  - Exact-value recall: a short question for one stored value (code,
    reference, address, URL, commit, path, command, setting, version, date,
    time or decision), in Estonian or English, is answered by the
    application from the memory that holds it — quoted, with the value as
    stored and its source — without a model call. Ambiguous values are
    shown side by side, nothing is chosen; scope, isolation, deletion,
    forgetting, history and the secret check apply as in recall. When no
    memory holds the value the model is told not to guess one
    (`packages/core/src/exactRecall.ts`, `docs/MEMORY.md`).
  - Extraction kept no ordinary Estonian statement with qwen3.5:4b: the
    model wrote each one in English and the language rule dropped it. The
    user's own quoted words are now stored instead (measured 0/4 → 4/5).
  - Start-up: a failed first check of Ollama is retried after 2 s instead
    of being kept for 15 s, the embedding model is looked for again every
    10 s instead of 30 s, and the health page says "still connecting" in
    the first 90 s instead of "unreachable".
  - Installer: source maps and TypeScript declarations are left out of the
    web bundle (about 12,900 of 31,000 files; nothing loads them at run
    time).
  - Agent on Windows (first run of the agent test suite on Windows):
    a command argument such as `/etc` or `\Windows` (absolute on the
    current drive) or `D:x` was not seen as leaving the workspace, so the
    command was not classed high impact and an earlier grant could cover it
    (security, fixed); git tools refused every repository because git
    prints `C:/…` and the drive check compared it with `C:\` (fixed).
    Link tests use a directory junction on Windows, which needs no rights.
  - Documents on Windows: the temporary folder of a parse that was stopped
    (time limit, cancel) was left behind, because Windows holds a just-ended
    process's working directory for a moment; removal now retries.
  - Found on the installed 0.6.2 and fixed in the source after that build
    (not in the 0.6.2 installer): an Estonian memory command was stored a
    second time by extraction, command words included; a code split by the
    model's rewrite lost the statement; and a reply ending in an unanswered
    question ("Is there anything…?") made the model miss the user's
    statement entirely — in the installed check neither the English nor the
    Estonian test sentence was learned. Measured after the fix on the same
    conversations: 3 of 3 each.

- Desktop 0.6.3 (personal beta), carries the extraction fixes above plus:
  - A message that was a memory command ("Remember that …", "Jäta meelde,
    et …", "Unusta …") is never a source for automatic extraction, in
    either language: the command already stored or forgot it. Before, an
    English command was stored a second time by extraction in 2 of 2 real-
    model runs (focused scenarios, qwen3.5:4b). Regression test in
    `packages/memory/src/__tests__/memorySystem.test.ts`.
  - Focused real-model scenarios (14 × 2, English and Estonian): 26 of 28
    after the fix; the two failures are one Estonian sentence for which the
    model proposes nothing (model limitation, recorded in
    `docs/PHASE6-VERIFICATION.md`).

- Desktop 0.6.4 (personal beta), reply language:
  - "tere" was answered in Dutch: the language detector already knew the
    message was Estonian, but the model was only told "reply in the
    language the user writes in". The application now decides the reply
    language (`resolveReplyLanguage`, `packages/core`, no model call) and
    gives the model an explicit rule. Order: an explicit request ("answer in
    English", "vasta eesti keeles"), an earlier request in the
    conversation, the new **Reply language** setting (Automatic / Estonian
    / English, independent of the interface language), the latest message
    when it is clear (greetings and short words in both languages are
    recognised), the conversation's established language (so "ok",
    "thanks", commands and code do not switch it), then the interface
    language. Translation requests keep the reply in the request's
    language with the translation in the target language.
  - An obvious wrong-language reply (12+ words of prose with no Estonian at
    all, or almost no English) is written again once by the same model and
    marked; never more than once. Short replies, code, quotations and
    translations are not judged.
  - Desktop: `--cortexchat-profile` naming a folder that does not exist
    now stops the app instead of opening the user's own data folder (a
    test run had opened the real profile), and a test profile's window
    title says "TEST PROFILE (…)".

### Not verified
- Nothing in this section has run on Windows; GitHub Actions is blocked by
  an account billing lock, the local launcher has run on Linux only, and a
  Linux cross-build of the installer stopped because Wine cannot run in the
  build container. No installer file exists.
- No real model was used; UI and revision checks ran against the stand-in
  model, and the new diagnostics and memory evaluation have not run against
  a real model.

## Phase 6 — desktop application, interface, localization (0.6.0)
Design system, app shell, English and Estonian throughout, desktop shell and
installer configuration, credential storage, backup and restore, folder
watching, parse and execution isolation. See `docs/PHASE6-VERIFICATION.md`.

## Phase 5 — documents, knowledge, vision, research, generated files
See `docs/PHASE5-BENCHMARKS.md`.

## Phases 1–4
Repair; hardware-aware local models; persistent memory; agent tasks with a
permission engine. See `DEVELOPMENT-ROADMAP.md`.
