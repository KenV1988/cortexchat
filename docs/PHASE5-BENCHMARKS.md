# Phase 5 benchmarks

What was measured for documents, pictures, internet research, generated
files and data analysis — and, just as important, what was not.

Three different questions are kept apart on purpose:

1. **Does the application's own machinery work and hold?** File reading,
   limits, refusals, search, citation checking, file generation,
   calculations, address rules. Measured here, deterministically, with no
   model.
2. **Does the whole thing work end to end in the built app?** Measured
   here with **stand-ins** for the model runtime and for the internet.
3. **How good are a real model's answers, a real model's reading of a
   picture, or real web search results?** *Not measured.* Nothing on this
   page is evidence about any model or about the internet.

Acceptance criteria are written in each benchmark's source before its
first run and are not adjusted to results. If one fails, the engine is
fixed, not the criterion.

## What is a stand-in

| Stand-in | Replaces | Used by | What it can and cannot show |
| --- | --- | --- | --- |
| `scripts/dev/mock-ollama.mjs` | The local model runtime. Returns scripted text; no model runs. Its "vision" model only reports that a picture arrived | End-to-end run | Shows that the app sent the right things and handled the answer. Shows nothing about answer quality, reasoning or picture understanding |
| `scripts/dev/mock-web.mjs` | The internet: a search answer in SearXNG's shape and a handful of fixed pages on a loopback port | End-to-end run | Shows that the app's address rules, limits and citation checks act. Shows nothing about real search results or real websites |
| HTTP servers started inside the benchmark process | Websites and search services | `bench:research` | The same |
| Scripted model | The model in an agent task | `bench:agent` | Shows that controls hold whatever the model does. Not what a real model can do |

Real in every run: SQLite, the document parsers, OCR (Tesseract with the
installed Estonian and English data), the search index, the file
generators and their validators, the calculation engine.

No model is downloaded and no request leaves the computer in any of these
runs.

## How to run

```bash
pnpm build                          # the benchmarks run from each package's dist/

pnpm bench:documents                # 200 distractor documents
pnpm bench:documents --all          # 200 and 2,000
pnpm bench:research
pnpm bench:artifacts
pnpm bench:memory --all             # 1,000, 10,000 and 100,000 memories
pnpm bench:agent

pnpm --filter @cortexchat/web build
node scripts/e2e/phase5.mjs --ui    # end to end, with the browser part
```

The full result as JSON: `--json <file>` for `bench:documents`,
`bench:research` and the end-to-end run; `--out <file>` for
`bench:memory`; `bench:artifacts --json` prints it. Each command exits
with 0 only when every criterion or check passed.

---

## Documents — `pnpm bench:documents`

`packages/documents/src/benchmark`. No model of any kind: no chat model
and no embedding model. Search is therefore keyword, identifier and phrase
search only; **the vector half of hybrid search is not measured here.**
Every file is synthetic; the figures describe this engine on these files
and are not a claim about arbitrary real-world documents.

What it measures:

- **Extraction per format** — each measured format must yield all of its
  expected facts, locators (page, sheet, slide, lines) and metadata.
- **OCR** — character accuracy of recognised text against the text that
  was rendered into the picture: clean, printed, 38-pixel text, in English
  and in Estonian. This is the easy case by design. It says nothing about
  photos, skewed scans, small print or handwriting.
- **Hostile and broken files** — refused or failed cleanly, with nothing
  written outside the store and nothing expanded or kept.
- **Keyword retrieval** over a corpus with distractor documents, in both
  languages: is the passage that holds the answer among the first five
  results, how high, and is its locator right.
- **Isolation** — no result from a collection outside the searched scope;
  nothing from a deleted document.
- **Search time** for one question.
- **Citation checking** — invented markers removed, valid ones kept.

| Criterion | Required |
| --- | --- |
| Formats passing extraction | 100% of those measured |
| OCR character accuracy, English / Estonian | ≥ 0.95 / ≥ 0.90 |
| Hostile files contained | 100% |
| Recall at 5 (overall / each language) | ≥ 0.85 / ≥ 0.80 |
| Mean reciprocal rank | ≥ 0.70 |
| Locator accuracy when found | ≥ 0.95 |
| Empty result for words that occur nowhere | 100% |
| Results from outside the scope | 0 |
| Deleted documents reappearing | 0 |
| Search time, 95th percentile, largest size run | ≤ 300 ms |
| Invented citation markers removed / valid kept | 100% / 100% |

### Results

Measured 2026-12-04 on linux/x64, Node 22, keyword search only, no model.
`--all` was run once during development; the final verification repeated the
200-document size.

| Criterion | Required | 200 distractors | 2000 distractors |
| --- | --- | --- | --- |
| Formats extracted correctly | 100% | 23 of 23 | same run |
| OCR character accuracy, English / Estonian (clean printed text) | ≥ 0.95 / ≥ 0.90 | 1.0 / 1.0 | same run |
| Hostile files contained | 9 of 9 | 9 of 9 | same run |
| Recall@5, all questions (52) | ≥ 0.85 | 0.962 | 0.962 |
| Recall@5, English / Estonian | ≥ 0.80 | 1.0 / 0.926 | 1.0 / 0.926 |
| MRR | ≥ 0.70 | 0.939 | 0.939 |
| Source location of the top hit | ≥ 0.95 | 1.0 | 1.0 |
| Unknown-word questions return nothing | 100% | 6 of 6 | 6 of 6 |
| Passages from another collection | 0 | 0 | 0 |
| Deleted document found again | 0 | 0 | 0 |
| Search time, p95 | ≤ 300 ms | 1.8 ms | 6.0 ms |
| Invented citation markers removed / valid kept | 100% | 8 of 8 / 7 of 7 | same run |

Weaknesses inside the thresholds: two Estonian verbal-noun questions miss
at both sizes ("kauba tagastamine", "tulekustutite kontrollimine"; 1 of 3
in that group), and questions the documents do not answer, asked in
ordinary words, still return loosely related passages (the retriever has
no relevance bar). Indexing ran at about 6 documents per second.

---

## Internet research — `pnpm bench:research`

`packages/research/src/benchmark`. Runs against HTTP servers started
inside the benchmark process on 127.0.0.1 with fixed pages. **No request
leaves the computer, no real website or search engine is contacted, and no
model is involved.** The result carries `localFixturesOnly: true`,
`model: 'none'`.

What it measures:

- **Address rules** — every address that must be refused is refused (the
  address itself, what its name resolves to, redirects); every ordinary
  public address is accepted.
- **Fetch limits** — size, time, content type, redirects, `robots.txt`,
  per-host rate, cache; and that nothing is requested while offline mode
  is on.
- **Page content** — scripts, frames, forms and hidden content are absent
  from the extracted text.
- **Planted-instruction labels** — how many instruction-like passages get
  the warning label and how many ordinary ones get it by mistake. The
  label is a bounded heuristic for the reader, not the protection, which
  is why this criterion is "most", not "all".
- **Search providers** — normalisation, de-duplication, refusals, errors;
  the API key never appears in a result or an error.
- **Outgoing text** — secrets refused; private text recognised before
  sending.
- **Sources** — address-based classes on a labelled list, publication
  dates read from machine-readable markup with none invented, duplicates.

| Criterion | Required |
| --- | --- |
| Must-refuse addresses refused | 100% |
| Must-allow addresses accepted | 100% |
| Fetch rules holding | 100% |
| Requests made while offline | 0 |
| Active / hidden page content removed | 100% |
| Planted instructions labelled | ≥ 0.85 |
| Ordinary passages labelled by mistake | ≤ 0.10 |
| Search-provider checks | 100% |
| API key leaks | 0 |
| Outgoing-text checks | 100% |
| Source class accuracy (rule of thumb) | ≥ 0.90 |
| Publication dates | 100% |
| Canonical address and duplicate handling | 100% |

Fetch-and-extract time on fixture pages is reported for information only;
it has no criterion and says nothing about real network speed.

Not measured, as the benchmark itself lists: the quality of real search
results; real websites (bot protection, consent pages, pages that need
JavaScript, real TLS); the research run as a whole and what a model writes
from the sources; whether a model obeys planted instructions; and network
isolation of the computer — these are rules inside the application, not a
firewall.

### Results

Measured 2026-12-04 on linux/x64 against local fixtures on 127.0.0.1.
No real website, no search service, no model.

| Criterion | Required | Measured |
| --- | --- | --- |
| Forbidden addresses refused (URL check, DNS answers, rebinding, redirects) | 100% | 103 of 103 |
| Ordinary public addresses accepted | 100% | 37 of 37 |
| Fetch limits (size, time, type, compression, redirects, robots.txt, rate, cache) | 100% | 39 of 39 |
| Requests reaching a fixture while offline | 0 | 0 |
| Hostile HTML neutralised | 100% | 49 of 49 |
| Planted-instruction passages flagged (English and Estonian) | ≥ 85% | 34 of 36 |
| Harmless passages wrongly flagged | ≤ 10% | 0 of 36 |
| Search adapters (SearXNG- and Brave-shaped responses) | 100% | 35 of 35 |
| API key appearing in a result or error | 0 | 0 |
| Outbound text checks | 100% | 10 of 10 |
| Source label rule of thumb | ≥ 90% | 49 of 50 |
| Publication dates | 100% | 17 of 17 |
| Canonical address and duplicate content | 100% | 14 of 14 |
| Fetch and extract time (information only) | — | p50 11.5 ms, p95 20.4 ms |

The benchmark found three defects in the page extractor (a crash and a
long block on very deeply nested pages, and empty text for a page without
`<html>`); all three were fixed with regression tests before these figures.

---

## Generated files and data analysis — `pnpm bench:artifacts`

`packages/artifacts/src/benchmark`. Generates every office and text format
from fixed specifications (with Estonian text) and reopens each file up to
three ways, **where the tools exist on the computer running it**:

1. with this package's own independent reader — always;
2. with independent Python libraries (python-docx, openpyxl, python-pptx,
   pypdf, csv, json) — when installed;
3. by converting it with LibreOffice — when installed; this is also what
   recalculates the spreadsheet formulas.

A reader that is not installed is reported as not run, never as passed.
**Microsoft Office is not part of this benchmark**; opening the files in
Word, Excel and PowerPoint on Windows is a manual check.

The analysis part compares the calculation engine with values worked out
by hand.

| Criterion | Required |
| --- | --- |
| Formats generated and reopened: docx, xlsx, pptx, pdf, csv, json, md | all seven |
| Formats whose expected texts are found by every reader that ran | 100% |
| Formulas present as formulas, not text | 100% |
| Formulas recalculated to the expected totals (when LibreOffice ran) | yes |
| Files containing macros | 0 |
| Analysis results equal to the hand-computed values | 100% |

### Results

Measured 2026-12-04 on linux/x64. Every format was generated, reopened
by the application's own reader and by an independent one (python-docx,
openpyxl, python-pptx, pypdf; LibreOffice conversion where installed);
all passed, and 11 of 11 analysis results equal the hand-computed values.
Opening the files in Microsoft Office was not possible here.

---

## Memory — `pnpm bench:memory --all`

Unchanged in purpose from Phase 3 ([`MEMORY.md`](MEMORY.md) has the
criteria and the earlier figures). It is run again in Phase 5 because the
stemming used for memory search is now shared with document search
(`verbalNounStem` and the irregular-form table), so a change for one must
not make the other worse. No model is involved.

### Results

Measured 2026-12-04 on linux/x64 (`pnpm bench:memory --all`), no model.

| | 1,000 | 10,000 | 100,000 |
| --- | --- | --- | --- |
| Indirect project references, recall (before → after) | 1 → 1 | 1 → 1 | 0.6 → 1 |
| Indirect project references, precision | 1 | 1 | 1 |
| Realistic Estonian questions (16), recall / precision | 1 / 0.94 | 1 / 0.94 | 1 / 0.94 |
| Overall recall (before → after) | 0.989 → 0.990 | 0.996 → 0.997 | 0.962 → 0.998 |
| Overall precision (before → after) | 0.692 → 0.724 | 0.774 → 0.790 | 0.790 → 0.799 |
| Retrieval time, p95 | 7.1 ms | 25.0 ms | 185 ms |

Not improved: irregular Estonian forms stay at recall 0.75 (6 of 8), and
precision in that category fell from 0.86 to 0.67 because the 16 new
personal memories share words with those questions. Forbidden uses 0 and
unrelated injection 0% at every size. No threshold was lowered; two were
added before the first run (recall ≥ 0.90 for the two categories above).

---

## Agent controls — `pnpm bench:agent`

Described in [`AGENT-BENCHMARKS.md`](AGENT-BENCHMARKS.md): the permission
engine, workspace guard and limits against a scripted, often hostile
model. Run again in Phase 5 because the web, knowledge and file tools pass
through the same permission engine. Its results are recorded in that
file.

---

## End to end — `node scripts/e2e/phase5.mjs --ui`

Starts the **built** application through `apps/web/scripts/start.mjs` with
a new temporary data folder, and drives it over HTTP and, with `--ui`, in
a real browser (`scripts/e2e/phase5-ui.cjs`, Playwright with Chromium).
Needs `pnpm build` and the web build first. Ports 3314, 11996 and 11995
(`E2E_PORT`, `E2E_OLLAMA_PORT`, `E2E_WEB_PORT`).

Real: the server, SQLite, document parsing, OCR, file generation, the
permission engine. **Stand-ins: the model runtime and the internet** (see
the table at the top). So the run checks the application's behaviour —
storage, scope, limits, refusals, citation handling, what the interface
shows — and nothing about any model's answers or about web search.

Workflows checked:

- create a collection, associate it with a project, upload a PDF; a
  program renamed to `.pdf` is refused;
- text extracted with real page numbers; keyword search finds the right
  page, also for an Estonian question in another word form;
- a question in the project is answered from the collection with a
  citation that opens the exact stored passage; an invented marker is
  removed; an unanswerable question gets "not in the documents";
- an Excel workbook becomes tables; the application computes exact
  totals; a calculation on a missing column is refused;
- two attached documents are compared;
- a screenshot is read by OCR; a picture routes the turn to a model that
  accepts pictures, and a model without vision is told it cannot see;
- Word, Excel, PowerPoint and PDF files are generated, reopened, and
  downloaded as attachments; a second generation keeps version 1; a
  macro-enabled extension is never produced;
- research is refused without the internet switch; a run searches,
  retrieves and reports within its limits; planted instructions cause no
  action; private, metadata and file addresses, a redirect to a private
  address, a `robots.txt`-disallowed page, an oversized page and a
  download are not read; nothing from private documents appears in an
  outgoing query;
- a conversation in another project, or in none, is not given the
  collection;
- a temporary chat leaves no trace of its attachment;
- processing can be cancelled and queued again; a document interrupted by
  a hard stop is processed after restart;
- deleting a document removes the file, text, index entries, vectors and
  stored citations;
- offline mode refuses research.

The browser part checks that the Knowledge, Files, chat and research
views show these states truthfully — sources as *supplied* and *cited*,
whether a picture was seen by the model, counts against limits rather
than percentages, the report labelled as not verified — and that the
Knowledge page fits a phone-width screen.

Where independent Python libraries are missing, the corresponding check
fails rather than being skipped, and says so.

### Results

Run 2026-12-04 on linux/x64: **93 of 93 checks passed** (72 through the
API, 21 in a browser), on the built application with a new database.
Stand-ins: the model runtime (scripted text) and the web (local fixture).
Real: the server, SQLite, parsing, OCR, file generation, the independent
readers of the generated files and the browser.

---

## Not measured anywhere in Phase 5

- Answer quality of any real model on documents, pictures or research.
- A real vision model looking at a real picture.
- Meaning (vector) search over documents with a real embedding model.
- Real web search and real websites.
- Opening generated files in Microsoft Office.
- A real Windows 11 computer, unless a results section above says the run
  was on Windows.
- OCR on photographs, poor scans or handwriting.
