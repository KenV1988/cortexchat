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

1. CI builds every package and the web app, then
   `pnpm --filter @cortexchat/web deploy` produces `dist-deploy/web`: the
   app with a real, symlink-free `node_modules`.
2. `config/models.yaml` and `packages/db/drizzle/` are copied into the
   bundle; `main.js` points the server at them through environment
   variables. A step checks that the document, research and artifact
   packages and the text-recognition language data are in the bundle.
3. `@electron/rebuild` recompiles `better-sqlite3` for Electron.
4. `electron-builder` packs everything into the installer. It is not
   code-signed.
