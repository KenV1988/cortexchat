# Backup and restore

Copies of your conversations, memories, projects, documents, generated
files and settings, kept on this computer, and a way to bring them back.
The code is `packages/db/src/backup.ts`; it is wired in
`apps/web/lib/server/backup.ts` and the routes are under
`apps/web/app/api/backup`.

Nothing is uploaded anywhere. A backup is a folder on a disk you choose.

## What a backup contains

| Included | How |
| --- | --- |
| The database: conversations, messages, memories, projects, collections, document text and index, agent tasks, settings, model measurements | A consistent copy made with SQLite's online backup while the app keeps running — never a copy of the open database file |
| Uploaded documents (`files/documents/`) | Copied file by file, each with a SHA-256 checksum |
| Generated files (`artifacts/`) | The same |

| Never included | Why |
| --- | --- |
| API keys, the access password, `.env`, credential stores | Only the database and the two folders above are read; nothing else in the data folder, and nothing outside it, can enter a backup. Secrets are not in the database |
| Temporary conversations, their attachments and generated files | Removed from the database *copy*, which is then rebuilt so their text is not left in unused pages. Your running data is not touched |
| Caches (OCR), downloaded models | Rebuilt or re-downloaded when needed |
| Links (symlinks, junctions) inside the stored-file folders | Never followed, never copied |

After a restore, **enter API keys again** if this is a new computer: they
were never in the backup.

A backup is not encrypted. It contains your conversations and documents in
readable form; keep the folder somewhere you trust.

## Format

A folder named `cortexchat-backup-<date>-<time>-<4 characters>` (UTC):

```
manifest.json      what the backup is and what is in it
database.sqlite    the database copy (one plain file)
files/documents/   uploaded documents
artifacts/         generated files
```

`manifest.json` records the format version, the application version, how
many schema migrations the database has had, when it was made, how many
conversations, messages, memories, projects, documents and generated files
it holds, and every file with its size and checksum. It holds no user
name, computer name or full path.

The list of backups is read from the folder itself; there is no separate
index that could disagree with what is on disk.

## Where backups are kept

By default in `backups` inside the application's data folder. You can
choose another folder (another disk is the sensible choice — a backup on
the same disk does not survive that disk failing). The folder must be a
full path and cannot be the data folder itself or lie inside the folders
the app manages.

The "pre-restore" backup (below) is always written to the default folder,
because it is made by moving files, which only works on the same disk. If
you chose another backup folder, look for it in `<data folder>/backups`.

## Operations

- **Back up now.** Refused with a clear message when the disk has too
  little free space. One backup or restore runs at a time.
- **Scheduled backups.** Off by default. When switched on: every N hours
  (1 hour to 90 days), through the app's background job queue, behind
  anything you are doing. They run only while the application is running.
- **Retention.** Applies to *scheduled* backups only: keep at most N,
  and/or remove those older than N days. Backups you made by hand and
  pre-restore backups are removed only by you. The newest readable backup
  is never removed, whatever the settings say.
- **Verify.** Reads the description, recomputes every checksum, refuses
  anything that is not a regular file, runs SQLite's integrity check on the
  database copy and compares its contents with the counts in the
  description.
- **Delete.** Removes that backup's folder.

## Restoring

1. **Preview.** Shows what the backup contains next to what you have now,
   whether its schema is the same, older (it will be upgraded) or newer
   (refused — update the app first), and the result of a full
   verification. A backup that fails verification cannot be restored.
2. **Confirm.** The restore must carry the confirmation value the preview
   returned for exactly that backup.
3. **Prepare.** The backup is copied into a staging folder inside the data
   folder, every checksum is checked again during the copy, an older
   database is upgraded to the current schema and checked. *Your current
   data is not touched by this step.*
4. **Restart CortexChat.** The swap happens at the next start, before the
   database is opened: the current database and file folders are **moved**
   into a new backup of kind `pre-restore`, and the prepared data is moved
   into place. Nothing is deleted. The restart is required — the running
   application keeps using the old data until then, and anything you add
   between preparing and restarting ends up in the pre-restore backup, not
   in the restored data.

A prepared restore can be withdrawn before the restart.

To undo a restore, restore the `pre-restore` backup.

### Interruptions

| What stopped | What happens at the next start |
| --- | --- |
| A backup, part-way | Its unfinished folder (`….partial`) is removed. A folder under its final name is always complete: it gets that name only after the description was written |
| Preparing a restore | The staging folder is removed; nothing was changed |
| The swap itself (power cut, crash) | A journal file records that a swap was under way; the previous data is moved back and the restore is reported as rolled back |
| A failing step during the swap | The same roll-back, immediately |

### Safety checks

- A backup identifier is only accepted in its exact form; it cannot name
  another folder.
- Every path in a description must be a plain relative path under
  `files/documents/` or `artifacts/`. Absolute paths, `..`, drive letters
  and backslashes are refused, so a tampered backup cannot write outside
  the data folder.
- A restore only ever writes inside the data folder.

## API

| Route | Purpose |
| --- | --- |
| `GET /api/backup` | Backups (newest first), folder, schedule settings, a restore waiting for a restart, the last restore's outcome |
| `POST /api/backup` `{}` | Back up now |
| `POST /api/backup/<id>/verify` | Full verification |
| `GET /api/backup/<id>/preview` | Restore preview with the `confirm` value |
| `POST /api/backup/restore` `{ id, confirm }` | Prepare a restore (answers `202`, `restartRequired: true`) |
| `DELETE /api/backup/restore` | Withdraw a prepared restore |
| `DELETE /api/backup/<id>` | Delete a backup |
| `GET` / `PUT /api/backup/settings` | Schedule, retention, folder |

## Limits — what this does not do

- No encryption and no password on a backup.
- No off-site or cloud copy; copy the folder yourself if you want one.
- No restore without a restart, and no partial restore (one conversation,
  one project): it is all or nothing. Memory export/import
  ([`MEMORY.md`](MEMORY.md)) covers moving memories alone.
- A scheduled backup needs the application to be running at that time.
- The free-space check is an estimate made before copying.
- Checksums detect damage and accidental change. They are stored beside
  the data, so they do not prove a backup was not deliberately altered by
  someone who can write to the folder.
- Verified by automated tests on Linux with real SQLite and real files
  (round trip, corruption, interruption, roll-back, schema upgrade and
  refusal, unsafe paths, retention). Not yet run on Windows; moving the
  database file at start assumes no other program holds it open.
