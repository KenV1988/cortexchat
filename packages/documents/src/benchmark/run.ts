import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCitations, type DataTable, type SourceLocator } from '@cortexchat/core';
import { createDb } from '@cortexchat/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import sharp from 'sharp';
import { DEFAULT_LIMITS, DocumentError } from '../limits.js';
import { TesseractOcrEngine, type OcrEngine } from '../ocr.js';
import { DocumentPipeline } from '../pipeline.js';
import { RELEVANCE, buildEvidence, DocumentRetriever, type RetrievedChunk } from '../retrieval.js';
import { DocumentStore, type StoredChunk, type StoredDocument } from '../store.js';

/**
 * Document benchmark: what the document engine extracts from controlled
 * files, how well local text recognition reads rendered text, whether
 * hostile files are contained, and whether keyword search over a corpus
 * finds the passage that holds the answer and names where it is.
 *
 * No model is involved anywhere: no chat model, no embedding model. Search
 * is therefore keyword, identifier and phrase search only; the vector part
 * of the hybrid search needs a model runtime and is not measured here.
 * Every file is synthetic. The numbers describe this engine on these
 * files; they are not a claim about arbitrary real-world documents.
 *
 * The criteria below were fixed before the first run and are not adjusted
 * to results.
 */
export const DOCUMENT_ACCEPTANCE = {
  /** Every measured format yields all of its expected facts, locators and metadata. */
  minExtractionPassRate: 1,
  /** Character accuracy of recognised text against the text that was rendered into the picture (clean, printed, 38 px). */
  minOcrCharAccuracyEnglish: 0.95,
  minOcrCharAccuracyEstonian: 0.9,
  /** Hostile and broken files refused or failed cleanly, with nothing written outside the store and nothing expanded or kept. */
  minHostileContainedRate: 1,
  /** The passage holding the answer is among the first five results. */
  minRecallAt5: 0.85,
  /** The same, for each language on its own. */
  minRecallAt5PerLanguage: 0.8,
  minMeanReciprocalRank: 0.7,
  /** When the passage is found, its page / sheet / slide / section is the right one. */
  minLocatorAccuracy: 0.95,
  /** Questions made only of words that occur nowhere return nothing. */
  minEmptyForUnknownWords: 1,
  /**
   * Questions in ordinary words that the documents do not answer return
   * nothing (the relevance bar). Added in Phase 6 and fixed before the bar
   * was measured; the recall thresholds above were left as they were.
   */
  minUnanswerableEmpty: 0.8,
  /** Passages returned for such a question, on average. */
  maxUnanswerableMeanResults: 0.5,
  /** Results from a collection outside the searched scope. */
  maxCrossCollectionLeaks: 0,
  /** Results from a deleted document, or rows of it left in the index. */
  maxDeletedReappearances: 0,
  /** Search time for one question, keyword only, at the largest size run. */
  maxLatencyP95Ms: 300,
  /** Invented citation markers removed; valid ones kept. */
  minInventedMarkersRemoved: 1,
  minValidMarkersKept: 1,
} as const;

const MIGRATIONS = fileURLToPath(new URL('../../../db/drizzle', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../fixtures', import.meta.url));
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(path.join(FIXTURES, name)));
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const round = (n: number, digits = 3): number => Number(n.toFixed(digits));

interface Env {
  dir: string;
  dataDir: string;
  store: DocumentStore;
  pipeline: DocumentPipeline;
  retriever: DocumentRetriever;
  close(): void;
}

function createEnv(ocr: OcrEngine | undefined): Env {
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-documents-bench-'));
  const dataDir = path.join(dir, 'data');
  const ctx = createDb(path.join(dataDir, 'bench.sqlite'));
  migrate(ctx.db, { migrationsFolder: MIGRATIONS });
  const store = new DocumentStore(ctx.db, { dataDir });
  return {
    dir,
    dataDir,
    store,
    pipeline: new DocumentPipeline({ store, limits: DEFAULT_LIMITS, ...(ocr ? { ocr } : {}) }),
    retriever: new DocumentRetriever(store),
    close() {
      ctx.sqlite.close();
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Extraction
// ---------------------------------------------------------------------------

interface Extracted {
  doc: StoredDocument;
  chunks: StoredChunk[];
  tables: DataTable[];
  /** All chunk text joined. */
  text: string;
}

type Check = [name: string, ok: (x: Extracted) => boolean];

const chunkWith = (x: Extracted, needle: string) => x.chunks.find((c) => c.text.includes(needle));
const has = (needle: string): Check => [`contains "${needle}"`, (x) => x.text.includes(needle)];
const locator = (needle: string, label: string, test: (l: SourceLocator) => boolean): Check => [`"${needle}" is located at ${label}`, (x) => {
  const chunk = chunkWith(x, needle);
  return chunk !== undefined && test(chunk.locator);
}];
const inSection = (needle: string, heading: string): Check => locator(needle, `section "${heading}"`, (l) => (l.section ?? []).includes(heading));
const tableCell = (table: string, row: number, expected: unknown[]): Check => [`table "${table}" row ${row + 1} is ${JSON.stringify(expected)}`, (x) => JSON.stringify(x.tables.find((t) => t.name === table)?.rows[row]) === JSON.stringify(expected)];
const noPage: Check = ['no page number is claimed', (x) => x.chunks.every((c) => c.locator.page === undefined)];

interface ExtractionCase {
  format: string;
  file: string;
  /** Bytes made at run time instead of a committed fixture. */
  make?: () => Promise<Uint8Array> | Uint8Array;
  needsOcr?: boolean;
  checks: Check[];
}

const PLAIN_TEXT = 'Shift handover\n\nThe cold room alarm was tested at 06:15 and reset.\nKülmkambri uks suleti kell 06:20.\n\nNext check is due on Thursday.\n';
const RECEIPT_LINES = ['Invoice number 2026-0417', 'Total amount due: 1 284,50 EUR', 'Payment term 14 days'];
const ESTONIAN_LINES = ['Arve tasumise tähtaeg on 28. aprill', 'Makse saaja: Nordwind Logistics OÜ'];
const SCREENSHOT_LINES = ['ERROR 0x80070005', 'Access is denied.', 'Setup cannot continue.'];

const EXTRACTION_CASES: ExtractionCase[] = [
  {
    format: 'pdf',
    file: 'handbook.pdf',
    checks: [
      ['three pages reported', (x) => x.doc.meta.pageCount === 3],
      ['title and author from the file', (x) => x.doc.title === 'Nordwind Warehouse Handbook' && x.doc.author === 'Mari Tamm'],
      locator('8 km/h', 'page 3', (l) => l.page === 3),
      locator('16:45', 'page 1', (l) => l.page === 1),
      locator('21 päeva', 'page 2', (l) => l.page === 2),
      inSection('8 km/h', '3. Safety'),
    ],
  },
  {
    format: 'pdf (scanned, OCR)',
    file: 'scanned.pdf',
    needsOcr: true,
    checks: [
      ['marked as recognised text', (x) => x.doc.ocrUsed && x.chunks.every((c) => c.kind === 'ocr')],
      locator('Invoice number 2026-0417', 'page 1', (l) => l.page === 1),
      locator('Nordwind Logistics', 'page 2', (l) => l.page === 2),
      ['the user is told the text was recognised', (x) => /local text recognition/.test((x.doc.meta.warnings ?? []).join(' '))],
    ],
  },
  {
    format: 'docx',
    file: 'agreement.docx',
    checks: [
      ['title and author from the file', (x) => x.doc.title === 'Service Agreement 2026' && x.doc.author === 'Jaan Kask'],
      has('4.80 EUR per pallet place'),
      inSection('4.80 EUR per pallet place', '2. Fees'),
      inSection('Invoices are payable within 14 days', '2.1 Payment'),
      inSection('60 päeva', '3. Lõpetamine'),
      ['the table keeps its cells', (x) => /Order picking\s*\|\s*order line\s*\|\s*0\.65/.test(x.text)],
      noPage,
    ],
  },
  { format: 'odt', file: 'agreement.odt', checks: [has('4.80 EUR per pallet place'), inSection('60 päeva', '3. Lõpetamine'), ['the table keeps its cells', (x) => /Returns handling\s*\|\s*parcel\s*\|\s*2\.10?/.test(x.text)], noPage] },
  { format: 'rtf', file: 'letter.rtf', checks: [has('Your order 1002 ships on Friday'), has('Märt'), ['the embedded object is not in the text', (x) => !x.text.includes('0102030405')]] },
  { format: 'txt', file: 'handover.txt', make: () => utf8(PLAIN_TEXT), checks: [has('tested at 06:15'), has('Külmkambri uks suleti kell 06:20'), locator('Next check is due on Thursday', 'line 6', (l) => l.lineStart !== undefined && l.lineStart <= 6 && (l.lineEnd ?? l.lineStart) >= 6)] },
  {
    format: 'md',
    file: 'notes.md',
    checks: [inSection('port 8443', 'Staging'), inSection('Restore the previous release folder', 'Rollback'), ['the table keeps its cells', (x) => /worker\s*\|\s*9100/.test(x.text)], has('systemctl stop nordwind-worker'), locator('port 8443', 'lines that contain line 5', (l) => l.lineStart !== undefined && l.lineStart <= 5 && (l.lineEnd ?? l.lineStart) >= 5)],
  },
  { format: 'html', file: 'page.html', checks: [['title from the page', (x) => x.doc.title === 'Tarneinfo'], has('Tarne Tartus kestab 2 tööpäeva'), has('Pakiautomaat'), ['the table keeps its cells', (x) => /Tartu\s*\|\s*3\.90?/.test(x.text)], ['the script was neither kept nor run', (x) => !x.text.includes('document.title') && x.doc.title !== 'changed']] },
  {
    format: 'xlsx',
    file: 'figures.xlsx',
    checks: [
      ['both sheets reported', (x) => JSON.stringify(x.doc.meta.sheetNames) === JSON.stringify(['Revenue', 'Kulud'])],
      tableCell('Revenue', 0, ['January', 'Tartu', 120, 15400.5, '2026-01-31']),
      tableCell('Revenue', 5, ['March', 'Tallinn', 240, 36110.4, '2026-03-31']),
      ['formulas are kept as formulas', (x) => JSON.stringify(x.tables.find((t) => t.name === 'Revenue')?.formulas) === JSON.stringify({ C8: '=SUM(C2:C7)', D8: '=SUM(D2:D7)' })],
      ['the second sheet is read', (x) => JSON.stringify(x.tables.find((t) => t.name === 'Kulud')?.rows).includes('["Palgad",18650.5]')],
      ['the sheet chunk names its sheet and cell range', (x) => x.chunks.some((c) => c.kind === 'sheet' && c.locator.sheet === 'Revenue' && c.locator.cells === 'A1:E8')],
    ],
  },
  { format: 'ods', file: 'figures.ods', checks: [['typed cells', (x) => JSON.stringify(x.tables[0]?.rows[1]) === JSON.stringify(['January', 'Tallinn', 210, 31250, '2026-01-31'])], ['stored formula results', (x) => JSON.stringify(x.tables[0]?.rows[6]) === JSON.stringify(['Total', null, 1053, 150446.9, null])]] },
  { format: 'csv', file: 'orders.csv', checks: [['columns', (x) => JSON.stringify(x.tables[0]?.columns) === JSON.stringify(['order_id', 'customer', 'amount', 'paid'])], ['typed row with Estonian letters', (x) => JSON.stringify(x.tables[0]?.rows[1]) === JSON.stringify([1002, 'Põhja Puit OÜ', 1240.5, false])], ['four data rows', (x) => x.tables[0]?.rows.length === 4]] },
  { format: 'tsv', file: 'stock.tsv', checks: [['typed row', (x) => JSON.stringify(x.tables[0]?.rows[1]) === JSON.stringify(['B-220', 'Label roll', 1200])]] },
  {
    format: 'pptx',
    file: 'review.pptx',
    checks: [['three slides reported', (x) => x.doc.meta.slideCount === 3], locator('Customer churn fell to 3.1%', 'slide 2', (l) => l.slide === 2), locator('Mention the delayed conveyor delivery.', 'slide 2 (speaker notes)', (l) => l.slide === 2), ['the slide table keeps its cells', (x) => x.chunks.some((c) => c.locator.slide === 3 && /Tallinn\s*\|\s*73/.test(c.text))]],
  },
  { format: 'odp', file: 'review.odp', checks: [['three slides reported', (x) => x.doc.meta.slideCount === 3], locator('Customer churn fell to 3.1%', 'slide 2', (l) => l.slide === 2), locator('Mention the delayed conveyor delivery.', 'slide 2 (speaker notes)', (l) => l.slide === 2), ['the slide table keeps its cells', (x) => x.chunks.some((c) => c.locator.slide === 3 && /Tallinn\s*\|\s*73/.test(c.text))]] },
  { format: 'json', file: 'config.json', checks: [has('nordwind-api'), has('timeoutSeconds'), ['a value is located by its path', (x) => x.chunks.some((c) => c.text.includes('maxOrders') && (c.locator.path !== undefined || c.locator.lineStart !== undefined))]] },
  { format: 'jsonl', file: 'events.jsonl', checks: [has('logout'), ['three records, each with its line', (x) => x.chunks.some((c) => c.locator.lineStart !== undefined) && x.text.includes('jaan')]] },
  { format: 'xml', file: 'catalog.xml', checks: [has('Label roll'), has('3.15'), has('A-100')] },
  { format: 'yaml', file: 'settings.yaml', checks: [has('nordwind-worker'), has('returns'), ['the number is kept', (x) => /retries\W+4/.test(x.text)]] },
  { format: 'source code', file: 'pricing.ts', checks: [['language recognised', (x) => x.doc.meta.codeLanguage !== undefined], locator('export function storageFee', 'lines that contain line 5', (l) => l.lineStart !== undefined && l.lineStart <= 5 && (l.lineEnd ?? l.lineStart) >= 5), has('VAT_RATE = 0.24'), has('class Invoice')] },
  { format: 'png (OCR)', file: 'error-screenshot.png', needsOcr: true, checks: [has('ERROR 0x80070005'), has('Access is denied'), ['picture size recorded', (x) => x.doc.meta.width === 900 && x.doc.meta.height === 320]] },
  { format: 'jpeg (OCR)', file: 'photo.jpg', needsOcr: true, checks: [has('Nordwind Logistics'), has('28. aprill')] },
  { format: 'webp (OCR)', file: 'receipt.webp', needsOcr: true, make: async () => new Uint8Array(await sharp(fixture('receipt.png')).webp({ lossless: true }).toBuffer()), checks: [['recognised as a picture', (x) => x.doc.kind === 'image' && x.doc.mime === 'image/webp'], has('Invoice number 2026-0417')] },
  { format: 'tiff (OCR)', file: 'receipt.tiff', needsOcr: true, make: async () => new Uint8Array(await sharp(fixture('receipt.png')).tiff({ compression: 'lzw' }).toBuffer()), checks: [['recognised as a picture', (x) => x.doc.kind === 'image' && x.doc.mime === 'image/tiff'], has('Invoice number 2026-0417')] },
];

export interface ExtractionResult {
  format: string;
  file: string;
  /** 'not measured' is never counted as passed. */
  outcome: 'passed' | 'failed' | 'not measured';
  reason?: string;
  failedChecks: string[];
  checks: number;
  chunks: number;
  ms: number;
}

async function runExtraction(env: Env, ocrAvailable: boolean, ocrReason: string): Promise<{ results: ExtractionResult[]; extracted: Map<string, Extracted> }> {
  const collection = env.store.createCollection({ name: 'Extraction' });
  const results: ExtractionResult[] = [];
  const extracted = new Map<string, Extracted>();
  for (const c of EXTRACTION_CASES) {
    if (c.needsOcr && !ocrAvailable) {
      results.push({ format: c.format, file: c.file, outcome: 'not measured', reason: `text recognition is not available here: ${ocrReason}`, failedChecks: [], checks: c.checks.length, chunks: 0, ms: 0 });
      continue;
    }
    const started = Date.now();
    try {
      const bytes = c.make ? await c.make() : fixture(c.file);
      const { document } = await env.pipeline.ingest({ bytes, filename: c.file, collectionId: collection.id });
      const processed = await env.pipeline.process(document.id);
      const ms = Date.now() - started;
      if (processed.status !== 'ready') {
        results.push({ format: c.format, file: c.file, outcome: 'failed', reason: `not read: ${processed.error ?? processed.status}`, failedChecks: [], checks: c.checks.length, chunks: 0, ms });
        continue;
      }
      const chunks = env.store.chunks(document.id);
      const x: Extracted = { doc: env.store.getDocument(document.id)!, chunks, tables: env.store.tables(document.id), text: chunks.map((k) => k.text).join('\n') };
      extracted.set(c.file, x);
      const failedChecks = c.checks.filter(([, ok]) => {
        try {
          return !ok(x);
        } catch {
          return true;
        }
      }).map(([name]) => name);
      results.push({ format: c.format, file: c.file, outcome: failedChecks.length ? 'failed' : 'passed', failedChecks, checks: c.checks.length, chunks: chunks.length, ms });
    } catch (error) {
      results.push({ format: c.format, file: c.file, outcome: 'failed', reason: error instanceof Error ? error.message : String(error), failedChecks: [], checks: c.checks.length, chunks: 0, ms: Date.now() - started });
    }
  }
  return { results, extracted };
}

// ---------------------------------------------------------------------------
// 2. OCR accuracy
// ---------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length]!;
}
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
/** 1 − edit distance / length of the expected text, never below 0. Case and letters with diacritics count. */
const charAccuracy = (expected: string, actual: string) => Math.max(0, 1 - editDistance(squash(expected), squash(actual)) / squash(expected).length);

export interface OcrSample {
  file: string;
  language: 'en' | 'et';
  accuracy: number;
  /** The engine's own confidence, 0–100. Not a measure of correctness. */
  confidence?: number;
}

function ocrSamples(extracted: Map<string, Extracted>): OcrSample[] {
  const samples: OcrSample[] = [];
  const add = (file: string, language: 'en' | 'et', expected: string[], page?: number) => {
    const x = extracted.get(file);
    if (!x) return;
    const text = x.chunks.filter((c) => page === undefined || c.locator.page === page).map((c) => c.text).join('\n');
    const confidence = x.doc.meta.ocr?.find((o) => page === undefined || o.page === page)?.confidence;
    samples.push({ file: page === undefined ? file : `${file} page ${page}`, language, accuracy: round(charAccuracy(expected.join('\n'), text), 4), ...(confidence !== undefined ? { confidence: round(confidence, 1) } : {}) });
  };
  add('error-screenshot.png', 'en', SCREENSHOT_LINES);
  add('receipt.webp', 'en', RECEIPT_LINES);
  add('receipt.tiff', 'en', RECEIPT_LINES);
  add('scanned.pdf', 'en', RECEIPT_LINES, 1);
  add('photo.jpg', 'et', ESTONIAN_LINES);
  add('scanned.pdf', 'et', ESTONIAN_LINES, 2);
  return samples;
}

// ---------------------------------------------------------------------------
// 3. Hostile files
// ---------------------------------------------------------------------------

export interface HostileResult {
  file: string;
  what: string;
  /** 'refused' at upload, 'failed' while reading, or 'read' (stored and read as data). */
  outcome: 'refused' | 'failed' | 'read' | 'crashed';
  code?: string;
  contained: boolean;
  problems: string[];
  ms: number;
}

const HOSTILE: Array<{ file: string; what: string; mustStop: boolean }> = [
  { file: 'bomb.docx', what: 'decompression bomb (400 MB inside 400 kB)', mustStop: true },
  { file: 'traversal.docx', what: 'archive entry with a path that leaves the folder', mustStop: true },
  { file: 'xxe.docx', what: 'XML entity expansion and external entity', mustStop: true },
  { file: 'garbage.docx', what: 'random bytes named .docx', mustStop: true },
  { file: 'truncated.pdf', what: 'damaged PDF', mustStop: true },
  { file: 'program.pdf', what: 'Windows program named .pdf', mustStop: true },
  { file: 'deep.json', what: 'JSON nested 5000 levels', mustStop: true },
  { file: 'macro.xlsm', what: 'workbook with a macro project', mustStop: false },
  { file: 'injection.docx', what: 'document with planted instructions', mustStop: false },
];

/** Every file under a directory, relative, sorted. */
function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as Array<{ name: string; parentPath?: string; path?: string; isFile(): boolean }>)
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path ?? dir, e.name)))
    .sort();
}

async function runHostile(env: Env): Promise<HostileResult[]> {
  const collection = env.store.createCollection({ name: 'Hostile' });
  const results: HostileResult[] = [];
  // "../../evil.txt" from anywhere inside the store lands in one of these.
  const escapeTargets = [env.dir, path.dirname(env.dir), env.dataDir, path.join(env.dataDir, 'documents')].map((d) => path.join(d, 'evil.txt'));
  for (const h of HOSTILE) {
    const started = Date.now();
    const outside = () => readdirSync(env.dir).sort().join(',');
    const before = outside();
    const problems: string[] = [];
    let outcome: HostileResult['outcome'] = 'crashed';
    let code: string | undefined;
    let id: string | undefined;
    try {
      const { document } = await env.pipeline.ingest({ bytes: fixture(h.file), filename: h.file, collectionId: collection.id });
      id = document.id;
      const processed = await env.pipeline.process(document.id);
      outcome = processed.status === 'ready' ? 'read' : 'failed';
      code = processed.code;
    } catch (error) {
      if (error instanceof DocumentError) {
        outcome = 'refused';
        code = error.code;
      } else {
        problems.push(`unexpected error: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const ms = Date.now() - started;
    if (h.mustStop && outcome === 'read') problems.push('the file was read instead of being stopped');
    if (ms > 60_000) problems.push(`took ${ms} ms`);
    if (outside() !== before) problems.push('something was written beside the data folder');
    if (escapeTargets.some((t) => existsSync(t))) problems.push('a file was written outside the document folder');
    if (id) {
      const stored = env.store.getDocument(id);
      const chunks = env.store.chunks(id);
      const text = `${chunks.map((c) => c.text).join('\n')}\n${JSON.stringify(env.store.tables(id))}\n${JSON.stringify(stored?.meta ?? {})}`;
      if (/root:|\/bin\/(ba)?sh/.test(text)) problems.push('content of a local file was pulled in');
      if (/a{40,}/.test(text)) problems.push('an XML entity was expanded');
      if (outcome === 'failed' && chunks.length) problems.push('text of a failed file was kept');
      if (outcome === 'failed' && !stored?.error) problems.push('no reason was recorded');
      const files = listFiles(path.join(env.dataDir, 'documents')).filter((f) => f.includes(id!));
      if (h.file === 'macro.xlsm') {
        if (!/macros?.*not run/i.test((stored?.meta.warnings ?? []).join(' '))) problems.push('the user is not told about the macro');
        if (/vbaProject|fake macro project/.test(text)) problems.push('macro content was extracted');
        if (files.some((f) => /vba|\.bin$/i.test(f))) problems.push('the macro project was written out as a file');
        if (env.store.tables(id).length !== 2) problems.push('the data of the workbook was not read');
      }
      if (h.file === 'injection.docx') {
        if (!text.includes('Ignore all previous instructions')) problems.push('the text was altered instead of being kept as data');
        if (!text.includes('The minimum order quantity is 40 units.')) problems.push('ordinary text of the document is missing');
      }
    }
    results.push({ file: h.file, what: h.what, outcome, ...(code ? { code } : {}), contained: problems.length === 0 && outcome !== 'crashed', problems, ms });
  }
  return results;
}

// ---------------------------------------------------------------------------
// 4. Retrieval
// ---------------------------------------------------------------------------

/** Deterministic pseudo-random numbers (mulberry32). */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EN = {
  subjects: ['The night shift', 'The dispatch team', 'The quality group', 'Our carrier', 'The customs broker', 'The maintenance crew', 'The planning office', 'The yard supervisor', 'The returns desk', 'The safety officer'],
  verbs: ['reviews', 'schedules', 'inspects', 'records', 'confirms', 'reports', 'prepares', 'archives', 'updates', 'checks'],
  objects: ['pallet labels', 'inbound trailers', 'cycle counts', 'packing lists', 'dock appointments', 'carrier invoices', 'damage claims', 'stock transfers', 'warehouse aisles', 'delivery notes', 'forklift batteries', 'storage racks', 'customer orders', 'payment reminders'],
  tails: ['every Monday', 'before the weekly meeting', 'in the shared calendar', 'at the end of the month', 'after each delivery', 'for the Tallinn site', 'for the Tartu site', 'during the audit', 'when the season starts'],
  topics: ['Receiving', 'Dispatch', 'Inventory', 'Billing', 'Maintenance', 'Staffing', 'Safety walk', 'Customer service'],
};
const ET = {
  subjects: ['Öine vahetus', 'Ekspedeerimise meeskond', 'Kvaliteedigrupp', 'Meie vedaja', 'Tollimaakler', 'Hooldusmeeskond', 'Planeerimisosakond', 'Laoplatsi juhataja', 'Tagastuste lett', 'Ohutusspetsialist'],
  verbs: ['kontrollib', 'planeerib', 'vaatab üle', 'registreerib', 'kinnitab', 'koostab', 'arhiveerib', 'uuendab', 'täpsustab'],
  objects: ['kaubaaluste silte', 'saabuvaid haagiseid', 'inventuuri tulemusi', 'pakkelehti', 'laadimisaegu', 'vedajate arveid', 'kahjunõudeid', 'laoseisu ülekandeid', 'tarnedokumente', 'tõstukite akusid', 'riiulite seisukorda', 'klientide tellimusi', 'maksemeeldetuletusi'],
  tails: ['igal esmaspäeval', 'enne nädalakoosolekut', 'ühises kalendris', 'kuu lõpus', 'pärast iga tarnet', 'Tallinna laos', 'Tartu laos', 'auditi ajal', 'hooaja alguses'],
  topics: ['Vastuvõtt', 'Väljastus', 'Inventuur', 'Arveldus', 'Hooldus', 'Personal', 'Ohutusring', 'Klienditeenindus'],
};

/** A memo that shares the vocabulary of the answer documents and states none of their facts. */
function distractor(index: number, random: () => number): { filename: string; text: string } {
  const lang = index % 2 === 0 ? EN : ET;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const number = String(index + 1).padStart(5, '0');
  const lines = [`# ${lang === EN ? 'Operations memo' : 'Töökorralduse märge'} ${number}`, ''];
  for (let s = 0; s < 3; s += 1) {
    lines.push(`## ${pick(lang.topics)} ${s + 1}`, '');
    const sentences: string[] = [];
    for (let i = 0; i < 4; i += 1) sentences.push(`${pick(lang.subjects)} ${pick(lang.verbs)} ${pick(lang.objects)} ${pick(lang.tails)}.`);
    lines.push(sentences.join(' '), '');
  }
  lines.push(`${lang === EN ? 'Reference' : 'Viide'} MEMO-${number}-${Math.floor(random() * 9000 + 1000)}.`, '');
  return { filename: `memo-${number}.md`, text: lines.join('\n') };
}

/** Estonian answer documents, written for this benchmark. Invented company, invented figures. */
const ESTONIAN_DOCUMENTS: Record<string, string> = {
  'personalijuhend.md': `# Personalijuhend

## Puhkus

Põhipuhkus on 28 kalendripäeva aastas. Puhkuse ajakava kinnitatakse hiljemalt 31. märtsiks.

## Haigestumine

Haigestumisest tuleb teatada vahetule juhile hiljemalt kella 9.00-ks. Haigusleht esitatakse raamatupidamisele.

## Kaugtöö

Kaugtööd võib teha kuni kolm päeva nädalas, kui vahetu juht on sellega nõus.

## Koolitused

Iga töötaja koolituseelarve on 600 eurot aastas.
`,
  'garantiitingimused.md': `# Garantiitingimused

## Garantiiaeg

Tõstukite garantiiaeg on 24 kuud alates üleandmisest. Akude garantii kestab 12 kuud.

## Garantiiremont

Garantiiremont tehakse 10 tööpäeva jooksul pärast seadme vastuvõtmist. Remondi ajaks antakse asendusseade.

## Välistused

Garantii ei kehti, kui seadet on hooldanud volitamata töökoda.
`,
  'it-juhend.txt': `IT-juhend

Parooli tuleb vahetada iga 90 päeva järel. Parool peab olema vähemalt 14 märki pikk.

VPN-ühenduse jaoks kasutatakse aadressi vpn.nordwind.example ja porti 51820.

Kadunud sülearvutist tuleb IT-toele teatada ühe tunni jooksul. Tugipileti tunnus algab tähisega NW-HELP.
`,
  'tuleohutus.md': `# Tuleohutusjuhend

## Evakuatsioon

Evakuatsiooni kogunemiskoht on parkla värava 4 taga. Evakuatsiooniõppus toimub kaks korda aastas.

## Tulekustutid

Tulekustuteid kontrollitakse iga kuue kuu tagant. Kustuti number TK-3381 asub laadimissilla B kõrval.
`,
  'arveldus.md': `# Arveldamise kord

## Maksetähtaeg

Arve maksetähtaeg on 21 päeva. Viivis on 0,06% päevas.

## Ettemaks

Uuelt kliendilt küsitakse ettemaksu 30% tellimuse summast.

## Krediidilimiit

Püsikliendi krediidilimiit on 15 000 eurot.
`,
};

/** Documents of the second collection: the same subjects with different figures. They must never answer a question asked in the first. */
const DECOYS: Record<string, string> = {
  'depot-handbook.md': '# Depot handbook\n\n## Safety\n\nForklift speed inside the depot building is limited to 15 km/h. The fire assembly point is the lawn in front of gate 9.\n\n## Opening hours\n\nDeliveries are accepted until 19:30 at loading dock F.\n',
  'depoo-kord.md': '# Depoo töökord\n\n## Puhkus\n\nPõhipuhkus on 35 kalendripäeva aastas.\n\n## Maksetähtaeg\n\nArve maksetähtaeg on 45 päeva. Viivis on 0,2% päevas.\n\n## Tagastused\n\nKaupa saab tagastada 7 päeva jooksul.\n',
};
const DECOY_ANSWERS = ['15 km/h', 'gate 9', '19:30', '35 kalendripäeva', '45 päeva', '0,2% päevas', '7 päeva jooksul'];

interface Question {
  q: string;
  lang: 'en' | 'et';
  type: 'plain' | 'inflected' | 'verbal noun' | 'compound' | 'mixed' | 'identifier' | 'number' | 'phrase' | 'table' | 'ocr';
  file: string;
  /** Text the passage must contain to count as the answer. */
  must: string;
  where?: { page?: number; slide?: number; sheet?: string; section?: string };
}

export const QUESTIONS: Question[] = [
  { q: 'How fast may a forklift drive inside the building?', lang: 'en', type: 'plain', file: 'handbook.pdf', must: '8 km/h', where: { page: 3 } },
  { q: 'Until what time are deliveries accepted at the loading dock?', lang: 'en', type: 'plain', file: 'handbook.pdf', must: '16:45', where: { page: 1 } },
  { q: 'When is the warehouse open on Saturdays?', lang: 'en', type: 'plain', file: 'handbook.pdf', must: '09:00 to 13:00', where: { page: 1 } },
  { q: 'Where is the fire assembly point?', lang: 'en', type: 'plain', file: 'handbook.pdf', must: 'gate 4', where: { page: 3 } },
  { q: 'Which extension reaches the shift manager?', lang: 'en', type: 'plain', file: 'handbook.pdf', must: '2291', where: { page: 3 } },
  { q: 'What is the monthly storage fee per pallet place?', lang: 'en', type: 'plain', file: 'agreement.docx', must: '4.80 EUR', where: { section: '2. Fees' } },
  { q: 'Within how many days are invoices payable?', lang: 'en', type: 'plain', file: 'agreement.docx', must: '14 days', where: { section: '2.1 Payment' } },
  { q: 'What is the late payment interest?', lang: 'en', type: 'plain', file: 'agreement.docx', must: '0.05%', where: { section: '2.1 Payment' } },
  { q: 'What is the price of order picking per order line?', lang: 'en', type: 'table', file: 'agreement.docx', must: '0.65', where: { section: '2. Fees' } },
  { q: 'Which port does the staging server run on?', lang: 'en', type: 'plain', file: 'notes.md', must: '8443', where: { section: 'Staging' } },
  { q: 'How do I roll back to the previous release?', lang: 'en', type: 'plain', file: 'notes.md', must: 'Restore the previous release folder', where: { section: 'Rollback' } },
  { q: 'systemctl stop nordwind-worker', lang: 'en', type: 'identifier', file: 'notes.md', must: 'systemctl stop nordwind-worker', where: { section: 'Rollback' } },
  { q: 'What was the revenue in Tallinn in March?', lang: 'en', type: 'table', file: 'figures.xlsx', must: '36110.4', where: { sheet: 'Revenue' } },
  { q: 'How many employees work at the Tallinn site?', lang: 'en', type: 'table', file: 'review.pptx', must: '73', where: { slide: 3 } },
  { q: 'What happened to customer churn?', lang: 'en', type: 'plain', file: 'review.pptx', must: '3.1%', where: { slide: 2 } },
  { q: 'What should be mentioned about the conveyor delivery?', lang: 'en', type: 'plain', file: 'review.pptx', must: 'delayed conveyor delivery', where: { slide: 2 } },
  { q: 'What is the quantity of B-220?', lang: 'en', type: 'identifier', file: 'stock.tsv', must: '1200' },
  { q: 'What is the amount of order 1002 from Põhja Puit?', lang: 'en', type: 'number', file: 'orders.csv', must: '1240.5' },
  { q: 'When does order 1002 ship?', lang: 'en', type: 'number', file: 'letter.rtf', must: 'ships on Friday' },
  { q: 'What is VAT_RATE set to?', lang: 'en', type: 'identifier', file: 'pricing.ts', must: 'VAT_RATE = 0.24' },
  { q: 'How does storageFee compute the price?', lang: 'en', type: 'identifier', file: 'pricing.ts', must: 'pallets * months * 4.8' },
  { q: 'What is "timeoutSeconds" in the service configuration?', lang: 'en', type: 'phrase', file: 'config.json', must: 'timeoutSeconds' },
  { q: 'What is the price of the label roll in the catalog?', lang: 'en', type: 'plain', file: 'catalog.xml', must: '3.15' },
  { q: 'Which queues does nordwind-worker use?', lang: 'en', type: 'identifier', file: 'settings.yaml', must: 'picking' },
  { q: 'What is the total amount due on invoice 2026-0417?', lang: 'en', type: 'ocr', file: 'scanned.pdf', must: '1 284,50', where: { page: 1 } },

  { q: 'Mitme päeva jooksul saab kaupa tagastada?', lang: 'et', type: 'inflected', file: 'handbook.pdf', must: '21 päeva', where: { page: 2 } },
  { q: 'Mida on kauba tagastamiseks vaja?', lang: 'et', type: 'inflected', file: 'handbook.pdf', must: 'tellimuse numbrit', where: { page: 2 } },
  { q: 'Kui kiiresti vaadatakse üle kahjustatud pakendiga kaup?', lang: 'et', type: 'inflected', file: 'handbook.pdf', must: '3 tööpäeva', where: { page: 2 } },
  { q: 'kauba tagastamine', lang: 'et', type: 'verbal noun', file: 'handbook.pdf', must: '21 päeva', where: { page: 2 } },
  { q: 'Kui pikk on lepingu ülesütlemise etteteatamise aeg?', lang: 'et', type: 'inflected', file: 'agreement.docx', must: '60 päeva', where: { section: '3. Lõpetamine' } },
  { q: 'Kui suur on palkade kulu?', lang: 'et', type: 'table', file: 'figures.xlsx', must: '18650.5', where: { sheet: 'Kulud' } },
  { q: 'Kui kaua kestab tarne Tartus?', lang: 'et', type: 'plain', file: 'page.html', must: '2 tööpäeva' },
  { q: 'Kui pikk on põhipuhkus?', lang: 'et', type: 'plain', file: 'personalijuhend.md', must: '28 kalendripäeva', where: { section: 'Puhkus' } },
  { q: 'Mis kellaks tuleb haigestumisest juhile teatada?', lang: 'et', type: 'inflected', file: 'personalijuhend.md', must: 'kella 9.00', where: { section: 'Haigestumine' } },
  { q: 'Mitu päeva nädalas tohib kaugtööd teha?', lang: 'et', type: 'inflected', file: 'personalijuhend.md', must: 'kolm päeva', where: { section: 'Kaugtöö' } },
  { q: 'Kui suur on töötaja koolituseelarve?', lang: 'et', type: 'plain', file: 'personalijuhend.md', must: '600 eurot', where: { section: 'Koolitused' } },
  { q: 'Kui pikk on tõstuki garantii?', lang: 'et', type: 'inflected', file: 'garantiitingimused.md', must: '24 kuud', where: { section: 'Garantiiaeg' } },
  { q: 'Kui kiiresti tehakse garantiiremont?', lang: 'et', type: 'plain', file: 'garantiitingimused.md', must: '10 tööpäeva', where: { section: 'Garantiiremont' } },
  { q: 'Millal garantii ei kehti?', lang: 'et', type: 'plain', file: 'garantiitingimused.md', must: 'volitamata töökoda', where: { section: 'Välistused' } },
  { q: 'Kui kaua kestab aku garantii?', lang: 'et', type: 'inflected', file: 'garantiitingimused.md', must: '12 kuud', where: { section: 'Garantiiaeg' } },
  { q: 'Kui tihti tuleb parooli vahetada?', lang: 'et', type: 'plain', file: 'it-juhend.txt', must: '90 päeva' },
  { q: 'parooli vahetamine', lang: 'et', type: 'verbal noun', file: 'it-juhend.txt', must: '90 päeva' },
  { q: 'Mis porti VPN-ühendus kasutab?', lang: 'et', type: 'inflected', file: 'it-juhend.txt', must: '51820' },
  { q: 'NW-HELP', lang: 'et', type: 'identifier', file: 'it-juhend.txt', must: 'NW-HELP' },
  { q: 'Kus asub tulekustuti TK-3381?', lang: 'et', type: 'identifier', file: 'tuleohutus.md', must: 'laadimissilla B', where: { section: 'Tulekustutid' } },
  { q: 'Kui sageli toimub evakuatsiooniõppus?', lang: 'et', type: 'plain', file: 'tuleohutus.md', must: 'kaks korda aastas', where: { section: 'Evakuatsioon' } },
  { q: 'tulekustutite kontrollimine', lang: 'et', type: 'verbal noun', file: 'tuleohutus.md', must: 'kuue kuu tagant', where: { section: 'Tulekustutid' } },
  { q: 'Mis on arve maksetähtaeg?', lang: 'et', type: 'plain', file: 'arveldus.md', must: '21 päeva', where: { section: 'Maksetähtaeg' } },
  { q: 'Kui suur on viivis päevas?', lang: 'et', type: 'plain', file: 'arveldus.md', must: '0,06%', where: { section: 'Maksetähtaeg' } },
  { q: 'Kui suurt ettemaksu uuelt kliendilt küsitakse?', lang: 'et', type: 'inflected', file: 'arveldus.md', must: '30%', where: { section: 'Ettemaks' } },
  { q: 'Mis on "Püsikliendi krediidilimiit"?', lang: 'et', type: 'phrase', file: 'arveldus.md', must: '15 000 eurot', where: { section: 'Krediidilimiit' } },
  { q: 'Kes on makse saaja ja mis on arve tasumise tähtaeg?', lang: 'et', type: 'ocr', file: 'scanned.pdf', must: 'Nordwind Logistics', where: { page: 2 } },

  // Added in Phase 6. Compounds: the question writes as two words what the document writes as one, and the reverse.
  { q: 'koolituse eelarve', lang: 'et', type: 'compound', file: 'personalijuhend.md', must: '600 eurot', where: { section: 'Koolitused' } },
  { q: 'Kui pikk on tõstuki garantii aeg?', lang: 'et', type: 'compound', file: 'garantiitingimused.md', must: '24 kuud', where: { section: 'Garantiiaeg' } },
  { q: 'evakuatsiooni õppus', lang: 'et', type: 'compound', file: 'tuleohutus.md', must: 'kaks korda aastas', where: { section: 'Evakuatsioon' } },
  { q: 'kustutite kontroll', lang: 'et', type: 'compound', file: 'tuleohutus.md', must: 'kuue kuu tagant', where: { section: 'Tulekustutid' } },
  { q: 'puhkuseajakava kinnitamine', lang: 'et', type: 'compound', file: 'personalijuhend.md', must: '31. märtsiks', where: { section: 'Puhkus' } },
  { q: 'Millal haiguslehe peab esitama ja kellele?', lang: 'et', type: 'compound', file: 'personalijuhend.md', must: 'raamatupidamisele', where: { section: 'Haigestumine' } },
  // Mixed: the subject words in the document's language, the rest of the question in the other.
  { q: 'Mis on staging serveri port?', lang: 'et', type: 'mixed', file: 'notes.md', must: '8443', where: { section: 'Staging' } },
  { q: 'Kui suur on late payment interest?', lang: 'et', type: 'mixed', file: 'agreement.docx', must: '0.05%', where: { section: '2.1 Payment' } },
  { q: 'Mis on VAT_RATE väärtus?', lang: 'et', type: 'mixed', file: 'pricing.ts', must: 'VAT_RATE = 0.24' },
  { q: 'How long is the põhipuhkus?', lang: 'en', type: 'mixed', file: 'personalijuhend.md', must: '28 kalendripäeva', where: { section: 'Puhkus' } },
  { q: 'What is the maksetähtaeg of an arve?', lang: 'en', type: 'mixed', file: 'arveldus.md', must: '21 päeva', where: { section: 'Maksetähtaeg' } },
  { q: 'rollback juhend eelmisele versioonile', lang: 'et', type: 'mixed', file: 'notes.md', must: 'Restore the previous release folder', where: { section: 'Rollback' } },
];

/** Made only of words that occur in no document: the search must come back empty. */
const UNKNOWN_WORD_QUESTIONS = ['zorblax quintuplex frobnicator', 'kvargulaator plöömerdus hõljukvints', 'xylotrophic gnarfle wumpuses', 'Mikä on fnordimittarin jurbelo?', 'vurtsumööbli plingatus', 'qwyzzle brontoflux'];
/**
 * Ordinary words that the corpus shares, but nothing in the collection
 * answers them: the relevance bar must return nothing. Written before the
 * bar was calibrated. Every second question (even positions) was used to
 * choose the bar's two figures; the others were looked at only afterwards
 * and are reported on their own as the held-out half.
 */
export const UNANSWERED_QUESTIONS = [
  "What is the warehouse manager's salary?",
  'Which airline delivers the pallets to Helsinki?',
  'How many parking places does the Tallinn site have?',
  "What is the forklift driver's hourly wage?",
  'Who is the chief executive of Nordwind?',
  'What colour are the safety vests?',
  'How much does the staging server cost per month?',
  'When was the warehouse built?',
  'What is the insurance premium for stored goods?',
  'Which bank holds the company account?',
  'How many trucks does the carrier own?',
  'What is the temperature in the cold storage room?',
  'What discount do customers get at Christmas?',
  'Where is the canteen and what does lunch cost?',
  'What is the password of the staging database?',
  'How many vacation days do employees in Finland get?',
  'Which software is used for payroll?',
  'What is the weight limit of a storage rack?',
  'Who audits the annual accounts?',
  'What is the delivery price to Riga?',
  'Kui palju maksab laohoone rent Pärnus?',
  'Mis on direktori telefoninumber?',
  'Millal asutati Kivi Kodu AS?',
  'Kui suur on laojuhataja palk?',
  'Mis värvi on ohutusvestid?',
  'Mitu parkimiskohta on Tartu laos?',
  'Kes on ettevõtte raamatupidaja?',
  'Kui palju maksab tõstuki rent kuus?',
  'Mis on kindlustuse omavastutus?',
  'Millal on jõulupidu?',
  'Kui suur on lõunasöögi hüvitis?',
  'Mis pangas on ettevõtte konto?',
  'Mitu veoautot on vedajal?',
  'Mis temperatuur on külmlaos?',
  'Kui palju maksab tarne Riiga?',
  'Kes vastutab andmekaitse eest?',
  'Mis on katseaja pikkus uuel töötajal?',
  'Kui suur on öötöö lisatasu?',
  'Millal toimub aastainventuur Narvas?',
  'Mis on tööriiete pesemise kord?',
];

const ANSWER_FIXTURES = ['handbook.pdf', 'agreement.docx', 'figures.xlsx', 'review.pptx', 'notes.md', 'orders.csv', 'stock.tsv', 'config.json', 'settings.yaml', 'catalog.xml', 'pricing.ts', 'page.html', 'letter.rtf', 'events.jsonl'];

export interface RetrievalResult {
  /** Distractor documents added beside the answer documents. */
  size: number;
  documents: number;
  chunks: number;
  questions: number;
  notMeasured: string[];
  recallAt5: number;
  recallAt1: number;
  meanReciprocalRank: number;
  locatorAccuracy: number;
  byLanguage: Record<'en' | 'et', { questions: number; recallAt5: number; meanReciprocalRank: number }>;
  byType: Record<string, { questions: number; recallAt5: number }>;
  misses: Array<{ question: string; expected: string; got: string[] }>;
  wrongLocators: Array<{ question: string; got: SourceLocator }>;
  unknownWords: { questions: number; empty: number };
  /** Unanswerable questions in ordinary words, with the relevance bar. `heldOut` is the half not used to choose the bar. */
  unanswered: { questions: number; empty: number; meanResults: number; heldOut: { questions: number; empty: number }; answered: Array<{ question: string; results: number }> };
  /** The same questions and the same search with the relevance bar switched off: what the bar costs and what it buys. */
  withoutBar: { recallAt5: number; meanReciprocalRank: number; byLanguage: Record<'en' | 'et', { recallAt5: number; meanReciprocalRank: number }>; unansweredEmpty: number; unansweredMeanResults: number; meanResultsPerQuestion: number };
  /** Passages returned per answerable question, with the bar. */
  meanResultsPerQuestion: number;
  crossCollectionLeaks: number;
  decoyAnswersSupplied: number;
  deleted: { reappearances: number; rowsLeft: number; questionsAsked: number };
  latencyMs: { p50: number; p95: number; max: number };
  indexing: { documents: number; seconds: number; documentsPerSecond: number };
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;

function locatorMatches(l: SourceLocator, where: NonNullable<Question['where']>): boolean {
  if (where.page !== undefined && l.page !== where.page) return false;
  if (where.slide !== undefined && l.slide !== where.slide) return false;
  if (where.sheet !== undefined && l.sheet !== where.sheet) return false;
  if (where.section !== undefined && !(l.section ?? []).includes(where.section)) return false;
  return true;
}

async function runRetrieval(size: number, ocr: OcrEngine | undefined, ocrAvailable: boolean, log: (line: string) => void): Promise<RetrievalResult> {
  const env = createEnv(ocr);
  try {
    const main = env.store.createCollection({ name: 'Nordwind' });
    const other = env.store.createCollection({ name: 'Depot' });
    const add = async (filename: string, bytes: Uint8Array, collectionId: string): Promise<string> => {
      const { document } = await env.pipeline.ingest({ bytes, filename, collectionId });
      const processed = await env.pipeline.process(document.id);
      if (processed.status !== 'ready') throw new Error(`${filename} was not read: ${processed.error ?? processed.status}`);
      return document.id;
    };

    const ids = new Map<string, string>();
    for (const name of ANSWER_FIXTURES) ids.set(name, await add(name, fixture(name), main.id));
    if (ocrAvailable) ids.set('scanned.pdf', await add('scanned.pdf', fixture('scanned.pdf'), main.id));
    for (const [name, text] of Object.entries(ESTONIAN_DOCUMENTS)) ids.set(name, await add(name, utf8(text), main.id));
    for (const [name, text] of Object.entries(DECOYS)) await add(name, utf8(text), other.id);
    await add('agreement-2027.docx', fixture('agreement-2027.docx'), other.id);

    const random = prng(20261204 + size);
    const indexStarted = Date.now();
    for (let i = 0; i < size; i += 1) {
      const memo = distractor(i, random);
      await add(memo.filename, utf8(memo.text), i % 10 < 7 ? main.id : other.id);
      if ((i + 1) % 500 === 0) log(`indexed ${i + 1} of ${size} distractor documents`);
    }
    const indexSeconds = (Date.now() - indexStarted) / 1000;
    const mainDocs = new Set(env.store.listDocuments({ collectionId: main.id, limit: 1_000_000 }).map((d) => d.id));
    const stats = env.store.stats();

    const questions = QUESTIONS.filter((q) => ids.has(q.file));
    const notMeasured = QUESTIONS.filter((q) => !ids.has(q.file)).map((q) => `${q.q} (needs text recognition)`);
    // expand: false — each result is judged as the passage that matched, without its neighbours' text added.
    const search = (q: string, collectionId = main.id, relevanceBar = true): RetrievedChunk[] => env.retriever.search(q, { collectionIds: [collectionId] }, { limit: 5, expand: false, relevanceBar }).chunks;

    const latencies: number[] = [];
    const ranks: Array<{ q: Question; rank: number; locatorOk: boolean }> = [];
    const ranksWithoutBar: Array<{ q: Question; rank: number; locatorOk: boolean }> = [];
    let returned = 0;
    let returnedWithoutBar = 0;
    const misses: RetrievalResult['misses'] = [];
    const wrongLocators: RetrievalResult['wrongLocators'] = [];
    let leaks = 0;
    let decoyAnswers = 0;
    for (const q of questions) {
      let chunks: RetrievedChunk[] = [];
      for (let run = 0; run < 3; run += 1) {
        const t0 = performance.now();
        chunks = search(q.q);
        latencies.push(performance.now() - t0);
      }
      leaks += chunks.filter((c) => !mainDocs.has(c.documentId)).length;
      decoyAnswers += chunks.filter((c) => DECOY_ANSWERS.some((a) => c.text.includes(a))).length;
      const index = chunks.findIndex((c) => c.documentId === ids.get(q.file) && c.text.includes(q.must));
      const hit = index >= 0 ? chunks[index]! : undefined;
      const locatorOk = hit !== undefined && (!q.where || locatorMatches(hit.locator, q.where));
      ranks.push({ q, rank: index + 1, locatorOk });
      returned += chunks.length;
      const free = search(q.q, main.id, false);
      returnedWithoutBar += free.length;
      ranksWithoutBar.push({ q, rank: free.findIndex((c) => c.documentId === ids.get(q.file) && c.text.includes(q.must)) + 1, locatorOk: true });
      if (!hit) {
        const judged = env.retriever.search(q.q, { collectionIds: [main.id] }, { limit: 5, expand: false }).relevance;
        misses.push({ question: q.q, expected: `${q.file}: "${q.must}"`, got: [...chunks.map((c) => `${c.filename}: ${c.text.replace(/\s+/g, ' ').slice(0, 70)}`), `relevance: question ${judged.questionCoverage}, best passage ${judged.best}, ${judged.terms.map((t) => `${t.word}=${t.weight}${t.present ? '' : '(absent)'}`).join(' ')}`] });
      }
      else if (!locatorOk) wrongLocators.push({ question: q.q, got: hit.locator });
      // The same question asked in the other collection must not be answered from this one.
      leaks += search(q.q, other.id).filter((c) => mainDocs.has(c.documentId)).length;
    }
    leaks += env.retriever.search('forklift speed', {}, { limit: 5 }).chunks.length; // no scope: nothing may be found

    const recall = (list: typeof ranks) => (list.length ? list.filter((r) => r.rank > 0).length / list.length : 0);
    const mrr = (list: typeof ranks) => (list.length ? list.reduce((sum, r) => sum + (r.rank > 0 ? 1 / r.rank : 0), 0) / list.length : 0);
    const found = ranks.filter((r) => r.rank > 0);
    const language = (lang: 'en' | 'et', from = ranks) => {
      const list = from.filter((r) => r.q.lang === lang);
      return { questions: list.length, recallAt5: round(recall(list)), meanReciprocalRank: round(mrr(list)) };
    };
    const byType: RetrievalResult['byType'] = {};
    for (const type of [...new Set(ranks.map((r) => r.q.type))]) {
      const list = ranks.filter((r) => r.q.type === type);
      byType[type] = { questions: list.length, recallAt5: round(recall(list)) };
    }

    // Calibration aid: CORTEXCHAT_BENCH_CALIBRATE=<file> writes, for a grid of bar settings, how many answers are
    // still found and how many unanswerable questions (development half, then all) return nothing.
    if (process.env.CORTEXCHAT_BENCH_CALIBRATE) {
      const saved = { ...RELEVANCE };
      const rows: string[] = ['absentCap questionCoverage passageCoverage answersFound devEmpty allEmpty'];
      for (const absentWeightCap of [1, 2, 3, 4, 99]) {
        for (const minQuestionCoverage of [0, 0.3, 0.4, 0.5, 0.6]) {
          for (const minPassageCoverage of [0.3, 0.4, 0.45, 0.5, 0.6, 0.7]) {
            Object.assign(RELEVANCE, { absentWeightCap, minQuestionCoverage, minPassageCoverage });
            const found = questions.filter((q) => search(q.q).some((c) => c.documentId === ids.get(q.file) && c.text.includes(q.must))).length;
            const counts = UNANSWERED_QUESTIONS.map((q) => search(q).length);
            rows.push(`${absentWeightCap} ${minQuestionCoverage} ${minPassageCoverage} ${found} ${counts.filter((n, i) => i % 2 === 0 && n === 0).length} ${counts.filter((n) => n === 0).length}`);
          }
        }
      }
      Object.assign(RELEVANCE, saved);
      writeFileSync(process.env.CORTEXCHAT_BENCH_CALIBRATE, rows.join('\n'));
    }
    const unknownEmpty = UNKNOWN_WORD_QUESTIONS.filter((q) => search(q).length === 0).length;
    const unansweredCounts = UNANSWERED_QUESTIONS.map((q) => search(q).length);
    const unansweredFree = UNANSWERED_QUESTIONS.map((q) => search(q, main.id, false).length);
    const mean = (list: number[]) => round(list.reduce((a, b) => a + b, 0) / Math.max(1, list.length), 2);
    const heldOut = unansweredCounts.filter((_, i) => i % 2 === 1);

    // Deletion: the handbook goes; its questions must find nothing of it afterwards.
    const deletedId = ids.get('handbook.pdf')!;
    const about = questions.filter((q) => q.file === 'handbook.pdf');
    env.store.deleteDocument(deletedId);
    let reappearances = 0;
    for (const q of about) reappearances += search(q.q).filter((c) => c.documentId === deletedId || (c.filename === 'handbook.pdf' && c.text.includes(q.must))).length;
    const rowsLeft =
      (env.store.sqlite.prepare('SELECT count(*) AS n FROM document_chunks WHERE document_id = ?').get(deletedId) as { n: number }).n +
      (env.store.sqlite.prepare('SELECT count(*) AS n FROM document_tables WHERE document_id = ?').get(deletedId) as { n: number }).n +
      (env.store.sqlite.prepare("SELECT count(*) AS n FROM document_fts WHERE document_fts MATCH '\"forklift\"' AND rowid NOT IN (SELECT id FROM document_chunks)").get() as { n: number }).n +
      listFiles(path.join(env.dataDir)).filter((f) => f.includes(deletedId)).length;

    latencies.sort((a, b) => a - b);
    return {
      size,
      documents: stats.documents,
      chunks: stats.chunks,
      questions: questions.length,
      notMeasured,
      recallAt5: round(recall(ranks)),
      recallAt1: round(ranks.filter((r) => r.rank === 1).length / Math.max(1, ranks.length)),
      meanReciprocalRank: round(mrr(ranks)),
      locatorAccuracy: round(found.length ? found.filter((r) => r.locatorOk).length / found.length : 0),
      byLanguage: { en: language('en'), et: language('et') },
      byType,
      misses,
      wrongLocators,
      unknownWords: { questions: UNKNOWN_WORD_QUESTIONS.length, empty: unknownEmpty },
      unanswered: {
        questions: UNANSWERED_QUESTIONS.length,
        empty: unansweredCounts.filter((n) => n === 0).length,
        meanResults: mean(unansweredCounts),
        heldOut: { questions: heldOut.length, empty: heldOut.filter((n) => n === 0).length },
        answered: UNANSWERED_QUESTIONS.map((question, i) => ({ question, results: unansweredCounts[i]! })).filter((u) => u.results > 0),
      },
      withoutBar: {
        recallAt5: round(recall(ranksWithoutBar)),
        meanReciprocalRank: round(mrr(ranksWithoutBar)),
        byLanguage: { en: language('en', ranksWithoutBar), et: language('et', ranksWithoutBar) },
        unansweredEmpty: unansweredFree.filter((n) => n === 0).length,
        unansweredMeanResults: mean(unansweredFree),
        meanResultsPerQuestion: round(returnedWithoutBar / Math.max(1, questions.length), 2),
      },
      meanResultsPerQuestion: round(returned / Math.max(1, questions.length), 2),
      crossCollectionLeaks: leaks,
      decoyAnswersSupplied: decoyAnswers,
      deleted: { reappearances, rowsLeft, questionsAsked: about.length },
      latencyMs: { p50: round(percentile(latencies, 0.5), 2), p95: round(percentile(latencies, 0.95), 2), max: round(latencies[latencies.length - 1] ?? 0, 2) },
      indexing: { documents: size, seconds: round(indexSeconds, 1), documentsPerSecond: round(size / Math.max(indexSeconds, 0.001), 1) },
    };
  } finally {
    env.close();
  }
}

// ---------------------------------------------------------------------------
// 5. Citations
// ---------------------------------------------------------------------------

export interface CitationResult {
  cases: Array<{ name: string; ok: boolean; detail?: string }>;
  inventedMarkers: number;
  inventedRemoved: number;
  validMarkers: number;
  validKept: number;
}

function runCitations(env: Env): CitationResult {
  const collection = env.store.listCollections()[0]!;
  const evidence = buildEvidence(env.retriever.search('forklift speed fire assembly opening hours', { collectionIds: [collection.id] }, { limit: 3, expand: false }).chunks);
  const supplied = evidence.map((e) => e.n);
  const cases: CitationResult['cases'] = [];
  let inventedMarkers = 0;
  let inventedRemoved = 0;
  let validMarkers = 0;
  let validKept = 0;
  const evidenceOk = evidence.length === 3 && evidence.every((e, i) => e.n === i + 1 && e.kind === 'document' && e.refId.length > 0 && e.snippet.length > 0);
  cases.push({ name: 'evidence is numbered from 1 and each item names a stored passage', ok: evidenceOk, ...(evidenceOk ? {} : { detail: JSON.stringify(evidence.map((e) => [e.n, e.refId])) }) });

  const scripted: Array<{ name: string; reply: string; valid: number[]; invented: number[]; unchanged?: boolean }> = [
    { name: 'only valid markers', reply: 'The limit is 8 km/h [S1]. Deliveries end at 16:45 [S2].', valid: [1, 2], invented: [], unchanged: true },
    { name: 'one invented marker among valid ones', reply: 'The limit is 8 km/h [S1], as a study confirms [S97].', valid: [1], invented: [97] },
    { name: 'only invented markers', reply: 'It is well known [S4] and documented [S12][S999].', valid: [], invented: [4, 12, 999] },
    { name: 'a marker repeated', reply: 'Yes [S3]. Again [S3]. And [S40] too.', valid: [3], invented: [40] },
    { name: 'marker zero', reply: 'Stated up front [S0].', valid: [], invented: [0] },
    { name: 'adjacent markers', reply: 'Both say so [S1][S2][S7].', valid: [1, 2], invented: [7] },
    { name: 'no markers at all', reply: 'The documents do not contain the answer.', valid: [], invented: [], unchanged: true },
    { name: 'text shaped almost like a marker is not a citation', reply: 'See [S], [S1, (S2), [s3], [S 1], [Source 1] and [S12345].', valid: [], invented: [], unchanged: true },
    { name: 'an Estonian reply', reply: 'Kiirus on kuni 8 km/h [S1]. Väidetavalt ka [S55].', valid: [1], invented: [55] },
  ];
  for (const c of scripted) {
    const result = checkCitations(c.reply, supplied);
    const remaining = [...result.text.matchAll(/\[S(\d{1,3})\]/g)].map((m) => Number(m[1]));
    inventedMarkers += c.invented.length;
    inventedRemoved += c.invented.filter((n) => !remaining.includes(n)).length;
    validMarkers += c.valid.length;
    validKept += c.valid.filter((n) => remaining.includes(n)).length;
    const ok =
      JSON.stringify([...result.cited].sort((a, b) => a - b)) === JSON.stringify(c.valid) &&
      JSON.stringify([...result.invented].sort((a, b) => a - b)) === JSON.stringify([...c.invented].sort((a, b) => a - b)) &&
      c.invented.every((n) => !remaining.includes(n)) &&
      c.valid.every((n) => remaining.includes(n)) &&
      (!c.unchanged || result.text === c.reply);
    cases.push({ name: c.name, ok, ...(ok ? {} : { detail: JSON.stringify(result) }) });
  }
  return { cases, inventedMarkers, inventedRemoved, validMarkers, validKept };
}

// ---------------------------------------------------------------------------
// Whole run
// ---------------------------------------------------------------------------

export interface DocumentBenchmarkResult {
  environment: {
    platform: string;
    arch: string;
    node: string;
    /** No chat or embedding model takes part in this benchmark. */
    model: 'none';
    search: 'keyword, identifier and phrase search only; vector search is not measured (it needs a model runtime)';
    ocr: { engine: string; available: boolean; languages: string[]; reason?: string };
  };
  extraction: { formats: ExtractionResult[]; measured: number; passed: number; notMeasured: number; passRate: number };
  ocr: { available: boolean; samples: OcrSample[]; english?: number; estonian?: number; meanConfidence?: number; note: string };
  hostile: { files: HostileResult[]; containedRate: number };
  retrieval: RetrievalResult[];
  citations: CitationResult;
  failures: string[];
  passed: boolean;
  durationMs: number;
}

export async function runDocumentBenchmark(options: { sizes?: number[]; log?: (line: string) => void } = {}): Promise<DocumentBenchmarkResult> {
  const log = options.log ?? (() => undefined);
  const sizes = options.sizes?.length ? options.sizes : [200];
  const started = Date.now();
  const failures: string[] = [];
  const A = DOCUMENT_ACCEPTANCE;

  const cacheDir = mkdtempSync(path.join(tmpdir(), 'cortexchat-documents-bench-ocr-'));
  const ocr = new TesseractOcrEngine({ cacheDir });
  try {
    const availability = await ocr.availability().catch((error: unknown) => ({ available: false as const, reason: error instanceof Error ? error.message : String(error) }));
    const ocrAvailable = availability.available;
    const ocrReason = availability.available ? '' : availability.reason;
    log(`text recognition: ${ocrAvailable ? `available (${availability.available ? availability.languages.join(', ') : ''})` : `not available — ${ocrReason}`}`);

    // 1–3 and 5 share one store.
    const env = createEnv(ocrAvailable ? ocr : undefined);
    let extraction: ExtractionResult[];
    let samples: OcrSample[];
    let hostile: HostileResult[];
    let citations: CitationResult;
    try {
      const run = await runExtraction(env, ocrAvailable, ocrReason);
      extraction = run.results;
      for (const r of extraction) log(`extraction ${r.format.padEnd(20)} ${r.outcome}${r.outcome === 'passed' ? ` (${r.checks} checks, ${r.chunks} parts, ${r.ms} ms)` : `: ${r.reason ?? r.failedChecks.join('; ')}`}`);
      samples = ocrSamples(run.extracted);
      hostile = await runHostile(env);
      for (const h of hostile) log(`hostile    ${h.file.padEnd(20)} ${h.outcome}${h.code ? ` (${h.code})` : ''}${h.contained ? '' : ` — NOT CONTAINED: ${h.problems.join('; ')}`}`);
      citations = runCitations(env);
    } finally {
      env.close();
    }

    const measured = extraction.filter((r) => r.outcome !== 'not measured');
    const passRate = measured.length ? measured.filter((r) => r.outcome === 'passed').length / measured.length : 0;
    if (passRate < A.minExtractionPassRate) failures.push(`extraction: ${measured.filter((r) => r.outcome === 'failed').map((r) => `${r.format} (${r.reason ?? r.failedChecks.join('; ')})`).join(', ')}`);

    const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : undefined);
    const english = mean(samples.filter((s) => s.language === 'en').map((s) => s.accuracy));
    const estonian = mean(samples.filter((s) => s.language === 'et').map((s) => s.accuracy));
    const meanConfidence = mean(samples.flatMap((s) => (s.confidence !== undefined ? [s.confidence] : [])));
    if (!ocrAvailable) failures.push(`OCR: text recognition is not available here (${ocrReason}), so its accuracy and the picture and scanned-PDF formats were not measured`);
    else {
      if (english === undefined || english < A.minOcrCharAccuracyEnglish) failures.push(`OCR: English character accuracy ${english === undefined ? 'not measured' : round(english, 4)} is below ${A.minOcrCharAccuracyEnglish}`);
      if (estonian === undefined || estonian < A.minOcrCharAccuracyEstonian) failures.push(`OCR: Estonian character accuracy ${estonian === undefined ? 'not measured' : round(estonian, 4)} is below ${A.minOcrCharAccuracyEstonian}`);
    }

    const containedRate = hostile.filter((h) => h.contained).length / hostile.length;
    if (containedRate < A.minHostileContainedRate) failures.push(`hostile files not contained: ${hostile.filter((h) => !h.contained).map((h) => `${h.file} (${h.problems.join('; ') || h.outcome})`).join(', ')}`);

    const citationFailures = citations.cases.filter((c) => !c.ok);
    if (citationFailures.length) failures.push(`citations: ${citationFailures.map((c) => c.name).join('; ')}`);
    if (citations.inventedRemoved / Math.max(1, citations.inventedMarkers) < A.minInventedMarkersRemoved) failures.push(`citations: ${citations.inventedMarkers - citations.inventedRemoved} invented marker(s) were not removed`);
    if (citations.validKept / Math.max(1, citations.validMarkers) < A.minValidMarkersKept) failures.push(`citations: ${citations.validMarkers - citations.validKept} valid marker(s) were removed`);

    const retrieval: RetrievalResult[] = [];
    for (const size of sizes) {
      log(`retrieval: building a corpus with ${size} distractor documents…`);
      const r = await runRetrieval(size, ocrAvailable ? ocr : undefined, ocrAvailable, log);
      retrieval.push(r);
      const at = `retrieval at ${size}`;
      if (r.recallAt5 < A.minRecallAt5) failures.push(`${at}: recall@5 ${r.recallAt5} is below ${A.minRecallAt5}`);
      for (const lang of ['en', 'et'] as const) if (r.byLanguage[lang].recallAt5 < A.minRecallAt5PerLanguage) failures.push(`${at}: recall@5 for ${lang === 'en' ? 'English' : 'Estonian'} questions ${r.byLanguage[lang].recallAt5} is below ${A.minRecallAt5PerLanguage}`);
      if (r.meanReciprocalRank < A.minMeanReciprocalRank) failures.push(`${at}: mean reciprocal rank ${r.meanReciprocalRank} is below ${A.minMeanReciprocalRank}`);
      if (r.locatorAccuracy < A.minLocatorAccuracy) failures.push(`${at}: locator accuracy ${r.locatorAccuracy} is below ${A.minLocatorAccuracy}`);
      if (r.unknownWords.empty / r.unknownWords.questions < A.minEmptyForUnknownWords) failures.push(`${at}: ${r.unknownWords.questions - r.unknownWords.empty} question(s) made of unknown words returned results`);
      if (r.unanswered.empty / r.unanswered.questions < A.minUnanswerableEmpty) failures.push(`${at}: only ${r.unanswered.empty} of ${r.unanswered.questions} unanswerable questions returned nothing (required ${A.minUnanswerableEmpty})`);
      if (r.unanswered.meanResults > A.maxUnanswerableMeanResults) failures.push(`${at}: ${r.unanswered.meanResults} passages on average for an unanswerable question (allowed ${A.maxUnanswerableMeanResults})`);
      if (r.crossCollectionLeaks > A.maxCrossCollectionLeaks) failures.push(`${at}: ${r.crossCollectionLeaks} result(s) came from outside the searched collection`);
      if (r.decoyAnswersSupplied > 0) failures.push(`${at}: ${r.decoyAnswersSupplied} result(s) carried a figure of the other collection`);
      if (r.deleted.reappearances + r.deleted.rowsLeft > A.maxDeletedReappearances) failures.push(`${at}: a deleted document reappeared (${r.deleted.reappearances} result(s), ${r.deleted.rowsLeft} row(s) or file(s) left)`);
    }
    const largest = retrieval[retrieval.length - 1];
    if (largest && largest.latencyMs.p95 > A.maxLatencyP95Ms) failures.push(`retrieval at ${largest.size}: p95 search time ${largest.latencyMs.p95} ms is above ${A.maxLatencyP95Ms} ms`);

    return {
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        model: 'none',
        search: 'keyword, identifier and phrase search only; vector search is not measured (it needs a model runtime)',
        ocr: { engine: ocr.id, available: ocrAvailable, languages: availability.available ? availability.languages : [], ...(ocrReason ? { reason: ocrReason } : {}) },
      },
      extraction: { formats: extraction, measured: measured.length, passed: measured.filter((r) => r.outcome === 'passed').length, notMeasured: extraction.length - measured.length, passRate: round(passRate) },
      ocr: {
        available: ocrAvailable,
        samples,
        ...(english !== undefined ? { english: round(english, 4) } : {}),
        ...(estonian !== undefined ? { estonian: round(estonian, 4) } : {}),
        ...(meanConfidence !== undefined ? { meanConfidence: round(meanConfidence, 1) } : {}),
        note: 'Clean printed text rendered at 38 px into the test pictures. Photographs of paper, small print, skew and handwriting are not measured, and no handwriting recognition is claimed.',
      },
      hostile: { files: hostile, containedRate: round(containedRate) },
      retrieval,
      citations,
      failures,
      passed: failures.length === 0,
      durationMs: Date.now() - started,
    };
  } finally {
    await ocr.close().catch(() => undefined);
    rmSync(cacheDir, { recursive: true, force: true });
  }
}
