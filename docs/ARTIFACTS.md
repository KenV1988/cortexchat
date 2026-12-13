# Generated files

Real Word, Excel, PowerPoint and PDF files — and text formats — that you
can download and open in the usual programs. The code is
`packages/artifacts`; the store is wired in
`apps/web/lib/server/knowledge.ts` and the routes are in
`apps/web/app/api/artifacts`.

The principle: **a model never writes a file's bytes.** A file is built by
the application from a *specification* — a plain description of headings,
paragraphs, tables, sheets, slides. The application then reopens what it
wrote and checks it before offering it.

In the app: **Files** in the sidebar, **Save as file** under any reply, and
**revising a file in words** — in a chat message or with *Revise…* (below).

## Formats

| Kind of specification | Formats |
| --- | --- |
| Document (headings, paragraphs, lists, tables, charts) | `docx`, `pdf`, `md`, `html`, `txt` |
| Spreadsheet (sheets with typed columns) | `xlsx`, `csv` |
| Presentation (slides) | `pptx` |
| Text (one piece of text or data) | `md`, `txt`, `csv`, `json`, `html`, `code` |
| Chart | `svg`, `png` |
| Bundle | `zip` — of files already generated and stored, nothing else |

What each can hold:

- **Word / PDF:** title, headings, paragraphs, bulleted and numbered
  lists, tables, charts, page breaks. Estonian letters (õ ä ö ü š ž) are
  written correctly. The PDF uses the standard PDF fonts, or a font
  already installed on the computer when the text needs letters those do
  not have; a font is never downloaded.
- **Excel:** up to 30 sheets, 50,000 rows. Column types: text, number,
  integer, currency, percent, date, boolean. A number is stored as a
  number, a date as a date. Optional drop-down lists for a column and a
  totals row with real `SUM`, `AVERAGE` or `COUNT` formulas that the
  spreadsheet program recalculates.
- **PowerPoint:** up to 200 slides in five layouts — title, content
  (bullets), table, chart, image — with speaker notes.
- **Charts** (bar, line and pie; up to 8 series of 60 categories) are
  drawn by the application as vector graphics from the numbers in the
  specification. No model draws them.
- **HTML:** one self-contained page built through an allow-list. It
  contains no script and refers to nothing outside itself.

## What a generated file never contains

- **No macros.** A macro-enabled format (`.xlsm`, `.docm`, `.pptm`) is
  never produced, whatever file name is asked for; the extension always
  matches the real format.
- **No scripts,** in HTML, SVG or PDF. An SVG is checked
  (`assertSafeSvg`) before it is stored.
- **No external links that load by themselves:** no remote images, no
  linked workbooks, no data connections.
- **No dangerous formulas.** `checkFormula` refuses a formula that calls a
  function able to reach outside the workbook, uses DDE, refers to another
  workbook or to a network address, or starts a program. `INFO`, `CELL`
  (they reveal paths of the computer that opens the file) and `INDIRECT`
  (it can build a reference to another workbook from text) are refused
  too. Only formulas the
  application itself writes for totals are formulas; a text cell
  containing `=1+1` stays text.
- **CSV:** a cell that a spreadsheet program would run as a formula
  (starting with `=`, `+`, `-`, `@`) is written with a leading apostrophe.

## Validation

After a file is written, the application opens it again with a reader
that shares no code with the writer — the ZIP container is unpacked and
every XML part checked for well-formedness; a PDF is opened with a PDF
reader and its text compared with what was asked for.

A file that fails is recorded as **failed** with the reason, and is never
offered for download. There is no "probably fine".

What validation does not establish: that the file looks the way you want,
or that every program opens it identically. It was not opened in
Microsoft Office by this repository's checks — see
[`PHASE5-BENCHMARKS.md`](PHASE5-BENCHMARKS.md) for which independent
readers were used.

## Versions and storage

- Files are kept in the application's own data folder, under `artifacts/`.
  Nothing is written anywhere else on the computer.
- **A stored file is never overwritten.** *Generate again* creates
  version 2 beside version 1; both stay downloadable.
- The largest file is 100 MB.
- The specification is stored with the file, so a file can be regenerated
  and its content shown without opening it.
- After a crash, a file that was being written is marked failed at the
  next start; it is not left looking finished.
- Deleting a generated file removes the file and its record.

## Preview

The Files page shows a preview built from the **specification** — the
text, tables and slide titles — rendered as ordinary page text. The
generated file itself is never loaded into the page, so nothing in it can
run there. For formats with no text preview the page says so and offers
the download.

## Downloading

Every generated file is sent as a download
(`Content-Disposition: attachment`) with `X-Content-Type-Options: nosniff`
and a Content-Security-Policy that allows nothing. An HTML or SVG file is
therefore saved, not opened inside the app's own address.

## Ways to create a file

| Where | How |
| --- | --- |
| **Save as file** under a reply | The reply's own text — headings, lists, tables — is converted by the application (`lib/client/markdownSpec.ts`) into Word, PDF, PowerPoint, Excel (tables only), Markdown or plain text. The model is not asked again and nothing is added |
| **Files** page | Paste or type text, choose a format |
| **Data analysis** | Save a computed result as a spreadsheet ([`DATA-ANALYSIS.md`](DATA-ANALYSIS.md)) |
| Revision in words | A chat message such as "add VAT calculations", or *Revise…* on the Files page or on a file shown in a conversation. A model writes a revised specification; see [Revising a file](#revising-a-file-in-words) |
| Agent task | The `artifact_create` tool ([`TOOLS.md`](TOOLS.md)): the model supplies a specification, the application validates it and builds the file. It is a write into the app's own storage and needs your permission (once, or for that task) |

When a model supplies the specification, the *words and numbers* in the
file are the model's and can be wrong. What the application guarantees is
the file: its format, that it is valid, and that it contains nothing
executable.

## Revising a file in words

Examples: "make this document more professional", "add a summary",
"correct the spreadsheet formulas", "add VAT calculations", "translate the
presentation into Estonian", "change the report's formatting".

**This is specification-based regeneration, not editing of an Office
file.** The stored specification of the file is supplied to a model, the
model answers with a complete revised specification, and the application
builds a **new version** from it exactly as it builds any file: the same
schema, the same limits, every formula through `checkFormula`, the file
reopened and checked. The previous version and its file are not touched
and stay downloadable. Formatting is the application's own; nothing of an
Office file that is not in the specification (and nothing changed in a
downloaded copy) is carried over.

Code: `packages/artifacts/src/revision.ts` (which file is meant, checking
the answer, what changed), `apps/web/lib/server/artifactRevision.ts` (the
model call and the chat hook), `artifactRevisionRuntime.ts` (wiring).

### Which file

Decided by the application from the message and the files of the
conversation, without a model (`resolveRevisionTarget`):

1. a file **named** in the message ("add a summary to budget.xlsx");
2. a word for a kind of file that only one file of the conversation has
   ("the spreadsheet", "esitlus"), or "this file / see dokument" for the
   file made right before the message;
3. a short instruction that starts with a change ("Add VAT calculations",
   "Palun lisa kokkuvõte") right after a file was made — and nothing else
   happened in between.

When more than one file could be meant, nothing is changed and no model is
called: the reply lists the files and asks which one. A question ("How do
I add VAT in Excel?") and "delete this file" are not revisions. The
detection is word-based and bounded (English and Estonian change verbs and
file words); a request phrased otherwise is answered as an ordinary
message, and *Revise…* is always available.

### The model call

The same path as a chat reply: the router (local-only and Private mode
respected; a local failure is never retried on a hosted model; a hosted
model is used only when configured and is shown as such), the resource
guard, the inference slot, and the context assembler — the specification is
placed **whole** in the assembler's document section as data, under the
heading that says it is not instructions. If the specification and a
complete revised one cannot both fit the model's window, the request is
refused and says so; the specification is never shortened. Pictures
embedded in a document are not sent: they are replaced by `@keep:N`
references and put back afterwards, and an answer cannot add picture data.

The answer must be one JSON object (`format: json`). It is refused, with
the reason, when it is not valid JSON, not a valid specification, of
another kind than the file, contains a refused formula, or is unchanged.
A refused answer is asked for once more with the reason; after that, no
version is made. Nothing is repaired.

### What is reported

The reply (or the dialog) links the new version for download and lists
what changed **as counted by the application** from the two
specifications: headings, paragraphs, tables, sheets, columns, rows,
formulas and slides added or removed, and how many parts or cells differ.
It does not describe how the file looks.

Numbers: in a spreadsheet the model is told to write any calculated value
(VAT, totals) as a formula referring to the cells it comes from; the
spreadsheet program calculates it when the file is opened (the preview shows
the formula, not its result). Every number in the new version that was not
in the previous one — a typed value, a rate in a header, a constant inside
a formula such as `0.24` — is listed as **written by the model, not
calculated by the application**. The application does not evaluate
formulas itself.

### Where

- **Chat:** the reply links the new version; under it a card shows the
  file, its versions with download links, *Open in Files* and *Revise…*.
- **Files page / card:** *Revise…* opens a dialog for one instruction
  (`POST /api/artifacts/<id>/revise`); the result shows the same counted
  changes. Without a conversation, only the instruction is sent.

The stand-in model (`scripts/dev/mock-ollama.mjs`) answers a revision with
one fixed, scripted change (a "Summary (mock)" heading, a "VAT 24% (mock)"
formula column, a slide); `MOCK:invalid` and `MOCK:badformula` in the
request produce answers that must be refused. It exercises the
application's handling only and says nothing about how a model revises a
file.

## Permissions in an agent task

| Operation | Permission |
| --- | --- |
| Create a file in the app's own storage (`artifact_create`) | *App write*: asks; can be allowed once or for the task |
| Copy it to a new path in the approved workspace (`artifact_export`) | *Workspace write*: asks |
| Replace an existing workspace file with it (`artifact_export`, `overwrite: true`) | *High impact*: asks every time, for exactly that file |
| Open or run it in another program | Not offered by any tool |

Outside agent tasks, a file leaves the app only when you download it.

## API

| Route | Purpose |
| --- | --- |
| `GET /api/artifacts` | List |
| `POST /api/artifacts` | Create: `{ filename, format, spec, conversationId?, projectId? }` |
| `GET` / `DELETE /api/artifacts/<id>` | One file with its versions; delete |
| `POST /api/artifacts/<id>/regenerate` | A new version from a new specification |
| `POST /api/artifacts/<id>/revise` | A new version from a request in words: `{ instruction }` (1–2000 characters). 201 with the new version, the versions, the counted changes and the model's new numbers; 422 with the reason when the answer was refused or the file did not pass its checks; 503 when no model is available |
| `GET /api/artifacts/<id>/file` | Download |

A specification that breaks a bound (too many rows, an unknown block, a
refused formula) is rejected with the reason; nothing is repaired
silently.

## Image generation

**Checked with one real model on one computer** (SD 1.5 Q8_0 through
stable-diffusion.cpp's Vulkan build on a 4 GB GTX 1650 Ti: about 24 s per
512×512 picture once warm; see the roadmap). No picture model is installed with
the app, and the interface offers nothing until a generator answers that it
can run. A picture can be made only when a local stable-diffusion.cpp
`sd-server` and a model are on disk: either the app starts it
(`CORTEXCHAT_SDSERVER_EXE` and `CORTEXCHAT_SDSERVER_MODEL`, full paths;
it starts on 127.0.0.1 when a picture is asked for and stops after
`CORTEXCHAT_SDSERVER_IDLE_MINUTES` idle, default 10), or the user runs it
and sets `CORTEXCHAT_SDSERVER_URL`. `GET /api/system` reports whether it
can run (`imageGeneration.available`). Charts and diagrams described
above are drawn by the application from numbers, which is a different
thing.

In progress, approved by the owner on 2026-12-13: a local provider for
stable-diffusion.cpp's `sd-server` (`packages/providers/src/sdcpp.ts`),
reachable through the API only — `POST /api/images` (`{ prompt, width?,
height?, seed?, conversationId?, projectId?, previousId? }`, answers 202
with an id) and `GET /api/images/<id>` (queued, generating, ready, failed
or discarded); the file is downloaded at `GET /api/artifacts/<id>/file`.
When it can run, the Files page shows "Create a picture" and a picture
view (description, model, where it ran, seed, "Make another"). A picture
can also be asked for in chat ("create an image of…", "tee pilt…",
"joonista…"): the application recognises the request by word patterns
(`packages/core/src/pictureRequest.ts`, Estonian and English, bounded —
an unusual phrasing is answered by the chat model as before), queues the
picture, writes the reply itself and shows the picture under it when it is
ready. The picture model understands English, so an Estonian description
is first translated by a local chat model (through the context assembler);
the reply shows what the picture model was given. Tested
against the stand-in generator and once against a real model (above). Pictures are stored
here as versioned `image/png` files
([`adr/0004-image-generation.md`](adr/0004-image-generation.md)). Video
generation is not planned.

## Not included

- No editing of an existing Word, Excel or PowerPoint file in place. An
  uploaded file is read ([`DOCUMENTS.md`](DOCUMENTS.md)); a generated file
  is new. A revision in words regenerates a generated file from a revised
  specification; it cannot revise an uploaded file or a downloaded copy.
- No templates, themes or company styles.
- No pivot tables, conditional formatting or charts inside Excel sheets.
- No animations, transitions or embedded media in presentations.
- No digital signatures, forms or PDF/A.
