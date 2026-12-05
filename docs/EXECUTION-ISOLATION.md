# Execution isolation

What confines a program that an agent task starts, what does not, and
what was actually run to check it. The code is
`packages/agent/src/process.ts`, `execution.ts` and `isolation.ts`; what
this computer offers is reported live by `GET /api/system` under
`agents.isolationStatus`.

**Read this first.** No isolation backend could be run in the
environment this repository is developed in: its container permits
neither Linux namespaces nor a container engine, and it is not Windows.
The backends below are implemented and their command lines and the
refusal policy are tested; that a program inside them really cannot reach
the network or other files is tested only on a machine where a backend
works (those tests are skipped by name elsewhere). Until that has been
run on your kind of machine, treat the isolating backends as unverified.

## Four different things

They are often confused, so each backend states them separately.

| | Meaning |
| --- | --- |
| **Resource control** | A time limit, a memory limit, ending the whole process tree. Protects the computer from a runaway program, not from a hostile one |
| **Filesystem restriction** | The program can see only the approved workspace |
| **Network restriction** | The program has no network interface |
| **Security boundary** | Whether a hostile program is expected to stay inside. Namespaces and containers share the host's kernel; a virtual machine has its own |

## Backends

| Backend | Files | Network | Memory limit | Credentials (home directory) | Boundary | Where | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Built-in tools | Only paths the workspace guard returned | Per tool | — | — | Run inside cortexchat; start no program | Everywhere | Verified (Phase 4 tests) |
| `local_process` — ordinary process | **No** | **No** | **No** | **No** (only secret-looking *variables* are dropped) | **None** | Everywhere | Verified |
| `isolated_process` — network namespace (`unshare --net`) | **No** | Yes | No | No | Namespace, network only | Linux, if the probe passes | Implemented in Phase 4; not available in the development container |
| `bwrap` — [bubblewrap](https://github.com/containers/bubblewrap) | Yes | Yes | **No** | Yes | Linux namespaces (shares the kernel) | Linux with `bwrap` installed and unprivileged namespaces permitted | **Implemented, not executed here** |
| `container` — Docker or Podman | Yes | Yes | Yes | Yes | Container (shares the kernel of the host, or of the engine's virtual machine on Windows and macOS) | An engine installed and running, the image already present | **Implemented, not executed here** |
| WSL 2 | — | — | — | — | — | Windows | **Detection only.** Nothing runs in it |
| Windows Sandbox | — | — | — | — | — | Windows Pro / Enterprise / Education with the feature enabled | **Detection only.** Nothing runs in it |
| Remote worker | — | — | — | — | — | — | Interface only (see the end) |

On every backend, enforced by the app and verified by tests:

- **No shell.** A program and an argument array; nothing is interpreted.
- **Time limit**, and on timeout or cancel **the whole process tree** is
  ended (the process group on Linux and macOS; `taskkill /T /F` on
  Windows — the Windows path is not run here).
- **Environment allow-list.** An ordinary process inherits a fixed list of
  variables; any name containing KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL,
  AUTH, COOKIE, SESSION or PRIVATE is dropped. An isolated program gets
  less: language and time zone, a `PATH` of system directories, a `HOME`
  that is an empty directory, and nothing naming a proxy.
- **A temporary directory per run**, removed afterwards, also after a
  failure.
- **Bounded output.**

### bubblewrap (Linux)

The program runs in new user, mount, PID, IPC and UTS namespaces:

- read-only: `/usr`, `/bin`, `/sbin`, `/lib*`, `/opt` and the handful of
  files under `/etc` a program needs to start (`passwd`, `group`, the
  linker cache, certificates). If the program itself is installed
  elsewhere (a version manager), its installation folder is added
  read-only — never a home directory;
- read-write: the approved workspace (read-only for a read-only
  workspace) and a private `/tmp`;
- `/home` is an empty temporary filesystem: `~/.ssh`, `~/.aws`,
  `~/.npmrc`, `~/.gitconfig`, browser profiles and the app's own data
  folder do not exist inside;
- `--unshare-net` unless the operation needs the network and offline mode
  is off (then `resolv.conf` and `hosts` are added read-only);
- `--die-with-parent`, `--new-session`, `--clearenv`.

The probe at start-up runs a real command inside and requires that a
file created outside is invisible and that `lo` is the only network
interface. If the kernel or a container forbids namespaces — common
inside Docker and on Ubuntu 24.04, where AppArmor restricts unprivileged
user namespaces — the backend reports the reason and is never used.

Not provided: a memory limit (bubblewrap has none), a system-call filter
(no seccomp profile is installed), protection against a kernel bug.

### Container (Docker or Podman)

One container per run, removed afterwards by name even if the client was
killed: `--network none` (or the default bridge when the operation needs
the network), `--read-only`, a `tmpfs` at `/tmp`, the workspace as the
only mount at `/workspace`, `--memory` and `--memory-swap` equal (2 GB by
default), `--pids-limit 512`, `--cap-drop ALL`,
`--security-opt no-new-privileges`, the calling user's uid and gid on
Linux and macOS, only the short allow-list of variables, `--pull never`.

- **The image is never downloaded by cortexchat.** The default name is
  `node:22-bookworm-slim`; if an engine is running and the image is
  absent, the status says so (`containerImageMissing`) and the user
  decides whether to pull it.
- Programs come from the image, not from the host: a tool that exists
  only on your computer is not there.
- On Windows this needs Docker Desktop (which itself uses WSL 2 or
  Hyper-V). The Windows path form of the mount was not run.

### Windows: what was looked at and why it is not there

Stated from the vendor documentation as known at the time of writing; no
page was fetched while this was written, and none of it was run.

| Mechanism | What it is | Why cortexchat does not use it yet |
| --- | --- | --- |
| **Job Objects** | Kernel object that caps memory, CPU and process count of a process tree and can end it as one | Resource control only — no file or network restriction. Needs Win32 calls (`CreateJobObject`, `AssignProcessToJobObject`); Node has no built-in or maintained binding, so it needs a small native helper built and signed for Windows |
| **Restricted tokens / low integrity level** | Start a process with fewer privileges; low integrity blocks writes to most of the profile | Reads stay allowed, the network stays allowed. Same need for a native helper |
| **AppContainer** | The isolation used by packaged apps: no file or network access except granted capabilities | The real answer for native Windows isolation. Needs a native launcher (`CreateProcess` with a capability list and ACLs on the workspace); many developer tools do not run correctly inside one |
| **Windows Sandbox** | A disposable Hyper-V virtual machine configured by a `.wsb` file (mapped folders, networking on/off, a logon command) | A real VM boundary, but only on Pro / Enterprise / Education with the feature enabled, one instance at a time on most versions, tens of seconds to start, interactive by design — returning output and an exit code means writing to a mapped folder and polling. Detected and reported; not driven |
| **WSL 2** | A Linux VM managed by Windows | By default the Windows drives are mounted inside and Windows programs can be started from it, so WSL alone restricts nothing. It would have to run bubblewrap *inside* a distribution prepared for it. Detected and reported; not driven |

Consequence, stated plainly: **on a Windows computer without Docker
Desktop, no program is isolated.** A program that must be isolated is
refused; everything else runs as an ordinary process after approval.
A native launcher (Job Object + AppContainer) is the piece that would
change this, and it has to be built and tested on Windows.

Other mechanisms considered: `systemd-run` (resource limits through
cgroups, and filesystem views with properties — needs a user systemd
session, absent in containers and on WSL by default); `firejail` (setuid
helper with a history of privilege-escalation bugs; bubblewrap is the
smaller surface); plain `unshare` with a hand-written mount script (what
bubblewrap already does, maintained by others); macOS `sandbox-exec`
(deprecated by Apple, undocumented profile language). macOS has no
backend other than a container engine.

## When isolation is required

Decided by `ExecutionRouter.choose` from the task's state and the user's
setting — never by a model, a file or a tool result. The exported
`isolationRequirement(request, policy)` is the one place the rule lives.

| Setting ("Isolate programs") | Offline mode | Task has read outside content | Otherwise |
| --- | --- | --- | --- |
| **Automatic** (default) | Required | Required | Not required |
| **Always** | Required | Required | Required, confined to the workspace |
| **Approval only** | Required | Not required | Not required |

"Required" is met by, in this order: bubblewrap or a container (files and
network); for a program that does not need the network, a network
namespace alone (network only — files are not restricted, and the result
says so). A program that needs the network while the task has read
outside content can only run confined to the workspace.

**When required and not available the program is not started.** The
refusal says which capability is missing and why, for example:

> not started: this task has read content from outside (a web page, a
> document or an external tool), so programs must be isolated, and this
> computer cannot start a program without network access (bubblewrap
> (the "bwrap" program) is not installed; neither Docker nor Podman is
> installed; …). The program was not run unprotected instead. Built-in
> tools still work

There is no silent downgrade. *Approval only* is the explicit way to run
such programs not isolated; it is the user's choice and the status shows
it. Built-in tools (reading, writing and searching files in the
workspace, calculations, generated files) never start a program and keep
working in every case. The Git tools are the exception: they start the
installed `git` program (argument arrays, hooks, pagers, external diff,
credential helpers and SSH switched off). Because a repository's own
configuration can name further programs (filters, diff converters, merge
drivers, remote pack programs, signing programs), every Git call first
reads the repository's configuration and refuses the repository if any
such setting is present, and the whole `.git` folder (and a `.git` file)
is protected from writes by the agent.

A changed default: until Phase 6 a task that had read outside content
ran its programs as ordinary processes where no network namespace was
available. It is now refused there.

**Not yet wired:** the setting itself. `ExecutionRouter` takes the policy
as a function; the app currently constructs it with the default
(*Automatic*). A Settings control has to supply the stored choice.

## What the status reports

`agents.isolationStatus` in `GET /api/system`:

```
platform                 win32 | linux | darwin
policy                   auto | always | approval_only
active                   bwrap | container | isolated_process | null
backends[]               id, label, state (available | unavailable | not_implemented),
                         reason, isolates { filesystem, network, memory, processTree,
                         credentials }, boundary (none | namespace | container | vm)
controls                 filesystem, network, memory, credentials, processTree, timeLimit,
                         environment, temporaryDirectory — each { enforced, note }
containerImageMissing    an engine is running and only the image is absent
summary                  one sentence for the user
```

Every `enforced: true` under `controls` describes a program that must be
isolated, on this computer, from a probe made at start-up. `available`
means the probe ran a real command inside the backend and saw the
isolation hold.

## The document parser is a separate matter

Files are parsed in a process of their own with time and memory limits
([`DOCUMENTS.md`](DOCUMENTS.md)). That protects the app from a broken or
hostile file exhausting it. It is not isolation in the sense of this
page: the process has the user's file and network access.

## Prepared for hosted workers

A full backend receives an `ExecutionSpec` — program, arguments,
workspace, working directory, read-only flag, network flag, time and
memory limits, input, extra variables — and returns a `RunResult`. Both
are plain data and the call is asynchronous, so a worker on another
machine can implement the same interface (`FullBackend`). None exists;
`remote_container` is a reserved name that is never selected.

## Verified, and not

| | |
| --- | --- |
| Environment filtering, both lists | Tested |
| Process-tree end on timeout (Linux) | Tested with a real grandchild process |
| Temporary directory created and removed, including after failure | Tested |
| Refusal when isolation is required and unavailable; nothing runs | Tested (the program's side effect is checked to be absent) |
| Policy table above | Tested |
| bubblewrap and container command lines (no network, one writable mount, empty home, no pull, limits) | Tested as text |
| A missing image is reported and never pulled; the container is removed after a failed run | Tested with a stand-in engine |
| A program inside bubblewrap or a container cannot read a file outside the workspace or reach the network | **Test exists, skipped here** — runs where a backend's probe passes |
| Network namespace backend | Not available here; verified in Phase 4 only where the system allowed it |
| Anything on Windows or macOS | **Not run** |
