# Desktop application

CortexChat as an ordinary Windows program: one window, no terminal, its
own services started and stopped for you. The code is `apps/desktop`
(Electron). It is a shell around the same web application and server that
`pnpm start` runs — nothing in `apps/web` or `packages/*` depends on it,
so the server can still be deployed on its own.

**Status: written and unit-tested, never run.** No Electron and no Windows
machine were available where this was built. The decision logic
(`apps/desktop/lib`) has 36 automated tests that run without Electron; the
Electron wiring in `main.js` and `preload.js` has only been syntax-checked.
See "Not verified" at the end.

## What happens when it starts

1. Only one copy runs per user; starting it again brings the window forward.
2. Checks: the application files are present, the data folder is writable,
   the disk is not nearly full (under 500 MB free stops the start, to
   protect the database; under 2 GB warns), free memory (under 1 GB warns),
   and the configuration is usable (network access without a 12-character
   password, or an invalid runtime address, is reported instead of crashing).
3. Ollama: if it already answers on `127.0.0.1:11434`, it is used and left
   alone. If it is installed but not running, CortexChat starts
   `ollama serve` hidden and records that it owns that process. If it is
   not installed, the application opens anyway and the first-run page
   explains what to do. A runtime at another address is never started or
   stopped from here.
4. The backend is started hidden on a free local port — 31700, or the next
   free one — bound to `127.0.0.1` only.
5. The window opens only when `/api/health` reports a working database,
   and only after confirming that the answer comes from the process just
   started (a per-start token), not from another program on that port.
6. While running, an unexpected exit of the backend is followed by a
   restart: at most three in five minutes, with growing delays. After that
   an error window is shown instead of restarting forever.

On exit the backend is asked to finish and close; if it has not within
five seconds its process tree is ended. Ollama is stopped **only if this
run of CortexChat started it**. A record left by a run that crashed is
discarded, never used to end a process by its number.

Start-up errors are shown in Estonian or English with three choices: try
again, open the log folder, quit. Each says that conversations, memories
and documents were not changed.

## Window

Position, size, maximised and full-screen state are remembered and fitted
to the screens present at the next start (a window saved on a monitor that
is gone comes back onto a visible one). Minimum size 720 × 520.

The page runs with context isolation, without Node, in Chromium's renderer
sandbox. That sandbox concerns the page; it says nothing about programs an
agent task starts ([`EXECUTION-ISOLATION.md`](EXECUTION-ISOLATION.md)).
The window shows the application's own address only; any other link opens
in the system browser. Permission requests from the page are refused,
except clipboard and full screen — and the microphone once dictation has
been switched on. The camera is always refused.

## What the page can ask the operating system for

Exactly the functions in `apps/desktop/preload.js`, typed in
`apps/web/lib/client/desktop.ts`. Interface code calls `desktop()` and
gets `null` in an ordinary browser, so nothing native is attempted there.

| Function | Does |
| --- | --- |
| `chooseFiles`, `chooseFolder` | Native dialogs; return what the user picked |
| `exportArtifact(id, name)` | Saves a generated file where the user chooses in a native save dialog. The dialog is the approval for that location, including replacing an existing file |
| `secrets.status / set / remove` | Secure storage of keys (below). Values are never returned |
| `getSettings / updateSettings` | Tray, start with Windows, notifications, Ollama management, dictation, language |
| `notify` | A native notification, only when notifications are on |
| `showLogFolder`, `version`, `services`, `restartBackend`, `onCommand` | Log folder, version, service state, restart, menu and tray commands |

Every call is accepted only from the application's own page in the main
window.

## Tray, background, start-up — all off by default

| Setting | Effect |
| --- | --- |
| Tray icon | Menu: Open, New conversation, the number of active tasks, Pause background processing, Exit |
| Keep running when the window is closed | Needs the tray icon. The first time the window is closed this way a message explains it and how to exit |
| Start with Windows | Registers the installed application to start at sign-in |
| Notifications | A task finished, failed, was interrupted, or is waiting for permission |

Without these, closing the window exits the application and stops what it
started. The shell contacts the backend periodically (every 10 seconds)
only while the tray icon or notifications are on. "Pause background
processing" is the same switch as in Settings (`POST
/api/system/background`); it does not stop a reply in progress.

## Keys and passwords

In the desktop application, keys are encrypted by the operating system
through Electron `safeStorage` — DPAPI on Windows, Keychain on macOS, the
desktop keyring on Linux — and kept as ciphertext in `secrets.json` in the
data folder. They are decrypted in the main process and given to the
backend as environment variables of that one process. They are not stored
in the database, not sent to the page, and not written to the log.

- Covered: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`,
  `BRAVE_SEARCH_API_KEY`, `CORTEXCHAT_ACCESS_PASSWORD`, `SESSION_SECRET`.
- Provider and search keys take effect at once; the access password and
  session secret at the next start.
- `GET /api/secrets` reports where keys are kept and which are set —
  never a value. `POST /api/secrets` is accepted only from the desktop
  shell (it presents the token it started the backend with).
- If keys are found in the `.env` file in the data folder, the application
  offers once to move them: each is stored, read back and compared, and
  only then blanked in the file. On any failure the file is left as it was.

**What this protects against:** another Windows account reading the file,
and a copy of the file on another computer. **What it does not:** a program
running as you can ask Windows to decrypt it, as CortexChat does. On Linux
without a keyring Electron can only obfuscate; CortexChat treats that as
"not available" and refuses to store keys there.

**Without the desktop application** (`pnpm start`, the `.bat` install,
Docker) keys stay in `.env`, readable by anything running as the same
user. Restrict the file's permissions; the interface cannot set keys there.

## Logs

`logs/cortexchat.log` in the data folder, 2 MB per file, three files kept.
Output of the backend and of an Ollama this application started goes
there. Before a line is written, values of stored keys, anything shaped
like a key or token, `NAME=value` pairs whose name contains KEY, SECRET,
PASSWORD or TOKEN, credentials in addresses, and the home folder path are
removed. This is pattern-based: an unusual secret printed by another
program could get through. Help → Open log folder.

## Data folder

`%APPDATA%\CortexChat` on Windows: the database, generated files,
backups, `secrets.json`, `desktop-settings.json`, `window-state.json`,
`services.json`, `logs`, and an optional `.env` for settings. Updating or
uninstalling does not touch it.

## Building and versions

The shell runs on **Electron 45.6.1** (a supported line) with
**better-sqlite3 13.2.0**, which uses Node-API and ships its binaries for
every platform in the npm package: the same binary loads in Node and in
Electron, and building needs no C++ compiler. `scripts/build-desktop.mjs`
builds it (CI and the local Windows launcher); it checks that the bundle
holds the target's binary and no compiled copy, loads it in Electron (when
building for this computer's system) and loads the workspace copy in Node.
`apps/desktop/README.md` lists the steps. `--cortexchat-profile=<existing absolute folder>` starts the app with
a separate data folder and its own single-instance lock; the installation
check uses it so it never touches the user's data.

## Tests

```bash
pnpm test:desktop     # 40 tests, plain Node, no Electron
```

They cover port choice, service ownership, readiness, restart limits,
window placement, log redaction, Ollama decisions, secret storage and
`.env` migration (with a stand-in cipher), prerequisite checks, shell
settings, translations (same keys in both languages) and task
notifications. The service manager is tested against real child processes
(a stand-in backend), including a process that ignores the request to stop.

## Not verified

- The application has never been started: window, menus, tray,
  notifications, dialogs, single-instance behaviour, start with Windows.
- `safeStorage` / DPAPI with real encryption (tests use a stand-in cipher).
- Starting and stopping a real Ollama; `taskkill` on Windows.
- That no console window appears (it is requested with `windowsHide`).
- Behaviour after sleep, and upgrade over an earlier version.

`installers/windows/cortexchat-diagnostics.ps1` reports the scriptable
part of this on a real computer; [`WINDOWS-INSTALLATION.md`](WINDOWS-INSTALLATION.md)
has the manual checklist.
