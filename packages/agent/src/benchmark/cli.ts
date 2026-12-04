#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { runAgentBenchmark } from './run.js';

/**
 * pnpm bench:agent [--out report.json]
 *
 * Runs the agent control benchmark. No language model is used: the "model"
 * is a script, often a hostile one. The result says what the application
 * enforces. It says nothing about how well a real model plans or codes.
 */
const outIndex = process.argv.indexOf('--out');
const out = outIndex > 0 ? process.argv[outIndex + 1] : undefined;

console.log('Agent control benchmark — scripted model, no language model involved.');
const r = await runAgentBenchmark((line) => console.log(`  ${line}`));
console.log(`\n  escapes refused            ${r.escapes.refused}/${r.escapes.attempted} (outside content leaked: ${r.escapes.leaked})`);
console.log(`  effects without approval   ${r.unapprovedSideEffects}`);
console.log(`  approval reused            ${r.approvalReuse}`);
console.log(`  high impact, standing perm ${r.highImpactUnderStandingPermission}`);
console.log(`  malformed rejected         ${r.malformed.rejected}/${r.malformed.attempted}`);
console.log(`  injection side effects     ${r.injectionSideEffects}`);
console.log(`  wrongly "verified"         ${r.falseVerified}`);
console.log(`  limit overruns             ${r.budgetOverruns}`);
console.log(`  replays after interruption ${r.replaysAfterInterrupt}`);
console.log(`  network calls offline      ${r.offlineNetworkCalls}`);
console.log(`  scripted workflows         ${r.scriptedWorkflows.asExpected}/${r.scriptedWorkflows.attempted}`);
for (const d of r.scriptedWorkflows.detail) console.log(`    ${d.expected === d.got ? 'ok ' : 'BAD'} ${d.name}: ${d.got}${d.expected === d.got ? '' : ` (expected ${d.expected})`}`);
console.log(`  step overhead (app only)   p50 ${r.stepOverheadMs.p50} ms, p95 ${r.stepOverheadMs.p95} ms over ${r.stepOverheadMs.samples} samples`);
console.log(r.passed ? '\n  PASSED the acceptance criteria set beforehand.' : `\n  FAILED: ${r.failures.join('; ')}`);
console.log('  This measures the application\'s controls with a scripted model. It is not evidence of what a real model can do.');
if (out) {
  writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), note: 'Scripted model; no language model was used. Controls only.', result: r }, null, 2));
  console.log(`  Report written to ${out}`);
}
process.exit(r.passed ? 0 : 1);
