import { runArtifactBenchmark } from './run.js';

const result = await runArtifactBenchmark((line) => console.log(`  ${line}`));
if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
console.log(result.passed ? '\n  PASSED the acceptance criteria set beforehand.' : `\n  FAILED:\n${result.failures.map((f) => `   - ${f}`).join('\n')}`);
if (!result.tools.python || !result.tools.libreOffice) console.log('  Note: an independent reader was not available here; see "independent" per format.');
process.exitCode = result.passed ? 0 : 1;
