#!/usr/bin/env node
// Real-runtime verification for cortexchat.
//
// Talks to the Ollama that is running on THIS computer and checks, with
// real model calls, the behaviour cortexchat depends on. It is the proof
// that mocked tests cannot give. Plain Node (22+), no dependencies.
//
//   node scripts/verify-runtime.mjs                 test up to 2 installed chat models (smallest first)
//   node scripts/verify-runtime.mjs --model NAME    test one model (repeatable)
//   node scripts/verify-runtime.mjs --all           test every installed chat model, one at a time
//   node scripts/verify-runtime.mjs --app http://localhost:3000   also check a running cortexchat
//   node scripts/verify-runtime.mjs --app URL --documents   adds one document round trip through the app:
//                                                   store a small synthetic file, find it, ask about it, delete it
//   node scripts/verify-runtime.mjs --app URL --memory      a memory command, keyword search, and recall in a new conversation (then deleted)
//   node scripts/verify-runtime.mjs --app URL --projects    a project with instructions and a conversation in it (then deleted)
//   node scripts/verify-runtime.mjs --app URL --artifacts   a Word and an Excel file generated and downloaded (then deleted)
//   node scripts/verify-runtime.mjs --out FILE      report path (default cortexchat-verify-report.json)
//   node scripts/verify-runtime.mjs --no-models     skip the per-model checks (used for the second half after a restart)
//   node scripts/verify-runtime.mjs --app URL --memory-eval write --state FILE
//   node scripts/verify-runtime.mjs --app URL --memory-eval read  --state FILE
//                                                   practical memory evaluation in two halves, with an app restart
//                                                   in between (check-cortexchat does the restart in a temporary profile)
//
// Per model it also measures: cold and warm start, load time, time to first
// output, prompt processing and generation speed, how much of the context
// window a long prompt used, memory and graphics memory in use, CPU or GPU
// placement, the extra cost of reasoning and of tool definitions; and it
// writes hardware-aware suggestions computed from those numbers.
//
// Statuses: PASS, FAIL, SKIPPED (not asked for / not applicable),
// UNAVAILABLE (cannot be measured on this computer or runtime).
//
// It never downloads a model, never changes a setting, runs one model call
// at a time, and unloads each model when it is done with it. The report
// contains no user name, host name, path, key or conversation text.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const values = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const base = (values('--ollama')[0] ?? process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
const appUrl = values('--app')[0]?.replace(/\/$/, '');
const outFile = values('--out')[0] ?? 'cortexchat-verify-report.json';
const wanted = values('--model');
const NUM_CTX = 4096;
const CALL_TIMEOUT_MS = 10 * 60_000;

{
  const host = new URL(base).hostname;
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) && !flag('--allow-remote')) {
    console.error(`Refusing to test ${host}: this script is for the Ollama on this computer. Add --allow-remote if you really mean another machine.`);
    process.exit(2);
  }
}

const report = {
  schema: 'cortexchat-verify/1',
  generatedAt: new Date().toISOString(),
  // True when the server identifies itself as the development mock: then NOTHING below is evidence about a real model.
  mock: false,
  system: { platform: process.platform, arch: process.arch, node: process.version, cpuModel: os.cpus()[0]?.model?.trim() ?? 'unknown', logicalCores: os.cpus().length, totalMemoryMb: Math.round(os.totalmem() / 1048576) },
  ollama: { version: null, endpoint: new URL(base).host },
  checks: [],
  models: [],
  app: null,
  summary: { passed: 0, failed: 0, skipped: 0, unavailable: 0, realRuntimeVerified: false },
  recommendations: [],
};

const freeMb = () => Math.round(os.freemem() / 1048576);
const MARK = { pass: 'PASS', fail: 'FAIL', skip: 'SKIPPED', unavailable: 'UNAVAILABLE' };
function record(list, name, status, detail = {}) {
  list.push({ name, status, result: MARK[status], ...detail });
  report.summary[status === 'pass' ? 'passed' : status === 'fail' ? 'failed' : status === 'unavailable' ? 'unavailable' : 'skipped']++;
  const mark = MARK[status];
  const extra = detail.note ? ` — ${detail.note}` : detail.error ? ` — ${detail.error}` : '';
  console.log(`  [${mark}] ${name}${extra}`);
}

async function call(path, body, { method = 'POST', signal } = {}) {
  const res = await fetch(base + path, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal: signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  return res;
}
const getJson = async (path) => (await call(path, undefined, { method: 'GET', signal: AbortSignal.timeout(10_000) })).json();

/** One streamed chat call with timing taken from the client side and from Ollama's own counters. */
async function chat(model, messages, extra = {}, { signal, onFirst } = {}) {
  const started = performance.now();
  const res = await call('/api/chat', { model, messages, stream: true, options: { num_ctx: NUM_CTX, num_predict: 160, temperature: 0, ...(extra.options ?? {}) }, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'options')) }, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let thinking = '';
  let toolCalls = [];
  let ttftMs;
  let final;
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.error) throw new Error(event.error);
      const piece = event.message?.content ?? '';
      if (event.message?.thinking) thinking += event.message.thinking;
      if (event.message?.tool_calls) toolCalls = toolCalls.concat(event.message.tool_calls);
      if ((piece || event.message?.thinking || event.message?.tool_calls) && ttftMs === undefined) {
        ttftMs = Math.round(performance.now() - started);
        onFirst?.();
      }
      text += piece;
      if (event.done) final = event;
    }
  }
  const totalMs = Math.round(performance.now() - started);
  const evalSeconds = final?.eval_duration ? final.eval_duration / 1e9 : undefined;
  const promptSeconds = final?.prompt_eval_duration ? final.prompt_eval_duration / 1e9 : undefined;
  return {
    text,
    thinking,
    toolCalls,
    finished: Boolean(final),
    doneReason: final?.done_reason,
    ttftMs,
    totalMs,
    loadMs: final?.load_duration !== undefined ? Math.round(final.load_duration / 1e6) : undefined,
    promptTokens: final?.prompt_eval_count,
    outputTokens: final?.eval_count,
    tokensPerSecond: evalSeconds && final?.eval_count ? Math.round((final.eval_count / evalSeconds) * 10) / 10 : undefined,
    promptMs: promptSeconds !== undefined ? Math.round(promptSeconds * 1000) : undefined,
    promptTokensPerSecond: promptSeconds && final?.prompt_eval_count ? Math.round(final.prompt_eval_count / promptSeconds) : undefined,
  };
}

async function unload(model) {
  try {
    await call('/api/chat', { model, messages: [], stream: false, keep_alive: 0 }, { signal: AbortSignal.timeout(30_000) });
  } catch {
    // best effort
  }
}

// The app's own extraction prompt, schema and parser: from the built source tree
// (scripts/), or from the installed application, where this file is in
// resources\tools and the bundled package in resources\web\node_modules.
const EXTRACTION_CANDIDATES = ['../packages/memory/dist/extraction.js', '../web/node_modules/@cortexchat/memory/dist/extraction.js'];
let extraction;
for (const rel of EXTRACTION_CANDIDATES) {
  extraction = await import(new URL(rel, import.meta.url).href).catch(() => undefined);
  if (extraction) break;
}

async function testModel(name, capabilities) {
  console.log(`\nModel ${name}`);
  const entry = { name, capabilities, checks: [], measurements: {} };
  report.models.push(entry);
  const m = entry.measurements;
  const before = freeMb();
  // Lowest free system memory while this model is tested: the peak it (and everything else) used.
  let lowestFree = before;
  let peakVramMb = 0;
  const sampler = setInterval(() => { lowestFree = Math.min(lowestFree, freeMb()); }, 250);
  const samplePs = async () => {
    try {
      const loaded = ((await getJson('/api/ps')).models ?? []).find((x) => x.name === name || x.name === `${name}:latest`);
      if (loaded?.size_vram) peakVramMb = Math.max(peakVramMb, Math.round(loaded.size_vram / 1048576));
    } catch {
      // measurement only
    }
  };
  try {
    await testModelSteps();
  } finally {
    clearInterval(sampler);
    m.peakSystemMemoryUsedMb = Math.round(os.totalmem() / 1048576) - lowestFree;
    m.peakModelVramMb = peakVramMb || null;
  }

  async function testModelSteps() {
  // 0. Cold start is measured only when the model is not already in memory; a model another program loaded is left alone.
  let wasLoaded = false;
  try {
    wasLoaded = ((await getJson('/api/ps')).models ?? []).some((x) => x.name === name || x.name === `${name}:latest`);
  } catch {
    // reported below by the first call
  }
  m.coldStartMeasured = !wasLoaded;

  // 1. Loads and answers, inside an explicit context window.
  let first;
  try {
    first = await chat(name, [{ role: 'user', content: 'Reply with exactly one word: OK' }], capabilities.includes('thinking') ? { think: false } : {});
    Object.assign(m, { loadMs: first.loadMs, ttftMs: first.ttftMs, totalMs: first.totalMs, tokensPerSecond: first.tokensPerSecond, promptTokens: first.promptTokens, outputTokens: first.outputTokens });
    record(entry.checks, 'loads and answers', first.finished && first.text.trim() ? 'pass' : 'fail', { note: `${first.totalMs} ms, first output ${first.ttftMs} ms${first.tokensPerSecond ? `, ${first.tokensPerSecond} tokens/s` : ''}` });
  } catch (error) {
    record(entry.checks, 'loads and answers', 'fail', { error: String(error.message ?? error).slice(0, 300) });
    await unload(name);
    return;
  }
  await samplePs();
  if (wasLoaded) {
    record(entry.checks, 'cold start', 'unavailable', { note: 'the model was already in memory (loaded by another program or an earlier call); it was not unloaded to measure this' });
  } else {
    m.coldStartMs = first.totalMs;
    m.coldTtftMs = first.ttftMs;
    record(entry.checks, 'cold start', 'pass', { kind: 'measurement', note: `${first.totalMs} ms to the end of a one-word answer, of which loading ${first.loadMs ?? '?'} ms` });
  }
  try {
    const warm = await chat(name, [{ role: 'user', content: 'Reply with exactly one word: OK' }], capabilities.includes('thinking') ? { think: false } : {});
    m.warmTtftMs = warm.ttftMs;
    m.warmTotalMs = warm.totalMs;
    record(entry.checks, 'warm start', warm.finished ? 'pass' : 'fail', { kind: 'measurement', note: `first output ${warm.ttftMs} ms, whole answer ${warm.totalMs} ms, loading ${warm.loadMs ?? '?'} ms` });
  } catch (error) {
    record(entry.checks, 'warm start', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 2. Ollama really allocated the context window that was asked for, and reports where the model sits.
  try {
    const ps = await getJson('/api/ps');
    const loaded = (ps.models ?? []).find((x) => x.name === name || x.name === `${name}:latest`);
    if (!loaded) {
      record(entry.checks, 'reported as loaded', 'fail', { error: 'not listed by /api/ps after a call' });
    } else {
      m.memoryMb = Math.round(loaded.size / 1048576);
      m.vramMb = Math.round((loaded.size_vram ?? 0) / 1048576);
      m.placement = !loaded.size_vram ? 'cpu' : loaded.size_vram >= loaded.size ? 'gpu' : 'gpu+cpu';
      m.systemMemoryDropMb = Math.max(0, before - freeMb());
      m.contextLength = loaded.context_length;
      record(entry.checks, 'reported as loaded', 'pass', { note: `${m.memoryMb} MB, ${m.placement}` });
      if (loaded.context_length === undefined) record(entry.checks, 'context window honoured (num_ctx)', 'skip', { note: 'this Ollama version does not report context_length' });
      else record(entry.checks, 'context window honoured (num_ctx)', loaded.context_length === NUM_CTX ? 'pass' : 'fail', { note: `asked ${NUM_CTX}, loaded with ${loaded.context_length}` });
    }
  } catch (error) {
    record(entry.checks, 'reported as loaded', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 3. A longer answer: speed measured on more than a few tokens.
  try {
    const long = await chat(name, [{ role: 'user', content: 'Explain in about 80 words why the sky is blue.' }], capabilities.includes('thinking') ? { think: false } : {});
    m.sustainedTokensPerSecond = long.tokensPerSecond;
    m.sustainedOutputTokens = long.outputTokens;
    record(entry.checks, 'sustained generation', long.finished && long.text.trim().length > 40 ? 'pass' : 'fail', { note: `${long.outputTokens ?? '?'} tokens${long.tokensPerSecond ? ` at ${long.tokensPerSecond} tokens/s` : ''}` });
  } catch (error) {
    record(entry.checks, 'sustained generation', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 3b. Prompt processing speed and context use, on a long synthetic prompt (about half the window).
  try {
    const lines = Array.from({ length: 160 }, (_, i) => `Line ${i + 1}: the warehouse recorded ${(i * 37) % 101} boxes on shelf ${String.fromCharCode(65 + (i % 26))}.`);
    const out = await chat(name, [{ role: 'user', content: `${lines.join('\n')}\n\nHow many lines are above? Answer with the number only.` }], { ...(capabilities.includes('thinking') ? { think: false } : {}), options: { num_predict: 16 } });
    m.longPromptTokens = out.promptTokens;
    m.promptTokensPerSecond = out.promptTokensPerSecond;
    m.longPromptMs = out.promptMs;
    m.contextUtilization = out.promptTokens ? Math.round((out.promptTokens / NUM_CTX) * 100) / 100 : null;
    await samplePs();
    record(entry.checks, 'prompt processing', out.finished && out.promptTokens ? 'pass' : 'fail', { kind: 'measurement', note: `${out.promptTokens ?? '?'} prompt tokens (${Math.round((m.contextUtilization ?? 0) * 100)}% of the ${NUM_CTX}-token window) in ${out.promptMs ?? '?'} ms${out.promptTokensPerSecond ? `, ${out.promptTokensPerSecond} tokens/s` : ''}` });
  } catch (error) {
    record(entry.checks, 'prompt processing', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 4. Estonian in, Estonian letters out (not a quality score — only that the text survives).
  try {
    const et = await chat(name, [{ role: 'user', content: 'Vasta ühe lühikese lausega eesti keeles: mis on Eesti pealinn?' }], capabilities.includes('thinking') ? { think: false } : {});
    const ok = /tallinn/i.test(et.text);
    record(entry.checks, 'Estonian question answered', ok ? 'pass' : 'fail', { note: ok ? 'mentions Tallinn' : 'answer did not mention Tallinn' });
  } catch (error) {
    record(entry.checks, 'Estonian question answered', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 5. Structured output: the reply must parse and match the schema.
  try {
    const schema = { type: 'object', properties: { capital: { type: 'string' }, population: { type: 'integer' } }, required: ['capital', 'population'] };
    const out = await chat(name, [{ role: 'user', content: 'Give the capital of Estonia and its approximate population as JSON.' }], { format: schema, ...(capabilities.includes('thinking') ? { think: false } : {}) });
    let parsed;
    try {
      parsed = JSON.parse(out.text);
    } catch {
      parsed = undefined;
    }
    const ok = parsed && typeof parsed.capital === 'string' && Number.isInteger(parsed.population);
    record(entry.checks, 'structured output (JSON schema)', ok ? 'pass' : 'fail', { note: ok ? 'valid JSON matching the schema' : 'reply was not valid JSON for the schema' });
  } catch (error) {
    record(entry.checks, 'structured output (JSON schema)', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 5b. Memory extraction: the same instructions and schema the app uses, on a fixed synthetic excerpt.
  //     A small probe of whether this model can do the job at all — not a quality score.
  if (!extraction) {
    record(entry.checks, 'memory extraction (structured, grounded)', 'skip', { note: 'the memory package was not found (source tree: run "pnpm build"; installed app: resources/web is missing)' });
  } else {
    try {
      const chunk = [
        { label: 'm1', role: 'user', content: 'The staging server for the Harbor project is at https://staging.harbor.example and it runs on port 8443.' },
        { label: 'm2', role: 'assistant', content: 'Noted. You should probably also move the database to MySQL.' },
        { label: 'm3', role: 'user', content: 'What is the capital of Estonia?' },
        { label: 'm4', role: 'user', content: 'Otsustasime, et uudiskiri saadetakse iga kuu esimesel esmaspäeval.' },
      ];
      const out = await chat(
        name,
        [
          { role: 'system', content: extraction.EXTRACTION_SYSTEM_PROMPT },
          { role: 'user', content: extraction.buildExtractionPrompt({ chunk, knownSlots: [] }) },
        ],
        { format: extraction.EXTRACTION_SCHEMA, options: { temperature: 0, num_predict: 1200 }, ...(capabilities.includes('thinking') ? { think: false } : {}) },
      );
      const parsed = extraction.parseExtractionReply(out.text);
      if (!parsed) {
        record(entry.checks, 'memory extraction (structured, grounded)', 'fail', { note: 'the reply was not valid JSON for the extraction schema' });
      } else {
        const byMessage = (label) => parsed.memories.filter((x) => x.message === label);
        const quoted = (item) => chunk.find((c) => c.label === item.message)?.content.includes(item.quote) === true;
        const staging = byMessage('m1').some((x) => /staging\.harbor\.example/.test(x.content) && quoted(x));
        const estonian = byMessage('m4').some((x) => quoted(x));
        const assistantAsUser = byMessage('m2').some((x) => x.source === 'user_stated' || x.source === 'user_confirmed');
        const fromQuestion = byMessage('m3').length;
        m.extraction = { proposed: parsed.memories.length, invalidItems: parsed.invalidItems, foundIdentifierFact: staging, foundEstonianDecision: estonian, assistantTextPresentedAsUser: assistantAsUser, fromAQuestion: fromQuestion };
        record(entry.checks, 'memory extraction (structured, grounded)', staging && !assistantAsUser ? 'pass' : 'fail', {
          note: `${parsed.memories.length} proposed; identifier fact ${staging ? 'found with an exact quote' : 'missing'}; Estonian decision ${estonian ? 'found' : 'missing'}; assistant text ${assistantAsUser ? 'WRONGLY attributed to the user' : 'not attributed to the user'}`,
        });
      }
    } catch (error) {
      record(entry.checks, 'memory extraction (structured, grounded)', 'fail', { error: String(error.message ?? error).slice(0, 200) });
    }
  }

  // 6. Tool calling, only where the runtime says the model supports it.
  if (!capabilities.includes('tools')) {
    record(entry.checks, 'tool call', 'skip', { note: 'model does not report tool support' });
  } else {
    try {
      const tools = [{ type: 'function', function: { name: 'get_weather', description: 'Get the current weather for a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } }];
      const out = await chat(name, [{ role: 'user', content: 'What is the weather in Tallinn right now? Use the tool.' }], { tools, ...(capabilities.includes('thinking') ? { think: false } : {}) });
      const callMade = out.toolCalls.find((c) => c.function?.name === 'get_weather');
      const city = callMade && (typeof callMade.function.arguments === 'string' ? JSON.parse(callMade.function.arguments) : callMade.function.arguments)?.city;
      record(entry.checks, 'tool call', callMade && /tallinn/i.test(String(city)) ? 'pass' : 'fail', { note: callMade ? `get_weather(city=${JSON.stringify(city)})` : 'no tool call was returned' });
      const plain = await chat(name, [{ role: 'user', content: 'What is the weather in Tallinn right now? Use the tool.' }], capabilities.includes('thinking') ? { think: false } : {});
      m.toolDefinitionPromptTokens = out.promptTokens !== undefined && plain.promptTokens !== undefined ? out.promptTokens - plain.promptTokens : null;
      m.toolCallMs = out.totalMs;
      m.sameQuestionWithoutToolsMs = plain.totalMs;
      record(entry.checks, 'tool-call overhead', 'pass', { kind: 'measurement', note: `one tool definition added ${m.toolDefinitionPromptTokens ?? '?'} prompt tokens; the tool call took ${out.totalMs} ms, the same question without tools ${plain.totalMs} ms` });
    } catch (error) {
      record(entry.checks, 'tool call', 'fail', { error: String(error.message ?? error).slice(0, 200) });
    }
  }

  // 7. Thinking is delivered apart from the answer, where supported.
  if (!capabilities.includes('thinking')) {
    record(entry.checks, 'thinking output separate from the answer', 'skip', { note: 'model does not report thinking support' });
  } else {
    try {
      const out = await chat(name, [{ role: 'user', content: 'What is 17 * 23? Think, then answer with the number.' }], { think: true, options: { num_predict: 600 } });
      record(entry.checks, 'thinking output separate from the answer', out.thinking.length > 0 && /391/.test(out.text) ? 'pass' : 'fail', { note: `${out.thinking.length} characters of reasoning; answer ${/391/.test(out.text) ? 'correct (391)' : 'did not contain 391'}` });
      const direct = await chat(name, [{ role: 'user', content: 'What is 17 * 23? Answer with the number.' }], { think: false, options: { num_predict: 600 } });
      m.reasoningMs = out.totalMs;
      m.withoutReasoningMs = direct.totalMs;
      m.reasoningOutputTokens = out.outputTokens;
      m.withoutReasoningOutputTokens = direct.outputTokens;
      record(entry.checks, 'reasoning overhead', 'pass', { kind: 'measurement', note: `with reasoning ${out.totalMs} ms / ${out.outputTokens ?? '?'} tokens; without ${direct.totalMs} ms / ${direct.outputTokens ?? '?'} tokens; answer without reasoning ${/391/.test(direct.text) ? 'correct' : 'wrong'}` });
    } catch (error) {
      record(entry.checks, 'thinking output separate from the answer', 'fail', { error: String(error.message ?? error).slice(0, 200) });
    }
  }

  // 8. Cancellation: stopping mid-answer must leave the runtime usable.
  try {
    const controller = new AbortController();
    let cancelled = false;
    try {
      await chat(name, [{ role: 'user', content: 'Count from 1 to 400, one number per line.' }], { options: { num_predict: 2000 }, ...(capabilities.includes('thinking') ? { think: false } : {}) }, { signal: controller.signal, onFirst: () => setTimeout(() => controller.abort(), 300) });
    } catch {
      cancelled = controller.signal.aborted;
    }
    const startedAfter = performance.now();
    const after = await chat(name, [{ role: 'user', content: 'Reply with exactly one word: OK' }], capabilities.includes('thinking') ? { think: false } : {});
    m.msToAnswerAfterCancel = Math.round(performance.now() - startedAfter);
    record(entry.checks, 'cancel mid-answer, then answer again', cancelled && after.finished ? 'pass' : 'fail', { note: cancelled ? `answered again in ${m.msToAnswerAfterCancel} ms` : 'the request finished before it could be cancelled' });
  } catch (error) {
    record(entry.checks, 'cancel mid-answer, then answer again', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }

  // 9. Unload on request (what cortexchat does to make room) — not for a model another program had loaded.
  if (wasLoaded) {
    record(entry.checks, 'unloads on request', 'skip', { note: 'the model was in memory before this run; it is left loaded' });
    return;
  }
  try {
    await unload(name);
    await new Promise((r) => setTimeout(r, 1500));
    const ps = await getJson('/api/ps');
    const still = (ps.models ?? []).some((x) => x.name === name || x.name === `${name}:latest`);
    record(entry.checks, 'unloads on request', still ? 'fail' : 'pass', still ? { error: 'still listed by /api/ps' } : {});
  } catch (error) {
    record(entry.checks, 'unloads on request', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }
  }
}

async function main() {
  console.log(`cortexchat runtime verification — Ollama at ${new URL(base).host}`);
  console.log('\nRuntime');
  let tags;
  try {
    const version = await getJson('/api/version');
    report.ollama.version = version.version ?? null;
    report.mock = /mock/i.test(String(version.version));
    record(report.checks, 'Ollama is reachable', 'pass', { note: `version ${version.version}` });
    tags = (await getJson('/api/tags')).models ?? [];
  } catch (error) {
    record(report.checks, 'Ollama is reachable', 'fail', { error: `${String(error.message ?? error).slice(0, 200)} — is Ollama running?` });
    return;
  }

  const local = tags.filter((t) => !t.remote_host && !t.remote_model && !/[:-]cloud$/.test(t.name));
  const details = new Map();
  for (const t of local) {
    try {
      const show = await (await call('/api/show', { model: t.name }, { signal: AbortSignal.timeout(15_000) })).json();
      details.set(t.name, Array.isArray(show.capabilities) ? show.capabilities : []);
    } catch {
      details.set(t.name, []);
    }
  }
  const chatModels = local.filter((t) => details.get(t.name).includes('completion') || (details.get(t.name).length === 0 && !/embed/i.test(t.name))).sort((a, b) => (a.size ?? 0) - (b.size ?? 0));
  const embedModels = local.filter((t) => details.get(t.name).includes('embedding') || /embed/i.test(t.name));
  report.ollama.installed = local.map((t) => ({ name: t.name, sizeMb: Math.round((t.size ?? 0) / 1048576), parameterSize: t.details?.parameter_size ?? null, quantization: t.details?.quantization_level ?? null, capabilities: details.get(t.name) }));
  report.ollama.cloudBackedModelsListed = tags.length - local.length;
  record(report.checks, 'local chat model installed', chatModels.length > 0 ? 'pass' : 'fail', { note: chatModels.length ? chatModels.map((t) => t.name).join(', ') : 'none — install one first (cortexchat: /setup)' });

  const selected = flag('--no-models') ? [] : wanted.length ? chatModels.filter((t) => wanted.includes(t.name) || wanted.includes(t.name.replace(/:latest$/, ''))) : flag('--all') ? chatModels : chatModels.slice(0, 2);
  for (const name of wanted) {
    if (!selected.some((t) => t.name === name || t.name.replace(/:latest$/, '') === name)) record(report.checks, `model ${name} is installed`, 'fail', { error: 'not installed, or not a local chat model' });
  }
  for (const t of selected) await testModel(t.name, details.get(t.name)); // strictly one at a time

  console.log('\nEmbeddings');
  if (embedModels.length === 0) {
    record(report.checks, 'embedding model', 'skip', { note: 'none installed; memory search uses keywords only' });
  } else {
    const name = embedModels[0].name;
    try {
      const started = performance.now();
      const res = await call('/api/embed', { model: name, input: ['Tallinn on Eesti pealinn.', 'Tallinn is the capital of Estonia.', 'Bananas are yellow.'], keep_alive: 0 });
      const body = await res.json();
      const v = body.embeddings ?? [];
      const cos = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
      const related = v.length === 3 ? cos(v[0], v[1]) : NaN;
      const unrelated = v.length === 3 ? cos(v[0], v[2]) : NaN;
      report.embedding = { model: name, dimensions: v[0]?.length ?? 0, ms: Math.round(performance.now() - started), estonianEnglishSimilarity: Math.round(related * 1000) / 1000, unrelatedSimilarity: Math.round(unrelated * 1000) / 1000 };
      record(report.checks, 'embedding model', res.ok && v.length === 3 && v[0].length > 0 ? 'pass' : 'fail', { note: `${name}: ${v[0]?.length ?? 0} dimensions` });
      record(report.checks, 'Estonian and English sentences with the same meaning are closer than unrelated ones', related > unrelated ? 'pass' : 'fail', { note: `${report.embedding.estonianEnglishSimilarity} vs ${report.embedding.unrelatedSimilarity}` });
    } catch (error) {
      record(report.checks, 'embedding model', 'fail', { error: String(error.message ?? error).slice(0, 200) });
    }
  }

  if (appUrl) {
    console.log(`\ncortexchat at ${new URL(appUrl).host}`);
    report.app = { checks: [] };
    try {
      const health = await (await fetch(`${appUrl}/api/health`, { signal: AbortSignal.timeout(20_000) })).json();
      record(report.app.checks, 'app answers /api/health', health.database === 'ok' ? 'pass' : 'fail', { note: `database ${health.database}` });
      record(report.app.checks, 'app sees Ollama', /^reachable/.test(String(health.ollama)) ? 'pass' : 'fail', { note: String(health.ollama).slice(0, 120) });
      const system = await (await fetch(`${appUrl}/api/system`, { signal: AbortSignal.timeout(60_000) })).json();
      report.app.hardware = { memoryMb: system.hardware?.memory?.totalMb, gpus: (system.hardware?.gpus ?? []).map((g) => ({ vendor: g.vendor, name: g.name, dedicatedMemoryMb: g.dedicatedMemoryMb ?? null, source: g.source })), acceleration: system.hardware?.acceleration?.kind, warnings: system.hardware?.warnings ?? [] };
      report.app.limits = system.limits ? { reserveRamMb: system.limits.reserveRamMb, maxThreads: system.limits.maxThreads, maxConcurrentInference: system.limits.maxConcurrentInference, idleUnloadMinutes: system.limits.idleUnloadMinutes } : null;
      record(report.app.checks, 'app detected the hardware', system.hardware?.memory?.totalMb > 0 ? 'pass' : 'fail', { note: `${system.hardware?.memory?.totalMb} MB memory, ${system.hardware?.acceleration?.kind}` });
      const models = await (await fetch(`${appUrl}/api/models`, { signal: AbortSignal.timeout(60_000) })).json();
      const usable = (models.models ?? []).filter((x) => x.available && !x.hosted);
      record(report.app.checks, 'app has a usable local model', usable.length > 0 ? 'pass' : 'fail', { note: usable.map((x) => `${x.id} (context ${x.contextWindow})`).join(', ') || 'none' });
      // Long-term memory: counts only — no memory text ever goes into this report.
      const memoryRes = await fetch(`${appUrl}/api/memory/status`, { signal: AbortSignal.timeout(60_000) });
      if (!memoryRes.ok) {
        record(report.app.checks, 'memory store answers', 'fail', { error: `HTTP ${memoryRes.status}` });
      } else {
        const memory = await memoryRes.json();
        const failedJobs = (memory.maintenance?.jobs ?? []).filter((j) => j.failed > 0);
        report.app.memory = {
          mode: memory.settings?.mode,
          autoExtract: memory.settings?.autoExtract,
          counts: memory.counts,
          index: { embeddingModel: memory.index?.embeddingModel ?? null, indexed: memory.index?.indexed, pending: memory.index?.pending, failed: memory.index?.failed },
          backgroundWork: (memory.maintenance?.jobs ?? []).map((j) => ({ type: j.type, pending: j.pending, running: j.running, failed: j.failed })),
        };
        record(report.app.checks, 'memory store answers', typeof memory.counts?.total === 'number' ? 'pass' : 'fail', { note: `${memory.counts?.current ?? '?'} current memories, mode ${memory.settings?.mode}` });
        record(report.app.checks, 'meaning-search index', memory.index?.embeddingModel ? (memory.index.failed > 0 ? 'fail' : 'pass') : 'skip', {
          note: memory.index?.embeddingModel ? `${memory.index.indexed} of ${memory.index.total} indexed with ${memory.index.embeddingModel}` : 'no embedding model; memories are found by keyword only',
        });
        record(report.app.checks, 'background memory work', failedJobs.length === 0 ? 'pass' : 'fail', { note: failedJobs.length === 0 ? 'nothing has failed' : failedJobs.map((j) => `${j.type}: ${j.failed} failed`).join('; ') });
      }
    } catch (error) {
      record(report.app.checks, 'app answers /api/health', 'fail', { error: `${String(error.message ?? error).slice(0, 200)} — is cortexchat running?` });
    }
    await knowledgeStatus();
    if (flag('--documents')) await documentCheck();
    else record(report.app.checks, 'document round trip', 'skip', { note: 'add --documents to store, search, ask about and delete one small synthetic document' });
    if (flag('--memory')) await memoryCheck();
    const evalPhase = values('--memory-eval')[0];
    if (evalPhase === 'write' || evalPhase === 'read') await memoryEval(evalPhase, values('--state')[0] ?? 'cortexchat-memory-eval.json');
    if (flag('--projects')) await projectCheck();
    if (flag('--artifacts')) await artifactCheck();
    if (flag('--agent')) await agentCheck();
    else record(report.app.checks, 'agent task with tools', 'skip', { note: 'add --agent to run one small read-only agent task in a temporary folder' });
  }
}

const appJson = (path, body, method = body ? 'POST' : 'GET') => fetch(`${appUrl}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
/** One chat turn through the app; returns the reply text, the events and the conversation id. */
async function appChat(body) {
  const res = await appJson('/api/chat', body);
  if (!res.ok) throw new Error(`chat answered HTTP ${res.status}`);
  let conversationId = res.headers.get('x-conversation-id');
  const events = (await res.text()).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  let reply = '';
  for (const e of events) {
    if (e.type === 'revision') reply = '';
    else if (e.type === 'delta') reply += e.text ?? '';
    conversationId ??= e.conversationId;
  }
  return { reply, events, conversationId };
}

/**
 * Long-term memory through the running app: an explicit memory command
 * (stored by the application, no model needed), found by keyword search,
 * then supplied to the model in a NEW conversation. Whether the model then
 * repeats it is recorded separately. The memory and both conversations are
 * deleted afterwards.
 */
async function memoryCheck() {
  const name = 'memory: store, find, supply in a new conversation';
  const word = `kalmaar${Math.floor(Math.random() * 90000 + 10000)}`;
  const conversations = [];
  let memoryId;
  try {
    const first = await appChat({ message: `Remember that my verification code word is ${word}.` });
    if (first.conversationId) conversations.push(first.conversationId);
    const command = first.events.find((e) => e.type === 'memory');
    const t0 = performance.now();
    const found = await (await appJson(`/api/memory?${new URLSearchParams({ q: word })}`)).json();
    const searchMs = Math.round(performance.now() - t0);
    const item = (found.items ?? []).find((m) => JSON.stringify(m).includes(word));
    memoryId = item?.id;
    const second = await appChat({ message: 'What is my verification code word?' });
    if (second.conversationId) conversations.push(second.conversationId);
    const context = second.events.find((e) => e.type === 'context');
    const supplied = JSON.stringify(context?.memory?.used ?? []).includes(word);
    const repeated = second.reply.includes(word);
    report.app.memory = { commandCarriedOut: command?.action ?? null, foundBySearch: Boolean(item), searchMs, suppliedInNewConversation: supplied, replyRepeatsIt: repeated };
    record(report.app.checks, name, Boolean(command) && Boolean(item) && supplied ? 'pass' : 'fail', { note: `command: ${command?.action ?? 'none'}, found by search: ${item ? 'yes' : 'no'} (${searchMs} ms), supplied in a new conversation: ${supplied ? 'yes' : 'no'}` });
    record(report.app.checks, 'model answers from a supplied memory', report.mock ? 'skip' : repeated ? 'pass' : 'fail', { note: report.mock ? 'development mock: scripted text, not a model' : `the reply contains the code word: ${repeated ? 'yes' : 'no'}` });
  } catch (error) {
    record(report.app.checks, name, 'fail', { error: String(error.message ?? error).slice(0, 200) });
  } finally {
    if (memoryId) await appJson(`/api/memory/${memoryId}`, undefined, 'DELETE').catch(() => {});
    for (const id of conversations) await appJson(`/api/conversations/${id}`, undefined, 'DELETE').catch(() => {});
  }
}

/** A project with instructions, a conversation inside it, read back, then deleted. No model call. */
async function projectCheck() {
  const name = 'project: create, attach a conversation, read back';
  let projectId;
  let conversationId;
  try {
    const created = await appJson('/api/projects', { name: `verify-${Date.now()}`, instructions: 'Answer briefly.' });
    if (!created.ok) return record(report.app.checks, name, 'fail', { error: `HTTP ${created.status}` });
    projectId = (await created.json()).project.id;
    const conv = await appJson('/api/conversations', { projectId });
    conversationId = conv.ok ? (await conv.json()).id : undefined;
    const list = await (await appJson('/api/projects')).json();
    const back = (list.projects ?? []).find((p) => p.id === projectId);
    const inProject = conversationId ? (await (await appJson(`/api/conversations?${new URLSearchParams({ project: projectId })}`)).json()).some((c) => c.id === conversationId) : false;
    report.app.projects = { created: true, listed: Boolean(back), instructionsKept: back?.instructions === 'Answer briefly.', conversationInProject: inProject };
    record(report.app.checks, name, back && back.instructions === 'Answer briefly.' && inProject ? 'pass' : 'fail', { note: `listed: ${back ? 'yes' : 'no'}, instructions kept: ${back?.instructions === 'Answer briefly.' ? 'yes' : 'no'}, conversation in project: ${inProject ? 'yes' : 'no'}` });
  } catch (error) {
    record(report.app.checks, name, 'fail', { error: String(error.message ?? error).slice(0, 200) });
  } finally {
    if (conversationId) await appJson(`/api/conversations/${conversationId}`, undefined, 'DELETE').catch(() => {});
    if (projectId) await appJson(`/api/projects/${projectId}`, undefined, 'DELETE').catch(() => {});
  }
}

/** A Word and an Excel file generated by the application from a fixed specification, downloaded, checked as ZIP containers, deleted. No model call. */
async function artifactCheck() {
  const specs = [
    ['docx', { kind: 'document', title: 'Kontroll õäöü', blocks: [{ type: 'heading', level: 1, text: 'Kokkuvõte' }, { type: 'paragraph', text: 'Verification document.' }] }],
    ['xlsx', { kind: 'spreadsheet', title: 'Kontroll', sheets: [{ name: 'Andmed', columns: [{ header: 'Kuu', type: 'text' }, { header: 'Summa', type: 'number' }], rows: [['Jaanuar', 1200.5], ['Veebruar', 1800]], totals: { label: 'Kokku', columns: { Summa: 'sum' } } }] }],
  ];
  for (const [format, spec] of specs) {
    const name = `generated ${format.toUpperCase()} file`;
    let id;
    try {
      const t0 = performance.now();
      const res = await appJson('/api/artifacts', { filename: `verify.${format}`, format, spec });
      const body = await res.json();
      id = body.artifact?.id;
      const ms = Math.round(performance.now() - t0);
      const file = id ? await appJson(`/api/artifacts/${id}/file`) : undefined;
      const bytes = file?.ok ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
      const zip = bytes.length > 500 && bytes[0] === 0x50 && bytes[1] === 0x4b;
      record(report.app.checks, name, res.status === 201 && body.artifact?.validation?.ok === true && zip ? 'pass' : 'fail', { note: `status ${res.status}, checked by the app: ${body.artifact?.validation?.ok ? 'yes' : 'no'}, downloaded ${bytes.length} bytes, ${ms} ms` });
    } catch (error) {
      record(report.app.checks, name, 'fail', { error: String(error.message ?? error).slice(0, 200) });
    } finally {
      if (id) await appJson(`/api/artifacts/${id}`, undefined, 'DELETE').catch(() => {});
    }
  }
}

/**
 * What the app reports about documents, text recognition, internet research
 * and program execution. Counts and capabilities only. Nothing here is a
 * test of a model: it records what is available on this computer.
 */
async function knowledgeStatus() {
  try {
    const res = await fetch(`${appUrl}/api/system`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return record(report.app.checks, 'documents and research status', 'fail', { error: `HTTP ${res.status}` });
    const system = await res.json();
    const k = system.knowledge;
    const r = system.research;
    const e = system.agents?.execution;
    if (!k || !r) return record(report.app.checks, 'documents and research status', 'fail', { error: 'the app did not report its document engine (is it an older version?)' });
    report.app.knowledge = {
      counts: k.counts,
      ocr: { available: k.ocr?.available === true, languages: k.ocr?.languages ?? [] },
      parsing: { timeLimitMs: k.parseIsolation?.timeLimitMs, memoryLimitEnforced: k.parseIsolation?.memoryLimitEnforced === true },
    };
    report.app.research = { available: r.available === true, provider: r.provider?.id ?? null, reason: r.reason ?? null };
    report.app.execution = e ? { networkIsolationAvailable: e.networkIsolationAvailable === true, backends: (e.backends ?? []).map((b) => b.backend) } : null;
    record(report.app.checks, 'document engine answers', typeof k.counts?.documents === 'number' ? 'pass' : 'fail', { note: `${k.counts?.documents ?? '?'} documents, ${k.counts?.chunks ?? '?'} parts, ${k.counts?.embedded ?? 0} with vectors` });
    record(report.app.checks, 'local text recognition (OCR)', k.ocr?.available ? 'pass' : 'skip', { note: k.ocr?.available ? `languages: ${(k.ocr.languages ?? []).join(', ')}` : `not available: ${k.ocr?.reason ?? 'unknown reason'}` });
    record(report.app.checks, 'internet research', 'skip', { note: r.available ? `configured (${r.provider?.id}); not exercised by this script — no request is sent to the internet` : `off: ${r.reason}` });
    record(report.app.checks, 'program isolation for offline mode', 'skip', { note: e?.networkIsolationAvailable ? 'the app reports it can cut a started program off from the network' : 'not available on this computer: in offline mode the app does not start programs at all' });
  } catch (error) {
    record(report.app.checks, 'documents and research status', 'fail', { error: String(error.message ?? error).slice(0, 200) });
  }
}

/**
 * One document through the running app: a small synthetic text file is
 * stored in a temporary collection, read, found by search, asked about in
 * a chat that is told to use that collection, and then everything is
 * deleted again. With a real model the last step shows whether THAT model
 * answered from the file and cited it; with the development mock it only
 * shows that the pipeline carried the evidence. Only counts and yes/no
 * facts go into the report.
 */
async function documentCheck() {
  const name = 'document round trip';
  const json = (path, body, method = 'POST') => fetch(`${appUrl}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const code = `VR-${Math.floor(Date.now() / 1000) % 100000}-${Math.floor(Math.random() * 9000 + 1000)}`;
  let collectionId;
  let conversationId;
  try {
    const col = await json('/api/collections', { name: `verify-${Date.now()}` });
    if (!col.ok) return record(report.app.checks, name, 'fail', { error: `a collection could not be created (HTTP ${col.status})` });
    collectionId = (await col.json()).collection.id;
    const text = `Synthetic verification note.\n\nThe maintenance window for the test pump station is on Thursdays from 02:00 to 04:30.\nThe reference code of this note is ${code}.\n`;
    const up = await fetch(`${appUrl}/api/documents?${new URLSearchParams({ filename: 'verify-note.txt', collectionId })}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: text, signal: AbortSignal.timeout(60_000) });
    if (!up.ok) return record(report.app.checks, name, 'fail', { error: `the file was not accepted (HTTP ${up.status})` });
    const documentId = (await up.json()).document.id;
    const started = Date.now();
    let doc;
    for (;;) {
      doc = (await (await json(`/api/documents/${documentId}`, undefined, 'GET')).json()).document;
      if (!doc || !['queued', 'processing'].includes(doc.status) || Date.now() - started > 120_000) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    const ready = doc?.status === 'ready' && doc.chunkCount > 0;
    const found = await (await json('/api/documents/search', { query: 'reference code of this note', collectionIds: [collectionId] })).json();
    const searchable = (found.results ?? []).some((h) => String(h.text).includes(code));
    const t0 = Date.now();
    const chatRes = await json('/api/chat', { message: 'What is the reference code of the note? Answer with the code and cite the source.', collectionIds: [collectionId] });
    conversationId = chatRes.headers.get('x-conversation-id');
    const events = (await chatRes.text()).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
    let reply = '';
    for (const e of events) {
      if (e.type === 'revision') reply = '';
      else if (e.type === 'delta') reply += e.text ?? '';
      conversationId ??= e.conversationId;
    }
    const sources = events.find((e) => e.type === 'sources');
    const supplied = (sources?.sources ?? []).some((s) => String(s.snippet).includes(code));
    const cited = (sources?.sources ?? []).some((s) => s.cited);
    const answered = reply.includes(code);
    const removed = await json(`/api/collections/${collectionId}`, undefined, 'DELETE');
    const gone = removed.ok && (await json(`/api/documents/${documentId}`, undefined, 'GET')).status === 404;
    if (removed.ok) collectionId = undefined;
    report.app.documents = { read: ready, searchable, suppliedToTheModel: supplied, replyHasTheCode: answered, replyCitesASource: cited, removedMarkers: (sources?.removedMarkers ?? []).length, deleted: gone, seconds: Math.round((Date.now() - t0) / 1000), model: events.find((e) => e.type === 'meta')?.routing?.model ?? null };
    // The application's part must work with any model; what the model made of the evidence is recorded, not required.
    record(report.app.checks, name, ready && searchable && supplied && gone ? 'pass' : 'fail', {
      note: `read: ${ready ? 'yes' : 'no'}, found by search: ${searchable ? 'yes' : 'no'}, supplied to the model: ${supplied ? 'yes' : 'no'}, deleted afterwards: ${gone ? 'yes' : 'no'}`,
    });
    record(report.app.checks, 'model answers from the document and cites it', report.mock ? 'skip' : answered && cited ? 'pass' : 'fail', {
      note: report.mock ? 'development mock: scripted text, not a model' : `code in the reply: ${answered ? 'yes' : 'no'}, cited a supplied source: ${cited ? 'yes' : 'no'}`,
    });
  } catch (error) {
    record(report.app.checks, name, 'fail', { error: String(error.message ?? error).slice(0, 200) });
  } finally {
    if (collectionId) await json(`/api/collections/${collectionId}`, undefined, 'DELETE').catch(() => {});
    if (conversationId) await json(`/api/conversations/${conversationId}`, undefined, 'DELETE').catch(() => {});
  }
}

/**
 * One small agent task through the running app, with the model the app
 * picks: read a file in a temporary folder, add three numbers with the
 * calculator tool, report the sum. Read-only, so nothing asks for approval.
 * The temporary folder, the workspace approval and the task are removed
 * afterwards. Only counts and states go into the report — no path, no text.
 */
async function agentCheck() {
  const name = 'agent task with tools';
  const post = (path, body, method = 'POST') => fetch(`${appUrl}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
  const dir = mkdtempSync(join(os.tmpdir(), 'cortexchat-verify-'));
  let workspaceId;
  let taskId;
  try {
    writeFileSync(join(dir, 'numbers.txt'), 'first: 12\nsecond: 30\nthird: 58\n');
    const ws = await post('/api/workspaces', { name: `verify-${Date.now()}`, rootPath: dir, readOnly: true });
    if (!ws.ok) return record(report.app.checks, name, 'fail', { error: `the temporary folder was not accepted as a workspace (HTTP ${ws.status})` });
    workspaceId = (await ws.json()).workspace.id;
    // The marker only matters to the development mock, which has no model and follows a script.
    const objective = `${report.mock ? 'MOCK:sumfile ' : ''}Read the file numbers.txt in the workspace. Add the three numbers in it using the calculator tool. Reply with the sum.`;
    const created = await post('/api/agent/tasks', { objective, profile: 'data_analyst', workspaceId, temporary: true, budget: { maxModelCalls: 10, maxToolCalls: 10, maxDurationMs: 600_000 } });
    if (!created.ok) return record(report.app.checks, name, 'fail', { error: `the task was not created (HTTP ${created.status})` });
    taskId = (await created.json()).task.id;
    const started = Date.now();
    let detail;
    for (;;) {
      detail = await (await fetch(`${appUrl}/api/agent/tasks/${taskId}`, { signal: AbortSignal.timeout(60_000) })).json();
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'PAUSED', 'WAITING_FOR_PERMISSION'].includes(detail.task.state)) break;
      if (Date.now() - started > CALL_TIMEOUT_MS) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const tools = detail.steps.filter((s) => s.kind === 'tool');
    const read = tools.some((s) => s.toolId === 'fs_read' && s.status === 'ok');
    const calculated = tools.some((s) => s.toolId === 'math_eval' && s.status === 'ok' && /\b100\b/.test(String(s.result ?? '')));
    const answered = /\b100\b/.test(String(detail.task.outcome?.agentSummary ?? ''));
    report.app.agent = {
      model: detail.task.model ?? null,
      state: detail.task.state,
      modelCalls: detail.task.usage.modelCalls,
      toolCalls: detail.task.usage.toolCalls,
      invalidToolCalls: detail.task.usage.invalidToolCalls,
      seconds: Math.round((Date.now() - started) / 1000),
      readTheFile: read,
      usedTheCalculator: calculated,
      answerHasTheSum: answered,
    };
    const ok = detail.task.state === 'COMPLETED' && read && answered;
    record(report.app.checks, name, ok ? 'pass' : 'fail', {
      note: `${detail.task.model ?? 'no model'}: ${detail.task.state}, ${detail.task.usage.modelCalls} model calls, ${detail.task.usage.toolCalls} tool calls (${detail.task.usage.invalidToolCalls} malformed), file read: ${read ? 'yes' : 'no'}, calculator: ${calculated ? 'yes' : 'no'}, sum in the answer: ${answered ? 'yes' : 'no'}`,
    });
  } catch (error) {
    record(report.app.checks, name, 'fail', { error: String(error.message ?? error).slice(0, 200) });
  } finally {
    try {
      if (taskId) {
        await post(`/api/agent/tasks/${taskId}`, { action: 'cancel' }).catch(() => {});
        await post(`/api/agent/tasks/${taskId}`, undefined, 'DELETE').catch(() => {});
      }
      if (workspaceId) await post(`/api/workspaces/${workspaceId}`, undefined, 'DELETE').catch(() => {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Suggestions computed from what was measured on this computer. Each says
 * which number it rests on. Nothing is changed and nothing is downloaded.
 */
function recommend() {
  const out = report.recommendations;
  const totalMb = report.system.totalMemoryMb;
  for (const model of report.models) {
    const m = model.measurements;
    const add = (topic, text, basis) => out.push({ model: model.name, topic, text, basis });
    if (m.placement === 'cpu') add('hardware', 'The model runs on the processor only. Expect a few words per second; a smaller model (or one that fits a graphics card, if you have one) answers faster.', `placement cpu, ${m.sustainedTokensPerSecond ?? '?'} tokens/s`);
    if (m.placement === 'gpu+cpu') add('hardware', 'The model does not fit the graphics memory and is split with the processor, which is much slower. Choose a smaller model or a smaller quantization, or lower the context window.', `${m.vramMb} of ${m.memoryMb} MB in graphics memory`);
    if (m.sustainedTokensPerSecond !== undefined && m.sustainedTokensPerSecond < 5) add('model size', 'Generation is under 5 tokens per second: a 300-word reply takes over a minute. A smaller model is recommended for everyday chat; keep this one for hard questions.', `${m.sustainedTokensPerSecond} tokens/s`);
    if (m.promptTokensPerSecond !== undefined && m.promptTokensPerSecond < 100) add('context', 'Reading the prompt is slow on this computer. Long documents, memories and agent transcripts make every step wait; a smaller context window (for example 4,096 to 8,192 tokens) keeps answers quicker.', `${m.promptTokensPerSecond} prompt tokens/s`);
    if (m.reasoningMs && m.withoutReasoningMs && m.reasoningMs > 3 * m.withoutReasoningMs) add('reasoning', 'Reasoning ("thinking") made the same answer much slower. Use the Fast mode for simple questions and keep reasoning for hard ones.', `${m.reasoningMs} ms with reasoning, ${m.withoutReasoningMs} ms without`);
    if (m.coldStartMs && m.warmTotalMs && m.coldStartMs > 10_000 && m.coldStartMs > 4 * m.warmTotalMs) add('keep-alive', 'Loading the model takes most of the time of a first answer. Keeping it loaded longer (Ollama keep-alive) avoids that wait, at the cost of the memory it holds.', `cold ${m.coldStartMs} ms, warm ${m.warmTotalMs} ms`);
    if (m.toolDefinitionPromptTokens && m.promptTokensPerSecond) add('agents', `Every tool definition is read again at each agent step. With ${m.promptTokensPerSecond} prompt tokens/s, an agent with 15 tools spends about ${Math.round((m.toolDefinitionPromptTokens * 15) / m.promptTokensPerSecond)} s per step only reading them; give agent tasks a smaller tool profile on this computer.`, `${m.toolDefinitionPromptTokens} tokens per tool definition`);
    if (m.memoryMb && totalMb && m.memoryMb > totalMb * 0.5) add('background work', 'The model takes more than half of this computer\'s memory. Keep background work (summaries, embeddings) to one at a time and close other large programs while it runs.', `${m.memoryMb} MB of ${totalMb} MB`);
  }
}

/**
 * Practical memory evaluation through the running app, in two halves with an
 * app restart in between. Deterministic checks (the application stored,
 * found, superseded, deleted, kept a project apart) are reported apart from
 * model checks (the model's reply used the supplied memory; extraction from
 * an ordinary sentence). Against the development mock the model checks are
 * SKIPPED: a stand-in is not evidence about a model.
 */
async function memoryEval(phase, stateFile) {
  const checks = (report.app.memoryEvaluation ??= { phase, checks: [] }).checks;
  const det = (name, ok, note) => record(checks, name, ok ? 'pass' : 'fail', { kind: 'deterministic', note });
  const model = (name, ok, note) => record(checks, name, report.mock ? 'skip' : ok ? 'pass' : 'fail', { kind: 'model', note: report.mock ? 'development mock: scripted text, not a model' : note });
  const find = async (word, status = 'current') => ((await (await appJson(`/api/memory?${new URLSearchParams({ q: word, status })}`)).json()).items ?? []).filter((m) => JSON.stringify(m).includes(word));
  const supplied = (events, word) => JSON.stringify(events.find((e) => e.type === 'context')?.memory?.used ?? []).includes(word);
  const { readFileSync } = await import('node:fs');
  if (phase === 'write') {
    const n = () => Math.floor(Math.random() * 90000 + 10000);
    const st = { pref: `tumesinine${n()}`, newPref: `oranž${n()}`, decision: `reede${n()}`, gone: `kustuta${n()}`, enWord: `rooibos${n()}`, etWord: `kakao${n()}`, conversations: [], projects: [] };
    const a = await (await appJson('/api/projects', { name: `eval-a-${Date.now()}` })).json();
    const b = await (await appJson('/api/projects', { name: `eval-b-${Date.now()}` })).json();
    st.projects = [a.project.id, b.project.id];
    const keep = (r) => (r.conversationId && st.conversations.push(r.conversationId), r);
    // 1. A preference by command (English) and recall in a new conversation.
    keep(await appChat({ message: `Remember that my preferred colour for charts is ${st.pref}.` }));
    det('preference saved by command (EN)', (await find(st.pref)).length === 1, 'found by keyword search');
    const r1 = keep(await appChat({ message: 'What is my preferred colour for charts?' }));
    det('preference supplied in a new conversation', supplied(r1.events, st.pref), 'listed in the reply\'s supplied memories');
    model('model answers with the supplied preference', r1.reply.includes(st.pref), `reply contains it: ${r1.reply.includes(st.pref) ? 'yes' : 'no'}`);
    // 2. A project decision by command (Estonian), inside project A.
    keep(await appChat({ message: `Jäta meelde: projekti otsus on avaldada uued versioonid päeval ${st.decision}.`, projectId: a.project.id }));
    const dec = await find(st.decision);
    det('project decision saved by command (ET) in its project', dec.length === 1 && dec[0].projectId === a.project.id, `stored in project A: ${dec[0]?.projectId === a.project.id ? 'yes' : 'no'}`);
    const inB = keep(await appChat({ message: 'Mis päeval avaldame uued versioonid?', projectId: b.project.id, isolated: true }));
    det('project isolation: decision not supplied in another project', !supplied(inB.events, st.decision), 'isolated conversation in project B');
    // 3. Update: the newer preference becomes current, the older one history.
    // The documented update command; a second plain "remember" would add a second memory instead.
    keep(await appChat({ message: `Update my preference: my preferred colour for charts is ${st.newPref}.` }));
    const oldNow = await find(st.pref);
    const oldHistory = await find(st.pref, 'superseded');
    det('updated preference: the old one is history, not current', oldNow.length === 0 && oldHistory.length === 1 && (await find(st.newPref)).length === 1, `old current: ${oldNow.length}, old in history: ${oldHistory.length}`);
    const r3 = keep(await appChat({ message: 'What is my preferred colour for charts?' }));
    det('only the current preference is supplied', supplied(r3.events, st.newPref) && !supplied(r3.events, st.pref), 'supplied memories of a new conversation');
    model('model answers with the current preference', r3.reply.includes(st.newPref) && !r3.reply.includes(st.pref), `current in reply: ${r3.reply.includes(st.newPref) ? 'yes' : 'no'}, outdated in reply: ${r3.reply.includes(st.pref) ? 'yes' : 'no'}`);
    // 4. Delete: gone from search and from new conversations.
    keep(await appChat({ message: `Remember that my locker code word is ${st.gone}.` }));
    const del = await find(st.gone);
    if (del[0]) await appJson(`/api/memory/${del[0].id}`, undefined, 'DELETE');
    const r4 = keep(await appChat({ message: 'What is my locker code word?' }));
    det('deleted memory is not found and not supplied', del.length === 1 && (await find(st.gone)).length === 0 && !supplied(r4.events, st.gone), `existed before delete: ${del.length === 1 ? 'yes' : 'no'}`);
    // 5. Extraction from ordinary sentences (needs the model), English and Estonian.
    keep(await appChat({ message: `By the way, I drink ${st.enWord} tea every morning.` }));
    keep(await appChat({ message: `Muide, ma joon igal õhtul ${st.etWord} jooki.` }));
    st.writtenAt = Date.now();
    writeFileSync(stateFile, JSON.stringify(st));
    det('evaluation state saved for the second half', true, 'restart the app, then run --memory-eval read');
    return;
  }
  // phase read: after a restart
  let st;
  try {
    st = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    return record(checks, 'memory evaluation state', 'fail', { error: 'no state from the first half; run --memory-eval write first' });
  }
  try {
    det('after restart: current preference still stored', (await find(st.newPref)).length === 1, 'keyword search');
    const dec = await find(st.decision);
    det('after restart: project decision still stored in its project', dec.length === 1 && dec[0].projectId === st.projects[0], 'keyword search');
    const conv = st.conversations[0] ? await appJson(`/api/conversations/${st.conversations[0]}`) : undefined;
    det('after restart: conversations are still there', Boolean(conv?.ok), `HTTP ${conv?.status ?? 'none'}`);
    const ra = await appChat({ message: 'Mis päeval avaldame uued versioonid?', projectId: st.projects[0] });
    if (ra.conversationId) st.conversations.push(ra.conversationId);
    det('after restart: project decision supplied in a new project conversation', supplied(ra.events, st.decision), 'project A');
    model('after restart: model answers with the project decision', ra.reply.includes(st.decision), `reply contains it: ${ra.reply.includes(st.decision) ? 'yes' : 'no'}`);
    det('after restart: deleted memory stays deleted', (await find(st.gone)).length === 0 && (await find(st.gone, 'superseded')).length === 0, 'keyword search, current and history');
    // Extraction ran in the background; allow it time.
    const until = Date.now() + 180_000;
    let en = [];
    let et = [];
    while (Date.now() < until && !(en.length && et.length)) {
      en = await find(st.enWord);
      et = await find(st.etWord);
      if (!(en.length && et.length)) await new Promise((r) => setTimeout(r, 5000));
    }
    model('extraction from an ordinary English sentence', en.length > 0, en.length ? `stored as ${en[0].provenance}/${en[0].confirmation}` : 'nothing stored within 3 minutes (memory learning may be off, or the model did not extract it)');
    model('extraction from an ordinary Estonian sentence', et.length > 0, et.length ? `stored as ${et[0].provenance}/${et[0].confirmation}` : 'nothing stored within 3 minutes (memory learning may be off, or the model did not extract it)');
  } finally {
    for (const w of [st.pref, st.newPref, st.decision, st.enWord, st.etWord]) {
      for (const status of ['current', 'superseded']) for (const m of await find(w, status).catch(() => [])) await appJson(`/api/memory/${m.id}`, undefined, 'DELETE').catch(() => {});
    }
    for (const id of st.conversations) await appJson(`/api/conversations/${id}`, undefined, 'DELETE').catch(() => {});
    for (const id of st.projects) await appJson(`/api/projects/${id}`, undefined, 'DELETE').catch(() => {});
    rmSync(stateFile, { force: true });
  }
}

await main().catch((error) => {
  record(report.checks, 'verification run', 'fail', { error: String(error?.message ?? error).slice(0, 300) });
});

recommend();
const testedAModel = report.models.some((m) => m.checks.some((c) => c.name === 'loads and answers' && c.status === 'pass'));
report.summary.realRuntimeVerified = !report.mock && testedAModel && report.summary.failed === 0;
// What this run is evidence of, in one place, so a report cannot be read as more than it is.
report.evidence = {
  runtime: report.mock ? 'development mock (scripted text, no model): not evidence about any model' : 'the Ollama on this computer',
  operatingSystem: `${process.platform} only — other operating systems are not verified by this run`,
  realModel: report.mock ? 'not verified' : testedAModel ? 'verified for the models listed under "models"' : 'not verified (no model was tested)',
  internet: 'not exercised: this script sends nothing to the internet',
};
writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');

if (report.recommendations.length) {
  console.log('\nSuggestions for this computer (from the measurements above; nothing was changed)');
  for (const r of report.recommendations) console.log(`  - ${r.model}: ${r.text} [${r.basis}]`);
}
console.log(`\n${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped, ${report.summary.unavailable} unavailable`);
if (report.mock) console.log('This was the development MOCK server: no real model ran. This report is not evidence of real-runtime behaviour.');
else if (report.summary.realRuntimeVerified) console.log('Real-runtime verification: PASSED on this computer.');
else console.log('Real-runtime verification: NOT passed (see the failures above).');
console.log(`Report written to ${outFile}`);
process.exit(report.summary.failed > 0 ? 1 : 0);
