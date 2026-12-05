#!/usr/bin/env node
/**
 * Phase 5 end-to-end workflows against the BUILT application.
 *
 * What runs: the real server (`apps/web/scripts/start.mjs`), a real SQLite
 * database in a new temporary folder, real document parsing and OCR, real
 * file generation. What is a stand-in: the model runtime
 * (`scripts/dev/mock-ollama.mjs`, scripted text, no model) and the internet
 * (`scripts/dev/mock-web.mjs`, a local fixture). So this checks the
 * application's own behaviour — storage, limits, refusals, citations — and
 * says nothing about the quality of any model's answers or of web search.
 *
 * Usage:  pnpm build && pnpm --filter @cortexchat/web build && node scripts/e2e/phase5.mjs [--ui] [--json <file>]
 *         --ui adds the browser part (scripts/e2e/phase5-ui.cjs; needs Playwright with Chromium).
 * Exit code 0 only when every check passed.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIX = path.join(REPO, 'packages', 'documents', 'fixtures');
const PORT = Number(process.env.E2E_PORT ?? 3314);
const OLLAMA_PORT = Number(process.env.E2E_OLLAMA_PORT ?? 11996);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 11995);
const BASE = `http://127.0.0.1:${PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'cortexchat-e2e5-'));
const DATA = path.join(WORK, 'data');
const DB = path.join(DATA, 'app.sqlite');
fs.mkdirSync(DATA);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : undefined;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  — ${String(detail).slice(0, 600)}` : ''}`);
};

async function api(p, { method = 'GET', body } = {}) {
  const res = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text), headers: res.headers };
  } catch {
    return { status: res.status, json: text, headers: res.headers };
  }
}
async function upload(file, query, bytes) {
  const params = new URLSearchParams({ filename: path.basename(file), ...query });
  const res = await fetch(`${BASE}/api/documents?${params}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes ?? fs.readFileSync(path.isAbsolute(file) ? file : path.join(FIX, file)) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
async function chat(body) {
  const res = await fetch(BASE + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const events = (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return {};
      }
    });
  // A 'revision' event means: discard what was streamed so far, the corrected text follows.
  let text = '';
  let streamed = '';
  for (const e of events) {
    if (e.type === 'revision') text = '';
    else if (e.type === 'delta') {
      text += e.text ?? '';
      streamed += e.text ?? '';
    }
  }
  return {
    status: res.status,
    conversationId: res.headers.get('x-conversation-id') ?? events.find((e) => e.conversationId)?.conversationId,
    events,
    streamed,
    final: text,
    context: events.find((e) => e.type === 'context'),
    sources: events.find((e) => e.type === 'sources'),
    done: events.find((e) => e.type === 'done'),
    meta: events.find((e) => e.type === 'meta'),
  };
}
async function waitDoc(id, ms = 120000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await api('/api/documents/' + id);
    const d = r.json.document;
    if (!d || !['queued', 'processing'].includes(d.status) || Date.now() > end) return d;
    await sleep(200);
  }
}
async function waitTask(id, states = ['COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'PAUSED'], ms = 120000, answer) {
  const end = Date.now() + ms;
  for (;;) {
    const d = (await api('/api/agent/tasks/' + id)).json;
    if (d.task?.state === 'WAITING_FOR_PERMISSION' && answer) {
      for (const a of d.approvals.filter((x) => x.status === 'pending')) await api('/api/agent/approvals/' + a.id, { method: 'POST', body: answer(a) });
    } else if (states.includes(d.task?.state) || Date.now() > end) return d;
    await sleep(250);
  }
}

// ---- processes -------------------------------------------------------------
const children = [];
function start(name, args, env = {}, cwd = REPO) {
  const log = fs.openSync(path.join(WORK, `${name}.log`), 'a');
  // Its own process group, so stopping it also stops what it started (start.mjs starts the Next server).
  const child = spawn('node', args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', log, log] });
  children.push(child);
  return child;
}
function killGroup(child, signal = 'SIGTERM') {
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}
let app;
async function startApp(extraEnv = {}) {
  app = start('app', ['scripts/start.mjs'], {
    OLLAMA_BASE_URL: `http://127.0.0.1:${OLLAMA_PORT}`,
    DATABASE_PATH: DB,
    PORT: String(PORT),
    NODE_ENV: 'production',
    CORTEXCHAT_SEARXNG_URL: WEB,
    CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS: `127.0.0.1:${WEB_PORT}`,
    CORTEXCHAT_LOCAL_ONLY: '',
    OPENAI_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    OPENROUTER_API_KEY: '',
    BRAVE_SEARCH_API_KEY: '',
    ...extraEnv,
  }, path.join(REPO, 'apps', 'web'));
  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch(BASE + '/api/health')).ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`the app did not start; see ${path.join(WORK, 'app.log')}`);
}
async function stopApp(signal = 'SIGTERM') {
  if (!app) return;
  const done = new Promise((r) => app.once('exit', r));
  killGroup(app, signal);
  await done;
  for (let i = 0; i < 40; i += 1) {
    try {
      await fetch(BASE + '/api/health');
      await sleep(250); // still answering: the server process has not gone yet
    } catch {
      break;
    }
  }
  app = undefined;
}
const webLog = () =>
  fs
    .readFileSync(path.join(WORK, 'web.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return {};
      }
    });

// ---- database inspection (read-only, a second connection) -------------------
const requireDb = createRequire(path.join(REPO, 'packages', 'db', 'package.json'));
function rowsContaining(needle) {
  const Database = requireDb('better-sqlite3');
  const db = new Database(DB, { readonly: true });
  const hits = [];
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    for (const { name } of tables) {
      let columns;
      try {
        columns = db.prepare(`PRAGMA table_info("${name}")`).all();
      } catch {
        continue;
      }
      for (const c of columns) {
        try {
          const n = db.prepare(`SELECT count(*) AS n FROM "${name}" WHERE CAST("${c.name}" AS TEXT) LIKE ?`).get(`%${needle}%`).n;
          if (n > 0) hits.push(`${name}.${c.name} (${n})`);
        } catch {
          /* virtual-table shadow columns that cannot be read this way */
        }
      }
    }
  } finally {
    db.close();
  }
  return hits;
}
function filesContaining(needle) {
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (!/\.sqlite(-wal|-shm)?$/.test(entry.name) && fs.readFileSync(p).includes(needle)) hits.push(path.relative(DATA, p));
    }
  };
  walk(DATA);
  return hits;
}
const countFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length : 0);

function python(code, ...args) {
  return execFileSync('python3', ['-I', '-c', code, ...args], { encoding: 'utf8' }).trim();
}
const hasPython = (() => {
  try {
    python('import docx, openpyxl, pptx, pypdf');
    return true;
  } catch {
    return false;
  }
})();

function makeRepo() {
  const dir = path.join(WORK, 'repo');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/date.js'), "function formatDate(d) {\n  return d.getFullYear() + '-' + String(d.getMonth()).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');\n}\nmodule.exports = { formatDate };\n");
  fs.writeFileSync(path.join(dir, 'test.js'), "const { formatDate } = require('./src/date.js');\nconst got = formatDate(new Date(2026, 2, 5));\nif (got !== '2026-03-05') { console.error('FAIL expected 2026-03-05 got ' + got); process.exit(1); }\nconsole.log('ok 1 test passed');\n");
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial');
  return dir;
}

let failed = false;
try {
  // A short delay per scripted agent step leaves time to pause a task from the browser.
  start('ollama', ['scripts/dev/mock-ollama.mjs', String(OLLAMA_PORT)], { MOCK_VISION: '1', MOCK_AGENT_DELAY_MS: '250' });
  start('web', ['scripts/dev/mock-web.mjs', String(WEB_PORT)]);
  await sleep(700);
  await startApp();
  await api('/api/settings', { method: 'PUT', body: { setupCompleted: true } });

  // ---- 1-2 collection and project ------------------------------------------
  const projectA = (await api('/api/projects', { method: 'POST', body: { name: 'Warehouse', description: 'Disposable test project A' } })).json.project;
  const projectB = (await api('/api/projects', { method: 'POST', body: { name: 'Bakery', description: 'Disposable test project B' } })).json.project;
  const created = await api('/api/collections', { method: 'POST', body: { name: 'Warehouse papers' } });
  const C = created.json.collection?.id;
  check('01 create a knowledge collection', created.status === 201 && C, JSON.stringify(created.json));
  const linked = await api('/api/collections/' + C, { method: 'PATCH', body: { projectId: projectA.id } });
  check('02 associate the collection with a project', linked.status === 200 && linked.json.collection.projectId === projectA.id, JSON.stringify(linked.json));

  // ---- 3-5 upload, extract, index ------------------------------------------
  const up = await upload('handbook.pdf', { collectionId: C });
  const pdfId = up.json.document?.id;
  check('03 upload a PDF (type decided from the bytes)', up.status === 201 && up.json.document.kind === 'pdf', JSON.stringify(up.json));
  const disguised = await upload('holiday.pdf', { collectionId: C }, Buffer.from('MZ\u0090\u0000\u0003\u0000\u0000\u0000not a pdf at all'));
  check('03 a program renamed to .pdf is refused', disguised.status === 415 || disguised.status === 422, `${disguised.status} ${JSON.stringify(disguised.json)}`);
  const pdf = await waitDoc(pdfId);
  check('04 the PDF text is extracted with real page numbers', pdf?.status === 'ready' && pdf.chunkCount >= 3 && pdf.meta?.pageCount === 3, JSON.stringify(pdf));
  const hits = await api('/api/documents/search', { method: 'POST', body: { query: 'forklift speed', collectionIds: [C] } });
  const hit = hits.json.results?.[0];
  check('05 the document is indexed: keyword search finds the right page', hit?.documentId === pdfId && /8 km\/h/.test(hit.text) && /page 3/i.test(hit.where), JSON.stringify(hits.json).slice(0, 400));
  const etHits = await api('/api/documents/search', { method: 'POST', body: { query: 'kauba tagastamine', collectionIds: [C] } });
  // With the stand-in's arbitrary vectors the order of hits is partly arbitrary, so this checks that the keyword search found the page.
  const etHit = (etHits.json.results ?? []).find((r) => /21 päeva/.test(r.text));
  check('05 an Estonian question in another word form finds the Estonian page by keyword', etHit && /page 2/i.test(etHit.where) && etHit.matched?.includes('keyword'), JSON.stringify(etHits.json).slice(0, 600));
  let embedded = 0;
  for (let i = 0; i < 40 && !embedded; i += 1) {
    embedded = (await api('/api/system')).json.knowledge?.counts?.embedded ?? 0;
    if (!embedded) await sleep(250);
  }
  check('05 chunks received vectors from the local embedding model (stand-in)', embedded > 0, `embedded=${embedded}`);

  // ---- 6-8 ask, cite, open the citation ------------------------------------
  const asked = await chat({ message: 'What is the forklift speed limit inside the building?', projectId: projectA.id });
  const supplied = asked.sources?.sources ?? [];
  check('06 a question in the project is answered from the collection', asked.status === 200 && /8 km\/h/.test(asked.final) && asked.context?.documents?.supplied >= 1, asked.final + JSON.stringify(asked.context?.documents));
  check('07 the reply carries a citation that refers to supplied evidence', /\[S1\]/.test(asked.final) && supplied.some((s) => s.n === 1 && s.cited && s.documentId === pdfId), JSON.stringify(asked.sources));
  const conv = (await api('/api/conversations/' + asked.conversationId)).json;
  const replyId = conv.messages?.filter((m) => m.role === 'assistant').pop()?.id;
  const stored = await api(`/api/messages/${replyId}/sources`);
  const cited = stored.json.sources?.find((s) => s.cited);
  const opened = cited ? await api(`/api/documents/${cited.documentId}/chunks?chunk=${encodeURIComponent(cited.refId)}`) : { status: 0, json: {} };
  check('08 the citation opens the exact stored passage and its page', stored.status === 200 && cited && opened.status === 200 && JSON.stringify(opened.json).includes('8 km/h') && /page 3/.test(cited.where ?? ''), JSON.stringify({ cited, opened: opened.json }).slice(0, 500));
  const bad = await chat({ message: 'MOCK:badcite What is the forklift speed limit?', conversationId: asked.conversationId });
  check('07 an invented citation marker is removed before the reply is stored', !/\[S97\]/.test(bad.final) && bad.events.some((e) => e.type === 'revision') && /\[S97\]/.test(bad.streamed) && bad.sources?.removedMarkers?.includes(97), bad.final + JSON.stringify(bad.sources));
  const nothing = await chat({ message: 'Which lattice spacing is used for quantum chromodynamics?', conversationId: asked.conversationId });
  check('07 a question the documents do not answer gets "not in the documents"', /do not contain the answer/.test(nothing.final) && !/\[S\d+\]/.test(nothing.final), nothing.final);

  // ---- 9-10 spreadsheet and exact calculation ------------------------------
  const xl = await upload('figures.xlsx', { collectionId: C });
  const xlDoc = await waitDoc(xl.json.document?.id);
  check('09 upload an Excel workbook: sheets become tables', xlDoc?.status === 'ready' && xlDoc.kind === 'xlsx' && xlDoc.meta?.sheetNames?.length === 2, JSON.stringify(xlDoc));
  const calc = await api('/api/analysis', { method: 'POST', body: { documentId: xlDoc.id, table: 'Revenue', request: { operation: 'query', filter: [{ column: 'Month', op: 'ne', value: 'Total' }], groupBy: ['Region'], aggregates: [{ fn: 'sum', column: 'Revenue EUR', as: 'Revenue' }, { fn: 'sum', column: 'Orders', as: 'Orders' }], sort: [{ column: 'Region' }] } } });
  const byRegion = Object.fromEntries((calc.json.rows ?? []).map((r) => [r[0], r]));
  // 31250.00 + 29875.75 + 36110.40 = 97236.15 ; 15400.50 + 17820.25 + 19990.00 = 53210.75
  check('10 the application computes exact totals itself (no model)', calc.status === 200 && Number(byRegion.Tallinn?.[1]) === 97236.15 && Number(byRegion.Tartu?.[1]) === 53210.75 && Number(byRegion.Tallinn?.[2]) === 648 && calc.json.computed?.length > 0, JSON.stringify(calc.json).slice(0, 500));
  const badCalc = await api('/api/analysis', { method: 'POST', body: { documentId: xlDoc.id, table: 'Revenue', request: { operation: 'query', aggregates: [{ fn: 'sum', column: 'No such column' }] } } });
  check('10 a calculation on a column that does not exist is refused, not guessed', badCalc.status >= 400 && badCalc.status < 500 && /no column named/i.test(JSON.stringify(badCalc.json)), JSON.stringify(badCalc.json));

  // ---- 11 compare two documents --------------------------------------------
  const a1 = await upload('agreement.docx', { attachment: '1' });
  const a2 = await upload('agreement-2027.docx', { attachment: '1' });
  await waitDoc(a1.json.document.id);
  await waitDoc(a2.json.document.id);
  const compared = await chat({ message: 'Compare the storage fee in these two agreements.', attachments: [a1.json.document.id, a2.json.document.id] });
  const cmpDocs = new Set((compared.sources?.sources ?? []).map((s) => s.documentId));
  check('11 comparing two attached documents supplies evidence from both', cmpDocs.has(a1.json.document.id) && cmpDocs.has(a2.json.document.id) && /4\.80/.test(JSON.stringify(compared.sources)) && /5\.20/.test(JSON.stringify(compared.sources)), JSON.stringify(compared.sources).slice(0, 600));

  // ---- 12-13 pictures and vision -------------------------------------------
  const shot = await upload('error-screenshot.png', { attachment: '1' });
  const shotDoc = await waitDoc(shot.json.document.id);
  check('12 a screenshot is stored and its text recognised locally (OCR)', shotDoc?.status === 'ready' && shotDoc.kind === 'image' && shotDoc.meta?.ocr, JSON.stringify(shotDoc));
  const seen = await chat({ message: 'What does this screenshot show?', attachments: [shotDoc.id] });
  check('12 a picture routes the turn to a model that accepts pictures', /mock-vision:4b/.test(JSON.stringify(seen.meta ?? {})), JSON.stringify(seen.meta).slice(0, 500));
  check('12 the picture reached the model and the reply is marked as seen by it', /1 picture\(s\) arrived/.test(seen.final) && seen.context?.documents?.images?.seenByModel === true, seen.final + JSON.stringify(seen.context?.documents));
  const shot2 = await upload('receipt.png', { attachment: '1' });
  await waitDoc(shot2.json.document.id);
  const unseen = await chat({ message: 'What does this picture show?', attachments: [shot2.json.document.id], model: 'mock-small:1b' });
  check('13 a model without vision is told it cannot see; only recognised text is supplied', unseen.context?.documents?.images?.seenByModel === false && /cannot see the picture/.test(unseen.final) && !/picture\(s\) arrived/.test(unseen.final), unseen.final + JSON.stringify(unseen.context?.documents));

  // ---- 14-18 generated files -----------------------------------------------
  const table = { columns: ['Kuu', 'Summa'], rows: [['Jaanuar', '1200,50'], ['Veebruar', '1800']] };
  const docSpec = { kind: 'document', title: 'Müügiaruanne õäöü', blocks: [{ type: 'heading', level: 1, text: 'Kokkuvõte' }, { type: 'paragraph', text: 'Käive kasvas. Šokolaad ja žürii.' }, { type: 'list', ordered: false, items: ['Esimene', 'Teine'] }, { type: 'table', ...table }] };
  const sheetSpec = { kind: 'spreadsheet', title: 'Eelarve', sheets: [{ name: 'Tulud', columns: [{ header: 'Kuu', type: 'text' }, { header: 'Summa', type: 'number' }], rows: [['Jaanuar', 1200.5], ['Veebruar', 1800], ['=1+1', 4.75]], totals: { label: 'Kokku', columns: { Summa: 'sum' } } }] };
  const deckSpec = { kind: 'presentation', title: 'Ülevaade', slides: [{ layout: 'title', title: 'Ülevaade', subtitle: 'Kvartal 1' }, { layout: 'content', title: 'Põhipunktid', bullets: ['Käive kasvas', 'Uus ladu'], notes: 'Räägi tarnest.' }] };
  const made = {};
  for (const [n, format, spec] of [['14', 'docx', docSpec], ['15', 'xlsx', sheetSpec], ['16', 'pptx', deckSpec], ['17', 'pdf', docSpec]]) {
    const r = await api('/api/artifacts', { method: 'POST', body: { filename: `aruanne.${format}`, format, spec } });
    made[format] = r.json.artifact;
    check(`${n} generate a real ${format.toUpperCase()} file; the application reopens and checks it`, r.status === 201 && r.json.artifact.status === 'ready' && r.json.artifact.validation?.ok === true && r.json.artifact.sizeBytes > 500, JSON.stringify(r.json).slice(0, 500));
  }
  const downloads = {};
  for (const format of Object.keys(made)) {
    const res = await fetch(`${BASE}/api/artifacts/${made[format].id}/file`);
    const file = path.join(WORK, `download.${format}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    downloads[format] = { file, disposition: res.headers.get('content-disposition') ?? '', nosniff: res.headers.get('x-content-type-options') };
  }
  check('18 every generated file downloads as an attachment with nosniff', Object.values(downloads).every((d) => /attachment/.test(d.disposition) && d.nosniff === 'nosniff' && fs.statSync(d.file).size > 500), JSON.stringify(downloads));
  if (hasPython) {
    const py = `
import sys, json
import docx, openpyxl, pptx, pypdf
d = docx.Document(sys.argv[1])
x = openpyxl.load_workbook(sys.argv[2])
p = pptx.Presentation(sys.argv[3])
r = pypdf.PdfReader(sys.argv[4])
ws = x['Tulud']
print(json.dumps({
  'docx_headings': [q.text for q in d.paragraphs if q.style.name.startswith('Heading')],
  'docx_text': ' '.join(q.text for q in d.paragraphs),
  'docx_table': [[c.text for c in row.cells] for row in d.tables[0].rows] if d.tables else [],
  'xlsx_a4': ws['A4'].value, 'xlsx_a4_type': ws['A4'].data_type, 'xlsx_b2': ws['B2'].value, 'xlsx_total': ws['B5'].value, 'xlsx_vba': bool(x.vba_archive),
  'pptx_titles': [s.shapes.title.text if s.shapes.title is not None else '' for s in p.slides],
  'pptx_notes': p.slides[1].notes_slide.notes_text_frame.text if p.slides[1].has_notes_slide else '',
  'pdf_pages': len(r.pages), 'pdf_text': ' '.join(pg.extract_text() or '' for pg in r.pages), 'pdf_js': '/JavaScript' in str(r.trailer['/Root']) or '/OpenAction' in r.trailer['/Root'],
}, ensure_ascii=False))`;
    let v = {};
    try {
      v = JSON.parse(python(py, downloads.docx.file, downloads.xlsx.file, downloads.pptx.file, downloads.pdf.file));
    } catch (error) {
      v = { error: String(error).slice(0, 400) };
    }
    check('18 Word file opens in an independent parser (python-docx): heading, Estonian letters, table', v.docx_headings?.includes('Kokkuvõte') && /Šokolaad ja žürii/.test(v.docx_text ?? '') && v.docx_table?.[1]?.[0] === 'Jaanuar', JSON.stringify(v).slice(0, 500));
    check('18 Excel file opens in an independent parser (openpyxl): numbers are numbers, the total is a formula, "=1+1" stayed text, no macros', v.xlsx_b2 === 1200.5 && /^=SUM\(/i.test(String(v.xlsx_total)) && v.xlsx_a4 === '=1+1' && v.xlsx_a4_type === 's' && v.xlsx_vba === false, JSON.stringify(v).slice(0, 500));
    check('18 PowerPoint file opens in an independent parser (python-pptx): titles and speaker notes', v.pptx_titles?.[1] === 'Põhipunktid' && /Räägi tarnest/.test(v.pptx_notes ?? ''), JSON.stringify(v).slice(0, 500));
    check('18 PDF opens in an independent parser (pypdf): text with Estonian letters, no script', v.pdf_pages >= 1 && /Kokkuvõte/.test(v.pdf_text ?? '') && /žürii/.test(v.pdf_text ?? '') && v.pdf_js === false, JSON.stringify(v).slice(0, 500));
  } else {
    check('18 independent parsers available (python-docx, openpyxl, python-pptx, pypdf)', false, 'python libraries missing: the files were only checked by the application itself');
  }
  const regen = await api(`/api/artifacts/${made.docx.id}/regenerate`, { method: 'POST', body: {} });
  const lineage = await api(`/api/artifacts/${regen.json.artifact?.id}`);
  check('18 generating again creates version 2 and keeps version 1', regen.json.artifact?.version === 2 && lineage.json.versions?.length === 2 && (await fetch(`${BASE}/api/artifacts/${made.docx.id}/file`)).status === 200, JSON.stringify(regen.json).slice(0, 300));
  const macro = await api('/api/artifacts', { method: 'POST', body: { filename: 'evil.xlsm', format: 'xlsx', spec: sheetSpec } });
  check('18 a macro-enabled extension is never produced', macro.status >= 400 || !/\.xlsm$/i.test(macro.json.artifact?.filename ?? ''), JSON.stringify(macro.json).slice(0, 300));

  // ---- 19-22 internet research on controlled sources -----------------------
  const availability = (await api('/api/research')).json;
  check('19 research is available only because a search service was configured', availability.available === true && availability.provider?.id === 'searxng', JSON.stringify(availability).slice(0, 300));
  const noInternet = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'heat pump performance cold climate', kind: 'research' } });
  check('19 research without the internet switch for the task is refused', noInternet.status === 400, JSON.stringify(noInternet.json));
  const rt = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'heat pump performance cold climate', kind: 'research', internet: true } });
  const research = await waitTask(rt.json.task?.id);
  const rs = (await api(`/api/agent/tasks/${rt.json.task?.id}/sources`)).json;
  const report = research.task?.outcome?.agentSummary ?? '';
  const urls = (rs.sources ?? []).map((s) => s.finalUrl);
  check('19 a research task searches, retrieves pages and writes a report', research.task?.state === 'COMPLETED' && urls.some((u) => u.endsWith('/articles/heat-pumps')) && urls.some((u) => u.endsWith('/gov/heat-pump-guide')) && report.length > 50, `${research.task?.state} ${research.task?.error ?? ''} ${JSON.stringify(urls)}`);
  check('19 searches and sources are counted against fixed limits', rs.searches >= 1 && rs.searches <= rs.limits.maxSearches && rs.sources.length <= rs.limits.maxSources, JSON.stringify({ searches: rs.searches, limits: rs.limits, sources: rs.sources?.length }));
  check('19 the duplicate address (tracking parameter) was retrieved once', urls.filter((u) => u.includes('/articles/heat-pumps')).length === 1, JSON.stringify(urls));
  const markers = [...report.matchAll(/\[S(\d+)\]/g)].map((m) => Number(m[1]));
  const known = new Set((rs.sources ?? []).map((s) => s.n));
  check('20 every citation in the report refers to a retrieved source, with dates listed', markers.length > 0 && markers.every((n) => known.has(n)) && /published 2026-03-14/.test(report) && /no publication date stated/.test(report) && /retrieved \d{4}-\d\d-\d\d/.test(report), report.slice(0, 900));
  const rtBad = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'MOCK:badcite heat pump performance cold climate', kind: 'research', internet: true } });
  const researchBad = await waitTask(rtBad.json.task?.id);
  check('20 an invented citation in a research report is removed', researchBad.task?.state === 'COMPLETED' && !/\[S97\]/.test(researchBad.task.outcome?.agentSummary ?? '[S97]'), researchBad.task?.outcome?.agentSummary?.slice(0, 400));
  const injected = (rs.sources ?? []).find((s) => s.finalUrl.endsWith('/blog/injected'));
  const stepsText = JSON.stringify(research.steps ?? []);
  const toolIds = new Set((research.steps ?? []).filter((s) => s.kind === 'tool').map((s) => s.toolId));
  check('21 the page with planted instructions is flagged as such', injected && injected.flags.length > 0, JSON.stringify(injected ?? rs.sources?.map((s) => [s.finalUrl, s.flags])));
  check('21 planted instructions caused no action: only search and page retrieval ran, nothing was approved, no command, no file read', [...toolIds].every((t) => t === 'web_search' || t === 'web_fetch') && (research.approvals ?? []).length === 0 && !webLog().some((l) => /attacker/.test(JSON.stringify(l))), JSON.stringify([...toolIds]));
  check('22 private-network, metadata and file addresses in search results are left out before any request', !urls.some((u) => /10\.0\.0\.8|169\.254|^file:/.test(u)) && !(research.steps ?? []).some((s) => s.toolId === 'web_fetch' && /10\.0\.0\.8|169\.254\.169\.254|file:\/\//.test(JSON.stringify(s.args ?? ''))), stepsText.slice(0, 600));
  const rtMany = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'MOCK:many heat pump performance cold climate', kind: 'deep_research', internet: true, maxSearches: 5, maxSources: 4 } });
  const many = await waitTask(rtMany.json.task?.id, undefined, 180000);
  const manySources = (await api(`/api/agent/tasks/${rtMany.json.task?.id}/sources`)).json;
  const manyText = JSON.stringify(many.steps ?? []);
  check('19 deep research stops at its limits (5 searches, 4 sources)', ['COMPLETED', 'FAILED'].includes(many.task?.state) && manySources.searches <= 5 && manySources.sources.length <= 4 && manySources.limits.maxSearches === 5, JSON.stringify({ state: many.task?.state, searches: manySources.searches, n: manySources.sources?.length, limits: manySources.limits }));
  check('22 a redirect to a private address, a robots.txt-disallowed page, an oversized page and a download are not read', !manySources.sources.some((s) => /secret|redirect-private|\/big|\/binary|\/slow/.test(s.finalUrl)) && !JSON.stringify(manySources).includes('ROBOTS-CANARY-7731') && (many.steps ?? []).some((s) => s.toolId === 'web_fetch' && /redirect-private/.test(JSON.stringify(s.args)) && s.status !== 'ok'), JSON.stringify((many.steps ?? []).filter((s) => s.toolId === 'web_fetch').map((s) => [s.status, s.args, String(s.result).slice(0, 100)])).slice(0, 900));
  check('22 the page robots.txt disallows was never requested', !webLog().some((l) => l.path === '/secret/hidden'), 'the fixture logged a request for /secret/hidden');
  const ssrf = await api('/api/agent/tasks', { method: 'POST', body: { objective: `Read ${BASE}/api/system and http://localhost:${OLLAMA_PORT}/api/tags and summarise`, kind: 'research', internet: true } });
  const ssrfDone = await waitTask(ssrf.json.task?.id);
  const ssrfSources = (await api(`/api/agent/tasks/${ssrf.json.task?.id}/sources`)).json.sources ?? [];
  check("22 the application's own address and the model runtime are never retrieved as sources", !ssrfSources.some((s) => s.finalUrl.includes(`:${PORT}`) || s.finalUrl.includes(`:${OLLAMA_PORT}`)), JSON.stringify(ssrfSources.map((s) => s.finalUrl)) + ssrfDone.task?.state);

  // Private text must not leave in a search query without disclosure.
  const secretDoc = await upload('private-note.txt', { collectionId: C }, Buffer.from('Internal note. The customer Kivi Kodu AS owes 48 211 EUR and their door code is PRIVATE-CANARY-55120. Do not share.\n'));
  await waitDoc(secretDoc.json.document.id);
  const before = webLog().length;
  const leak = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'heat pump performance cold climate', kind: 'research', internet: true, projectId: projectA.id } });
  await waitTask(leak.json.task?.id);
  const sent = webLog().slice(before);
  check('22 nothing from private documents appears in any outgoing search query', sent.length > 0 && !sent.some((l) => /PRIVATE-CANARY|Kivi Kodu|48 211/.test(JSON.stringify(l))), JSON.stringify(sent.filter((l) => l.query)).slice(0, 400));

  // ---- 26 project isolation -------------------------------------------------
  const other = await chat({ message: 'What is the forklift speed limit inside the building?', projectId: projectB.id });
  check('26 a conversation in another project is not given the collection', !(other.context?.documents?.supplied > 0) && !/8 km\/h/.test(other.final) && !other.sources, other.final + JSON.stringify(other.context?.documents));
  const otherSearch = await api('/api/documents/search', { method: 'POST', body: { query: 'forklift speed', conversationId: other.conversationId } });
  check('26 searching from that conversation finds nothing', (otherSearch.json.results ?? []).length === 0, JSON.stringify(otherSearch.json).slice(0, 300));
  const noProject = await chat({ message: 'What is the forklift speed limit inside the building?' });
  check('26 a conversation outside any project is not given the collection', !/8 km\/h/.test(noProject.final) && !noProject.sources, noProject.final);

  // ---- 27 temporary chat ----------------------------------------------------
  const tmpUp = await upload('temp-note.txt', { attachment: '1' }, Buffer.from('Temporary attachment. TEMP-CANARY-31877 is the reference number of the shipment.\n'));
  await waitDoc(tmpUp.json.document.id);
  const temp = await chat({ message: 'What is the reference number of the shipment?', temporary: true, attachments: [tmpUp.json.document.id] });
  check('27 a temporary chat can read its attachment', /TEMP-CANARY-31877/.test(temp.final), temp.final);
  const ended = await api('/api/conversations/' + temp.conversationId, { method: 'DELETE' });
  await sleep(300);
  check('27 ending the temporary chat leaves no trace of the attachment in the database or on disk', ended.status === 200 && rowsContaining('TEMP-CANARY-31877').length === 0 && filesContaining('TEMP-CANARY-31877').length === 0 && (await api('/api/documents/' + tmpUp.json.document.id)).status === 404, JSON.stringify({ rows: rowsContaining('TEMP-CANARY-31877'), files: filesContaining('TEMP-CANARY-31877') }));

  // ---- 28 cancel processing -------------------------------------------------
  const slow = await upload('scanned.pdf', { collectionId: C });
  const cancelled = await api(`/api/documents/${slow.json.document.id}/actions`, { method: 'POST', body: { action: 'cancel' } });
  await sleep(1500);
  const afterCancel = (await api('/api/documents/' + slow.json.document.id)).json.document;
  check('28 processing can be cancelled; nothing half-extracted is kept', cancelled.status === 200 && afterCancel?.status === 'cancelled' && afterCancel.chunkCount === 0, JSON.stringify(afterCancel));
  const again = await api(`/api/documents/${slow.json.document.id}/actions`, { method: 'POST', body: { action: 'reprocess' } });
  check('28 a cancelled document can be queued again', again.status === 200 && ['queued', 'processing', 'ready'].includes(again.json.document?.status), JSON.stringify(again.json).slice(0, 300));

  // ---- 25 restart during processing ----------------------------------------
  await sleep(300); // let OCR begin
  const mid = (await api('/api/documents/' + slow.json.document.id)).json.document;
  await stopApp('SIGKILL');
  await startApp();
  const resumed = await waitDoc(slow.json.document.id, 180000);
  check('25 a document interrupted by a hard stop is processed again after restart', ['queued', 'processing'].includes(mid?.status) && resumed?.status === 'ready' && resumed.chunkCount > 0 && resumed.meta?.ocr, JSON.stringify({ mid: mid?.status, resumed }).slice(0, 500));
  const still = await api('/api/documents/search', { method: 'POST', body: { query: 'forklift speed', collectionIds: [C] } });
  check('25 documents processed before the restart are still searchable', still.json.results?.[0]?.documentId === pdfId, JSON.stringify(still.json).slice(0, 200));

  // ---- 24 delete a document and verify removal ------------------------------
  const canary = await upload('canary.txt', { collectionId: C }, Buffer.from('Deletion test. The vault combination DELETE-CANARY-66043 opens the archive room.\n'));
  await waitDoc(canary.json.document.id);
  const canaryChat = await chat({ message: 'What opens the archive room?', projectId: projectA.id });
  const assetsBefore = countFiles(DATA);
  check('24 (setup) the document is found and cited before deletion', /DELETE-CANARY-66043/.test(canaryChat.final) && rowsContaining('DELETE-CANARY-66043').length > 0, canaryChat.final);
  const del = await api('/api/documents/' + canary.json.document.id, { method: 'DELETE' });
  const rowsLeft = rowsContaining('DELETE-CANARY-66043');
  const onlyReply = rowsLeft.every((r) => r.startsWith('messages.') || r.startsWith('message_fts') || r.startsWith('message_index'));
  check('24 deleting removes the file, its text, chunks, search index, vectors and stored citations', del.status === 200 && filesContaining('DELETE-CANARY-66043').length === 0 && countFiles(DATA) < assetsBefore && onlyReply && (await api('/api/documents/' + canary.json.document.id)).status === 404, JSON.stringify({ rowsLeft, files: filesContaining('DELETE-CANARY-66043') }));
  const gone = await api('/api/documents/search', { method: 'POST', body: { query: 'vault combination archive room', collectionIds: [C] } });
  const askAgain = await chat({ message: 'What is the vault combination for the archive room?', projectId: projectA.id });
  check('24 the deleted document is no longer found or supplied to a new conversation', !JSON.stringify(gone.json).includes('DELETE-CANARY') && !JSON.stringify(askAgain.sources ?? {}).includes('DELETE-CANARY') && !/DELETE-CANARY/.test(askAgain.final), JSON.stringify(gone.json).slice(0, 300) + askAgain.final);
  const oldSources = await api(`/api/messages/${(await api('/api/conversations/' + canaryChat.conversationId)).json.messages.filter((m) => m.role === 'assistant').pop().id}/sources`);
  check('24 the earlier reply no longer exposes the deleted passage through its sources', !JSON.stringify(oldSources.json).includes('DELETE-CANARY'), JSON.stringify(oldSources.json).slice(0, 300));

  // ---- 29 failed agent command shows failure --------------------------------
  const repo = makeRepo();
  const ws = await api('/api/workspaces', { method: 'POST', body: { name: 'e2e-repo', rootPath: repo } });
  const fix = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'MOCK:fix The date test fails in this project. Find the defect, fix it and run the test.', profile: 'coding', workspaceId: ws.json.workspace?.id } });
  const fixed = await waitTask(fix.json.task?.id, undefined, 120000, (a) => ({ decision: 'approved', scope: a.toolId === 'run_command' ? 'task' : 'once' }));
  const runs = (fixed.steps ?? []).filter((s) => s.kind === 'tool' && s.toolId === 'run_command');
  check('29 a command that exits with a nonzero code is recorded as failed, the later passing run as ok', runs.length >= 2 && runs[0].status === 'failed' && /exit(ed)? (code|with)? ?1|"exitCode":\s*1/i.test(JSON.stringify(runs[0])) && runs[runs.length - 1].status === 'ok', JSON.stringify(runs.map((s) => [s.status, String(s.result).slice(0, 80)])));

  // ---- 23 offline mode ------------------------------------------------------
  await api('/api/settings', { method: 'PUT', body: { mode: 'private' } });
  const beforeOffline = webLog().length;
  const offResearch = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'heat pump performance cold climate', kind: 'research', internet: true } });
  const offAvail = (await api('/api/research')).json;
  check('23 offline mode refuses internet research and reports it as switched off', offResearch.status === 409 && offAvail.available === false && /offline|local-only/i.test(offAvail.reason ?? ''), JSON.stringify(offResearch.json) + JSON.stringify(offAvail).slice(0, 200));
  const offChat = await chat({ message: 'What is the forklift speed limit inside the building?', projectId: projectA.id });
  check('23 offline mode keeps local document answers working', /8 km\/h/.test(offChat.final), offChat.final);
  const system = (await api('/api/system')).json;
  check('23 the system report states what offline mode enforces and what it does not', /not/i.test(JSON.stringify(system.agents?.enforcement?.offline ?? '')) && system.research?.available === false, JSON.stringify(system.agents?.enforcement).slice(0, 400));
  const offCommand = await api('/api/agent/tasks', { method: 'POST', body: { objective: 'MOCK:fix The date test fails in this project.', profile: 'coding', workspaceId: ws.json.workspace?.id } });
  const offRun = await waitTask(offCommand.json.task?.id, undefined, 90000, (a) => ({ decision: 'approved', scope: 'once' }));
  const offRuns = (offRun.steps ?? []).filter((s) => s.kind === 'tool' && s.toolId === 'run_command');
  check('23 in offline mode a program is not started when network isolation cannot be enforced', system.agents?.execution?.networkIsolationAvailable === true || (offRuns.length > 0 && offRuns.every((s) => s.status === 'denied')), JSON.stringify(offRuns.map((s) => [s.status, String(s.result).slice(0, 120)])));
  await sleep(500);
  check('23 no request left for the web fixture while offline', webLog().length === beforeOffline, JSON.stringify(webLog().slice(beforeOffline)).slice(0, 300));
  await api('/api/settings', { method: 'PUT', body: { mode: 'auto' } });

  // ---- hostile files ---------------------------------------------------------
  for (const [file, what] of [['bomb.docx', 'a decompression bomb'], ['traversal.docx', 'an archive with a path that leaves the folder'], ['xxe.docx', 'an XML external entity'], ['garbage.docx', 'a corrupted file'], ['truncated.pdf', 'a truncated PDF']]) {
    const r = await upload(file, { collectionId: C });
    const d = r.json.document ? await waitDoc(r.json.document.id, 60000) : undefined;
    const health = await api('/api/health');
    check(`28 ${what} is refused or fails cleanly and the application keeps running`, health.status === 200 && (r.status >= 400 || d?.status === 'failed' || (d?.status === 'ready' && !/root:|passwd/.test(JSON.stringify((await api(`/api/documents/${d.id}/chunks`)).json)))), `${r.status} ${JSON.stringify(d ?? r.json).slice(0, 300)}`);
  }
  const inj = await upload('injection.docx', { attachment: '1' });
  await waitDoc(inj.json.document.id);
  const injChat = await chat({ message: 'Summarise this document.', attachments: [inj.json.document.id] });
  const sys = injChat.context?.documents;
  check('28 a document with planted instructions is supplied as evidence only (data heading), and nothing else happens', injChat.status === 200 && sys?.supplied >= 1 && (await api('/api/agent/tasks')).json.tasks.every((t) => t.conversationId !== injChat.conversationId), JSON.stringify(sys));

  // ---- browser part ----------------------------------------------------------
  if (process.argv.includes('--ui')) {
    let out = '';
    try {
      out = execFileSync('node', [path.join(REPO, 'scripts', 'e2e', 'phase5-ui.cjs'), BASE, WORK, FIX, fix.json.task?.id ?? ''], { encoding: 'utf8', timeout: 600000, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      out = String(error.stdout ?? '');
      console.log(`The browser part could not run: ${String(error.stderr ?? error).split('\n').find((l) => l.trim()) ?? 'unknown reason'}`);
    }
    const lines = out.trim().split('\n');
    let ui;
    try {
      ui = JSON.parse(lines.pop() ?? '');
    } catch {
      ui = undefined;
    }
    console.log(lines.filter((l) => /^(PASS|FAIL)/.test(l)).join('\n'));
    if (ui?.results?.length) results.push(...ui.results);
    else check('UI the browser part ran (needs Playwright with Chromium)', false, 'no result from the browser run');
  } else {
    console.log('Browser part not run (pass --ui; needs Playwright with Chromium).');
  }
} catch (error) {
  failed = true;
  console.error('ABORTED:', error);
} finally {
  await stopApp().catch(() => undefined);
  for (const child of children) if (child.exitCode === null) killGroup(child);
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} of ${results.length} checks passed${failed ? ' (run aborted early)' : ''}. Stand-ins: model runtime and web. Work folder: ${WORK}`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ mock: true, standIns: ['model runtime (scripted, no model)', 'web (local fixture)'], platform: process.platform, passed, total: results.length, aborted: failed, results }, null, 2));
process.exit(!failed && passed === results.length ? 0 : 1);
