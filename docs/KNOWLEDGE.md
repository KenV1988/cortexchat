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

Synchronisation runs **when you ask for it**: the folder's *Synchronise* button on
the Knowledge page, or `POST /api/collections/<id>/folders/<folderId>`. There is no
background watcher and no timer; a file you change is not picked up until
the next sync. (A `sync` setting is stored with the folder, but nothing in
the app acts on it yet.)

A sync checks the folder again — it must still be approvable — and then:

- a new file is added;
- a changed file becomes a **new version** of its document; the old
  version is kept as history;
- a file that is gone has its document deleted — unless the scan was cut
  short by a limit, in which case nothing is deleted, because "not seen"
  does not then mean "removed".

The app only reads from an approved folder. It never writes to it, renames
anything in it or deletes a file from it.

Removing the approval
(`DELETE /api/collections/<id>/folders/<folderId>?documents=keep|remove`)
either keeps the documents already read or removes them.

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
| `POST /api/collections/<id>/folders` | Approve a folder `{ path, sync }` |
| `POST /api/collections/<id>/folders/<folderId>` | Synchronise now |
| `DELETE /api/collections/<id>/folders/<folderId>?documents=keep\|remove` | Remove the approval |

Document routes are listed in [`DOCUMENTS.md`](DOCUMENTS.md). Every route
validates its input and is filtered by `owner_id`.

## Not included

- No automatic folder watching.
- No synchronisation with cloud drives, e-mail or other services.
- No sharing of collections between users or devices.
- No per-document access rules inside a collection: a conversation that
  may read a collection may read all of it.
