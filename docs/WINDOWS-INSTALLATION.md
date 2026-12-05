# Installing on Windows

There are two ways to run CortexChat on Windows 10 or 11.

| | Desktop application | Folder installation (`.bat`) |
| --- | --- | --- |
| What you get | `CortexChat-Setup-<version>.exe`, a Start menu entry, one window | The repository folder, started by `start-cortexchat.bat`, used in your browser |
| Needs Node.js | No (included) | Yes |
| Status | **Installer configuration and Windows checks written; no installer has been built or run yet (GitHub Actions locked)** | Described in [`installers/windows/README.md`](../installers/windows/README.md) |

Neither includes an AI model. Models are chosen and downloaded inside the
application, with the size shown and a confirmation each time.

## Getting the installer

There are two ways to get `CortexChat-Setup-<version>.exe`. Both run the
same build script (`scripts/build-desktop.mjs`).

### A. Build it on your own Windows computer (no GitHub Actions needed)

What you need once (no administrator rights for CortexChat itself):

- [Node.js 22 LTS](https://nodejs.org), the **x64** installer from
  nodejs.org (22 is the minimum). pnpm is taken from PATH, from Node's own
  `corepack` (Node 22–24), or through `npx pnpm@<pinned version>` (Node 25
  and newer, which no longer ship corepack); nothing to install.
- About 6 GB of free disk space and an internet connection for the first
  build (it downloads packages from registry.npmjs.org and Electron from
  github.com; the launcher checks both can be reached).
- [Git](https://git-scm.com) is optional (Code -> Download ZIP works too);
  with Git the launcher shows the branch and commit it builds.
- **No C++ compiler and no Visual Studio Build Tools.**

Then:

1. Download the repository (Code -> Download ZIP and unpack it, or
   `git clone`), on the branch you want.
2. Double-click `installers\windows\build-installer.bat`.

It checks Node.js (22 or newer, x64), pnpm, free disk space and the two
download hosts, installs the dependencies, builds the packages and the web
application, makes the self-contained bundle, checks that the bundle holds
the Windows binary of the database module and that it loads in Electron
**and** that the workspace copy still loads in Node, builds the installer and writes `SHA256SUMS.txt`. At the end it
prints the installer's path, size and SHA-256 and opens the folder
(`apps\desktop\dist`). It changes nothing outside the repository folder:
it does not touch an installed CortexChat, its data, or any Windows setting.

The same from a terminal: `node scripts\build-desktop.mjs`
(`--skip-install` to reuse installed dependencies;
`--fast-compression` for a personal beta build: 7-Zip level 3 instead of 9,
measured 38 s instead of 216 s for the compression and about 100 MB larger
installer; integrity checks unchanged. Release builds use the default).

The desktop shell is Electron 45.6.1 (a supported line). The database
module, better-sqlite3 13.2.0, uses Node-API and ships its ready-made
binaries for every platform inside the npm package
(`prebuilds/win32-x64.node`), so the same file loads in Node and in
Electron: nothing is downloaded or compiled for Electron.

Building the Windows installer on Linux (`node scripts/build-desktop.mjs
--win`) needs a working Wine, because electron-builder uses it to write the
program's icon and version and to create the uninstaller. In the cloud
build container used for development Wine could not run, so **no installer
was produced there**; the script now stops early with that message.

**Status:** the script has run on Linux (unpacked application on Electron
45.6.1, see `PHASE6-VERIFICATION.md`); it has **not yet been run on
Windows** and no installer file exists yet.

### B. GitHub Actions

1. GitHub -> **Actions** -> **Windows desktop verification** -> **Run
   workflow**, on the branch you want (a push whose commit message contains
   `[win-ci]` starts it too). It builds the installer, then installs, upgrades
   and uninstalls it on separate throw-away Windows machines and runs the
   app with a real Ollama and a small model.
2. When the run finishes, download `CortexChat-Setup-<version>-unsigned-dev`
   from the run's page. It contains `CortexChat-Setup-<version>.exe`,
   `SHA256SUMS.txt` and this page.

**No run has succeeded yet.** On 2026-12-05 GitHub refused to start the jobs
because the account is locked for a billing issue (Settings -> Billing and
plans on github.com).

### Checking the file

```powershell
Get-FileHash .\CortexChat-Setup-0.6.0.exe -Algorithm SHA256
```

The hash must equal the one in `SHA256SUMS.txt`.

This is an **unsigned development build**, not a release. Nothing is
published by either way.

### System requirements

- Windows 10 or 11, 64-bit (x64). Windows 11 is the main target.
- About 1 GB of disk for the program, plus your models (0.4–20 GB each).
- 8 GB of memory is enough for small models; more allows larger ones. No
  graphics card is required.
- [Ollama](https://ollama.com) for local models (see below).

## What the installer does

- Installs for the current user, **without administrator rights**, by
  default under `%LOCALAPPDATA%\Programs\CortexChat`. The folder can be
  changed.
- Language of the installer: English or Estonian.
- Shows the licence (MIT).
- Creates a Start menu entry, and a desktop shortcut if the box on the
  "desktop shortcut" page is ticked (it is by default). An upgrade keeps your
  earlier choice. A silent install (`/S`) creates one unless started with
  `--no-desktop-shortcut`.
- Installing a newer version over an older one replaces the program and
  keeps your data.
- Registers an uninstaller under Settings → Apps.

### The SmartScreen warning

The installer is **not code-signed**: no signing certificate exists for
this project. Windows will therefore show "Windows protected your PC".
Choose **More info → Run anyway** only if you built the installer yourself
or downloaded it from this repository's own Actions run. A signature would
need a purchased certificate; that has not been done and is not claimed.

## Ollama

CortexChat uses [Ollama](https://ollama.com) to run models on your
computer. The installer does not include or install it.

- Already installed and running: CortexChat uses it and never stops it.
- Installed but not running: CortexChat starts it hidden and stops it
  again when CortexChat exits.
- Not installed: CortexChat opens and its first-run page tells you how to
  get it. Chat works after a model has been installed.

## Your data

Everything you create is in `%APPDATA%\CortexChat`: conversations,
memories, documents, generated files, backups, settings.

- **Uninstalling does not delete it.** Installing again finds it.
- To delete data, use the data section of Settings inside the application,
  or remove that folder yourself after uninstalling. The uninstaller never
  offers to do it, so it cannot happen by a misclick.
- Make a backup before upgrading ([`BACKUP-RESTORE.md`](BACKUP-RESTORE.md)).

## Checking an installation

### The installation check (safe on the computer you use)

After installing, double-click
`%LOCALAPPDATA%\Programs\CortexChat\resources\tools\check-cortexchat.bat`
(or `installers\windows\check-cortexchat.bat` in the repository). It:

- runs everything in a **new, empty temporary profile** that is deleted at
  the end; your own conversations, memories, documents, settings and keys
  are never opened, and your own CortexChat can stay open;
- runs the built-in self-test twice (window with renderer sandbox and
  context isolation, menu, tray, backend, Windows secure storage written in
  one start, read back in the next, then removed);
- starts CortexChat in that profile and measures start-up time, memory and
  processor use while idle;
- if Ollama is running: Ollama, installed models with measurements (cold
  start when the model was not already loaded, warm start, time to first
  output, prompt and generation speed, context use, memory and graphics
  memory, CPU or GPU, cost of reasoning and of tool definitions), a reply,
  streaming, cancellation, embeddings, a document round trip (OCR when
  available), memory, a project, a Word and an Excel file, one small
  read-only agent task, and the first half of a memory evaluation (save,
  recall in a new conversation, update, delete, project isolation, English
  and Estonian);
- runs the diagnostics below against it;
- closes CortexChat normally and checks that it ended, released its port,
  and left an Ollama that was already running still running;
- starts it again in the same temporary profile and checks what survived
  the restart (memories, project decision, conversations, a deleted memory
  staying deleted, memories extracted from ordinary sentences), then closes
  it again.

Every result is **PASS**, **FAIL**, **SKIPPED** (not asked for or not
applicable) or **UNAVAILABLE** (cannot be checked on this computer, for
example Ollama not running), with the reason. Model-dependent results are
marked apart from what the application itself guarantees. The summary ends
with suggestions for this computer (context size, smaller model, reasoning,
keep-alive, background work) computed from the measurements; nothing is
changed. It never unloads a model another program had loaded. Optional:
`-Model <name>` tests one installed model.

It never installs, upgrades or uninstalls anything, never downloads a
model, changes no Windows setting and needs no administrator rights. It
writes `cortexchat-check.txt`, `cortexchat-check.json`,
`cortexchat-verify-report.json` and
`cortexchat-verify-report-after-restart.json` to a `CortexChat-check`
folder on your desktop; they contain no user name,
computer name, paths, keys or conversation text. **It has not yet been run
on Windows.**

### Diagnostics only

Automatic part (needs no administrator rights, changes nothing unless you
add the two opt-in switches):

```bat
installers\windows\diagnose-cortexchat.bat -AppUrl http://127.0.0.1:31700
installers\windows\diagnose-cortexchat.bat -AppUrl http://127.0.0.1:31700 -Backup -ProcessTest
```

It reports: the installed version and whether it is signed, the
uninstaller entry, running processes and their memory, console windows
left visible (there should be none), which Ollama processes CortexChat
started, tray and start-up settings, which keys are in secure storage
(names only), whether Windows Sandbox, WSL or Docker are present, whether
the application refuses Windows-specific path forms, and — with the
switches — a backup with verification and the ending of a process tree.
With a model installed it also runs a real reply and measures it.

By hand (a script cannot see these):

1. Run the installer; no administrator prompt appears.
2. Start CortexChat from the Start menu; no console window flashes.
3. Start it a second time: the first window comes forward.
4. First-run page: language, hardware, runtime, model, a test reply.
5. Attach a file with the paper-clip (native dialog) and by dragging.
6. Paste a picture from the clipboard into the message box.
7. Save a generated file to a folder of your choice; saving over an
   existing file asks first.
8. Settings: store an API key; restart; it is still set and is not in
   `.env` or in the log.
9. Switch on the tray icon and "keep running when closed"; close the
   window; reopen from the tray; choose Exit.
10. Exit while Ollama was started by CortexChat: Ollama ends. Exit while
    Ollama was already running before: Ollama keeps running.
11. Put the computer to sleep and wake it: the application answers.
12. Install a newer build over this one: conversations are still there.
13. Uninstall: `%APPDATA%\CortexChat` is still there.

The automatic checks the GitHub workflow runs are in
`scripts/verify-windows/`. **Do not run those scripts on a computer you use:**
they install and uninstall CortexChat. On your own PC, use the steps above.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Windows protected your PC" | Expected for the unsigned build; see above |
| The window stays on "starting" | Open the log folder (Help → Open log folder) and look at the newest file; a port or database problem is named there |
| "Local AI not running" in the status bar | Start Ollama yourself, or install it if missing; CortexChat starts an installed Ollama on its own unless that was switched off |
| A model is listed but replies fail | The model may not fit in free memory; the Models page shows the fit and offers a smaller one |
| A start-up warning says a stored key could not be read | It was encrypted under another Windows account or computer; enter it again in Settings |
| Anything else | Run the diagnostics script above and keep its two report files; they contain no names, paths, keys or conversation text |

## Not verified

No part of this document has been observed on Windows: no installer has
been built on Windows, the application was not started there, and neither
the build launcher, the installation check nor the diagnostics script has
been executed on Windows. The desktop app itself has run on Linux — see
`PHASE6-VERIFICATION.md`.
