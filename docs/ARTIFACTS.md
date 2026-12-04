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

In the app: **Files** in the sidebar, and **Save as file** under any reply.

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
  workbook or to a network address, or starts a program. Only formulas the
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
| Agent task | The `artifact_create` tool ([`TOOLS.md`](TOOLS.md)): the model supplies a specification, the application validates it and builds the file. It is a write into the app's own storage and needs your permission (once, or for that task) |

When a model supplies the specification, the *words and numbers* in the
file are the model's and can be wrong. What the application guarantees is
the file: its format, that it is valid, and that it contains nothing
executable.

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
| `GET /api/artifacts/<id>/file` | Download |

A specification that breaks a bound (too many rows, an unknown block, a
refused formula) is rejected with the reason; nothing is repaired
silently.

## Image generation

**Not implemented.** The app cannot create pictures from a description.
There is no image-generation model and no setting; nothing in the
interface offers it. Only the contract a future provider would implement
exists (`ImageGenerationProvider` in `packages/core/src/imageGeneration.ts`);
nothing implements it, and `GET /api/system` reports
`imageGeneration.available: false`. Charts and diagrams described
above are drawn by the application from numbers, which is a different
thing.

## Not included

- No editing of an existing Word, Excel or PowerPoint file in place. An
  uploaded file is read ([`DOCUMENTS.md`](DOCUMENTS.md)); a generated file
  is new.
- No templates, themes or company styles.
- No pivot tables, conditional formatting or charts inside Excel sheets.
- No animations, transitions or embedded media in presentations.
- No digital signatures, forms or PDF/A.
