#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { createOllamaAdapter, createOllamaRuntime } from '@cortexchat/providers';
import { formatSummary, summarize } from './report.js';
import { assertIndependentJudge, runEvaluation } from './runner.js';
import { TASKS, type EvalCategory } from './tasks.js';

/*
 * Evaluates one installed local model on the built-in task set.
 *
 *   pnpm eval --model qwen3.5:4b
 *   pnpm eval --model qwen3.5:4b --judge gemma4:12b     a different model scores the manual tasks
 *   pnpm eval --model qwen3.5:4b --category math --category estonian
 *   pnpm eval --model qwen3.5:4b --num-ctx 8192 --out report.json
 *
 * Runs one task at a time against the Ollama on this computer
 * (OLLAMA_BASE_URL or http://localhost:11434). Downloads nothing.
 */
const args = process.argv.slice(2).filter((a) => a !== '--');
const values = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]!] : []));
const model = values('--model')[0];
const judgeModel = values('--judge')[0];
const categories = values('--category') as EvalCategory[];
const contextWindow = Number(values('--num-ctx')[0] ?? 4096);
const outFile = values('--out')[0] ?? 'cortexchat-eval-report.json';

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

if (!model) fail('Usage: pnpm eval --model <installed model> [--judge <other model>] [--category <name>]... [--num-ctx 4096] [--out file.json]');
if (!Number.isInteger(contextWindow) || contextWindow < 2048) fail('--num-ctx must be a whole number of at least 2048.');
if (judgeModel) {
  try {
    assertIndependentJudge(model, judgeModel);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

const adapter = createOllamaAdapter(process.env);
const runtime = createOllamaRuntime(process.env);
if (runtime.endpoint.invalidReason) fail(runtime.endpoint.invalidReason);

const version = await runtime.version();
if (!version) fail('Ollama is not reachable. Start it, then run this again.');
const details = await runtime.show(model);
if (!details) fail(`${model} is not installed in Ollama (ollama list shows what is).`);
if (details.cloud) fail(`${model} is a cloud-backed model: it does not run on this computer, so it is not evaluated here.`);
if (judgeModel && !(await runtime.show(judgeModel))) fail(`The judge model ${judgeModel} is not installed.`);

const tasks = categories.length ? TASKS.filter((t) => categories.includes(t.category)) : TASKS;
if (tasks.length === 0) fail(`No tasks match. Categories: ${[...new Set(TASKS.map((t) => t.category))].join(', ')}`);

const mock = /mock/i.test(version);
console.log(`Evaluating ${model} on ${tasks.length} tasks (context window ${contextWindow}), one at a time…`);
if (mock) console.log('NOTE: this is the development mock server. It runs no model; the scores below mean nothing.');

const results = await runEvaluation({
  model,
  tasks,
  chat: (params) => adapter.chat(params),
  features: details.features,
  contextWindow,
  ...(judgeModel ? { judge: { model: judgeModel, chat: (params) => adapter.chat(params) } } : {}),
  onResult: (r) => {
    const mark = r.status === 'graded' ? (r.passed ? 'PASS' : 'FAIL') : r.status === 'manual' ? 'MANUAL' : r.status === 'skipped' ? 'SKIP' : 'ERROR';
    console.log(`  [${mark}] ${r.id} — ${r.detail}`);
  },
});

// Memory as the runtime reports it for the loaded model (not an operating-system peak).
const loaded = (await runtime.loaded()).find((m) => m.name === model || m.name === `${model}:latest`);
const summary = summarize(results);
const report = {
  schema: 'cortexchat-eval/1',
  generatedAt: new Date().toISOString(),
  mock,
  model,
  ...(judgeModel ? { judge: judgeModel } : {}),
  ollamaVersion: version,
  contextWindow,
  system: { platform: process.platform, arch: process.arch, cpuModel: os.cpus()[0]?.model?.trim() ?? 'unknown', logicalCores: os.cpus().length, totalMemoryMb: Math.round(os.totalmem() / 1048576) },
  modelFacts: { parametersB: details.parametersB ?? null, quantization: details.quantization ?? null, features: details.features },
  memory: loaded
    ? { runtimeReportedMb: Math.round(loaded.sizeBytes / 1048576), vramMb: Math.round(loaded.sizeVramBytes / 1048576), placement: loaded.sizeVramBytes <= 0 ? 'cpu' : loaded.sizeVramBytes >= loaded.sizeBytes ? 'gpu' : 'gpu+cpu' }
    : null,
  loadMs: results.find((r) => r.loadMs !== undefined && r.loadMs > 50)?.loadMs ?? null,
  summary,
  results,
};
writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
console.log(`\n${formatSummary(model, summary)}`);
if (report.memory) console.log(`Memory reported by Ollama for the loaded model: ${report.memory.runtimeReportedMb} MB (${report.memory.placement}).`);
console.log(`\nFull report: ${outFile}`);
