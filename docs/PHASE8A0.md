# Phase 8A-0 — project confidentiality and the device model (local only)

Built on branch `phase8/8a-0-confidentiality` from `v0.6.4-personal-beta`.
Nothing here is networked: remote access is **not implemented** and the one
switch that would allow it (`remoteAccessEnabled()` in
`apps/web/lib/server/access.ts`) returns `false`. The desktop app works
offline exactly as before.

## What a confidential project means

A project can be marked **Confidential** (Project → Settings). Its
conversations, memories, conversation and project summaries, project
instructions, document collections, generated files and agent tasks are then
supplied **only** to conversations and tasks inside that project:

- never to a general conversation (one in no project);
- never to another project's conversation, **even when the message names the
  confidential project** (normally naming a project brings its memories in);
- never through exact-value recall, semantic (vector) search, the knowledge
  graph, an implied ("my project") or ambiguous project reference, a quoted
  old message, the extraction model's list of known facts, or a document
  collection picked for the turn;
- never moved across by automation: extraction does not assign a conversation
  to a confidential project, and a chat command ("remember this as project
  X") cannot move a conversation into one; "forget …" typed outside the
  project neither deletes nor counts its memories;
- an agent task cannot cross the boundary (a task from a general conversation
  cannot be given a confidential project; a task inside one cannot be given
  another project; a confidential collection can be used only by tasks inside
  its project).

The person at the PC still sees and manages everything in the interface
(Memory Center, project pages, search, exports, backups): confidentiality
controls what is **supplied to a model on behalf of a conversation or task**
and, from Phase 8A, what a **paired device** may read. It is not encryption
at rest and not a protection against someone using the PC itself.

A confidential project cannot be deleted (HTTP 409): deleting a project
unassigns its conversations and memories, which would silently turn them into
general data. Turn confidentiality off and save first if that is intended.

## Where it is decided (one decision, server side)

- `decideAccess` (`packages/core/src/access.ts`, pure, no I/O): principal
  (person at the PC or a paired device) × action × kind of data × the data's
  project × the conversation/task it is read for. Two checks, both must allow:
  the principal (device: remote access on, not revoked, not expired, a grant
  for exactly that project with the needed flag) and confidentiality (the
  data's project is not confidential, or it is the conversation's own).
- `MemoryRetriever.accessScope` (`packages/memory/src/recall.ts`) applies it
  to every project at once for recall, exact-value candidates, standing
  preferences, graph expansion, vectors, implied/ambiguous projects and the
  project summary/instructions; `TurnMemory` uses the same set to exclude
  confidential conversations from message recall and to filter "named"
  projects in exact-value answers.
- `apps/web/lib/server/access.ts`: `mayReadInto` (documents, task
  collections), `mayCrossProjects` (task creation), `remoteAccessEnabled()`.
- Extraction and memory commands (`packages/memory/src/extraction.ts`,
  `commands.ts`) refuse writes across the boundary.

Nothing relies on the interface hiding data: every check runs in the server
before text is placed in a prompt or returned.

## Device model (schema only in 8A-0)

Tables `devices`, `device_grants`, `access_audit` and `DeviceStore`
(`packages/db/src/deviceStore.ts`). Every agent permission and every grant is
off for a new device; an unreadable stored value grants nothing; a grant for
"no project" never covers a confidential project; revocation is permanent;
grants for a removed project are removed with it. Nothing in the application
creates a device yet. `decideAgentOperation` (core) is the per-step check a
remote agent task will call at execution time (see `docs/PHASE8-PROTOCOL.md`).

The audit table records ids and event names only (no project names, device
names or text). Today it records switching confidentiality on/off and device
changes.

## Database migration and policy

Migration `0007_green_ender_wiggin.sql` is **additive only**:

- `projects.confidential` integer, default `false`, not null;
- new empty tables `devices`, `device_grants`, `access_audit` and two indexes.

**Policy:** every existing project starts **not confidential**. Nothing the
user stored changes meaning on upgrade; projects become confidential only when
the owner switches it on. This keeps 0.6.4 behaviour identical until then.
Verified by `packages/db/src/__tests__/deviceStore.test.ts` ("migration
0007"): a database built with migrations 0000–0006 and real rows is upgraded;
projects, conversations and memories are byte-identical afterwards, every
project reads `confidential = 0`, the new tables are empty.

## Rollback

- **Behaviour:** switch confidentiality off on the projects concerned; the app
  then behaves as 0.6.4.
- **Program:** installing 0.6.4 over a database that has migration 0007 is
  safe in practice: 0.6.4 does not know the new column and tables and ignores
  them (SQLite allows extra columns; drizzle only runs migrations it lacks).
  This was not tested with the installed 0.6.4 desktop app; before a
  downgrade make a backup (Settings → Backup) as usual.
- **Full restore:** restore the backup taken before the upgrade
  (`docs/BACKUP-RESTORE.md`). Nothing in 0007 deletes or rewrites data, so a
  restore is only needed to remove the empty tables and the column.
- There is no "down" migration: dropping a column is not additive and is not
  done automatically.

## Tests (all on temporary databases; no real profile is opened)

| File | What it proves |
| --- | --- |
| `packages/core/src/__tests__/access.test.ts` (16) | default deny for devices; remote off denies all; revoked/expired; each grant flag; general grant ≠ confidential; agent permissions off by default, re-decided per step, commands/high-impact need PC approval |
| `packages/memory/src/__tests__/confidentiality.test.ts` (24) | general chat, other project, naming the project, exact candidates, standing preferences, summaries, vectors, graph, implied/ambiguous project, toggle takes effect at once, deletion, device principals, message recall, extraction assignment and prompt, forget, chat command |
| `packages/db/src/__tests__/deviceStore.test.ts` (7) | device store defaults, owner filter, grant replacement, cascade, audit without text; migration preserves data |
| `apps/web/lib/server/__tests__/confidentialityTurn.test.ts` (9) | the real chat pipeline with a scripted model: six probes (EN/ET, exact value, refer-back, overview, injection-style) never put the confidential value, instructions or decision in the prompt or the client events; inside the project it works; temporary chat and memory off still win; document collections; helpers |
| `apps/web/lib/server/__tests__/confidentialityApi.test.ts` (3) | API validation (wrong type / unknown field refused), audit events, delete refused, task boundary and collection refusal |

Full run on this branch (Windows 11, 2026-12-06): build, lint, typecheck, `pnpm test` (1,782 passed, 6 skipped as before), `pnpm bench:memory --all` (1k, 10k, 100k: passed the fixed thresholds), `pnpm audit --prod` (no known vulnerabilities), Windows agent path/permission probe 41/41. The installer was not rebuilt and nothing was run against the installed app or the real profile.

Regression proof: with the enforcement code reverted, 18 of the 24 memory
tests and 4 of the 9 pipeline tests fail (the others are allowed-access
controls). A scripted model shows what the prompt contains; it says nothing
about what a real model would answer.

## Security review before 8A (2026-12-06)

Reviewed the code of `18b5baa` against `v0.6.4-personal-beta`.

**Branches.** `main` (e7df74e) is 45 commits behind and is an ancestor of
the beta tag. The beta lives on `ccr-677f3a7e-5snbhh` (tag
`v0.6.4-personal-beta` → 40968be). 8A-0 is built on the tag. 8A continues
on `phase8/8a-local-relay`, derived from 8A-0. No history was rewritten.

**Defects found and corrected (each with a regression test that fails
without the fix):**

1. **Moving a conversation into a confidential project left its learned
   memories behind.** Its summary memory and its extracted or saved memories
   stayed general. Fixed by `followConversationMove`
   (`lib/server/access.ts`) and `SqliteMemoryStore.moveConversationMemories`.
   Leaving a confidential project moves nothing out.
2. **Extraction inside a confidential project stored "general"
   memories.** Preferences, goals and procedures are general by default, so
   a preference stated in a confidential conversation reached every other
   conversation. Fixed: inside a confidential project nothing learned
   becomes general (`keepInProject`). An explicit chat command ("remember
   … for all conversations") is still the user's choice.

**Reviewed and found consistent.**
- **Graph:** entity names can be shared between projects, and an entity can
  carry a confidential project id. A model receives graph results only as
  memory ids, which the scope rule filters. Nothing is counted or named in a
  prompt.
- **Counts:** `withheldOtherProject` is not shown anywhere.
- **Project summaries:** compiled live from current memories.
- **Conversation summaries:** used only inside their own conversation.
- **Recall cache:** keyed by the store and project epochs, so toggling a
  project's confidentiality takes effect at once.
- **Deleted memories:** removed from every index.

**Remains owner-only by design.** The ~90 local HTTP routes serve the
person at the PC, including:
- lists, search, graph and Memory Center;
- exports, backups, document files and previews;
- artifacts and their downloads.

These routes return confidential data to the owner. The optional
LAN mode (`CORTEXCHAT_NETWORK_ACCESS` plus password) is the same owner with
the same rights. **None of these routes is reachable by a paired device.**
In 8A a device reaches only the allowlisted remote operations, each
authorized from server-side device records (`docs/PHASE8-PROTOCOL.md`).
Moving a collection or document between projects is an explicit owner
action and is not audited yet.

**Migration risk.** 0007 is additive. A downgrade to 0.6.4 over an
upgraded database was not tested on the installed app.

## Phase 8A review findings (2026-12-06, branch `phase8/8a-local-relay`)

These were found while building and testing the remote path. Each has a
regression test that fails without its fix.

1. **Confidential project summary supplied to a device without memory
   rights.** A device granted a confidential project for reading, but not
   for memory, was supplied the project's compiled memory summary in a chat
   prompt. Found by the end-to-end acceptance test, which records every
   prompt. Fixed in `memoryTurn.ts`: the summary is supplied only if the
   principal may read that project's memories.
2. **One device key could be stored twice.** Added a unique index on
   (`owner_id`, `agreement_key`) in migration 0008. Pairing an already
   paired key is refused (409).
3. **An agent guard stop was reported as a plain denial.** The runner
   caught the stop. It now ends the task.
4. **Downloads could overflow the relay buffer.** A stream window counted in
   parts allowed more unacknowledged bytes than the relay buffers. The
   session now has a 512 KiB byte window below the relay limit.

Checked and unchanged:
- Remote requests never reach the ~90 owner routes. They reach only the
  operation allowlist in `lib/server/remote/dispatcher.ts`.
- The device identity comes only from the handshake key. Ids, owner ids
  and permissions in a request are ignored.
- A request about something outside the device's grants returns
  `not_found`, so the device cannot learn whether an id exists.
