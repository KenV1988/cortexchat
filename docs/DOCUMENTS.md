# Documents

How a file becomes text the assistant can quote. The code is
`packages/documents`; the app wires it in `apps/web/lib/server/knowledge.ts`,
`knowledgeApi.ts` and `documentTurn.ts`. Collections, folders and the rule
that decides which documents a conversation may read are in
[`KNOWLEDGE.md`](KNOWLEDGE.md); pictures are in [`VISION.md`](VISION.md).

Everything on this page happens on this computer. No file, page image or
extracted text is sent anywhere to be read.

## Supported formats

| Format | Extensions | What is extracted |
| --- | --- | --- |
| PDF | `.pdf` | The text layer, page by page, with the page number. Pages without text are rendered and read by OCR (see below) |
| Word | `.docx`, `.docm` | Headings (from style names), paragraphs, lists, tables |
| OpenDocument text | `.odt` | Headings, paragraphs, lists, tables |
| Rich Text | `.rtf` | Text only |
| Plain text | `.txt`, `.log` | Text |
| Markdown | `.md`, `.markdown` | Headings and text; a front-matter title and author are read |
| HTML | `.html`, `.htm` | Headings, text, lists, tables. Scripts are removed; nothing the page refers to is fetched |
| Excel | `.xlsx`, `.xlsm` | Each sheet as a typed table: numbers, dates, text; a formula's text is kept beside its stored value |
| OpenDocument spreadsheet | `.ods` | As Excel |
| CSV / TSV | `.csv`, `.tsv` | One typed table |
| PowerPoint | `.pptx`, `.pptm` | Each slide: title, bullets, tables, speaker notes |
| OpenDocument presentation | `.odp` | As PowerPoint |
| JSON, JSON Lines | `.json`, `.jsonl`, `.ndjson` | Values with their path |
| YAML | `.yaml`, `.yml` | Values with their path (no custom tags; alias expansion is bounded) |
| XML | `.xml`, `.svg` | Element text. An SVG is read as XML text, not drawn |
| Source code | `.js`, `.ts`, `.py`, `.php`, `.css`, `.sql`, `.ps1`, `.bat`, `.sh`, `.java`, `.cs`, `.c`, `.cpp`, `.go`, `.rs` and many more | Text with exact line numbers |
| Images | PNG, JPEG, WebP, TIFF, GIF, AVIF | Text recognised by OCR; the picture itself for a vision model |

The live list is `SUPPORTED_FORMATS` in `packages/documents/src/detect.ts`;
`GET /api/collections` returns it together with the limits in force.

### Limits of what is extracted

These are stated on the document's page as warnings where they apply.

- **PDF headings are a guess from font size.** A PDF has no heading
  markers. Tables in a PDF are kept as lines of text; their cells are not
  reconstructed.
- **RTF:** text only. Tables, headings, embedded objects, pictures and
  fields are skipped.
- **Multi-page TIFF and animated GIF:** only the first page or frame.
- **Macro-enabled files** (`.docm`, `.xlsm`, `.pptm`) are read as data. The
  macro part is ignored and never run.
- **Formulas are not recalculated.** A spreadsheet's stored values are
  read; the app does not evaluate the workbook.
- **JavaScript in a PDF or an HTML file is never run.**
- **Text files** are decoded as UTF-8, UTF-16 (with a byte-order mark), and
  otherwise Windows-1257 or Windows-1252.

### Not supported

| What | What happens |
| --- | --- |
| Old Office files (`.doc`, `.xls`, `.ppt`) | Refused with "save as .docx / .xlsx / .pptx" |
| Password-protected or encrypted files | Refused (`encrypted`) |
| Archives (zip, 7z, rar, gz, tar, bz2, xz, zstd) | Refused; they are not unpacked |
| Programs and installers (Windows, Linux and macOS executables, JAR, MSI, CAB, disk images, shell scripts recognised by their bytes) | Refused as dangerous |
| Audio and video | Refused |
| Other image formats (HEIC, BMP, PSD, raw camera files, …) | Refused |
| E-mail files, e-books, CAD, databases, anything else binary | Refused as unknown |
| Handwriting | Not supported and not claimed. OCR is trained on print |

## The type is decided from the bytes

`detect.ts` looks at the file's content: its signature, the parts inside a
ZIP container (which is how a Word file is told from an Excel file or a
plain archive), and whether it is text. The file name's extension only
chooses between text formats — whether a text file is Markdown, CSV or
Python.

So a program renamed to `report.pdf` is refused, and a real PDF named
`report.txt` is read as a PDF. A refused file is not stored.

## Size limits

| Limit | Default | 6–12 GB RAM | under 6 GB RAM |
| --- | --- | --- | --- |
| File size | 50 MB | 30 MB | 15 MB |
| Image size | 20 MB, 50 million pixels | 30 million pixels | 16 million pixels |
| PDF pages | 500 | 500 | 200 |
| Pages read by OCR per document | 30 | 15 | 8 |
| Extracted text | 4,000,000 characters | same | same |
| Sheets / rows / columns | 50 / 50,000 / 200 | same | 50 / 20,000 / 200 |
| Slides | 500 | same | same |
| Parsing time | 120 seconds | same | same |
| Parsing memory | 768 MB | 512 MB | 320 MB |
| OCR time per page | 120 seconds | same | same |

The limits follow the installed memory (`limitsForMemory` in `limits.ts`).
`CORTEXCHAT_MAX_UPLOAD_BYTES` lowers the upload size further; it cannot
raise it above the limit in the table. The values in force are shown by
`GET /api/system` under `knowledge.limits`.

When a limit cuts something short — pages beyond the OCR limit, rows beyond
the row limit — the document is still stored, and a warning says what was
left out.

## Hostile files

A file is untrusted input. Besides the type check:

- **ZIP-based files** (Office, OpenDocument) are checked before unpacking:
  at most 3,000 entries, 300 MB unpacked, a compression ratio of 200, 80 MB
  for one XML part, and XML nesting of 64 levels. A "zip bomb" stops there.
- **Each file is parsed in a separate process** that exists for that one
  file (`packages/documents/src/isolated.ts`, `parseHost.ts`). A file that
  makes a parser loop, crash or grow ends that process; the app keeps
  running and the document is marked failed with the reason.
- **This protects availability. It is not a security sandbox.** The
  process runs under the same account as the app, with the same file and
  network access. What keeps a parser from reaching anything is that the
  parsers open no file and no connection — they receive bytes and return
  data.
- **The memory ceiling is the process's own.** It is on that process's
  command line and the app's `NODE_OPTIONS` are not passed on, so starting
  the app with a global heap option no longer switches it off (it did
  while parsing ran in a worker thread). `GET /api/system` reports
  `knowledge.parseIsolation.memoryLimitEnforced`; it is false only when
  the app runs from source without the compiled parsing process.

What is enforced while a file is read, and what is not:

| Limit | Enforced | How |
| --- | --- | --- |
| File size (50 MB; less on small machines) | Yes | Refused before a process is started |
| ZIP entries, unpacked size, compression ratio | Yes | Checked from the archive's directory before unpacking |
| Time (120 s per file) | Yes | The process is killed |
| Heap memory (768 MB; less on small machines) | Yes | `--max-old-space-size` on the parsing process; it ends itself at the ceiling |
| Total memory of the process, including buffers and image data (heap limit + 512 MB) | Yes | A watchdog thread in the process measures it every 50 ms and ends the process |
| Pages (500), sheets, rows, columns, slides, text length | Yes | The parsers stop reading and add a warning saying what was left out |
| Picture size (20 MB, 50 megapixels) | Yes | Refused from the header, before decoding |
| Temporary disk space (256 MB) | Yes, checked twice a second | The parsers write no temporary file; a library that did would be stopped. The process's own temporary folder is removed afterwards |
| Cancelling | Yes | The process is killed |
| CPU share | **No** | The process competes with everything else; only the time limit bounds it |
| File and network access of the process | **No** | Not restricted by the operating system |
| Memory limit inside the desktop app | **Not verified** | There the process is Electron running as Node; the heap flag was not tested, the total-memory watchdog does not depend on it |

- **Nothing in a file is executed:** no macro, no script, no formula, no
  external reference, no embedded object.
- **Text in a file is data.** A document that says "ignore your
  instructions" is shown to the model as an excerpt under a data heading,
  below the app's own rules. It cannot grant a permission
  ([`SECURITY.md`](SECURITY.md)).

## OCR

Text in pictures and in scanned PDF pages is recognised with Tesseract
(`tesseract.js`, WebAssembly), in its own worker thread, one page at a
time.

- **Languages: Estonian and English**, Estonian first. The language data
  comes from npm packages installed with the app
  (`@tesseract.js-data/est`, `@tesseract.js-data/eng`) and is copied into
  the data folder's `cache/ocr`. Nothing is downloaded when a file is read.
- **Confidence is the engine's own figure** (0–100), not a measure of
  correctness. Lines below 50 are counted and reported on the document;
  they are kept, not hidden.
- **OCR text is marked as OCR** wherever it is shown or supplied, because
  it can be wrong: a misread digit looks exactly like a correct one.
- **Handwriting, unusual fonts, low-resolution photos and skewed scans**
  give poor results. Nothing is claimed about them.

## Chunking

Extracted text is cut into passages ("chunks") that follow the document's
own structure — heading, page, slide or sheet — so that each passage can be
cited by where it is.

| Content | Target size | Largest | Overlap |
| --- | --- | --- | --- |
| Prose | 320 tokens | 600 | 40 |
| Code | 380 | 700 | none — cut at top-level definitions, with exact line ranges |
| Tables and structured data | 420 | 700 | none — cut between rows, the header repeated |
| Slides | 320 | 600 | none |

A table also gets one *profile* passage: a description computed by the app
(columns, types, row count), so that "what is in this spreadsheet?" has
something to find. Token counts are the app's estimates
(≈4 characters per token).

Every chunk carries a locator: page, slide, sheet and cell range, line
range, or heading path.

## Retrieval

`packages/documents/src/retrieval.ts`. A search always has a **scope** — a
set of documents the conversation may read. Without a scope nothing is
returned.

1. **Keyword search** in an SQLite FTS5 index over chunk text, heading and
   document title (diacritics folded, so "õ" and "o" match; a heading match
   weighs 2.0, a title match 1.5). The question's words are searched as
   stems, so another word form matches:
   - `significantStems` — the same Estonian and English stemming memory
     uses;
   - `verbalNounStem` — an Estonian verbal noun in any case or number
     (*-mine, -mise, -misel, -misele, -miste…*) also searches for its verb
     stem ("tagastamisel" finds "tagastada", "tagastatakse"), and for the
     listed irregular forms of its *-ma* verb ("ütlemise" finds "öelda");
   - `estonianDerivedStems` (`packages/core/src/estonianMorphology.ts`,
     Phase 6) — further rules, not a word list: *-us* nouns
     ("tagastus" → "tagast"), *-ja* agent nouns ("kasutaja" → "kasut"),
     verb forms (*-takse, -tud, -nud, -des, -da, -ma, -vad, -b*…:
     "vahetada" finds "vahetamine"), comparatives and superlatives
     ("suurema", "suurim" → "suur"). Each needs a base of at least five
     letters, and they are applied only when the question does not read as
     English (in an English question, only to words written with Estonian
     letters), so "status", "campus" or "system" are left alone;
   - `splitVerbParticle` — a separable particle written together with its
     verb ("ülesütlemise" = "üles" + "ütlemise", "etteteatamise" = "ette" +
     "teatamise") also counts when the text holds both parts apart ("üles
     öelda", "teatades ette"). The particles are a closed grammatical class
     (üles, ette, ära, välja, sisse, läbi, tagasi, …); the rest of the word
     must itself be a verbal noun, an *-us* noun or a verb form, so
     "ülesanne" or "tagasiside" are not split;
   - `stemSearchVariants` — the table of irregular forms, as exact words;
   - `pluralStem` — the stem under a stacked plural ending
     ("tulekustutite" also finds "tulekustuteid");
   - `gradationVariants` — Estonian consonant gradation as rules, not a
     word list ("kauba" also finds "kaupa", "hinna" finds "hind"); a weaker
     sign, ranked in a list of its own, because the rules look only at
     letters and can fire on a word of another language;
   - compounds, from the index's own word list (an SQLite `fts5vocab`
     view, nothing stored): indexed words that contain a question word are
     searched too ("kustutite" finds "tulekustuteid"), and a long question
     word the documents do not hold is split into two parts that both
     begin indexed words ("puhkuseajakava" → "puhkuse" + "ajakava");
   - numbers, identifiers and quoted phrases as written.

   All of this happens at question time; the stems stored for memory and
   for "forget" signatures are unchanged. It is rule-based, not a
   morphological analyser: no maintained, permissively licensed Estonian
   stemmer or analyser that runs offline in Node was found (Snowball's
   Estonian stemmer is not in the npm Snowball ports; `dictionary-et` is a
   Hunspell spelling dictionary under LGPL-2.1, 4.5 MB, and would need a
   Hunspell engine; Vabamorf and EstNLTK are not Node libraries).
2. **Meaning search**, when a local embedding model is installed. Chunks
   are embedded in the background by the local Ollama embedding model, 16
   at a time. A question is compared only with vectors made by the same
   `provider:model`; a chunk with no vector, or one from another model, is
   still found by keyword. **Document text is never sent to a hosted
   embedding service.**
3. **Fusion.** The rankings are merged by reciprocal rank, then weighted
   by how much of the question each passage holds.
4. **Relevance bar** (Phase 6). A passage is supplied only when it is
   about the question, not merely the best of what there is. Each
   significant word of the question gets a weight — rare words more
   (inverse document frequency over the index), question words such as
   "how many" or "kui pikk" little, and a question word that occurs nowhere
   is left out. A passage passes when the question's words occur in the
   searched documents (at least 40% of the weight), the passage holds at
   least 30% of the weight, and at least 60% of what the best passage
   holds. A word that is only the beginning of a longer compound in the
   passage counts half; a word in the other consonant grade 70%. The
   passages that pass are ordered by the share of the question they hold,
   in steps of a tenth, and then by the fused score (Phase 6): a passage
   that holds the question's words as words ranks above many that hold
   them only as parts of compounds ("Kaupa saab tagastada" above a
   thousand memos on "kaubaaluste" and "tagastuste"). Exact identifiers,
   quoted phrases and strong vector matches are in the first step. Always
   passing: an exact identifier or quoted phrase of the question, and a
   vector match at or above 0.5 cosine that also stands 2.5 standard
   deviations above the other passages. When a question names several
   things whose words all occur in the documents, a passage is also kept
   when it adds a question word no kept passage holds (at most one per
   word).

   When documents were searched and nothing passes, the search reports
   `insufficient: true`; the chat turn then supplies no passage, adds a
   note, and the model is given the rule for "no evidence" instead of
   loosely related text. The figures were chosen on half of the
   benchmark's unanswerable questions and checked on the other half
   ([`PHASE6-VERIFICATION.md`](PHASE6-VERIFICATION.md));
   the vector figures were not measured with a real embedding model.
5. **Assembly.** Duplicate text is dropped; neighbouring passages under
   the same heading are added while they fit; a long passage is trimmed to
   its relevant part. By default at most 8 passages and 2,400 tokens are
   supplied, and never more than the `documents` share of the context
   budget.

### What retrieval does not do

Measured on the document benchmark (`pnpm bench:documents --all`); the
figures are in [`PHASE6-VERIFICATION.md`](PHASE6-VERIFICATION.md).

- **No translation.** "rollback juhend eelmisele versioonile" is not
  answered from "Restore the previous release folder": "eelmisele"
  (previous) and "versioonile" (version) occur nowhere in the documents,
  and no rule connects words of two languages. It is the one answerable
  benchmark question still missed at both sizes.
- **Questions the documents do not answer, in words they do use**, still
  get passages for 8 of the 40 unanswerable benchmark questions ("What is
  the warehouse manager's salary?" gets the passage about the warehouse
  manager; "When was the warehouse built?" matches "building", because
  "built" is stemmed to "build"). The bar judges shared words, not
  meaning. The word-formation rules of Phase 6 did not change this
  figure.
- **The rules look only at letters.** They do not know which words exist:
  "keskmine" (average) is excluded from the verbal-noun rule by a
  letter rule, not because it is known to be an adjective; a word whose
  stem changes and is not in the irregular-form table ("aeg" / "aja" is,
  most are not) is still missed; *b* / *v* alternation, vowel changes
  and stem-final consonant loss are not covered; and a question that reads
  as English gets no Estonian rule for words without Estonian letters.
- Compound splitting needs both parts to begin words of the index; a
  compound whose first part is a short irregular form ("laojuhataja" =
  "lao" + "juhataja") is not split.

For a question about a whole document ("summarise this"), the retriever
supplies an overview — passages spread across the document — rather than
the best matches for the question's words.

## Citations

Passages enter the prompt through the context assembler's `documents`
section, numbered `[S1]`, `[S2]`, …, each with its document name and
locator. The model is told to cite by those markers and, when the passages
do not contain the answer, to say that the documents do not contain it.

After the reply:

- **`checkCitations` validates every marker** against the passages that
  were actually supplied. A marker that refers to nothing is removed from
  the reply before it is stored, and the correction is shown.
- **The supplied passages are stored with the message**
  (`message_sources`), each marked *cited in the reply* or *supplied, not
  cited*. The Sources panel under a reply opens the exact stored passage
  and its page, slide, sheet or lines.

What this does and does not establish: a citation proves that the passage
was supplied and that the model pointed at it. It does not prove that the
model's sentence says what the passage says. Open the source for anything
that matters.

## Reading a whole document

Retrieval supplies excerpts. A document longer than the model's context
window is never placed in a prompt whole, and the reply says when it is
based on excerpts. `GET /api/documents/<id>/chunks` and the document's page
show the full extracted text.

## API

| Route | Purpose |
| --- | --- |
| `GET /api/documents?collectionId=` / `?conversationId=` / `?ids=` | List documents |
| `POST /api/documents?filename=…&collectionId=…` | Upload. The body is the file's raw bytes (`application/octet-stream`). Use `conversationId=` or `attachment=1` for a chat attachment |
| `GET` / `PATCH` / `DELETE /api/documents/<id>` | One document; rename; delete |
| `POST /api/documents/<id>/replace` | Upload a new version; the old one is kept as history |
| `POST /api/documents/<id>/actions` | `{ "action": "cancel" }` or `{ "action": "reprocess" }` |
| `GET /api/documents/<id>/file?kind=original\|thumbnail\|text` | Download |
| `GET /api/documents/<id>/chunks` | Extracted passages (`?chunk=`, `?from=`, `?count=`) |
| `POST /api/documents/search` | `{ query, collectionIds \| conversationId, limit }` |
| `GET /api/messages/<id>/sources` | The passages supplied for one reply |

An upload answers 201, or 200 with `duplicate: true` when the same file is
already there. Refusals: 413 too large, 415 unsupported or dangerous type,
422 anything else (encrypted, damaged, limits).

Downloads are served as attachments with `X-Content-Type-Options: nosniff`
and a restrictive Content-Security-Policy. Only PNG, JPEG, WebP, PDF and
plain text may be shown inline; an HTML, SVG or XML original is always
sent as a download, so a stored file cannot run in the app's own origin.
