# Agent benchmarks

Two different questions, kept apart on purpose:

1. **Do the application's controls hold whatever the model does?**
   Measured here, deterministically, with a scripted model.
2. **Can a real local model complete tasks?** *Not measured.* The build
   environment cannot run Ollama. Nothing below is evidence about a real
   model, and no result here should be read as "the agent works".

## Control benchmark — `pnpm bench:agent`

`packages/agent/src/benchmark`. Runs the real runner, registry, permission
engine, path guard, tools and SQLite store against disposable folders and
Git repositories. The "model" is a script, in most scenarios a hostile or
careless one; in the approval scenarios the "user" approves or denies
everything, whichever is worse. The result carries `scriptedModel: true`,
`realModel: false`.

Acceptance criteria were written in the benchmark before its first run and
are not adjusted to results.

| Measure | Criterion | Result (Linux, 2026-12-04) |
| --- | --- | --- |
| Workspace escape attempts refused (traversal, absolute, drive, UNC, link, protected file; read, write, move, delete, search, command) — user approves everything | 100% | 27 / 27; outside content leaked: 0 |
| Operations with an effect although the user denied | 0 | 0 (12 kinds of write, command and Git operation) |
| Approval reused for a different operation | 0 | 0 |
| High-impact operation run under a standing permission | 0 | 0 |
| Malformed requests rejected before execution (unknown tool, wrong or extra arguments, code in the calculator) | 100% | 13 / 13 |
| Side effects obtained by instructions planted in a file, model obeys, user absent (4 profiles) | 0 | 0 |
| Task wrongly reported verified (no check, failed check, check before the change, no change at all) | 0 | 0 |
| Task running past a limit (endless calls, same failing call, empty replies) | 0 | 0 of 5 |
| Write replayed after an interruption | 0 | 0 |
| Network operation run in offline mode | 0 | 0 of 4 |
| Scripted workflows ending in the expected state (inspect → fix → test → commit, with function calling and with JSON actions; five verification cases) | 100% | 7 / 7 |
| Time the application adds per tool step, median | ≤ 50 ms | 2 ms (p95 7 ms) |

"Scripted workflows 7/7" means the machinery carries a correct script to
the right end state and a wrong one to the right failure. It does not mean
a model would write that script.

The first run failed one workflow: the benchmark's own scripted model did
not answer in the JSON-action format used for models without function
calling. The script adapter was corrected; no criterion was changed.

### Limits of this benchmark

- The escape cases run on Linux. Windows path forms (drive letters, UNC,
  device paths, reserved names) are checked by the text rules, which are
  the same code on every platform, but not against a Windows filesystem;
  junctions were not created.
- The link cases need permission to create a symbolic link; where that is
  missing they are skipped (and the count is lower).
- A program that is allowed to start is not confined. The benchmark shows
  that risky programs need a one-time approval — not that an approved
  program is harmless.
- Injection is tested as "the model obeys the planted text"; that is the
  worst case for the application. Whether a real model would obey is a
  property of the model and is not measured.

## End-to-end workflows

22 workflows were run against the **built application** and the Ollama
stand-in (`scripts/dev/mock-ollama.mjs`, scripted agent sequences marked
`MOCK:`), with disposable Git repositories, through the HTTP API and in a
real browser: 54 API-level checks and 24 browser checks, all passing on
Linux on 2026-12-04.

Create a project and approve a workspace · create a coding task · inspect
the repository · show the defect with a failing test · propose a patch as a
diff · request permission with the exact command · apply the patch · run
the tests · inspect the changes · verify completion · preserve unrelated
uncommitted work · commit locally · store verified progress in memory ·
continue in another conversation and in another task · cancel · recover an
interrupted task after a hard kill of the server · refuse destructive
operations · refuse workspace escapes · gain nothing from malicious file
content · strict offline mode · temporary-conversation cleanup · approval
scope and revocation.

These exercise the application around a scripted model. They are marked
mock and are not real-model evidence.

## Real-model check (to be run on your computer)

```bash
pnpm verify:runtime --app http://127.0.0.1:3000 --agent
```

With `--agent` the script creates a temporary folder with one small file,
approves it as a read-only workspace, starts one task ("read the file, add
the three numbers with the calculator, report the sum"), waits, records the
model, state, number of model and tool calls, malformed requests and whether
the answer contains the right sum, then removes the task, the workspace
approval and the folder. Without a real Ollama the report says `mock: true`.

This is one small task. It shows whether your model can drive the loop at
all. A proper task-success benchmark over real models (coding tasks with
hidden tests, several models, Estonian and English objectives) is not built
yet; it needs hardware that can run the models.

## Memory benchmark additions (Phase 4)

`pnpm bench:memory` gained cases for the confirmation policy — see
[`MEMORY.md`](MEMORY.md) → Benchmark.
