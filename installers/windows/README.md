# Windows one-click installer

**To install:** download
[`install-cortexchat.bat`](https://raw.githubusercontent.com/KenV1988/cortexchat/main/installers/windows/install-cortexchat.bat)
(right-click → Save link as…), double-click it, and follow the prompts.
Windows SmartScreen may warn about an unrecognized script — click
*More info → Run anyway* (the script is ~100 lines, readable in Notepad).

What it does, in order:

1. Installs Node.js LTS via winget if missing.
2. Enables pnpm via corepack (ships with Node — nothing extra installed).
3. Downloads the latest cortexchat source from GitHub.
4. Installs dependencies and builds the app (a few minutes, once).
5. Creates a **cortexchat** shortcut on your Desktop.

**To run:** double-click the Desktop shortcut. A console window starts the
server and your browser opens http://localhost:3000. Keep the console
window open while using the app. For the installed-app experience, click
the install icon in Chrome/Edge's address bar (see `docs/RUNNING.md`).

**Your data is safe across reinstalls:** chats and memory live in
`%LOCALAPPDATA%\cortexchat-data\`, which the installer never touches. The
app itself lives in `%LOCALAPPDATA%\cortexchat\`.

**To uninstall:** delete `%LOCALAPPDATA%\cortexchat`, optionally
`%LOCALAPPDATA%\cortexchat-data` (your chats), and the Desktop shortcut.
Nothing else is touched — no registry entries, no services.

**Optional (recommended) after install:**
- [Ollama](https://ollama.com) for free local models. Then open
  http://localhost:3000/setup in cortexchat: it detects this PC's memory
  and graphics card, shows which models fit, and downloads the one you
  choose (nothing is downloaded before you confirm).
- A free [OpenRouter key](https://openrouter.ai/keys) in
  `%LOCALAPPDATA%\cortexchat\.env` for the big free cloud models — or
  `CORTEXCHAT_LOCAL_ONLY=true` in the same file to keep everything on
  this PC.

cortexchat only answers on this PC (`localhost`). To use it from a phone
or another computer, see `docs/SECURITY.md` ("Turning on network access").

## Documents, pictures and research on Windows

- Uploaded documents, pictures and generated files are kept in
  `%LOCALAPPDATA%\cortexchat-data`, beside the database. Nothing is
  written elsewhere, and an approved folder is only ever read.
- Text recognition (OCR, Estonian and English) is installed with the app;
  it needs no separate program and downloads nothing when a file is read.
- Internet research is off until a search service is set in
  `%LOCALAPPDATA%\cortexchat\.env` (`CORTEXCHAT_SEARXNG_URL` or
  `BRAVE_SEARCH_API_KEY`) and cortexchat is restarted; each run is then
  confirmed by you.
- With `CORTEXCHAT_LOCAL_ONLY=true` or Private offline mode, an agent task
  cannot start programs at all on Windows: Windows offers cortexchat no
  way to start a program without network access. Reading, searching and
  editing files still work.

How to use these: `docs/RUNNING.md` ("Documents, pictures and files",
"Internet research").

> Status: none of this was run on a Windows PC. File reading, OCR and file
> generation were exercised on Linux only (`docs/PHASE5-BENCHMARKS.md`).
> Opening the generated Word, Excel and PowerPoint files in Microsoft
> Office is a manual check.

## Checking this PC

Two scripts report what cortexchat finds on your computer. Neither needs
administrator rights, downloads anything or changes a setting; each runs
one model at a time. The reports contain no user name, computer name,
paths, keys or chat text.

**Diagnostics and benchmark** — double-click `diagnose-cortexchat.bat`, or
from the install folder (`%LOCALAPPDATA%\cortexchat`):

```
powershell -NoProfile -ExecutionPolicy Bypass -File installers\windows\cortexchat-diagnostics.ps1
```

It lists the CPU, memory, graphics cards, Ollama version and installed
models, runs a short benchmark of the smallest installed model (skipped if
it would not fit in free memory) and writes `cortexchat-diagnostics.txt`
and `cortexchat-diagnostics.json`. Options: `-SkipBenchmark`,
`-Model name`, `-MaxModels 2`, `-OutDir path`.

**Real-runtime verification** — start Ollama and cortexchat, then
double-click `verify-cortexchat.bat`, or:

```
node scripts\verify-runtime.mjs --app http://localhost:3000
```

It checks with real model calls the behaviour cortexchat relies on
(context size, streaming, stop, unload, memory figures) and writes
`cortexchat-verify-report.json`.

> Status: both scripts were written without access to a Windows PC or a
> real Ollama. The verification script was run against a stand-in only;
> the PowerShell script has not been executed at all. If either stops with
> an error, the error text is what is needed to fix it.


## Desktop application

There is also an installer-based desktop application (one window, no
terminal). See [`docs/WINDOWS-INSTALLATION.md`](../../docs/WINDOWS-INSTALLATION.md)
and [`docs/DESKTOP.md`](../../docs/DESKTOP.md). It has not been built or
run yet; the scripts in this folder remain the tested way to run
CortexChat from a folder.

## Diagnostics: added checks

`diagnose-cortexchat.bat` now also reports, without changing anything:
the installed desktop application (version, signature, uninstaller entry),
its running processes and memory, console windows left visible, which
Ollama processes it started, tray and start-up settings, the names (never
values) of keys in secure storage or still in the plain settings file,
whether Windows Sandbox, WSL or Docker are present, and whether the
running application refuses Windows-specific path forms.

Two checks run only when asked for:

| Switch | Does |
| --- | --- |
| `-Backup` | Makes one backup through the application, verifies it and asks for a restore preview. Nothing is restored |
| `-ProcessTest` | Starts one harmless hidden process with a child and ends the tree |

For the desktop application add `-AppUrl http://127.0.0.1:31700`.

These additions have never been executed: no PowerShell was available
where they were written.
