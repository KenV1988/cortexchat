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
| WINDOWS RELEASE CANDIDATE | An installer built on Windows; installs, starts, upgrades, uninstalls keeping data; self-test incl. DPAPI passes on Windows | **Not reached** — no installer has been built on Windows (GitHub Actions blocked by a billing lock; the local launcher has not been run on Windows) |
| PERSONAL BETA | Release candidate + real Ollama checks (`check-cortexchat.bat`) pass on the owner's Windows 11 PC; a week of daily use without data loss | Not reached |
| LOCAL PRODUCTION RELEASE | Beta + signed installer, release notes, known limitations accepted | Not reached |

There is **no installer file** and no download link at this time.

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
| Projects workspace and isolation | Verified (tests, browser, stand-in) | Summary headings English (known) |
| Agents UI, approvals, revoke | Verified (browser, stand-in) | Pause/resume not clicked in a browser; no real model drove a task |
| Research UI, offline enforcement | Verified (stand-in web) | No real website or search service contacted |
| Artifact permission classification | Verified (tests) | `artifact_create` needs no approval: adds a new file to the app store only |
| Conversational artifact revision | Verified (tests, stand-in) | Regeneration from a specification, not native editing |
| Exact data analysis, finance tools | Verified (tests, benchmark) | |
| Parser limits (worker, time, size, memory) | Verified (Linux) | Memory limit not applied under a global `NODE_OPTIONS` heap flag; reported |
| Execution isolation | Partial | bubblewrap verified on Linux; container backend not run (no Docker daemon); Windows: ordinary process, stated as "not a sandbox" |
| Folder sync (approved folders, on request and watching) | Verified (tests) | Windows file events unverified |
| Backup / restore / scheduled backups | Verified (tests with isolated fixtures: byte-for-byte restore, interrupted restore rollback, zip-slip refusal, secrets excluded) | Not run on Windows |
| Secure credentials (DPAPI) | Unverified | Linux without keyring correctly refuses; Windows not run |
| Localization EN/ET | Verified (i18n key-parity tests, screenshots) | Some server-written strings remain English (known) |
| Accessibility | Partial | Keyboard focus, labels, contrast by hand; no screen reader, no automated scan |
| Keyboard shortcuts | Verified (tests) | |
| Tray, start with Windows | Verified on Linux (tray only) / Unverified on Windows | |
| Start-up / shutdown lifecycle, single instance, port conflicts, Ollama ownership | Verified (desktop unit tests, Linux Electron self-test) | Windows unverified |
| Resource monitoring in Settings | Implemented; shown from `GET /api/system` | Pre-flight checks, not OS caps; figures not checked against Windows Task Manager |
| Data preservation (additive migrations, uninstall keeps data) | Verified (migrations, tests) / Unverified (uninstaller) | |
| Local Windows build launcher | Verified on Linux (`--dir`) | Not run on Windows |
| Non-destructive installation check | Written | Never executed (PowerShell unavailable here) |
| Code signing | Not implemented | Needs a purchased certificate |
| Automatic updates | Not implemented | Installing a newer build over an older one keeps data |
| Image generation, speech, Android, remote MCP, extra providers, hosting, multi-user, billing | Deferred | Feature freeze for this release |

## Before calling a build a Windows release candidate

1. Build the installer on Windows: `installers\windows\build-installer.bat`.
2. Compare the printed SHA-256 with `SHA256SUMS.txt`.
3. Install it (per-user, no administrator prompt expected).
4. Run `resources\tools\check-cortexchat.bat` from the installation folder;
   keep `cortexchat-check.json`.
5. Do the hand checks in `WINDOWS-INSTALLATION.md` ("By hand").
