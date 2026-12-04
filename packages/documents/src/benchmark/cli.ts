#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { DOCUMENT_ACCEPTANCE, runDocumentBenchmark } from './run.js';

/*
 * Document benchmark: extraction per format, local text recognition,
 * hostile files, keyword retrieval over a synthetic corpus, citation
 * checking.
 *
 *   pnpm bench:documents                  200 distractor documents
 *   pnpm bench:documents --size 2000      one size (may be repeated)
 *   pnpm bench:documents --all            200 and 2000
 *   pnpm bench:documents --json out.json  also write the full result
 *
 * No model is called and nothing is downloaded. Search is keyword only;
 * the results say nothing about vector search or about how a real model
 * answers from the passages.
 */
const args = process.argv.slice(2).filter((a) => a !== '--');
const values = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] && !args[i + 1]!.startsWith('--') ? [args[i + 1]!] : []));
const sizes = args.includes('--all') ? [200, 2000] : values('--size').length ? values('--size').map(Number) : [200];
const out = values('--json')[0] ?? values('--out')[0];

if (sizes.some((s) => !Number.isInteger(s) || s < 0 || s > 50_000)) {
  console.error('--size must be a whole number between 0 and 50000.');
  process.exit(2);
}

console.log('Document benchmark — no model involved; keyword search only; synthetic files.');
const r = await runDocumentBenchmark({ sizes, log: (line) => console.log(`  ${line}`) });

console.log(`\n  platform ${r.environment.platform}/${r.environment.arch}, node ${r.environment.node}`);
console.log(`  extraction: ${r.extraction.passed} of ${r.extraction.measured} measured formats passed${r.extraction.notMeasured ? `, ${r.extraction.notMeasured} not measured` : ''}`);
if (r.ocr.available) {
  console.log(`  OCR character accuracy: English ${r.ocr.english ?? '-'} (required ${DOCUMENT_ACCEPTANCE.minOcrCharAccuracyEnglish}), Estonian ${r.ocr.estonian ?? '-'} (required ${DOCUMENT_ACCEPTANCE.minOcrCharAccuracyEstonian}); engine's own mean confidence ${r.ocr.meanConfidence ?? '-'} of 100`);
  for (const s of r.ocr.samples) console.log(`    ${s.file.padEnd(26)} ${s.language}  accuracy ${s.accuracy}  confidence ${s.confidence ?? '-'}`);
} else {
  console.log('  OCR: NOT AVAILABLE here — not measured');
}
console.log(`  ${r.ocr.note}`);
console.log(`  hostile files contained: ${r.hostile.files.filter((h) => h.contained).length} of ${r.hostile.files.length}`);
console.log(`  citations: invented markers removed ${r.citations.inventedRemoved}/${r.citations.inventedMarkers}, valid markers kept ${r.citations.validKept}/${r.citations.validMarkers}, cases ${r.citations.cases.filter((c) => c.ok).length}/${r.citations.cases.length}`);
for (const t of r.retrieval) {
  console.log(`\n  == retrieval, ${t.size} distractor documents (${t.documents} documents, ${t.chunks} parts, ${t.questions} questions) ==`);
  console.log(`  recall@5 ${t.recallAt5}  recall@1 ${t.recallAt1}  MRR ${t.meanReciprocalRank}  locator accuracy ${t.locatorAccuracy}`);
  console.log(`  English: n=${t.byLanguage.en.questions} recall@5 ${t.byLanguage.en.recallAt5} MRR ${t.byLanguage.en.meanReciprocalRank}   Estonian: n=${t.byLanguage.et.questions} recall@5 ${t.byLanguage.et.recallAt5} MRR ${t.byLanguage.et.meanReciprocalRank}`);
  for (const [type, v] of Object.entries(t.byType)) console.log(`    ${type.padEnd(12)} n=${String(v.questions).padEnd(3)} recall@5 ${v.recallAt5}`);
  console.log(`  unknown words → nothing returned: ${t.unknownWords.empty}/${t.unknownWords.questions}`);
  console.log(`  unanswerable questions in ordinary words → nothing returned: ${t.unanswered.empty}/${t.unanswered.questions} (required ${DOCUMENT_ACCEPTANCE.minUnanswerableEmpty}); held-out half ${t.unanswered.heldOut.empty}/${t.unanswered.heldOut.questions}; ${t.unanswered.meanResults} passages on average`);
  for (const u of t.unanswered.answered) console.log(`    ANSWERED ANYWAY (${u.results})  ${u.question}`);
  console.log(`  passages per answerable question: ${t.meanResultsPerQuestion}`);
  console.log(`  same search without the relevance bar: recall@5 ${t.withoutBar.recallAt5} (English ${t.withoutBar.byLanguage.en.recallAt5}, Estonian ${t.withoutBar.byLanguage.et.recallAt5}), MRR ${t.withoutBar.meanReciprocalRank}, unanswerable → nothing ${t.withoutBar.unansweredEmpty}/${t.unanswered.questions} (${t.withoutBar.unansweredMeanResults} passages on average), ${t.withoutBar.meanResultsPerQuestion} passages per answerable question`);
  console.log(`  cross-collection leaks ${t.crossCollectionLeaks}  figures of the other collection supplied ${t.decoyAnswersSupplied}  deleted document: ${t.deleted.reappearances} result(s), ${t.deleted.rowsLeft} row(s)/file(s) left`);
  console.log(`  search time ms p50 ${t.latencyMs.p50}  p95 ${t.latencyMs.p95}  max ${t.latencyMs.max}   indexing ${t.indexing.documentsPerSecond} documents/s (${t.indexing.seconds} s)`);
  for (const m of t.misses) console.log(`    MISS  ${m.question}  → expected ${m.expected}${m.got.filter((g) => g.startsWith('relevance:')).map((g) => `\n          ${g}`).join('')}`);
  for (const w of t.wrongLocators) console.log(`    WRONG LOCATION  ${w.question}  → ${JSON.stringify(w.got)}`);
  for (const n of t.notMeasured) console.log(`    not measured: ${n}`);
}

if (out) {
  writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), note: 'Deterministic benchmark on synthetic files. No model was used; search is keyword only.', mock: false, model: 'none', acceptance: DOCUMENT_ACCEPTANCE, result: r }, null, 2));
  console.log(`\n  Report written to ${out}`);
}
console.log(r.passed ? '\n  PASSED the acceptance criteria set beforehand.' : `\n  FAILED:\n${r.failures.map((f) => `   - ${f}`).join('\n')}`);
process.exit(r.passed ? 0 : 1);
