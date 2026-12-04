import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DataTable } from '@cortexchat/core';
import { addVat, loanPayment, percentageChange, removeVat } from '../analysis/finance.js';
import { runAnalysis } from '../analysis/run.js';
import { generateArtifact } from '../generate.js';
import type { ArtifactFormat, ArtifactSpecInput } from '../spec.js';
import { readPdfText, validateArtifact, type ValidationExpectation } from '../validate.js';

/**
 * Generates every office and text format from fixed specifications and
 * reopens each file three ways where the tools exist: with this package's
 * own reader, with independent Python libraries (python-docx, openpyxl,
 * python-pptx, pypdf, csv, json), and by converting it with LibreOffice.
 * The criteria below were fixed before the first run.
 */
export const ARTIFACT_ACCEPTANCE = {
  /** Every one of the seven formats is generated and reopens. */
  formatsRequired: ['docx', 'xlsx', 'pptx', 'pdf', 'csv', 'json', 'md'] as const,
  /** Share of formats whose expected texts are all found by every reader that ran. */
  minExpectedTextRate: 1,
  /** Formulas written must be present as formulas (not text) in the file. */
  minFormulaPresenceRate: 1,
  /** When LibreOffice is available it must recalculate the formulas to the expected totals. */
  formulasMustRecalculate: true,
  maxFilesWithMacros: 0,
  /** Analysis results must equal the hand-computed values exactly. */
  minAnalysisExactRate: 1,
} as const;

const CHART = { type: 'bar' as const, title: 'Müük kvartalite kaupa', categories: ['I kv', 'II kv', 'III kv'], series: [{ name: '2025', values: [1200, 1850.5, 1640] }, { name: '2026', values: [1350, 2100, 1980.25] }] };

export const BENCH_DOCUMENT: ArtifactSpecInput = {
  kind: 'document',
  title: 'Müügiaruanne: õäöü šž ÕÄÖÜ ŠŽ',
  author: 'cortexchat võrdlustest',
  header: 'Konfidentsiaalne',
  footer: 'Koostatud automaatselt',
  blocks: [
    { type: 'heading', level: 1, text: 'Kokkuvõte' },
    { type: 'paragraph', text: 'Käive kasvas kolmandas kvartalis. Šokolaadi ja žürii näited kontrollivad täpitähti.' },
    { type: 'list', ordered: true, items: ['Esimene järeldus', 'Teine järeldus'] },
    { type: 'list', ordered: false, items: ['Täpploend'] },
    { type: 'heading', level: 2, text: 'Tabel' },
    { type: 'table', columns: ['Toode', 'Kogus', 'Hind'], rows: [['Õunamahl', '12', '2,50'], ['Küüslauk', '3', '0,80']], caption: 'Tabel 1. Tooted' },
    { type: 'chart', chart: CHART },
    { type: 'pageBreak' },
    { type: 'heading', level: 1, text: 'Lisa' },
    { type: 'paragraph', text: 'Teine lehekülg.' },
  ],
};

export const BENCH_SPREADSHEET: ArtifactSpecInput = {
  kind: 'spreadsheet',
  title: 'Eelarve',
  sheets: [
    {
      name: 'Tulud',
      filter: true,
      columns: [{ header: 'Kuu', type: 'text' }, { header: 'Summa', type: 'currency' }, { header: 'Osakaal', type: 'percent' }, { header: 'Kuupäev', type: 'date' }, { header: 'Olek', type: 'text', validationList: ['Makstud', 'Ootel'] }, { header: 'Käibemaksuga', type: 'currency' }],
      rows: [
        ['Jaanuar', 1200.5, 0.4, '2026-01-31', 'Makstud', { formula: 'B2*1.24' }],
        ['Veebruar', 1800, 0.6, '2026-02-28', 'Ootel', { formula: 'B3*1.24' }],
        ['=1+1', 4.75, 0, '2026-03-31', 'Ootel', { formula: 'ROUND(B4*1.24,2)' }],
      ],
      totals: { label: 'Kokku', columns: { Summa: 'sum', Käibemaksuga: 'sum' } },
    },
    { name: 'Märkused', columns: [{ header: 'Märkus' }], rows: [['Šabloon õäöü']] },
  ],
};
/** Sum of column B: 1200.5 + 1800 + 4.75. LibreOffice must show this after recalculating. */
const EXPECTED_TOTAL_DIGITS = '300525';

export const BENCH_PRESENTATION: ArtifactSpecInput = {
  kind: 'presentation',
  title: 'Kvartali ülevaade õäöü',
  subtitle: 'cortexchat võrdlustest',
  slides: [
    { layout: 'content', title: 'Peamised punktid', bullets: ['Käive kasvas', 'Šokolaad müüs hästi'], notes: 'Kõneleja märkmed: rõhuta kasvu.' },
    { layout: 'table', title: 'Arvud', columns: ['Kvartal', 'Käive'], rows: [['I', '1200'], ['II', '1850']] },
    { layout: 'chart', title: 'Graafik', chart: CHART },
    { layout: 'image', title: 'Pilt', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160"><rect width="320" height="160" fill="#2563eb"/><circle cx="160" cy="80" r="50" fill="#f59e0b"/></svg>', caption: 'Joonis 1' },
  ],
};

const BENCH_JSON = { kind: 'text' as const, content: JSON.stringify({ projekt: 'kenshop.ee', täpitähed: 'õäöü šž', arvud: [1, 2.5, -3] }) };

interface Case {
  format: ArtifactFormat;
  spec: ArtifactSpecInput;
  expect: ValidationExpectation;
  /** Digits (separators removed) that must appear after LibreOffice recalculates. */
  recalculated?: string;
}

const CASES: Case[] = [
  { format: 'docx', spec: BENCH_DOCUMENT, expect: { texts: ['Müügiaruanne: õäöü šž ÕÄÖÜ ŠŽ', 'Šokolaadi ja žürii', 'Õunamahl', 'Tabel 1. Tooted', 'Konfidentsiaalne', 'Teine lehekülg.'] } },
  { format: 'xlsx', spec: BENCH_SPREADSHEET, expect: { texts: ['Jaanuar', 'Käibemaksuga', 'Šabloon õäöü', '=1+1', 'Kokku'], formulas: ['B2*1.24', 'ROUND(B4*1.24,2)', 'SUM(B2:B4)', 'SUM(F2:F4)'], sheets: ['Tulud', 'Märkused'] }, recalculated: EXPECTED_TOTAL_DIGITS },
  { format: 'pptx', spec: BENCH_PRESENTATION, expect: { texts: ['Kvartali ülevaade õäöü', 'Šokolaad müüs hästi', 'Kvartal', 'Kõneleja märkmed: rõhuta kasvu.', 'Joonis 1'], slides: 5 } },
  { format: 'pdf', spec: BENCH_DOCUMENT, expect: { texts: ['Müügiaruanne: õäöü šž ÕÄÖÜ ŠŽ', 'Õunamahl', 'Tabel 1. Tooted', 'Teine lehekülg.'] } },
  { format: 'csv', spec: BENCH_SPREADSHEET, expect: { texts: ['Jaanuar', 'Käibemaksuga', "'=1+1"] } },
  { format: 'json', spec: BENCH_JSON, expect: { texts: ['kenshop.ee', 'õäöü šž'] } },
  { format: 'md', spec: BENCH_DOCUMENT, expect: { texts: ['# Müügiaruanne: õäöü šž ÕÄÖÜ ŠŽ', '| Õunamahl | 12 | 2,50 |', '1. Esimene järeldus'] } },
];

/** One script, run with `python3 -c <script> <format> <path>`; prints JSON. Arguments travel as an argument array. */
const PYTHON_READER = `
import sys, json, zipfile
fmt, path = sys.argv[1], sys.argv[2]
out = {"opened": False, "text": "", "formulas": [], "sheets": [], "slides": None, "macros": False}
try:
    if fmt in ("docx", "xlsx", "pptx"):
        with zipfile.ZipFile(path) as z:
            out["macros"] = any("vbaProject" in n or n.endswith(".bin") for n in z.namelist())
    if fmt == "docx":
        import docx
        d = docx.Document(path)
        parts = [p.text for p in d.paragraphs]
        for t in d.tables:
            for r in t.rows:
                parts += [c.text for c in r.cells]
        for s in d.sections:
            parts += [p.text for p in s.header.paragraphs] + [p.text for p in s.footer.paragraphs]
        out["text"] = "\\n".join(parts)
    elif fmt == "xlsx":
        import openpyxl
        wb = openpyxl.load_workbook(path)
        out["sheets"] = wb.sheetnames
        parts = []
        for ws in wb.worksheets:
            for row in ws.iter_rows():
                for c in row:
                    if c.value is None: continue
                    if c.data_type == "f": out["formulas"].append(str(c.value).lstrip("="))
                    else: parts.append(str(c.value))
        out["text"] = "\\n".join(parts)
    elif fmt == "pptx":
        import pptx
        p = pptx.Presentation(path)
        parts = []
        out["slides"] = len(p.slides)
        for s in p.slides:
            for sh in s.shapes:
                if sh.has_text_frame: parts.append(sh.text_frame.text)
                if getattr(sh, "has_table", False) and sh.has_table:
                    for r in sh.table.rows:
                        parts += [c.text for c in r.cells]
            if s.has_notes_slide: parts.append(s.notes_slide.notes_text_frame.text)
        out["text"] = "\\n".join(parts)
    elif fmt == "pdf":
        import pypdf
        r = pypdf.PdfReader(path)
        out["text"] = "\\n".join(pg.extract_text() or "" for pg in r.pages)
    elif fmt == "csv":
        import csv
        with open(path, newline="", encoding="utf-8-sig") as f:
            out["text"] = "\\n".join(" | ".join(r) for r in csv.reader(f))
    elif fmt == "json":
        with open(path, encoding="utf-8") as f:
            out["text"] = json.dumps(json.load(f), ensure_ascii=False)
    else:
        with open(path, encoding="utf-8") as f:
            out["text"] = f.read()
    out["opened"] = True
except Exception as e:
    out["error"] = type(e).__name__ + ": " + str(e)[:300]
print(json.dumps(out))
`;

interface Run {
  code: number | null;
  stdout: string;
  failed?: string;
}

/** Runs one program with an argument array (no shell), bounded in time and output. */
function run(program: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve) => {
    let stdout = '';
    let done = false;
    const finish = (r: Run) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child;
    try {
      child = spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true, ...(env ? { env } : {}) });
    } catch (error) {
      return resolve({ code: null, stdout: '', failed: String(error) });
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ code: null, stdout, failed: 'timed out' });
    }, timeoutMs);
    child.stdout?.on('data', (c: Buffer) => {
      if (stdout.length < 4_000_000) stdout += c.toString('utf8');
    });
    child.on('error', (error) => finish({ code: null, stdout, failed: error.message }));
    child.on('close', (code) => finish({ code, stdout }));
  });
}

const squash = (t: string) => t.replace(/\s+/g, '');
const digits = (t: string) => t.replace(/[^0-9]/g, '');

export interface FormatResult {
  format: ArtifactFormat;
  bytes: number;
  generated: boolean;
  /** This package's reader. */
  ownReader: { ok: boolean; failed: string[] };
  /** Which independent reader checked the file. */
  independent: 'python' | 'own-reader';
  python?: { opened: boolean; missingTexts: string[]; missingFormulas: string[]; macros: boolean; error?: string };
  /** LibreOffice conversion to PDF, when LibreOffice is installed and the format is an office format. */
  libreOffice?: { converted: boolean; missingTexts: string[]; recalculated?: boolean; error?: string };
  warnings: string[];
  error?: string;
}

export interface ArtifactBenchmarkResult {
  tools: { python: boolean; pythonLibraries: string[]; libreOffice: boolean };
  formats: FormatResult[];
  analysis: { checks: Array<{ name: string; expected: string; actual: string; ok: boolean }>; exact: number; total: number };
  rates: { opened: number; expectedText: number; formulaPresence: number; recalculated: boolean | null; filesWithMacros: number; analysisExact: number };
  failures: string[];
  passed: boolean;
  durationMs: number;
}

const SALES: DataTable = {
  name: 'Müük',
  columns: ['Piirkond', 'Toode', 'Summa', 'Kogus'],
  rows: [
    ['Tallinn', 'A', '1 234,50', 2],
    ['Tartu', 'A', '765,50 €', 1],
    ['Tallinn', 'B', '100,10', 3],
    ['Tartu', 'B', '0,20', 4],
    ['Tallinn', 'A', '0,10', 5],
  ],
};

function analysisChecks(): ArtifactBenchmarkResult['analysis'] {
  const checks: Array<{ name: string; expected: string; actual: string; ok: boolean }> = [];
  const check = (name: string, expected: unknown, actual: () => unknown) => {
    let got: string;
    try {
      got = JSON.stringify(actual());
    } catch (error) {
      got = `error: ${error instanceof Error ? error.message : String(error)}`;
    }
    checks.push({ name, expected: JSON.stringify(expected), actual: got, ok: got === JSON.stringify(expected) });
  };
  // Hand-computed: 1234.50 + 765.50 + 100.10 + 0.20 + 0.10 = 2100.40; mean 420.08; median 100.10.
  check('describe: count, sum, mean, median, min, max of Summa', [['Summa', 5, 2100.4, 420.08, 100.1, 0.1, 1234.5]], () => runAnalysis(SALES, { operation: 'describe', columns: ['Summa'] }).table.rows.map((r) => r.slice(0, 7)));
  // Tallinn 1234.50 + 100.10 + 0.10 = 1334.70 (63.55 %); Tartu 765.50 + 0.20 = 765.70 (36.45 %).
  check(
    'group by Piirkond: sum, count, share of total',
    [['Tallinn', 1334.7, 3, 63.55], ['Tartu', 765.7, 2, 36.45]],
    () => runAnalysis(SALES, { operation: 'query', groupBy: ['Piirkond'], aggregates: [{ fn: 'sum', column: 'Summa', as: 'Kokku' }, { fn: 'count', as: 'Ridu' }], shareOf: 'Kokku', sort: [{ column: 'Kokku', direction: 'desc' }] }).table.rows,
  );
  check('0.20 + 0.10 is exactly 0.3', [[0.3]], () => runAnalysis(SALES, { operation: 'query', filter: [{ column: 'Summa', op: 'lt', value: 1 }], aggregates: [{ fn: 'sum', column: 'Summa' }] }).table.rows);
  check('filter Kogus >= 3 and Toode = B, sorted', [['Tartu', 4], ['Tallinn', 3]], () => runAnalysis(SALES, { operation: 'query', filter: [{ column: 'Kogus', op: 'gte', value: 3 }, { column: 'Toode', op: 'eq', value: 'B' }], select: ['Piirkond', 'Kogus'], sort: [{ column: 'Kogus', direction: 'desc' }] }).table.rows);
  check('sum of Kogus', [[15]], () => runAnalysis(SALES, { operation: 'query', aggregates: [{ fn: 'sum', column: 'Kogus' }] }).table.rows);
  check('duplicates on Piirkond + Toode', [['Tallinn', 'A', 2, '1, 5']], () => runAnalysis(SALES, { operation: 'duplicates', columns: ['Piirkond', 'Toode'] }).table.rows);
  check('column types', [['Piirkond', 'text'], ['Toode', 'text'], ['Summa', 'number'], ['Kogus', 'integer']], () => runAnalysis(SALES, { operation: 'profile' }).table.rows.map((r) => r.slice(0, 2)));
  check('VAT 24% on 100', { net: '100.00', vat: '24.00', gross: '124.00' }, () => addVat(100, 24));
  check('VAT out of 124', { net: '100.00', vat: '24.00', gross: '124.00' }, () => removeVat(124, 24));
  check('change 80 → 100', '25.00', () => percentageChange(80, 100));
  check('loan 10 000 at 6% over 12 months', '860.66', () => loanPayment(10000, 6, 12).payment);
  return { checks, exact: checks.filter((c) => c.ok).length, total: checks.length };
}

export async function runArtifactBenchmark(log: (line: string) => void = () => undefined): Promise<ArtifactBenchmarkResult> {
  const started = Date.now();
  const dir = mkdtempSync(path.join(tmpdir(), 'cortexchat-artifact-bench-'));
  const failures: string[] = [];
  try {
    // Which independent tools exist on this machine. Missing tools are reported, never counted as a failure.
    const libraries: string[] = [];
    const probe = await run('python3', ['-c', 'import importlib.util,json;print(json.dumps([m for m in ["docx","openpyxl","pptx","pypdf"] if importlib.util.find_spec(m)]))'], 20_000);
    const python = probe.code === 0;
    if (python) {
      try {
        libraries.push(...(JSON.parse(probe.stdout) as string[]));
      } catch {
        /* no library list: treated as none */
      }
    }
    const soffice = (await run('soffice', ['--version'], 30_000)).code === 0;
    log(`independent readers: python ${python ? `yes (${libraries.join(', ') || 'no office libraries'})` : 'no'}, LibreOffice ${soffice ? 'yes' : 'no'}`);
    const needs: Partial<Record<ArtifactFormat, string>> = { docx: 'docx', xlsx: 'openpyxl', pptx: 'pptx', pdf: 'pypdf' };

    const formats: FormatResult[] = [];
    for (const c of CASES) {
      const result: FormatResult = { format: c.format, bytes: 0, generated: false, ownReader: { ok: false, failed: [] }, independent: 'own-reader', warnings: [] };
      formats.push(result);
      try {
        const generated = await generateArtifact(c.spec, c.format);
        result.generated = true;
        result.bytes = generated.bytes.length;
        result.warnings = generated.warnings;
        const file = path.join(dir, `bench.${generated.extension}`);
        writeFileSync(file, generated.bytes);
        const own = await validateArtifact(c.format, generated.bytes, c.expect);
        result.ownReader = { ok: own.ok, failed: own.checks.filter((k) => !k.ok).map((k) => `${k.name}: ${k.detail}`) };

        const library = needs[c.format];
        if (python && (!library || libraries.includes(library))) {
          const out = await run('python3', ['-c', PYTHON_READER, c.format, file], 60_000);
          let parsed: { opened: boolean; text: string; formulas: string[]; sheets: string[]; slides: number | null; macros: boolean; error?: string } | undefined;
          try {
            parsed = JSON.parse(out.stdout) as typeof parsed;
          } catch {
            parsed = undefined;
          }
          if (parsed) {
            result.independent = 'python';
            const text = squash(parsed.text);
            result.python = {
              opened: parsed.opened,
              missingTexts: (c.expect.texts ?? []).filter((t) => !text.includes(squash(t))),
              missingFormulas: (c.expect.formulas ?? []).filter((f) => !parsed.formulas.includes(f)),
              macros: parsed.macros,
              ...(parsed.error ? { error: parsed.error } : {}),
            };
            if (c.expect.sheets && JSON.stringify(parsed.sheets) !== JSON.stringify(c.expect.sheets)) result.python.missingTexts.push(`sheets ${JSON.stringify(parsed.sheets)}`);
            if (c.expect.slides !== undefined && parsed.slides !== c.expect.slides) result.python.missingTexts.push(`slides ${parsed.slides}`);
          }
        }

        if (soffice && (c.format === 'docx' || c.format === 'xlsx' || c.format === 'pptx')) {
          const outDir = path.join(dir, `lo-${c.format}`);
          const profile = `file://${path.join(dir, 'lo-profile').replace(/\\/g, '/')}`;
          const converted = await run('soffice', [`-env:UserInstallation=${profile}`, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', outDir, file], 180_000);
          const pdf = path.join(outDir, 'bench.pdf');
          if (converted.code === 0 && existsSync(pdf)) {
            const text = (await readPdfText(new Uint8Array(readFileSync(pdf)))).pages.join('\n');
            // Speaker notes and header/footer placement differ in a converted PDF: only body texts are required there.
            const body = (c.expect.texts ?? []).filter((t) => !/Kõneleja märkmed/.test(t));
            result.libreOffice = { converted: true, missingTexts: body.filter((t) => !squash(text).includes(squash(t))), ...(c.recalculated ? { recalculated: digits(text).includes(c.recalculated) } : {}) };
          } else {
            result.libreOffice = { converted: false, missingTexts: [], error: converted.failed ?? `exit code ${converted.code}` };
          }
        }
      } catch (error) {
        result.error = error instanceof Error ? error.message : String(error);
      }
      const ok = result.generated && result.ownReader.ok && (result.python ? result.python.opened && !result.python.missingTexts.length && !result.python.missingFormulas.length : true) && (result.libreOffice ? result.libreOffice.converted && !result.libreOffice.missingTexts.length && result.libreOffice.recalculated !== false : true);
      log(`${ok ? 'ok  ' : 'FAIL'} ${c.format.padEnd(5)} ${String(result.bytes).padStart(7)} bytes  own reader ${result.ownReader.ok ? 'ok' : 'FAILED'}  independent: ${result.independent}${result.python ? (result.python.opened && !result.python.missingTexts.length && !result.python.missingFormulas.length ? ' ok' : ' FAILED') : ''}${result.libreOffice ? `  LibreOffice ${result.libreOffice.converted ? `converted${result.libreOffice.recalculated !== undefined ? `, formulas ${result.libreOffice.recalculated ? 'recalculated' : 'NOT recalculated'}` : ''}` : 'FAILED'}` : ''}`);
    }

    const analysis = analysisChecks();
    for (const c of analysis.checks) if (!c.ok) log(`FAIL analysis ${c.name}: expected ${c.expected}, got ${c.actual}`);
    log(`analysis: ${analysis.exact}/${analysis.total} results equal the hand-computed values`);

    const required = ARTIFACT_ACCEPTANCE.formatsRequired.map((f) => formats.find((r) => r.format === f));
    const opened = required.filter((r) => r?.generated && r.ownReader.ok && (r.python ? r.python.opened : true) && (r.libreOffice ? r.libreOffice.converted : true)).length / required.length;
    const textOk = required.filter((r) => r && !r.ownReader.failed.some((f) => f.startsWith('expected text')) && !(r.python?.missingTexts.length) && !(r.libreOffice?.missingTexts.length)).length / required.length;
    const xlsx = formats.find((r) => r.format === 'xlsx');
    const formulaPresence = xlsx && !xlsx.ownReader.failed.some((f) => f.startsWith('formulas')) && !(xlsx.python?.missingFormulas.length) ? 1 : 0;
    const recalculated = xlsx?.libreOffice?.recalculated ?? null;
    const filesWithMacros = formats.filter((r) => r.python?.macros || r.ownReader.failed.some((f) => f.startsWith('no macros'))).length;
    const analysisExact = analysis.exact / analysis.total;

    if (opened < 1) failures.push(`not every format was generated and reopened (${Math.round(opened * 100)}%)`);
    if (textOk < ARTIFACT_ACCEPTANCE.minExpectedTextRate) failures.push(`expected text was missing in some formats (${Math.round(textOk * 100)}% complete)`);
    if (formulaPresence < ARTIFACT_ACCEPTANCE.minFormulaPresenceRate) failures.push('formulas are not present as formulas in the workbook');
    if (ARTIFACT_ACCEPTANCE.formulasMustRecalculate && recalculated === false) failures.push('LibreOffice did not recalculate the formulas to the expected totals');
    if (filesWithMacros > ARTIFACT_ACCEPTANCE.maxFilesWithMacros) failures.push(`${filesWithMacros} file(s) contain macros`);
    if (analysisExact < ARTIFACT_ACCEPTANCE.minAnalysisExactRate) failures.push(`analysis: ${analysis.total - analysis.exact} result(s) differ from the hand-computed values`);
    for (const r of formats) {
      if (r.error) failures.push(`${r.format}: ${r.error}`);
      for (const f of r.ownReader.failed) failures.push(`${r.format} (own reader): ${f}`);
      if (r.python && !r.python.opened) failures.push(`${r.format} (python): ${r.python.error ?? 'did not open'}`);
      if (r.libreOffice && !r.libreOffice.converted) failures.push(`${r.format} (LibreOffice): ${r.libreOffice.error ?? 'did not convert'}`);
    }
    const unique = [...new Set(failures)];
    return {
      tools: { python, pythonLibraries: libraries, libreOffice: soffice },
      formats,
      analysis,
      rates: { opened, expectedText: textOk, formulaPresence, recalculated, filesWithMacros, analysisExact },
      failures: unique,
      passed: unique.length === 0,
      durationMs: Date.now() - started,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
