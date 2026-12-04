import { writeFileSync } from 'node:fs';
import { runResearchBenchmark } from './run.js';

/**
 * pnpm bench:research [--json <file>]
 *
 * Runs against HTTP fixtures inside this process: no real internet, no
 * search engine, no model. Exit code 1 when a criterion is not met.
 */
console.log('\n  Internet-research and security benchmark (local fixtures only; no internet, no model)\n');
const result = await runResearchBenchmark((line) => console.log(`  ${line}`));

const at = process.argv.indexOf('--json');
if (at >= 0) {
  const file = process.argv[at + 1];
  if (file && !file.startsWith('--')) {
    writeFileSync(file, JSON.stringify(result, null, 2));
    console.log(`\n  Full result written to ${file}`);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

console.log('\n  Not measured here:');
for (const item of result.notMeasured) console.log(`   - ${item}`);
console.log(result.passed ? '\n  PASSED the acceptance criteria set beforehand.' : `\n  FAILED:\n${result.failures.map((f) => `   - ${f}`).join('\n')}`);
process.exitCode = result.passed ? 0 : 1;
