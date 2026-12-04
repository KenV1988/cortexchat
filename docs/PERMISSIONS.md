# Permissions

What an agent task may do is decided by the application
(`packages/agent/src/permissions.ts`), never by the model. A model can ask;
it cannot approve, and nothing it reads — a file, command output, a stored
memory, a project note, an MCP server's text — can grant anything.

## Workspaces

A workspace is one folder you approved (Agents → *Workspaces, permissions
and tools*). Adding it is your approval; the folder is stored by its real
path, so a link cannot stand in for another folder.

Refused as a workspace: a drive or filesystem root, your home folder
itself, system folders (`C:\Windows`, `C:\Program Files`, `AppData`,
`/etc`, `/usr`…), credential folders (`.ssh`, `.aws`…), network paths, a
path that is not absolute or does not exist, and cortexchat's own data
folder or anything containing it.

A workspace can be marked **read-only**: tasks may read there but every
write and every program is refused without asking. Withdrawing a workspace
removes the approval and its standing permissions; the folder and its files
are not touched. A model cannot reach a file by knowing or guessing its
path: the path rules in [`TOOLS.md`](TOOLS.md) apply to every call.

## Categories

| Category | Examples | Without a standing permission |
| --- | --- | --- |
| **Read only** | list, read, search, hash, Git status/log/diff, calculator | runs |
| **Workspace write** | create or edit a file, stage, commit locally | asks |
| **Restricted execution** | run an ordinary program in the workspace; any MCP tool | asks |
| **High impact** | delete, shell script, network program, push, destructive Git, package install, anything reaching outside the workspace | asks **every time** |

For a command the category is worked out per call from the program and its
arguments (`TOOLS.md` → Programs).

## Your answer

| Answer | Covers | Ends |
| --- | --- | --- |
| Allow once | exactly the operation shown — same tool, same arguments, same workspace | after one use |
| Allow for this task | that tool (for a command: that program) | when the task ends |
| Allow in this workspace | that tool (for a command: that program) in that workspace, for later tasks too | when you revoke it |
| Deny | nothing; the model is told and the same operation is not asked again in that task | — |

- An approval is bound to a hash of the tool, its arguments and the
  workspace. If the model then asks for something different — another file,
  other content, another argument — it does not inherit the approval.
- **High impact can only be allowed once.** If "for this task" or "in this
  workspace" is sent for a high-impact operation, it is narrowed to once
  and no standing permission is stored.
- A standing permission for a program covers ordinary runs of that program.
  A run that is high impact (for example `git reset --hard` when `git` was
  allowed) still asks.
- Revoke: on the task page, or under *Standing permissions*. The next
  matching operation asks again.
- An answered request cannot be answered again; cancelling a task voids its
  pending requests.

There is no "allow everything" switch and no permanent unrestricted shell.

## Always refused, without asking

A path outside the workspace or a protected file; any write or program in a
read-only workspace; a file tool with no workspace; a tool outside the
task's profile; a tool that needs the network while local-only / Private
offline mode is on; a commit containing something that looks like a secret.
These appear in the timeline as "not allowed".

## After an interruption

If cortexchat stops while an operation is running, the operation is marked
*outcome unknown*. On resume, reads are repeated; a write, a command or an
MCP call is **never** run again automatically. The model is told the
outcome is unknown and must look before deciding, and a new request needs a
new approval.

## MCP servers

Supported: local servers started as a program and spoken to over **stdio**,
through the official `@modelcontextprotocol/sdk`. **Not supported:**
Streamable HTTP and SSE transports — no remote MCP server can be connected,
in any mode, so nothing changes in strict offline mode.

- You register a program and its arguments. It is stored **unapproved and
  is not started**. Approving starts exactly that program.
- cortexchat installs nothing. Launchers that download and run a package
  (`npx`, `uvx`, `bunx`, `pipx`, `dlx`), shells, and arguments that are
  URLs are refused: install the server yourself first.
- The server runs under your account with secret-looking environment
  variables removed. It is not sandboxed.
- Its tool names and descriptions are untrusted text: shortened,
  neutralised, shown as such. At most 64 tools per server.
- Every MCP tool is *restricted execution* and goes through the same
  permission engine; a server cannot register a tool that skips it.
  Arguments are checked against the schema the server declared; results are
  size-limited and enter the prompt as data.

Only stdio servers have been tested, with a small fixture server. No
third-party server has been tried.

## API

| | |
| --- | --- |
| `GET/POST /api/workspaces`, `GET/PATCH/DELETE /api/workspaces/:id` | approve, list, change, withdraw |
| `GET/POST /api/agent/tasks`, `GET/POST/DELETE /api/agent/tasks/:id` | list, create, read with timeline, pause/resume/cancel/retry, delete |
| `POST /api/agent/approvals/:id` | `{ decision: "approved" \| "denied", scope? }` |
| `GET /api/agent/grants`, `DELETE /api/agent/grants/:id` | standing permissions; revoke |
| `GET /api/agent/tools` | tools and profiles |
| `POST /api/agent/assess` | deterministic request assessment |
| `GET/POST /api/mcp/servers`, `PATCH/DELETE /api/mcp/servers/:id` | register, approve, enable, remove |

All of them validate their input and sit behind the same request admission
(Host, Origin, session) as the rest of the API.
