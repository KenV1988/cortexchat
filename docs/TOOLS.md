# Tools

Everything an agent task can ask for. The list is fixed in code
(`packages/agent/src/tools`, registered in `builtin.ts`); a model cannot add
to it. The live list, including tools of approved MCP servers, is on
Agents → *Workspaces, permissions and tools* and at `GET /api/agent/tools`.

## How a request is handled

1. **Validate.** The tool must exist and the arguments must match its
   schema exactly (unknown arguments are an error). Anything else is
   rejected and reported to the model; nothing runs.
2. **Decide permission** — see [`PERMISSIONS.md`](PERMISSIONS.md).
3. **Execute** with a time limit and the task's cancel signal.
4. **Record** the arguments, status, duration and result.
5. **Return** the result to the model, cut to 6,000 characters and marked
   as data. The stored result is cut at 40,000 characters.

## Files (need a workspace)

| Tool | Permission | What it does |
| --- | --- | --- |
| `fs_list` | read | Lists a folder (depth-limited; skips `.git`, `node_modules` and similar) |
| `fs_read` | read | Reads a text file with line numbers; refuses binary and very large files |
| `fs_stat` | read | Size, type, modification time |
| `fs_hash` | read | SHA-256 of a file |
| `fs_compare` | read | Unified diff of two files |
| `fs_write` | workspace write | Creates a file; overwriting needs `overwrite: true`. Preview is a diff |
| `fs_edit` | workspace write | Replaces an exact text in a file; fails if the text is missing or ambiguous |
| `fs_apply_patch` | workspace write (high impact if it deletes a file) | Applies a unified diff; all files or none |
| `fs_mkdir` | workspace write | Creates a folder |
| `fs_move` | workspace write | Moves or renames inside the workspace; never overwrites |
| `fs_delete` | **high impact** | Deletes a file or, with `recursive`, a folder |

Writes are atomic (temporary file, then rename). `fs_edit` works on the
file as it is at that moment: if the text to replace is no longer there, the
edit fails and the model is told. After the task, verification notices a
written file whose content has since changed.

### Path rules

Every path is checked twice: as text, then against the real filesystem.

- Relative to the workspace. `..` that leaves it, absolute paths outside
  it, drive letters (`C:\…`, `C:file`), UNC paths (`\\server\share`,
  `//server/share`), device paths (`\\?\`, `\\.\`), `~`, URLs, NUL bytes
  and Windows reserved names (`CON`, `NUL`, `COM1`…) are refused.
- Symbolic links and junctions are resolved; a link that leads out of the
  workspace is refused, for reading and for writing.
- Never readable or writable, even inside the workspace: `.env` files
  (except `.env.example` and similar templates), private keys and
  certificates, `.ssh`, `.aws`, `.gnupg`, credential and token files, and
  the inside of `.git`.

The Windows rules are plain text logic and are unit tested on Linux; they
have not been exercised on a Windows filesystem.

## Search (need a workspace)

| Tool | Permission | What it does |
| --- | --- | --- |
| `search_text` | read | Finds text or a regular expression in files; bounded results, skips binary and protected files |
| `search_files` | read | Finds files by name pattern |

Implemented in Node; no external program is needed.

## Calculation

| Tool | Permission | What it does |
| --- | --- | --- |
| `math_eval` | read | Arithmetic with exact decimals, percentages, powers, a fixed set of functions |
| `math_stats` | read | Mean, median, deviation, min, max, sum of a list |
| `math_convert` | read | Unit conversion (length, mass, time, area, volume, speed, data size, energy, pressure, temperature) |

The calculator has its own parser. It does not evaluate code: `require`,
`process`, property access and anything that is not arithmetic is a syntax
error.

## Programs (need a workspace)

| Tool | Permission | What it does |
| --- | --- | --- |
| `run_command` | decided per call | Starts one program with a list of arguments |
| `run_shell` | **high impact** | Runs a script through `sh`, `bash`, `cmd` or PowerShell |

`run_command` never goes through a shell: the program and each argument are
passed as separate values, so `;`, `&&`, `|` and `$()` in an argument are
just characters. The environment given to the program contains no variable
whose name looks like a key, token, password or secret. Output is cut at
200,000 bytes per stream, there is a time limit (default 120 s, at most
15 min), and stopping the task ends the whole process tree (`taskkill /T`
on Windows, the process group elsewhere).

How a command is classified — from the program and its arguments, by the
application:

- **restricted execution** (asks; may be allowed for a task or workspace,
  per program): an ordinary program run inside the workspace, e.g.
  `node test.js`, `pnpm test`, `git status`.
- **high impact** (asks every time): network programs (`curl`, `ssh`,
  `scp`…), an interpreter given inline code (`node -e`, `python -c`,
  `powershell -Command`), package installs and publishes, any Git
  subcommand outside a short ordinary list (so `reset`, `push`, `clean`,
  `rebase`, `checkout` are high impact), deleting or formatting programs,
  an argument that is a URL or points outside the workspace, a working
  directory outside the workspace.

**This is ordinary process execution, not a sandbox.** A program you allow
runs under your Windows account and can do what you can do, including
reading files outside the workspace and using the network. What cortexchat
controls is *which* programs start and with *which* arguments, and that you
see them first. See `SECURITY.md`.

## Git (need a workspace that is a repository)

| Tool | Permission | What it does |
| --- | --- | --- |
| `git_status`, `git_log`, `git_diff`, `git_branches` | read | Inspect |
| `git_create_branch` | workspace write | Creates and switches to a new branch |
| `git_stage` | workspace write | Stages the named paths only — never "everything" |
| `git_commit` | workspace write | Commits what is staged. Preview shows the staged diff |
| `git_push` | **high impact** | Pushes one branch to one remote; never forced |

Git runs with hooks, pagers, external diff tools and credential prompts
switched off. Before a commit the staged diff is inspected: a commit that
contains something that looks like a key, token or password, or a protected
file, is refused. There is no tool for force-push, reset, rebase, deleting
a branch, merging or tagging; through `run_command` those are high impact
and ask every time. Unstaged changes you made yourself are not touched.

## MCP tools

Tools offered by a local Model Context Protocol server you registered and
approved appear as `mcp_<server>_<tool>`. Every one of them is
*restricted execution*: it asks before each use unless you allowed that
tool for the task or workspace. Their descriptions come from the server and
are treated as untrusted text. See `PERMISSIONS.md` → MCP.

## Not available

No browser, web search or HTTP tool (Phase 5). No tool reads the clipboard,
the screen, e-mail or anything outside an approved folder.
