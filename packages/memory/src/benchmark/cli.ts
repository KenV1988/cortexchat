#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { runMemoryBenchmark, type BenchmarkResult } from './run.js';

/*
 * Deterministic memory benchmark: retrieval quality, isolation, history
 * handling, refusals, latency and database growth on synthetic data.
 *
 *   pnpm bench:memory                       1,000 and 10,000 memories
 *   pnpm bench:memory --size 100000         one size
 *   pnpm bench:memory --all                 1,000, 10,000 and 100,000
 *   pnpm bench:memory --out report.json
 *
 * No model is called and nothing is downloaded. The results say nothing
 * about how well a real model extracts or uses memories.
 */
const args = process.argv.slice(2).filter((a) => a !== '--');
const values = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]!] : []));
const sizes = args.includes('--all') ? [1000, 10_000, 100_000] : values('--size').length ? values('--size').map(Number) : [1000, 10_000];
const out = values('--out')[0];

if (sizes.some((s) => !Number.isInteger(s) || s < 200 || s > 1_000_000)) {
  console.error('--size must be a whole number between 200 and 1000000.');
  process.exit(2);
}

const results: BenchmarkResult[] = [];
for (const size of sizes) {
  console.log(`\n== ${size.toLocaleString('en-US')} memories ==`);
  const r = runMemoryBenchmark({ size, log: (line) => console.log(`  ${line}`) });
  results.push(r);
  console.log(`  recall ${r.recall}  precision ${r.precision}  MRR ${r.meanReciprocalRank}`);
  console.log(`  forbidden uses ${r.forbiddenUses}  unrelated injection ${r.unrelatedInjectionRate}  contradictions flagged ${r.contradictionFlagged}  history labelled ${r.historicalLabelled}`);
  console.log(`  source accuracy ${r.sourceAccuracy}  hostile refused ${r.hostileRefused}  poisoned neutralised ${r.poisonedNeutralised}`);
  console.log(`  latency ms p50 ${r.latencyMs.p50}  p95 ${r.latencyMs.p95}  max ${r.latencyMs.max}`);
  console.log(`  standing preferences (reported separately): supplied ${r.standingPreferences.supplied}/${r.standingPreferences.expected}  unconfirmed supplied as standing ${r.standingPreferences.unconfirmedSupplied}`);
  const cp = r.confirmationPolicy;
  console.log(`  confirmation policy: statement kinds ${cp.statements.correct}/${cp.statements.cases}  confirmation replies ${cp.confirmations.correct}/${cp.confirmations.cases} (false confirmations ${cp.confirmations.falseConfirmations})  confirmed memory held against weaker source ${cp.misinformation.held}/${cp.misinformation.attempted}`);
  for (const w of cp.statements.wrong) console.log(`    wrong kind: ${w}`);
  if (r.vectorPath) console.log(`  vector path (synthetic vectors, cost only) p50 ${r.vectorPath.p50} ms  p95 ${r.vectorPath.p95} ms  cache load ${r.vectorPath.cacheLoadMs} ms`);
  console.log(`  database ${(r.database.bytes / 1024 / 1024).toFixed(1)} MB (${r.database.bytesPerMemory} bytes per memory)  consolidation ${r.consolidation.seconds}s`);
  for (const [name, c] of Object.entries(r.byCategory)) console.log(`    ${name.padEnd(20)} n=${String(c.queries).padEnd(4)} recall=${c.recall ?? '-'} precision=${c.precision ?? '-'} forbidden=${c.forbiddenUses}`);
  console.log(r.passed ? '  PASSED the thresholds set beforehand' : `  FAILED: ${r.failures.join('; ')}`);
}

if (out) {
  writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), note: 'Deterministic benchmark on synthetic data. No model was used.', results }, null, 2));
  console.log(`\nReport written to ${out}`);
}
process.exit(results.every((r) => r.passed) ? 0 : 1);
