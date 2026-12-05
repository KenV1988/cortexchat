# CortexChat desktop shell (Electron)

Turns the CortexChat web application and server into a Windows desktop
program (`CortexChat-Setup-<version>.exe`). Full description:
[`docs/DESKTOP.md`](../../docs/DESKTOP.md); installing:
[`docs/WINDOWS-INSTALLATION.md`](../../docs/WINDOWS-INSTALLATION.md).

## Status

Written and unit-tested; **never run, and no installer has been built.**
The installer must be built on Windows (native SQLite module) by the
[`release-windows.yml`](../../.github/workflows/release-windows.yml)
workflow, which has not had a successful run.

## Files

| File | Role |
| --- | --- |
| `main.js` | Electron main process: start-up, window, menu, tray, notifications, bridge |
| `preload.js` | The only functions the page may call (`window.cortexDesktop`) |
| `server-entry.js` | Runs the bundled Next.js server in a child process, on 127.0.0.1 |
| `lib/*.js` | Decisions as plain Node modules: ports, service ownership, readiness, restart limits, window placement, logging, Ollama, secrets, prerequisites, settings, translations, task notifications |
| `test/*.test.js` | `node --test`; no Electron needed |
| `electron-builder.yml` | NSIS installer: per user, no administrator rights, English and Estonian |

```bash
pnpm test:desktop        # from the repository root
```

## Why this directory is not part of the pnpm workspace

`pnpm-workspace.yaml` deliberately lists `apps/web` rather than `apps/*`:
installing Electron (about 100 MB) should not be a cost of every
`pnpm install`. CI installs this directory on its own with `npm install`
when building the desktop application. The shell has no runtime
dependencies; `lib/` uses Node built-ins only.

## How the installer is put together

All steps are in `scripts/build-desktop.mjs`, used by CI and by the local
Windows launcher `installers/windows/build-installer.bat`.

1. Every package and the web app are built, then
   `pnpm --filter @cortexchat/web deploy` (file copies, flat
   `node-linker=hoisted` layout) produces `dist-deploy/web`: the app with a
   real `node_modules` that has no links into the pnpm store.
2. `config/models.yaml` and `packages/db/drizzle/` are copied into the
   bundle; `main.js` points the server at them through environment
   variables. A step checks that the document, research and artifact
   packages are in the bundle.
3. `prebuild-install`, run inside the bundle's own `better-sqlite3` folder,
   fetches the published Electron build of better-sqlite3 (12.11.1 for
   Electron 42, ABI 146); if none can be downloaded it compiles with
   node-gyp (needs a C++ toolchain). Only the bundle's copy changes; the
   script then checks that the bundle loads in Electron and the workspace
   copy still loads in Node.
4. `electron-builder` packs everything into the installer. It is not
   code-signed. The installation check (`resources/tools/`) is included.

Electron is pinned to the 42 line because it is the newest major with a
published ready-made better-sqlite3 build for Windows; 43 and later would
require every builder to install Visual Studio Build Tools. Electron 42 is
older than the three majors upstream currently supports — a known
limitation, recorded in `docs/SECURITY.md`.
