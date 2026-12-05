# Release readiness checklist

Where each release-relevant capability stands, and which release gate the
project has reached. Updated 2026-12-05. Evidence for every "verified" is
in `PHASE6-VERIFICATION.md` (Phase 6 and Phase 7 sections).

Classifications:

- **Verified** — implemented and run; where it says *Linux* it ran in the
  Linux build environment, and *stand-in* means against
  `mock-ollama.mjs` / `mock-web.mjs` (no evidence about a model or the web).
- **Unverified** — implemented, never run where it matters (mostly: Windows).
- **Partial** — part is implemented.
- **Not implemented**, **Deferred** (later phase by decision), **Blocked**.

## Release gate

| Gate | Requirement | Status |
| --- | --- | --- |
| DEVELOPMENT BUILD | Builds, all automated checks pass on Linux | **Reached** |
| WINDOWS RELEASE CANDIDATE | An installer generated and validated for controlled testing; installs, starts, upgrades, uninstalls keeping data; self-test incl. DPAPI passes on Windows | **Not reached** — no installer exists. GitHub Actions is blocked by a billing lock; a Linux cross-build needs a working Wine, which cannot run in the cloud build container; the local launcher has not been run on Windows. Next step: `installers\windows\build-installer.bat` on a Windows PC (`START-HERE-WINDOWS.md`) |
| PERSONAL BETA | Release candidate + real Ollama checks (`check-cortexchat.bat`) pass on the owner's Windows 11 PC; a week of daily use without data loss | Not reached |
| LOCAL PRODUCTION RELEASE | Beta + signed installer, release notes, known limitations accepted | Not reached |

An **unsigned installer built on the owner's PC** exists locally
(`CortexChat-Setup-0.6.0.exe`, SHA-256 in `PHASE6-VERIFICATION.md`); it is
not published and there is no download link. It has not been installed yet.

## Capabilities

| Area | Status | Notes |
| --- | --- | --- |
| Chat, streaming, stop, partial replies kept | Verified (Linux, stand-in) | Real model: unverified |
| Math rendering | Verified (Linux, browser) | KaTeX with `trust` off |
| Automatic titles | Verified (tests) | Deterministic; no model titles |
| Long conversations | Verified (Linux, dev-server measurement) | Windowed above 40 messages |
| Copy controls | Verified (browser incl. fallback) | Desktop clipboard permission present in `main.js`; not run in Electron on Windows |
| Branching, edit with versions, export/import of conversations | Verified (tests) | |
| Memory Center, provenance labels, supplied-per-reply | Verified (tests, browser, stand-in) | Real extraction quality unverified |
| Projects workspace and isolation | Verified (tests, browser, stand-in) | Summary headings translated (keyed sections; stored text unchanged) |
| Agents UI, approvals, revoke | Verified (browser, stand-in) | Plan steps not tracked one by one are shown as "Not tracked" after the task ends, never as done; Pause and Resume clicked in a browser (built app, stand-in model): passed; no real model drove a task |
| Research UI, offline enforcement | Verified (stand-in web) | No real website or search service contacted |
| Artifact permission classification | Verified (tests) | `artifact_create` needs no approval: adds a new file to the app store only |
| Conversational artifact revision | Verified (tests, stand-in) | Regeneration from a specification, not native editing |
| Exact data analysis, finance tools | Verified (tests, benchmark) | |
| Parser limits (worker, time, size, memory) | Verified (Linux) | Memory limit not applied under a global `NODE_OPTIONS` heap flag; reported |
| Execution isolation | Partial | bubblewrap verified on Linux; container backend not run (no Docker daemon); Windows: ordinary process, stated as "not a sandbox" |
| Folder sync (approved folders, on request and watching) | Verified (tests) | Windows file events unverified |
| Backup / restore / scheduled backups | Verified (tests with isolated fixtures: byte-for-byte restore, interrupted restore rollback, zip-slip refusal, secrets excluded) | Not run on Windows |
| Secure credentials (DPAPI) | Verified on Windows 11 (installation check self-test: written in one start, read back in the next, removed) | |
| Localization EN/ET | Verified (i18n key-parity tests, screenshots) | App-written agent timeline lines translated in the interface; notes, tool calls and errors' technical detail stay as stored (English) |
| Accessibility | Partial | Keyboard focus, labels, contrast by hand; no screen reader, no automated scan |
| Keyboard shortcuts | Verified (tests) | |
| Tray, start with Windows | Verified on Linux (tray only) / Unverified on Windows | |
| Start-up / shutdown lifecycle, single instance, port conflicts, Ollama ownership | Verified (desktop unit tests, Linux Electron self-test) | Windows unverified |
| Resource monitoring in Settings | Implemented; shown from `GET /api/system` | Pre-flight checks, not OS caps; figures not checked against Windows Task Manager |
| Data preservation (additive migrations, uninstall keeps data) | Verified (migrations, tests) / Unverified (uninstaller) | |
| Local Windows build launcher | Run on Windows 11 (owner's PC, Node 26), 2026-12-05 | Four Windows defects fixed (pnpm without corepack, better-sqlite3 compile, winCodeSign symbolic links, NSIS Estonian warning); steps 1–7 ran in the launcher, step 8 was repeated alone; one end-to-end launcher run with all fixes still to do (`PHASE6-VERIFICATION.md`) |
| Supported Electron (45.6.1) with better-sqlite3 13.2.0 (Node-API) | Verified on Linux (tests, packaged self-test) | Windows unverified |
| Windows cross-build from Linux | Blocked | Needs a working Wine; Wine aborts at start in the cloud container |
| Real-model performance diagnostics (`verify-runtime.mjs`) | Run on Windows 11 with Ollama 0.40.21 and `qwen3.5:4b`, 2026-12-05 | Thinking check fails by design: it calls the model with its default, which reasons on every question; the app no longer does (`PHASE6-VERIFICATION.md`) |
| Practical memory evaluation (two halves around a restart) | Run on Windows 11, 2026-12-05: all deterministic checks pass | Model checks: the Estonian project code is paraphrased by the 4B model (memory supplied verbatim); ordinary-sentence extraction weak with this model — two extraction defects fixed in 0.6.1 |
| Non-destructive installation check (PASS/FAIL/SKIPPED/UNAVAILABLE) | Executed on Windows 11 (0.6.0), 38.5 min | Two script defects found and fixed in 0.6.1 (diagnostics step, summary in PowerShell 5.1) |
| Code signing | Not implemented | Needs a purchased certificate |
| Automatic updates | Not implemented | Installing a newer build over an older one keeps data |
| Image generation, speech, Android, remote MCP, extra providers, hosting, multi-user, billing | Deferred | Feature freeze for this release |

## Release security gates

| Gate | Status |
| --- | --- |
| Supported Electron line | Electron 45.6.1 — verified on Linux; Windows unverified |
| Native module ABI | better-sqlite3 13 uses Node-API: one binary for Node and Electron; build checks the bundled `win32-x64` binary and loads it in Electron (host only) |
| Renderer sandbox, context isolation, no Node integration | Verified (packaged self-test, Linux; installation check on Windows 11, 2026-12-05) |
| IPC surface | Reviewed (sender checks, preload bridge — `SECURITY.md` release audit); not covered by an automated test |
| Localhost binding, password for network access, Origin/Host checks | Verified (policy unit tests) |
| Offline / local-only mode | Verified (tests, stand-in web); application policy, not a firewall |
| Agent permissions and workspace guard | Verified (tests, agent benchmark); Windows program execution has no OS isolation and is not a sandbox |
| Secrets (`.env`, Windows DPAPI) | Linux refusal verified; DPAPI unverified on Windows |
| Temporary-profile isolation of the check script | Executed on Windows 11; the owner's data folder was not opened |
| Backup integrity | Verified (tests) |
| Data-preserving install, upgrade, uninstall | Additive migrations verified; installer upgrade/uninstall unverified |

## Before calling a build a Windows release candidate

1. Build the installer on Windows: `installers\windows\build-installer.bat`.
2. Compare the printed SHA-256 with `SHA256SUMS.txt`.
3. Install it (per-user, no administrator prompt expected).
4. Run `resources\tools\check-cortexchat.bat` from the installation folder;
   keep `cortexchat-check.json`.
5. Do the hand checks in `WINDOWS-INSTALLATION.md` ("By hand").
