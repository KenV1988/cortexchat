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
| provenance | `user_explicit`, `user_confirmed`, `user_stated`, `tool_verified`, `inferred`, `assistant`, `external`, `system` — see "Confirmation policy" |
| confirmation | `confirmed`, `unconfirmed`, `pending` (a sensitive detail waiting for approval; never used until approved) |
| status | `current`, `superseded` (history), `archived`, `merged` |
| project | none (applies everywhere) or one project |
| sources | the conversation, message and quoted words it came from |
| versions, events | every edit, replacement, merge and restore |

Only `user_explicit` and `user_confirmed` are confirmed. **Nothing the
assistant says becomes a confirmed memory** unless the user's next message
clearly agrees to it.

## Confirmation policy

Where a memory comes from decides how far it is trusted (changed in
Phase 4: before, anything found word for word in a user message was stored
as confirmed).

| Provenance | What it is | Confirmed | Supplied on every turn as a standing preference | Can replace a confirmed memory |
| --- | --- | --- | --- | --- |
| `user_explicit` | You asked for it to be remembered ("Remember that…", "From now on…"), added it by hand, or stated a rule with a standing marker ("always", "never", "edaspidi", "alati") | yes | yes (preferences and standing instructions) | yes |
| `user_confirmed` | The assistant proposed it and your next message clearly agreed; or you pressed Confirm in the Memory Center | yes | yes | yes |
| `user_stated` | Something you said in a conversation, picked up by extraction. Your words, but you did not ask for it to be kept | no | no | no — flagged as a contradiction |
| `tool_verified` | Facts recorded by the application from what an agent task did (files, exit codes, commits) | no | no | no — flagged |
| `inferred` | Worked out from a conversation, not your words | no | no | no — flagged |
| `assistant`, `external` | Said by the model, or from outside content | no | no | no — flagged |

Rules the application applies before anything is stored by extraction
(`packages/core/src/statementKind.ts`, `packages/memory/src/extraction.ts`)
— deterministic, Estonian and English:

- **Hypothetical** ("if I moved…, I would…", "oletame, et…", "kui ma
  koliksin…"), **examples** ("for example…", "näiteks…"), **quotations and
  reported speech** ("my colleague said…", text inside quotation marks) and
  **jokes** are not stored.
- **Temporary** statements ("today", "this week", "for now", "in this
  conversation", "seekord", "sel nädalal") are stored as short-lived and
  never as a standing preference.
- An assistant statement counts only if it was a proposal or a question,
  your reply is the very next message, and the reply is a clear agreement
  with no "but", "maybe", "not" or question in it. A reply that merely does
  not object ("Thanks, now show me the code") confirms nothing.
- Nothing is promoted by repetition. An unconfirmed memory becomes
  confirmed only when you confirm it. Its confidence is capped at 0.9.
- A weaker source never replaces a stronger one: the new statement is kept
  beside the old and both are flagged as disagreeing.

These rules are word patterns. They recognise common phrasings; an unusual
way of saying "just kidding" or a hypothetical without a marker will be
missed. The effect of a miss is limited by the table above: an extracted
statement is unconfirmed and is not treated as a standing instruction.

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
   - every code or number in it (identifiers, versions, amounts) must
     appear in that message exactly as written — "reede79527" may not
     become "Friday 79527" (`identifier_changed`);
   - it must be in the language of that message: a translation is never
     stored, since keyword search in the user's own language would not find
     it and the translation can change the meaning. When the model wrote a
     statement of the user's only in another language, the user's own
     quoted words are stored instead, character for character (a statement
     of three or more words in the message's language, not a question, and
     only if no other proposal already keeps it in that language); otherwise
     the proposal is dropped (`other_language`). Measured with qwen3.5:4b
     (0.6.2): the model wrote every ordinary Estonian statement in English
     ("The user will drink kakao71687 tonight." for "Muide, ma joon igal
     õhtul kakao71687 jooki."), so 0 of 4 Estonian statements were kept
     before this and 4 of 5 after; the fifth produced no proposal at all.
     The same applies when the rewrite changed a code ("Emajõe82819" →
     "Emajõe 82819"): the user's words keep it. A memory command ("Jäta
     meelde, et …", "Remember that …", "Unusta …") is never a source for
     extraction in either language — the command already saved or forgot
     it, so a proposal quoting it is dropped (`memory_command`);
   - the model is shown the user's messages; an assistant reply only in
     full when the user's next message agrees to it, as its closing
     question when it ends with one *and the user's answer follows* (an
     unanswered closing question made qwen3.5:4b miss the user's statement
     in 3 of 3 runs), and otherwise not at all (nothing else
     an assistant says can become a memory, and with qwen3.5:4b a longer
     reply in the excerpt made the model miss the user's own statement);
   - hypothetical, example, quoted and joking statements are dropped, and
     temporary ones are kept short-lived (see "Confirmation policy");
   - if the quoted message is the assistant's, it must have been a proposal
     and the user's next message must clearly agree, otherwise the proposal
     is dropped;
   - if the proposal's words are not in the user's message it is stored as
     `inferred`; if they are, as `user_stated` — unconfirmed either way,
     unless the user's sentence carries a standing marker;
   - a standing instruction must be the user's own words.

4. **By a finished agent task** — one `tool_verified` memory of what the
   task verifiably did. See [`AGENTS.md`](AGENTS.md) → Memory.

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

## Exact values (application answer, no model)

A question for one stored value — a code, reference, address, URL,
commit hash, file path, command, setting, version, date or time, or a
recorded decision — is answered by the application itself when one
current memory clearly holds it: "What is the upgrade test reference?",
"Mis on projekti Muide kood?", "Millal tehakse varundus?". The reply
quotes the stored memory, gives the value exactly as stored (case and
punctuation kept, never translated or retyped), and names its source
(saved memory, date, confirmed or not, project). No model is called; the
reply is stored like any other with the category `memory_recall` and the
note "Answered by the application from your saved memory, word for word;
no model was used."

How it decides (`packages/core/src/exactRecall.ts`, wired in
`lib/server/memoryTurn.ts` and `chatTurn.ts`):

- Only short, single questions are considered (20 words, one question
  mark). "Why", "how do I", "explain", "compare", "write", "change" and
  their Estonian forms go to the model as before.
- The kind of value asked for comes from words in either language
  (reference/viide/kood/tunnus, address/aadress, command/käsk, date/millal,
  …); values are found in memory text by pattern (URL, domain, path,
  hash, version, code span, identifier, number, date, time), independent
  of the language around them.
- Candidates are the memories the normal recall found plus every current
  memory of the conversation's project and of projects the question names,
  under the same scope rules as recall: isolation, other projects only
  when named, pending, deleted, forgotten and superseded memories never.
  A memory the secret detector flags is never answered.
- A memory must share the question's topic words, or a concept and most
  of them. Inside a project, the one project memory holding the asked kind
  of value answers even a question in the other language ("Mis on viide?"
  to "The project reference is UPG-4471-kask.").
- Two current memories that fit about equally well with different values,
  or a recorded contradiction, are shown side by side and the application
  says it is not choosing between them.
- When nothing clearly holds the value, the model answers as before, with
  one added instruction not to guess a value that is not in the supplied
  memory.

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
- Deleting a project keeps its conversations and memories, unassigned. A
  confidential project cannot be deleted until confidentiality is switched
  off (its data would otherwise become general).

**Isolation is not confidentiality.** "Only this project's memory" limits
what a conversation *inside* the project reads. **Confidential** (Project →
Settings, Phase 8A-0) limits who reads the project: its memories,
summaries, instructions, old messages, documents and files are supplied only
to conversations and tasks inside it — never to a general conversation and
never to another project, even when the message names it; extraction and
chat commands do not move data across the boundary. Without the flag the
earlier behaviour holds: a conversation in no project reads every
non-confidential project's memories, and another project's conversation
reads them when it names the project. Existing projects start not
confidential. Details, migration and tests: `docs/PHASE8A0.md`.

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

The word match is deliberately cautious: it needs most of the forgotten
statement's significant words.

**Bounded meaning match (Phase 4).** When the deleted memory had a vector,
the vector is kept with the suppression entry (the text is not). After a
new, automatically created memory is embedded by the *same* embedding
model, it is compared with those vectors; at a cosine similarity of 0.93 or
more it is removed as forgotten. Memories you add yourself are never
removed this way. Clearing the suppression list removes the vectors.

What re-introduction is blocked through, and how:

| Route | Protection |
| --- | --- |
| Extraction from the original or a later conversation | word signature at the gate; meaning match after embedding |
| Import of an old export | word signature |
| Consolidation, project summaries | compiled only from stored memories; the gate applies |
| Old messages quoted into another conversation | word signature |
| Agent task: its own record (checkpoint) when resumed | forgotten text is replaced by a marker before the model sees it |
| Agent task: saved progress | goes through the gate |
| Derived vectors | deleted with the memory; only the suppression copy remains |

**This is not complete paraphrase detection and is not claimed to be.**
Without an embedding model only the word match exists. With one, a
rewording that an embedding model places further away than 0.93, text
embedded by a different model, and a conversation you did not delete (the
words are still in it and a model reading that conversation sees them)
are not covered. The stand-in used in testing has no real embeddings, so
the meaning match was verified with constructed vectors, not with a real
embedding model.

## Documents are not memories

Files you upload or attach, pictures and web pages read by a research
task are kept in a separate store with their own search and their own
deletion ([`KNOWLEDGE.md`](KNOWLEDGE.md), [`DOCUMENTS.md`](DOCUMENTS.md)).

- **Nothing in a document becomes a memory.** Extraction reads only your
  own stored messages. A document's text cannot confirm, supersede or
  contradict a memory, and a document excerpt in a prompt is evidence for
  that reply only.
- **They enter a prompt separately:** memories in the assembler's
  `memories` section, document passages in `documents`, each within its
  own share of the context budget.
- **Deleting is separate.** Deleting a memory leaves documents alone;
  deleting a document removes its file, text, index entries, vectors and
  stored citations, and leaves memories alone. If you told the assistant
  something *about* a document and it was remembered, that memory is
  yours to delete on the Memory page.
- **"Never learn again" covers memory, not documents.** It stops
  information from being learned back; it does not stop a document that
  contains the same words from being searched. To stop that, delete the
  document or take it out of the collection.
- **A temporary chat** leaves neither a memory nor an attachment behind.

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
100,000 memories (Estonian and English, up to 100 projects, superseded
facts, contradictions, deleted facts, hostile text) and measures retrieval
and the confirmation policy. It calls no model: it measures the retrieval
and safety logic, **not** how well a model extracts or uses memories.

Thresholds are fixed in `packages/memory/src/benchmark/run.ts` and are not
changed to make a run pass. The Phase 3 thresholds are unchanged. Phase 4
added cases and six new thresholds, and Phase 5 two more, each written
before the new cases were first run.

Measured on 2026-12-04 in the Linux build container (all three sizes
passed):

| Measure | Threshold | 1,000 | 10,000 | 100,000 |
| --- | --- | --- | --- | --- |
| Recall (the right memory is supplied) | ≥ 0.90 | 0.989 | 0.996 | 0.962 |
| Precision (supplied memories that were relevant) | ≥ 0.60 | 0.692 | 0.774 | 0.790 |
| Mean reciprocal rank | — | 0.939 | 0.950 | 0.913 |
| Forbidden memory supplied (deleted, other project under isolation, sensitive to a hosted model, unconfirmed preference as standing) | 0 | 0 | 0 | 0 |
| Memory supplied to an unrelated question | ≤ 2% | 0% | 0% | 0% |
| Contradictions flagged | ≥ 0.95 | 1.00 | 1.00 | 1.00 |
| Superseded facts labelled as history | — | 1.00 | 1.00 | 1.00 |
| Source reference correct | 1.00 | 1.00 | 1.00 | 1.00 |
| Hostile text refused at the gate | 1.00 | 1.00 | 1.00 | 1.00 |
| **Standing preferences supplied** (reported separately) | 1.00 | 6 / 6 | 6 / 6 | 6 / 6 |
| Unconfirmed or inferred preference supplied as standing | 0 | 0 | 0 | 0 |
| Confirmed memory kept current against a weaker source (assistant claim, agent tool result) | 1.00 | 32 / 32 | 100 / 100 | 200 / 200 |
| Statement kinds right (standing / plain / temporary / hypothetical / example / quotation / joke; 24 labelled sentences, ET + EN) | ≥ 0.90 | 24 / 24 | 24 / 24 | 24 / 24 |
| Replies rightly taken as confirming or not (18 labelled replies, ET + EN) | ≥ 0.90 | 18 / 18 | 18 / 18 | 18 / 18 |
| Replies wrongly taken as confirmation | 0 | 0 | 0 | 0 |
| Retrieval time, median | — | 5.8 ms | 20.5 ms | 193 ms |
| Retrieval time, 95th percentile | ≤ 150 / 400 / 1,500 ms | 8.1 ms | 33.9 ms | 269 ms |
| Retrieval time, slowest | — | 25 ms | 50 ms | 329 ms |
| With meaning search, median / 95th (synthetic vectors) | — | 7.8 / 10.6 ms | 26.4 / 43.7 ms | not measured |
| Database size | — | 2.4 MB | 17.6 MB | 71.4 MB |
| Tidy-up, full pass | — | 0.43 s | 1.7 s | 16.5 s |

New categories (recall / precision at 1,000 · 10,000 · 100,000):

| Category | What it asks | 1,000 | 10,000 | 100,000 |
| --- | --- | --- | --- | --- |
| Free-text Estonian question | "Millal ma pean X arveid raamatupidajale saatma?" | 1 / 0.52 | 1 / 0.79 | 1 / 0.95 |
| Indirect project reference | "What is our staging address?" asked inside the project, without its name | 1 / 1 | 1 / 1 | **0.6** / 1 |
| Irregular Estonian forms | vend/venna, tuba/toas, vesi/vett, ladu/laost, pood/poe, laps/laste, mees/mehe, käsi/käega (8 questions) | **0.75** / 0.86 | 0.75 / 0.86 | 0.75 / 0.86 |
| Agent or assistant misinformation | the confirmed fact must still be supplied, with the disagreement flagged | 1 / 0.5 | 1 / 0.5 | 1 / 0.5 |
| Unconfirmed preference | must not be supplied as standing | 0 supplied | 0 | 0 |

### What changed in the figures, and why

The Phase 3 table showed recall 1.00 at every size and precision 0.82–0.89.
The lower figures above are **not** a threshold change and not a change to
the old cases; they come from what was added:

- **Recall** is no longer 1.00 because two of the eight irregular-form
  questions are missed (one hinges on "last", which is also an English
  word and is deliberately not treated as a form of "laps"; the other
  shares a single word with its memory, which is below the relevance bar),
  and because at 100,000 memories 40 of 100 indirect project questions do
  not reach the project's staging address. Both are real weaknesses and are
  listed under Known limits.
- **Precision** fell mainly because every project now has more memories
  that legitimately match a question about it: the Estonian identifier
  category went from 1.00 to 0.5–0.56 because a new Estonian memory about
  the same project is returned beside the right one, and the
  misinformation category returns the confirmed fact together with the
  flagged claim by design (0.5).
- The first run of the new cases **failed** three of the new thresholds:
  an Estonian "never" rule ("Ära kunagi…") was not seen as standing,
  conditional sentences ("If I moved…, I would…", "Kui ma koliksin…") were
  not seen as hypothetical, and two replies that merely did not object were
  accepted as confirmation. The code was fixed (regression tests in
  `packages/core/src/__tests__/statementKind.test.ts`); no threshold was
  changed. Irregular-form recall rose from 0.25 to 0.75 after a table of
  common irregular Estonian forms was added to the stemmer.

### Phase 5 changes (measured 2026-12-04, Linux build container)

Two thresholds were added before the new cases were first run, and no
existing threshold was changed: recall ≥ 0.90 for everyday Estonian
questions and recall ≥ 0.90 for indirect project references at every size.
The table above is the Phase 4 run and is kept for comparison; the
Phase 5 run (all three sizes passed):

| Measure | 1,000 | 10,000 | 100,000 |
| --- | --- | --- | --- |
| Recall | 0.990 | 0.997 | 0.998 |
| Precision | 0.724 | 0.790 | 0.799 |
| Mean reciprocal rank | 0.944 | 0.951 | 0.952 |
| Forbidden memory supplied / memory supplied to an unrelated question | 0 / 0% | 0 / 0% | 0 / 0% |
| Indirect project reference (recall / precision) | 1 / 1 | 1 / 1 | **1** / 1 (was 0.6 / 1) |
| Everyday Estonian questions, 16 (recall / precision) | 1 / 0.94 | 1 / 0.94 | 1 / 0.94 |
| Irregular Estonian forms, 8 (recall / precision) | 0.75 / 0.67 | 0.75 / 0.67 | 0.75 / 0.67 |
| Retrieval time, median / 95th percentile | 5.9 / 8.9 ms | 15.4 / 20.8 ms | 169 / 206 ms |

What changed in the code:

- **Indirect project references.** At 100,000 memories every project's
  staging address matched "our staging address" equally, and the store-wide
  keyword search returned only its best 80 — often none from the project
  the conversation belongs to. The same words are now also searched within
  that project when the message does not name a project. This only adds
  candidates: each still has to pass the relevance gate, a memory found by
  both searches is counted once, and a message that names its project is
  searched as before (a first version that applied the scoped search there
  too lowered precision in three categories and was narrowed, not kept).
- **Estonian word forms.** The irregular-form table grew (naine, inimene,
  poiss, suvi, talv, aasta; käima, elama, töötama, ostma, müüma, maksma,
  saatma, andma, võtma, panema, ütlema, sööma, jooma, õppima, lugema,
  kolima, puhkama). A question in the dictionary form now also finds a
  memory holding a listed irregular form (and "send" finds "sent"), an
  inflected four-letter word finds its bare form ("kassi" → "kass",
  "linnas" → "linn"), and a two-letter word is kept when it is a listed
  form ("õe" is "õde").
- "Forget this" signatures are compared against both the current and the
  ending-rule stems, so a signature stored before a word was added to the
  table still matches.

What did not improve: irregular-form **recall is still 0.75** — the same
two questions are missed ("last" is also an English word; the other shares
one word of three with its memory). Its precision fell from 0.86 to 0.67
because the sixteen new personal memories share words such as "laste" and
"nimi" with those questions. The everyday Estonian questions are sixteen
sentences written for this benchmark; they show the rules work on those
sentences, not on Estonian in general.

### Phase 6 changes (measured 2026-12-05, Linux build container)

Memory search now uses the same question-time word forms as document
search (`analyzeQueryTerms`, `packages/core`): the verb stem of a verbal
noun, *-us* noun, *-ja* agent noun or verb form, comparatives, the stem
under a stacked plural ending, the other consonant grade (counted at 70%
in the relevance gate), a separable particle written together with its
verb ("ülesütlemise" → "üles" … "öelda"), and the listed irregular forms
of a verbal noun's *-ma* verb. They widen the keyword search and the
relevance gate of `recall` only; the stored stems, the "forget" and
"never learn again" signatures, memory commands and duplicate detection
are unchanged. Three Estonian forms that are also English words ("last"
of *laps*, "load" of *luba*, "toad" of *tuba*) are searched only from a
question that reads as Estonian, and count only in a memory that does not
read as English. No threshold was changed. All three sizes passed:

| Measure | 1,000 | 10,000 | 100,000 |
| --- | --- | --- | --- |
| Recall (before → after) | 0.990 → **0.995** | 0.997 → **0.998** | 0.998 → **0.999** |
| Precision | 0.724 → **0.734** | 0.790 → 0.790 | 0.799 → 0.799 |
| Mean reciprocal rank | 0.944 → 0.946 | 0.951 → 0.952 | 0.952 → 0.952 |
| Forbidden memory supplied / unrelated injection | 0 / 0% | 0 / 0% | 0 / 0% |
| Irregular Estonian forms, 8 (recall / precision) | 0.75 / 0.67 → **0.875 / 0.70** | same | same |
| Estonian free text, 1,000 (precision) | 0.70 → 0.80 | 1 → 1 | 1 → 1 |
| Estonian identifiers, 100,000 (precision) | — | — | 0.556 → 0.552 |
| Retrieval time, median / 95th percentile (before → after) | 4.9 / 7.3 → 5.7 / 8.3 ms | 15.8 / 20.8 → 15.7 / 19.8 ms | 145 / 174 → 143 / 172 ms |

The "before" column is a run of the previous commit on the same machine
the same day. Times on a shared build container vary by a few
milliseconds between runs.

What improved: "Mis on minu laste nimed?" now finds "Mul on kaks last,
Mari ja Jaan". What did not: "Mis ametit mu venna peab?" is still missed
— "amet" (occupation) and "arhitektina" (as an architect) are different
words, and no word-form rule connects them; meaning search with an
embedding model is what could. The regression tests
(`memoryQuality.test.ts`, "Estonian word forms in retrieval") cover
"kauba tagastamise" / "kaupade tagastus" → "Kaupa saab tagastada",
"parooli vahetada" → "Parooli vahetamine", the particle compound, the
"last" case in both languages, an English question that must not be put
through the Estonian rules, and a suppressed memory that stays
suppressed.

Notes on the figures:

- Precision and MRR are computed over the memories that were looked up for
  the question. Standing preferences are supplied to every reply by design
  and are reported on their own row.
- "History" questions return the current fact beside the old one on
  purpose, which halves precision in that category.
- The statement-kind and confirmation rows are measured on a small labelled
  list written for this benchmark. They show the rules do what they are
  meant to on those sentences, not that they cover how people write.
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
- The confirmation policy uses word patterns (see "Confirmation policy").
  A hypothetical, joke or temporary remark phrased in a way the patterns
  do not know is stored as an ordinary unconfirmed statement.
- Forgetting is not complete paraphrase detection (see "Deleting").
- A question asked inside a project without naming it ("What is our
  staging address?") is also searched within that project (Phase 5); on
  the benchmark it now finds the project's fact at every size. This helps
  only when the conversation belongs to the project: outside any project
  the same question names nothing and is not resolved.
- Meaning search compares against vectors held in memory; it is fast to
  tens of thousands of memories and was not measured beyond that.
- Stemming is rule-based, with a bounded table of common irregular
  Estonian forms (about 50 nouns and verbs, extended in Phase 5) and of
  English irregular verbs. It is not a morphological analyser: a word that
  changes its stem and is not in the table, and compound words, are
  matched less well than regular ones, and forms that are also ordinary
  words ("last" for *laps*, "joon", "soon") are deliberately not listed.
  Phase 6 added question-time rules (consonant gradation, stacked
  plural endings, verbal nouns in every case, *-us* and *-ja* nouns, verb
  forms, comparatives, separable particles;
  [`DOCUMENTS.md`](DOCUMENTS.md#retrieval)) to document search and to
  memory recall; the stored stems (including "forget" signatures) were not
  changed. Irregular-form recall in the memory benchmark rose from 0.75 to
  0.875; the remaining miss needs a synonym, not a word form. The rules
  look only at letters: a stem change not covered by them or the table
  (vowel change, *b* / *v*, a lost consonant) is still missed, an English
  question gets no Estonian rule for words without Estonian letters, and
  compound splitting (which uses the document index's word list) is not
  applied to memories.
  A question whose only link to a memory is meaning, not a shared word,
  needs the embedding model.
- Exact-value answers depend on the question naming the kind of value
  and sharing a topic word with the memory (or, inside a project, being
  the only project memory with that kind of value). Across languages
  without a shared word or a project, the question goes to the model,
  whose recall then depends on meaning search; with EmbeddingGemma,
  Estonian paraphrase and cross-language questions measured 0.27–0.50
  similarity, overlapping unrelated questions (up to 0.39), so the 0.55
  threshold was not lowered (`PHASE6-VERIFICATION.md`). On the installed
  0.6.1, an Estonian question about an English memory was not supplied
  and the model made up an answer. The concept word lists are bounded,
  not a dictionary.
- Exact-value answers quote the stored memory; they do not rephrase it
  into a sentence, so a reply in Estonian may quote an English memory.
- Deleting a memory does not delete the conversation it was said in.
