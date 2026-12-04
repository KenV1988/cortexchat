# Installing on Windows

There are two ways to run CortexChat on Windows 10 or 11.

| | Desktop application | Folder installation (`.bat`) |
| --- | --- | --- |
| What you get | `CortexChat-Setup-<version>.exe`, a Start menu entry, one window | The repository folder, started by `start-cortexchat.bat`, used in your browser |
| Needs Node.js | No (included) | Yes |
| Status | **Installer configuration written; no installer has been built or run yet** | Described in [`installers/windows/README.md`](../installers/windows/README.md) |

Neither includes an AI model. Models are chosen and downloaded inside the
application, with the size shown and a confirmation each time.

## Getting the installer

The installer can only be built on Windows (it contains a native database
module). It is built by GitHub Actions:

1. GitHub → **Actions** → **Windows installer** → **Run workflow**, on the
   branch you want.
2. When the run finishes, download `cortexchat-windows-installer` from the
   run's page. It contains `CortexChat-Setup-<version>.exe`.

Nothing is published by a manual run. Only pushing a version tag
(`v0.6.0`) attaches the installer to a GitHub release.

**This workflow has not had a successful run.** Until it has, there is no
installer, and nothing below about the installer has been observed.

## What the installer does

- Installs for the current user, **without administrator rights**, by
  default under `%LOCALAPPDATA%\Programs\CortexChat`. The folder can be
  changed.
- Language of the installer: English or Estonian.
- Shows the licence (MIT).
- Creates a Start menu entry and a desktop shortcut. The installer has no
  checkbox for the desktop shortcut; delete it if you do not want it.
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

There is also a **Windows verification** workflow (Actions → Windows
verification → Run workflow) that builds, runs every test and starts the
server on a Windows machine. It has not been run yet either.

## Not verified

No part of this document has been observed on Windows: the installer was
not built, the application was not started, and the diagnostics script's
new sections were never executed (no PowerShell was available to even
parse them).
