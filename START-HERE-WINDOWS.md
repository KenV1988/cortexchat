# CortexChat on Windows — start here

This page takes you from the source code to a working CortexChat on your
Windows PC, and then to a safe check of it. No programming needed.

**Right now no installer has been published and there is no download
link.** You build the installer yourself on your PC (step 2). Nothing on
this page has been tried on Windows yet; if a step fails, the message on
screen says which one, and the reports from step 6 help find out why.

## What you need

- Windows 11 (or 10), 64-bit.
- **Node.js 22 LTS**, the **Windows Installer (.msi), x64** from
  <https://nodejs.org>. Default options are fine. Afterwards open a *new*
  window so Windows finds it.
- About **6 GB free disk space** and an **internet connection** for the
  first build.
- Optional: [Git](https://git-scm.com) (only if you prefer it to the ZIP
  download).
- For the AI itself: [Ollama](https://ollama.com) and at least one model.
  CortexChat never downloads a model without asking you and showing the
  size.

You do **not** need administrator rights, Visual Studio or any compiler.

## 1. Get the code

Either

- on GitHub, open the repository, switch to the branch
  `ccr-677f3a7e-5snbhh`, then **Code → Download ZIP**, and unpack it
  (for example to `C:\CortexChat-src`), or
- with Git:
  `git clone https://github.com/KenV1988/cortexchat.git` then
  `cd cortexchat` and `git checkout ccr-677f3a7e-5snbhh`.

## 2. Build the installer

Double-click **`installers\windows\build-installer.bat`** in that folder.

It checks Node.js, disk space and the internet connection first, then
builds everything. The first time takes roughly 10–30 minutes. It changes
nothing outside that folder and does not touch an installed CortexChat or
its data.

## 3. Find the installer

When it finishes, the folder **`apps\desktop\dist`** opens. It contains

- `CortexChat-Setup-<version>.exe` — the installer, and
- `SHA256SUMS.txt` — its fingerprint.

To compare the fingerprint, open a Command Prompt in that folder and run

```
certutil -hashfile CortexChat-Setup-<version>.exe SHA256
```

The long number must match the one in `SHA256SUMS.txt` (and the one the
build window printed).

## 4. Install

Double-click the installer. It installs for your Windows user only, by
default into `%LOCALAPPDATA%\Programs\CortexChat`, and asks for no
administrator rights.

The installer is **not code-signed**, so Windows SmartScreen will warn
("Windows protected your PC"). For a build you made yourself, choose
**More info → Run anyway**.

Installing a newer build over an older one keeps your conversations and
settings.

## 5. First start

Start **CortexChat** from the Start menu. It works only on this computer
(nothing is reachable from the network). If Ollama is installed, CortexChat
uses it; the Models page shows which models fit your hardware.

## 6. Safe check of the installation

Double-click

```
%LOCALAPPDATA%\Programs\CortexChat\resources\tools\check-cortexchat.bat
```

(or `installers\windows\check-cortexchat.bat` in the code folder).

- It works in a **new, empty temporary profile** and deletes it at the end.
  Your own conversations, memories, documents, settings and keys are never
  opened; your own CortexChat can stay open.
- It installs, uninstalls and downloads nothing, changes no Windows setting
  and does not stop an Ollama that was already running.
- With Ollama running it also tests your installed models for real (speed,
  memory, a reply, memory recall after a restart). That can take from a few
  minutes to much longer on a slow computer. `-Model <name>` limits it to
  one model.

Every line of the result is **PASS**, **FAIL**, **SKIPPED** (not asked for)
or **UNAVAILABLE** (cannot be checked on this PC, with the reason). At the
end it lists suggestions for your hardware, computed from what it measured.

## 7. The reports

They are written to the folder **`CortexChat-check` on your Desktop**:

- `cortexchat-check.txt` — the summary to read yourself;
- `cortexchat-check.json`, `cortexchat-verify-report.json`,
  `cortexchat-verify-report-after-restart.json` — the files to share when
  asking for help;
- `cortexchat-diagnostics.txt` and `.json` — hardware and setup.

They contain no user name, computer name, file paths, keys, passwords or
conversation text.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Node.js was not found" or "too old" | Install Node.js 22 LTS x64 from nodejs.org, open a new window, run the file again |
| "cannot be reached" (registry.npmjs.org or github.com) | Check the internet connection, VPN, proxy or firewall, then run again |
| "at least 6 GB of free disk space is needed" | Free space on that drive, or move the code folder to another drive |
| "this Node.js is for arm64/ia32" | Install the **x64** Node.js |
| The build stops at another step | The line starting with `BUILD FAILED:` names it; keep the window's text |
| "Windows protected your PC" | Expected for an unsigned build: More info → Run anyway |
| Model checks are UNAVAILABLE | Ollama is not running: start it (or install it), then run the check again |
| Anything else | Run the check (step 6) and keep the reports from step 7 |

More detail: `docs/WINDOWS-INSTALLATION.md`.
