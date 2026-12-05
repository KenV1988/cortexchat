# Knowledge: collections, folders and what a conversation may read

A *collection* is a named set of documents you want the assistant to be
able to look things up in — a contract folder, a product manual, a
project's notes. This page covers how collections are organised and, above
all, which documents a given conversation is allowed to read. How a file
is parsed, searched and cited is in [`DOCUMENTS.md`](DOCUMENTS.md).

In the app: **Knowledge** in the sidebar.

## Documents are not memories

They are stored, searched and deleted separately.

| | Memory ([`MEMORY.md`](MEMORY.md)) | Documents |
| --- | --- | --- |
| What it is | Short statements about you and your work | Files you gave the app |
| How it gets there | You say it, or it is learned from your words, through the ingestion gate | You upload it, attach it, or approve a folder |
| Where it enters a prompt | The assembler's `memories` section | The assembler's `documents` section, as numbered excerpts |
| Learned from? | — | **No.** Nothing in a document becomes a memory. Extraction reads only your own messages |
| Deleting | Memory page | Knowledge page; deleting a document does not touch memories, and the reverse |

A document's text can never confirm, supersede or contradict a memory, and
the "never learn again" list does not apply to documents: to stop the
assistant from reading a file, delete the file or take it out of the
collection.

## Collections and projects

- A collection has a name and an optional description.
- A collection can be **associated with one project**
  (`PATCH /api/collections/<id>` with `projectId`, or on the Knowledge
  page). Conversations in that project read it automatically.
- A collection that belongs to no project is read only when you pick it
  for a message.
- Deleting a collection deletes its documents.

## The scope rule

Decided in one place, the `scope` method in
`apps/web/lib/server/documentTurn.ts`, before anything is searched. For
one message the assistant may read:

1. **the files attached to this conversation;**
2. **the collections of the conversation's project;**
3. **the collections you picked for this message** in the composer.

Nothing else. A conversation in another project, or in no project, is not
given a collection it was not handed, and `POST /api/documents/search` from
that conversation finds nothing in it. Retrieval refuses to run without a
scope.

Two further rules:

- **Hosted model.** When the reply will come from a hosted (cloud) model,
  only the attachments and the collections you explicitly picked for this
  message are supplied. Project collections are withheld, and the reply
  carries a note saying so. In local-only and Private offline mode there
  is no hosted model, so this does not arise.
- **Greetings.** A message that is only a greeting does not search
  collections.

Within that scope, only passages that are about the question are supplied:
the retriever's relevance bar ([`DOCUMENTS.md`](DOCUMENTS.md#retrieval))
returns nothing rather than the closest loosely related text, and the reply
is then told the documents were searched and do not cover the question.
Document search and memory search stay separate: the bar applies to
documents only.

A freshly attached file that is still being read is waited for, up to 45
seconds; after that the reply carries a note that the file's content was
not available for it.

## Chat attachments

A file attached in the composer belongs to that conversation only.

- It is stored and parsed like any document, and deleted with the
  conversation.
- In a **temporary chat** it is removed when the chat ends: file, text,
  index entries, vectors.
- An attachment that was uploaded but never sent with a message is removed
  the next time the app starts, once it is more than 24 hours old.

## Approved folders

Instead of uploading files one by one, you can approve a folder on this
computer for a collection. The app then reads the supported files in it.

### What can never be approved

Checked in `packages/documents/src/folders.ts`, on the real path:

- a drive root, the whole home folder, the folder that contains home
  folders, operating-system folders;
- the app's own data folder;
- folders that hold secrets or other programs' private data: `.ssh`,
  `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker`, password stores, browser
  profiles, `AppData`, `Application Support`, `ProgramData`, `.config`,
  `.local`, `.cache`, `~/Library` and similar;
- `.git` and `node_modules`.

### What is never indexed inside an approved folder

- hidden files and folders;
- anything reached through a link (links are not followed);
- build and dependency folders (`dist`, `build`, `.next`, virtual
  environments, …);
- files whose names mark them as secrets: `.env` and its variants,
  `.npmrc`, SSH keys, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.kdbx`,
  `*.ppk`, `credentials.json`, `secrets.*`, browser login and cookie
  databases;
- unsupported or refused file types ([`DOCUMENTS.md`](DOCUMENTS.md));
- anything past 5,000 files or 12 levels deep. If the scan stops at a
  limit, the result says so.

This is a list of names, not a secret detector. A password saved in a file
called `notes.txt` is indexed like any other text. Approve folders that
hold documents, not folders that hold everything.

### Synchronisation

Synchronisation runs **when you ask for it** — the folder's *Synchronise*
button on the Knowledge page, or
`POST /api/collections/<id>/folders/<folderId>` — and, for a folder you
switched watching on for, in the background (next section). Without
watching, a file you change is not picked up until the next sync.

A sync checks the folder again — it must still be approvable — and then:

- a new file is added;
- a changed file becomes a **new version** of its document; the old
  version is kept as history;
- a file that was **renamed or moved** inside the folder keeps its
  document (same text, same index); only its place and name change;
- content the collection already holds under another name is **not
  indexed twice**;
- a file that is gone has its document deleted, with its text, index
  entries and vectors — unless the scan was cut short by a limit or files
  are still waiting for the next pass, in which case nothing is deleted,
  because "not seen" does not then mean "removed".

A sync is incremental. The app keeps a small note of what it saw last time
(size, modification time and content hash per file, in
`cache/folder-sync/` in the data folder). A file whose size and time are
unchanged is not read again; one that was only touched is read once and
recognised by its content. If that note is lost, the next sync reads every
file once and adds nothing twice. A file that was refused (not a supported
type, too large) is not read again until it changes.

If you delete a document that came from a folder but leave the file where
it is, the next sync adds it again. To keep a file out, add an exclusion
rule.

If the folder cannot be read — an unplugged drive, a folder that was
moved, or one that now points somewhere else — the sync is refused, the
reason is shown on the folder, and **no document is removed**.

The app only reads from an approved folder. It never writes to it, renames
anything in it or deletes a file from it.

### Watching a folder (optional, off by default)

Watching keeps a collection up to date without the *Synchronise* button.
It is **off** for every folder until you switch it on for that folder, and
it only ever applies to a folder you approved. Nothing else on the
computer is watched or scanned, and the rules above (refused places,
secret files, hidden folders, links) apply to every pass exactly as they
do to a manual sync.

Code: `packages/documents/src/folderWatch.ts` (the watcher and the
note of what was seen) and `apps/web/lib/server/folderSync.ts` (settings,
jobs, status).

When a watched folder is brought up to date:

- when the operating system reports a change under it, after the changes
  have been quiet for 2 seconds (a burst of saves leads to one pass; a
  steady stream still leads to one after 30 seconds);
- every 15 minutes, whether or not a change was reported;
- once shortly after the app starts, to catch what changed while it was
  closed.

The watcher itself reads nothing; it only notices that something
changed. Each pass is a job in the durable queue: it never runs on the
reply path, it runs at background priority (a chat reply goes first, and a
pass interrupted by one stops between files and continues later), it is
retried with backoff after an unexpected failure, and a waiting pass
survives a restart. One folder is processed at a time, and documents are
then extracted one at a time by the usual document queue.

**Exclusion rules** (per folder, at most 50, each at most 200 characters)
name paths that are never read. They are simple patterns, not regular
expressions, and ignore case:

| Rule | Leaves out |
| --- | --- |
| `*.tmp` | Every file or folder with that name pattern, at any depth |
| `drafts` | Every file or folder called `drafts`, at any depth, with everything in it |
| `archive/2019` | That path from the folder's root, with everything below it |
| `notes/**/private.md` | `private.md` anywhere below `notes` |

`*` stands for any characters within one name, `?` for one character,
`**` for any number of folders. Rules also apply to a manual sync. Adding
a rule removes the documents of files it now excludes at the next pass.

**Limits** (fixed; `FOLDER_WATCH_LIMITS`):

| Limit | Value |
| --- | --- |
| Folders watched at the same time | 20 |
| Files looked at per folder | 5,000 (beyond that the scan stops and says so; nothing is deleted) |
| Folder levels below the approved folder | 12 |
| Largest file | The document size limit for this computer (50 MB with 12 GB of RAM or more) |
| New or changed files stored per background pass | 50; the rest follows in the next pass, 5 seconds later |
| Folder passes at the same time | 1 |

**Pause and resume.** Watching can be paused for all folders
(`POST /api/folder-watch`); the per-folder switches and rules are kept,
waiting passes are dropped, and resuming queues one catch-up pass per
watched folder. *Pause background work* in Settings pauses folder passes
as well; after that pause ends, folders catch up at the next reported
change or within 15 minutes.

**Links and junctions.** A symbolic link is never followed and never read
through, and a Windows junction is reported to the app as a link and
treated the same way. As a second check, a folder is only entered if its
real location is still inside the approved folder. An approved folder that
was itself replaced by a link to another place is refused.

What is not established:

- Tested on Linux only. Change notices on Windows and macOS use the same
  Node API (`fs.watch`, recursive) but were not run there, and Windows
  junctions could not be created in the test environment — the junction
  rule rests on Node reporting a junction as a link and on the real-path
  check.
- Where the operating system cannot report changes (some network drives),
  the folder is shown as `polling` and only the 15-minute re-scan applies.
- Watching is limited by the app's rules above; it is not an
  operating-system restriction on what the app's process could read.

Removing the approval
(`DELETE /api/collections/<id>/folders/<folderId>?documents=keep|remove`)
either keeps the documents already read or removes them. Watching stops
with it: the switch, the exclusion rules and the note of what was seen are
removed.

## A document's life

| State | Meaning |
| --- | --- |
| queued | Stored; waiting to be read. One document is processed at a time |
| processing | Being parsed, chunked and indexed |
| ready | Searchable. Vectors may still be on their way; keyword search already works |
| failed | Could not be read; the reason is shown. Nothing half-extracted is searchable |
| cancelled | You stopped it. No passages are kept. It can be queued again |
| superseded | An older version, kept as history after *Replace* |

- **The same file twice.** A file with identical content in the same
  collection or conversation is not stored again; the upload reports the
  existing document.
- **Replace** uploads a new version. Searches use the newest version.
- **Reprocess** (*Read again*) reads the stored file again, for instance after an update
  changed the parser.
- **After a restart or a crash**, documents that were queued or being
  processed are queued again. Documents that were ready stay searchable.

## Deleting

Deleting a document removes, in one operation: the stored file and every
earlier version of it, the extracted text, passages, search-index entries,
vectors, tables, thumbnails, its links to messages, and the copies of its
passages stored as sources under earlier replies. An older reply keeps its
own text, but its Sources panel no longer shows the deleted passage.

The model's earlier *replies* are not rewritten: if a reply quoted the
document, the quotation is still in that message. Delete the message or
the conversation to remove that too.

Deleting a conversation deletes its attachments the same way.

## API

| Route | Purpose |
| --- | --- |
| `GET` / `POST /api/collections` | List; create `{ name, description? }` |
| `GET` / `PATCH` / `DELETE /api/collections/<id>` | One collection; change name, description or `projectId`; delete with its documents |
| `POST /api/collections/<id>/folders` | Approve a folder `{ path, sync?, watch?, exclude? }` and read it once |
| `GET /api/collections/<id>/folders/<folderId>` | The folder with its watch state |
| `PATCH /api/collections/<id>/folders/<folderId>` | `{ watch?, exclude? }` — switch watching on or off, replace the exclusion rules |
| `GET /api/folder-watch` | Paused or not, the limits, every approved folder with its state |
| `POST /api/folder-watch` | `{ paused }` — pause or resume watching for all folders |
| `POST /api/collections/<id>/folders/<folderId>` | Synchronise now |
| `DELETE /api/collections/<id>/folders/<folderId>?documents=keep\|remove` | Remove the approval |

Document routes are listed in [`DOCUMENTS.md`](DOCUMENTS.md). Every route
validates its input and is filtered by `owner_id`.

## Not included

- No watching of anything but folders you approved and switched on; no scan of the whole computer.
- No synchronisation with cloud drives, e-mail or other services.
- No sharing of collections between users or devices.
- No per-document access rules inside a collection: a conversation that
  may read a collection may read all of it.
