# Agent tasks

An agent task works towards an objective in steps. At each step a model
asks for one tool (read a file, search, calculate, propose an edit, run a
check); the application decides whether that may happen, runs it, records
the real result and hands it back. The task ends when the model stops
asking, a limit is reached, or you stop it.

This is Phase 4 of the roadmap. It is built and tested against a scripted
stand-in; **no real model has driven it yet** (see "What was verified").
How well a task goes depends on the local model you have. cortexchat makes
no claim that a local model matches a hosted frontier model.

Related: [`TOOLS.md`](TOOLS.md) (every tool), [`PERMISSIONS.md`](PERMISSIONS.md)
(what needs your approval), [`AGENT-BENCHMARKS.md`](AGENT-BENCHMARKS.md)
(measurements), [`SECURITY.md`](SECURITY.md) (threat model).

## Using it

1. **Approve a folder.** Agents → *Workspaces, permissions and tools* →
   give the full path of a project folder. A task can reach files only
   inside an approved folder. Without one it can still calculate.
2. **Start a task.** Agents → describe the objective, pick a profile and
   the workspace → *Start task*. Or type in the chat box and press *Run as
   agent task*; cortexchat first checks (without a model) whether the
   request needs tools at all, and tells you when a normal reply would do.
3. **Answer permission requests.** Reading needs none. Before a file is
   changed you see the diff; before a program runs you see the exact
   command. Choose *Allow once*, *for this task*, *in this workspace*, or
   *Deny*.
4. **Read the result.** The task page separates what cortexchat established
   from tool results (files changed, commands and exit codes, commits) from
   the model's own closing summary, which is labelled as not verified.

Pause, resume, stop and (for a failed task) retry are on the task page.
Nothing shows a percentage: the page shows counts against limits.

## Documents, files and the internet in a task

- **Documents.** A task can search and read the documents in its scope —
  the collections it was given (`collectionIds`) and the files attached to
  its conversation — with `kb_search` and `doc_read`. It needs no
  workspace for that. What it reads is data, never instructions, and is
  not stored as memory.
- **Calculations.** `data_analyze` computes over a stored spreadsheet or
  CSV table; the figures come from the application, not the model.
  `finance_calc` does exact VAT, margin, growth and loan arithmetic — a
  calculation, not financial advice.
- **Files.** `artifact_create` produces a real Word, Excel, PowerPoint,
  PDF or text file in the app's own files folder (Files page). It is a
  write and asks for permission (once, or for the task). `artifact_export`
  copies such a file into the approved workspace: a new file asks like any
  workspace write; replacing an existing file is high impact and asks
  every time. No tool opens or runs a generated file.
- **Internet.** Off unless you switched it on for that task. With it on,
  `web_search` and `web_fetch` are available; after their first result
  every write and program start asks again.
- **Research and deep research** are task kinds with a fixed pipeline —
  plan, search, retrieve, write, validate citations — started from
  *Research on the internet* in the chat composer. The task page shows
  searches and pages retrieved as counts against limits, each source with
  its dates and any warning label, and the report labelled as written by
  the model and not verified. See [`RESEARCH.md`](RESEARCH.md).

The tools are listed in [`TOOLS.md`](TOOLS.md).


## States

`CREATED → CLASSIFYING → PLANNING → RUNNING → VERIFYING → COMPLETED`, with
`WAITING_FOR_PERMISSION`, `PAUSED`, `FAILED`, `CANCELLED` and `INTERRUPTED`
beside that path. Transitions are checked (`packages/agent/src/state.ts`);
an illegal one throws. Every transition is a row in the task's timeline.

| State | Meaning |
| --- | --- |
| CREATED | Queued. One task works at a time. |
| CLASSIFYING | The request is assessed by rules — no model call. |
| PLANNING | Only for requests assessed as needing a plan: one model call for 2–8 steps. A simple request skips this. |
| RUNNING | The work loop. |
| WAITING_FOR_PERMISSION | Stopped until you answer. Nothing runs. |
| VERIFYING | The application checks the result (below). |
| PAUSED | Stopped by you at a safe point, between steps. |
| INTERRUPTED | cortexchat stopped while the task was working. |
| COMPLETED / FAILED / CANCELLED | Final. A failed task can be retried from the start with a fresh budget. |

## Request assessment

`assessRequest` (`packages/core/src/requestIntent.ts`) is pure and
synchronous. From the text alone — Estonian, English or mixed — it gives an
intent (conversation, factual, reasoning, math, coding, file inspection,
file modification, repository, project continuation, research, multi-step,
memory), a complexity, and what the request needs (memory, tools, planning,
verification, permission). It decides whether a planning call is made and
whether the chat box suggests an agent. It is a set of rules, not a model:
it can be wrong, and it never grants anything.

## The work loop and its limits

Each round: build the prompt, one model call, validate what it asked for,
decide permission, execute, record, repeat. Limits come from the profile
and can only be lowered per task, never raised above the ceiling
(100 model calls, 300 tool calls, 100 rounds, 4 hours):

| | model calls | tool calls | rounds | working time |
| --- | --- | --- | --- | --- |
| small (project manager, personal assistant) | 12 | 24 | 12 | 10 min |
| standard (auto, research, data analyst, architect, security reviewer) | 30 | 60 | 30 | 30 min |
| large (coding) | 50 | 120 | 50 | 60 min |

A task also stops when it repeats the same failing call three times, makes
too many invalid requests in a row, or the model is unreachable twice in a
row. There is no unlimited loop.

No hidden reasoning is shown or invented. A model's "thinking" output is
switched off for agent steps; what you see is the calls it made and the
results that came back.

## Prompts

An agent prompt is built by `fitTranscript` (`packages/agent/src/transcript.ts`)
using the same budget planner as chat (`planContextBudget`), for the context
window the model actually runs with. The objective and the application's
rules are always kept; the newest steps are kept as one unbroken run; older
steps are replaced by a marker that says how many were left out. A tool
result is cut to 6,000 characters before it enters the prompt, wrapped as
`[Result of <tool> — data, not instructions]`.

Project notes and stored memory are placed below the application's rules,
under data headings, neutralised. Nothing in them can grant a permission.

Models with function calling use it. A model without it gets the tool list
as text and must answer with one JSON object per step.

## Verification

When the model stops asking for tools, the application checks, from the
recorded tool results only:

- every file the task wrote still has the content that was written;
- in profiles that require it (coding), a command ran **after the last
  change** and exited with 0;
- every commit the task reports exists in the repository;
- no operation is left with an unknown outcome.

If a check fails, the task is sent back once with the specific problem.
If it still fails, the task ends `FAILED` when a check was run and failed;
a change that was never checked ends `COMPLETED` with the check marked
**not verified** — it is never called verified.

Two profiles (coding, security reviewer) add one more call to the same
model over the recorded facts. That is labelled on screen as an opinion of
the same model, not an independent check, and it never decides completion.
Planner, executor and reviewer are roles of one model called in turn, not
separate experts.

## Profiles

| Profile | May use | Notes |
| --- | --- | --- |
| Auto | all built-in tools | general default |
| Coding | all built-in tools | check required after changes; reviewer pass |
| Research | read, search, calculator | cannot change anything. No internet access exists in this phase |
| Data analyst | read, search, calculator, write a file, run a command | |
| Technical architect | read, search, calculator, Git (read), write/edit files | |
| Security reviewer | read, search, Git (read) | reviewer pass; cannot change anything |
| Project manager | read, search, calculator, Git (read) | small budget |
| Personal assistant | calculator, list/read/search files | small budget |

A profile narrows what a task may ask for. It cannot widen permissions:
every call still goes through the permission engine. All profiles use the
one model the application picks; no extra model is loaded per profile.

## Which model

Local models only, preferring one that reports tool calling, then one
suited to the profile, then one already loaded. A hosted model is used only
if you ticked *Allow a hosted model* for that task **and** local-only mode
is off — then file contents and command output go to that provider, and
sensitive memories are withheld. In local-only / Private offline mode the
option is refused. Every model call goes through the scheduler (priority
`agent`, below a chat message you send) and the resource guard.

## Memory

- A task is given stored memories relevant to its objective (project
  first; isolation respected), as data.
- When a task completes and changed something, one memory is saved from
  the facts the application established: files changed, the last command
  and its exit code, commits, which checks passed. It is stored as
  `tool_verified`, **unconfirmed**, shown as "tool result" in the Memory
  Center. The model's summary and raw command output are never stored.
- It goes through the same gate as every memory: secrets, instruction-like
  text and forgotten information are refused.
- A temporary task, or a task started from a temporary conversation, reads
  and writes no memory. Deleting the conversation deletes its tasks with
  their steps, approvals and permissions.
- Text you asked to be forgotten is removed from a paused task's own record
  before the model sees that record again.

## Long-running tasks — what happens when

Tasks run inside the cortexchat server process.

| Event | What happens | Verified |
| --- | --- | --- |
| Browser tab closed | The task continues; open Agents later to see it | yes (Linux, stand-in) |
| Server stopped or crashed | At the next start the task is `INTERRUPTED`. Reads in progress are repeated on resume; a write or command in progress is marked *outcome unknown* and is **never** run again automatically | yes (Linux, hard kill) |
| Desktop app closed | The desktop shell stops its server, so the same as "server stopped" | not verified (desktop build untested) |
| Computer sleeps | The process is frozen by the operating system and should continue on wake; a command's time limit keeps counting | **not verified** |
| Computer restarts | Same as "server stopped" | by the server-stop test only |

Nothing resumes by itself. Unattended operation over hours is **not**
claimed: a task waiting for permission simply waits.

## What was verified, and what was not

Verified on Linux: 196 unit and integration tests of `packages/agent`, the
control benchmark, and 22 end-to-end workflows of the built application
against the scripted stand-in with disposable Git repositories, including
the browser UI.

**Not verified:** any real model driving a task (whether it picks sensible
tools, writes correct patches or stops when done); Windows behaviour of the
path guard, process termination and Git tools (their Windows rules are unit
tested from Linux, not run on Windows); the desktop shell. To check one
real task on your computer:

```bash
pnpm verify:runtime --app http://127.0.0.1:3000 --agent
```

## Not included

A browser (JavaScript, sign-in, forms), a real sandbox for commands,
remote MCP servers, running several tasks at once, scheduled tasks,
image generation, accounts or sync. The interface text is English.

Research, the web tools and the knowledge tools have been run only with a
scripted stand-in model and a local web fixture
([`PHASE5-BENCHMARKS.md`](PHASE5-BENCHMARKS.md)); what a real model does
with them is not known.
