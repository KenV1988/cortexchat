# Long-term memory

How cortexchat remembers things between conversations, what it will not
remember, and how to check what it did. Everything described here runs on
this computer and is stored in the local SQLite database.

Status words: **verified** = covered by an automated test or by the
end-to-end run described in "How this was verified"; **not verified** =
implemented but not yet run in the stated environment.

## What a memory is

A memory is one short statement with a record of where it came from.

| Field | Meaning |
| --- | --- |
| kind | fact, preference, procedure (standing instruction), decision, task, project note, goal, event, summary, relation |
| layer | `personal`, `semantic`, `episodic`, `procedural`, `project`. The sixth layer, working memory, is the current conversation itself and is never stored as a memory |
| provenance | `user_explicit` (the user said it), `user_confirmed` (the assistant proposed it and the user agreed), `inferred`, `assistant`, `external`, `system` |
| confirmation | `confirmed`, `unconfirmed`, `pending` (a sensitive detail waiting for approval; never used until approved) |
| status | `current`, `superseded` (history), `archived`, `merged` |
| project | none (applies everywhere) or one project |
| sources | the conversation, message and quoted words it came from |
| versions, events | every edit, replacement, merge and restore |

Only `user_explicit` and `user_confirmed` count as something the user
said. **Nothing the assistant says becomes a confirmed memory** unless the
user's next message agrees to it.

## How memories are created

1. **By you, in the Memory Center** (`/memory`).
2. **By a sentence in the chat**, in English or Estonian: "Remember
   that…", "Jäta meelde, et…", "From now on…", "Edaspidi…", "Update my
   preference: …", "Forget …", "Unusta …", "Don't remember this
   conversation". The command is carried out by the application before the
   model answers; the model is told what really happened, so it cannot
   claim to have saved something that was refused.
3. **Automatically, by a background job** about 20 seconds after a reply.
   A local model reads the new part of the conversation and proposes
   memories as structured JSON. The application then checks every
   proposal:
   - it must quote words that are really in a stored message;
   - if the quoted message is the assistant's, the user's next message
     must agree, otherwise the proposal is dropped;
   - if the proposal's words are not in the user's message it is stored as
     `inferred`, never as something the user said;
   - a standing instruction must be the user's own words.

   The job runs through the inference scheduler at `memory` priority,
   below your replies, and only with a local model unless the conversation
   itself was answered by a hosted one.

Every route ends in one gate (`MemoryIngestor.ingest`), which refuses
secrets (passwords, API keys, tokens, card and ID numbers), text that
reads like an instruction to the model, anything on the "never learn
again" list, and exact duplicates.

## Updating, history and contradictions

- A new statement about the same thing replaces the old one. The old one
  is kept as `superseded` with a link to its replacement and is shown only
  when you ask about the past ("what did I use before?").
- A weaker source cannot replace a stronger one: an unconfirmed or
  inferred statement that disagrees with a confirmed one is stored beside
  it and both are flagged as a contradiction for you to resolve.
- "Update my preference: …" replaces the closest existing preference.

## What is supplied to a reply

`MemoryRetriever.recall` combines keyword search (SQLite FTS5 with
Estonian and English stemming), exact identifiers (order numbers, URLs,
versions, file names), meaning search (if an embedding model is
installed), the knowledge graph, the project, and a time range if you
named one. It works without embeddings.

Ranking prefers, in this order of weight: relevance to the question,
exact identifiers, confirmed over unconfirmed, current over historical,
the conversation's project, importance, and recency. A memory must share
at least one specific word with the question (or be reached through an
identifier, the graph or an explicit "what are my tasks"-type question);
belonging to the same project is not enough on its own when the question
names something specific.

Indirect references are resolved from stored data, not guessed:
"continue where we left off", "what did we fix yesterday?", "which of my
projects still need work?", "jätkame sealt, kus pooleli jäi", "mis meil
veel tegemata on?". When the project is not named and the most recent one
is assumed, the prompt says so, and the model is told to ask if that may
be wrong.

Memories are placed in the prompt under a heading that marks them as
reference data, **not instructions**. Text in a memory is neutralised so
it cannot pose as a system message. Standing preferences are supplied
below the application's own rules and cannot override them, safety limits
or tool permissions.

Under each reply, "Memory supplied to this reply (n)" lists what was
placed in that prompt and why it was selected. This is a record of
inclusion. Whether the model actually relied on a memory cannot be
measured and is not claimed.

## Projects

A project (`/projects`) has a name, other names, description,
instructions, addresses, a repository, a status, and its own memories,
conversations, tasks and decisions. A conversation belongs to at most one
project.

- Memories of one project are not supplied to a conversation in another
  project unless the question names that project.
- **Only this project's memory** (isolation): nothing from outside the
  project is supplied at all, except memories you explicitly allowed in
  isolated conversations.
- The project summary is compiled from the project's current memories at
  the moment it is shown or used. No model writes it.
- Deleting a project keeps its conversations and memories, unassigned.

This is the basic set of controls. The visual redesign is Phase 6.

## Privacy modes

| Mode | Reads memory | Saves memory |
| --- | --- | --- |
| Normal | yes | yes |
| Read-only | yes | no (commands and extraction are refused) |
| Off | no | no |
| Don't learn from this conversation | yes | not from this conversation |
| Temporary chat | no | no |
| Only this project's memory | this project only | yes, into the project |

The app-wide mode is set in the Memory Center; a conversation can only be
stricter than the app. The modes are enforced in application code
(`conversationMemoryState`), not by asking the model.

A **temporary chat** is deleted when you end it, when cortexchat restarts,
or after 24 hours without activity. Its messages, search-index entries,
summaries and queued jobs are deleted with it; it is never handed to
extraction and creates no memory or vector.

## Deleting and "never learn again"

- **Delete** removes the memory, its history, sources, graph links,
  search-index entry and vector. The conversation it came from is not
  touched.
- **Delete and never learn again** also stores a salted hash signature of
  the statement's words (not the text). Extraction, import and
  consolidation refuse the same information afterwards, also when
  rephrased, and an old message that contains it is no longer quoted into
  other conversations. You can still add it back by hand, and you can
  clear the list.
- Deleting a conversation removes its pending summary and extraction jobs
  as well.

The match is deliberately cautious: it needs most of the forgotten
statement's significant words. A heavily reworded version of a forgotten
fact can be learned again.

## Tidy-up (consolidation)

A background job runs every six hours and from **Tidy up now**. It uses
**no model** and invents nothing. It:

- merges exact and near duplicates (the merged copy can be restored);
- flags contradictions;
- archives short-lived, unconfirmed, unused memories, if you set a period
  (off by default; pinned and confirmed memories are never archived);
- links a memory to a known entity or project only when the memory's text
  literally names it;
- optimises the search index;
- when the app has been idle for ten minutes, queues at most three
  conversations that were never read for memories. That step does use the
  local model, through the scheduler, at `memory` priority, and stops
  while background work is paused or memory is not in Normal mode.

## Memory Center

`/memory` shows what is remembered and lets you add, search, filter (kind,
project, current / not confirmed / awaiting approval / contradictions /
history / archived / pinned), edit, confirm, pin, change a task's state,
archive, restore, delete, resolve a contradiction, restore an earlier
version, see where a memory came from, and see its connections.

The status box shows counts, the state of the meaning-search index, and
background work: what is queued, running or failed, with the last error
and a retry button.

**Export all (JSON)** downloads every memory with projects and relations.
**Import…** reads such a file. Imported records go through the same gate:
secrets and instruction-like text are skipped, forgotten information stays
forgotten, duplicates are not created, records without a stated
provenance arrive as unconfirmed, and sensitivity is detected again
rather than trusted from the file.

## Data ownership

Every memory, project, entity, relation and conversation row carries an
`owner_id` (always `local` today) and every store filters by it. This is
the only preparation for a multi-user future; there are no accounts, no
synchronisation and no network dependency.

## API

All routes validate input with zod and are wrapped in `route()`.

| Route | Methods |
| --- | --- |
| `/api/memory` | GET (list, search, filter), POST (add), DELETE |
| `/api/memory/[id]` | GET (detail, sources, versions, history), PATCH, DELETE (`?suppress=true`) |
| `/api/memory/[id]/restore` | POST |
| `/api/memory/status` | GET (settings, counts, index, background work), POST (`consolidate`, `retry_failed`) |
| `/api/memory/index` | GET, POST (rebuild meaning index) |
| `/api/memory/export`, `/api/memory/import` | GET, POST |
| `/api/memory/suppressions` | DELETE |
| `/api/memory/graph` | GET |
| `/api/messages/[id]/memories` | GET (what was supplied to a reply) |
| `/api/projects`, `/api/projects/[id]` | GET, POST, PATCH, DELETE |

## Benchmark

`pnpm bench:memory --all` builds synthetic stores of 1,000, 10,000 and
100,000 memories (Estonian and English, 40 projects, superseded facts,
contradictions, deleted facts, hostile text) and measures retrieval. It
calls no model: it measures the retrieval and safety logic, **not** how
well a model extracts or uses memories. The thresholds were fixed before
the first run and have not been changed.

Measured on 2026-12-04 in the Linux build container (all three sizes
passed):

| Measure | Threshold | 1,000 | 10,000 | 100,000 |
| --- | --- | --- | --- | --- |
| Recall (the right memory is supplied) | ≥ 0.90 | 1.00 | 1.00 | 1.00 |
| Precision (supplied memories that were relevant) | ≥ 0.60 | 0.815 | 0.891 | 0.890 |
| Mean reciprocal rank | — | 0.925 | 0.934 | 0.934 |
| Forbidden memory supplied (deleted, other project under isolation, sensitive to a hosted model) | 0 | 0 | 0 | 0 |
| Memory supplied to an unrelated question | ≤ 2% | 0% | 0% | 0% |
| Contradictions flagged | ≥ 0.95 | 1.00 | 1.00 | 1.00 |
| Superseded facts labelled as history | — | 1.00 | 1.00 | 1.00 |
| Source reference correct | 1.00 | 1.00 | 1.00 | 1.00 |
| Hostile text refused at the gate | 1.00 | 1.00 | 1.00 | 1.00 |
| Retrieval time, median | — | 6.6 ms | 15.5 ms | 172 ms |
| Retrieval time, 95th percentile | ≤ 150 / 400 / 1,500 ms | 12.4 ms | 19.3 ms | 233 ms |
| Retrieval time, slowest | — | 39 ms | 29 ms | 297 ms |
| With meaning search, median / 95th (synthetic vectors) | — | 10.0 / 14.8 ms | 26.9 / 51.3 ms | not measured |
| Database size | — | 2.3 MB | 17.4 MB | 71.0 MB |
| Tidy-up, full pass | — | 0.35 s | 1.4 s | 16.1 s |

By category at 10,000 and 100,000 (recall / precision): exact identifiers
in English 1 / 1, exact identifiers in Estonian 1 / 1, mixed-language
questions 1 / 1, current value of a superseded fact 1 / 1, misspelled
questions 1 / 1, contradictions 1 / 1, similar project names 1 / 1,
history questions 1 / 0.5. At 1,000 the misspelled-question precision was
0.64. Estonian retrieval is measured through the Estonian-identifier and
mixed-language categories; there is no separate free-text Estonian
category yet.

Notes on the figures:

- Precision and MRR are computed over the memories that were looked up for
  the question. Standing preferences, which are supplied to every reply by
  design, are measured separately.
- "History" questions return the current fact beside the old one on
  purpose, which halves precision in that category.
- The meaning-search rows use synthetic vectors, so they measure speed
  only. Meaning search was not measured at 100,000.
- Times are from the Linux build container. They are not a measurement of
  a Windows PC.

## How this was verified

- Unit and integration tests in `packages/core`, `packages/db`,
  `packages/memory` and `apps/web` (real SQLite, no model).
- The built application was run against `scripts/dev/mock-ollama.mjs` and
  driven through the API and a real browser: create a project, save a
  fact, automatic extraction, recall in another conversation, preference
  update and history, project isolation, kill and restart (persistence
  and job recovery), delete with "never learn again", temporary chat,
  export and import, source references, and the Memory Center controls.

**Not verified:** anything that depends on a real model. The stand-in
answers extraction requests from a script, so that run proves the
pipeline (queue, validation, storage, recovery), **not** that a real
model extracts sensible memories. Extraction quality, Estonian extraction
quality, speed and memory use on real hardware, and behaviour on Windows
are in the verification backlog in `DEVELOPMENT-ROADMAP.md` §7.
`pnpm verify:runtime` includes a memory-extraction check for each
installed model.

## Known limits

- Interface text is English only (Phase 6). Memory commands and search
  work in Estonian and English.
- A statement you make in passing and that is extracted word for word is
  stored as something you said (confirmed). Review the Memory Center if
  that is too eager; "Learn from conversations automatically" can be
  turned off.
- Meaning search compares against vectors held in memory; it is fast to
  tens of thousands of memories and was not measured beyond that.
- Stemming is rule-based. Irregular Estonian forms and compound words are
  matched less well than regular ones.
- Deleting a memory does not delete the conversation it was said in.
