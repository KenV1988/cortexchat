#!/usr/bin/env node
// A stand-in for Ollama, for development and for exercising cortexchat's
// scripts on a machine where Ollama cannot run.
//
// It speaks the same HTTP shapes (version, tags, show, ps, chat, embed,
// pull, delete) and returns SCRIPTED text. It runs no model. Nothing
// measured against it says anything about a real model or real hardware:
// reports produced against it are marked "mock": true.
//
//   node scripts/dev/mock-ollama.mjs [port]        default port 11999
//   MOCK_OOM_MODEL=name   that model fails to load with Ollama's out-of-memory error
import http from 'node:http';

const port = Number(process.argv[2] ?? process.env.MOCK_OLLAMA_PORT ?? 11999);
const GB = 1e9;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const library = {
  'qwen3.5:4b': { size: 3.4 * GB, params: '4.0B', caps: ['completion', 'tools', 'thinking'], ctx: 262144 },
  'gemma4:12b': { size: 7.6 * GB, params: '12.0B', caps: ['completion', 'vision', 'tools'], ctx: 131072 },
  'embeddinggemma:latest': { size: 0.62 * GB, params: '308M', caps: ['embedding'], ctx: 2048 },
};
const installed = new Map([
  ['mock-small:1b', { size: 0.8 * GB, params: '1.0B', caps: ['completion'], ctx: 32768 }],
  ['mock-mid:8b', { size: 4.9 * GB, params: '8.0B', caps: ['completion', 'tools', 'thinking'], ctx: 131072 }],
  ['mock-embed:latest', { size: 0.3 * GB, params: '137M', caps: ['embedding'], ctx: 8192 }],
  ['mock-remote:cloud', { size: 400, params: '120B', caps: ['completion', 'tools'], ctx: 262144, remote: true }],
]);
const loaded = new Map(); // name -> { ctx, until }

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const find = (name) => installed.get(name) ?? installed.get(`${name}:latest`);

http
  .createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return json(res, 400, { error: 'invalid json' });
    }
    const url = (req.url ?? '').split('?')[0];
    for (const [name, entry] of loaded) if (entry.until < Date.now()) loaded.delete(name);

    if (url === '/api/version') return json(res, 200, { version: '0.0.0-mock' });

    if (url === '/api/tags') {
      return json(res, 200, {
        models: [...installed].map(([name, m]) => ({
          name,
          model: name,
          size: Math.round(m.size),
          details: { parameter_size: m.params, quantization_level: 'Q4_K_M', family: 'mock' },
          ...(m.remote ? { remote_model: name.replace(':cloud', ''), remote_host: 'https://ollama.com:443' } : {}),
        })),
      });
    }

    if (url === '/api/show') {
      const m = find(body.model);
      if (!m) return json(res, 404, { error: `model '${body.model}' not found` });
      return json(res, 200, {
        license: 'Mock License 1.0',
        details: { parameter_size: m.params, quantization_level: 'Q4_K_M', family: 'mock' },
        capabilities: m.caps,
        model_info: { 'general.architecture': 'mock', 'mock.context_length': m.ctx, 'mock.block_count': 24, 'mock.embedding_length': 2048, 'mock.attention.head_count': 16, 'mock.attention.head_count_kv': 8 },
        ...(m.remote ? { remote_model: 'x', remote_host: 'https://ollama.com:443' } : {}),
      });
    }

    if (url === '/api/ps') {
      return json(res, 200, {
        models: [...loaded].map(([name, l]) => ({ name, model: name, size: Math.round(find(name).size * 1.2), size_vram: 0, context_length: l.ctx, expires_at: new Date(l.until).toISOString() })),
      });
    }

    if (url === '/api/delete') {
      if (!find(body.model)) return json(res, 404, { error: 'model not found' });
      installed.delete(body.model);
      loaded.delete(body.model);
      return json(res, 200, {});
    }

    if (url === '/api/pull') {
      const m = library[body.model];
      if (!m) return json(res, 404, { error: `pull model manifest: file does not exist` });
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
      const total = Math.round(m.size);
      for (let i = 1; i <= 10; i++) {
        if (res.destroyed) return;
        res.write(JSON.stringify({ status: 'pulling 0123456789ab', digest: 'sha256:0123456789ab', total, completed: Math.round((total * i) / 10) }) + '\n');
        await sleep(120);
      }
      installed.set(body.model, m);
      res.end(JSON.stringify({ status: 'success' }) + '\n');
      return;
    }

    if (url === '/api/embed') {
      const m = find(body.model);
      if (!m || !m.caps.includes('embedding')) return json(res, 400, { error: `"${body.model}" does not support embeddings` });
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      // Scripted, not semantic: texts mentioning Tallinn share a direction so callers can exercise their similarity maths.
      const vec = (t) => Array.from({ length: 16 }, (_, i) => 0.1 + ((String(t).length * (i + 3)) % 17) / 170 + (/tallinn/i.test(String(t)) && i < 4 ? 1 : 0));
      return json(res, 200, { model: body.model, embeddings: texts.map(vec), prompt_eval_count: texts.length * 4 });
    }

    if (url === '/api/chat') {
      const m = find(body.model);
      if (!m) return json(res, 404, { error: `model '${body.model}' not found` });
      if (m.caps.includes('embedding')) return json(res, 400, { error: `"${body.model}" does not support chat` });
      if (process.env.MOCK_OOM_MODEL === body.model) return json(res, 500, { error: 'model requires more system memory (10.2 GiB) than is available (4.1 GiB)' });
      const keep = body.keep_alive;
      if (keep === 0 || keep === '0') {
        loaded.delete(body.model);
        return json(res, 200, { model: body.model, done: true, done_reason: 'unload' });
      }
      const wasLoaded = loaded.has(body.model);
      if (!wasLoaded) await sleep(200); // "load"
      const seconds = typeof keep === 'number' ? keep : 300;
      loaded.set(body.model, { ctx: body.options?.num_ctx ?? 4096, until: Date.now() + seconds * 1000 });
      const messages = body.messages ?? [];
      const final = { done: true, done_reason: 'stop', load_duration: wasLoaded ? 1e6 : 2e8, prompt_eval_count: 12 + messages.length * 8, prompt_eval_duration: 5e7 };
      if (messages.length === 0) return json(res, 200, { model: body.model, message: { role: 'assistant', content: '' }, ...final });

      const last = String(messages[messages.length - 1].content ?? '');
      let words;
      let toolCalls;
      if (Array.isArray(body.tools) && body.tools.length > 0 && m.caps.includes('tools')) {
        const fn = body.tools[0].function;
        const args = Object.fromEntries(Object.keys(fn.parameters?.properties ?? {}).map((k) => [k, k === 'city' ? 'Tallinn' : 'mock']));
        toolCalls = [{ function: { name: fn.name, arguments: args } }];
        words = [];
      } else if (body.format?.properties?.memories) {
        // cortexchat's memory-extraction request. SCRIPTED, not understanding: every user line that looks like a
        // statement is echoed back as a "user_stated" fact with itself as the quote, and every assistant line is
        // proposed as "assistant_suggested" — which cortexchat must refuse unless the user agreed. This exercises
        // the pipeline and its safety checks; it says nothing about what a real model would extract.
        const memories = [];
        for (const line of last.split('\n')) {
          const match = line.match(/^\[([^\]]+)\] (user|assistant): (.+)$/);
          if (!match) continue;
          const [, label, role, text] = match;
          const sentence = text.split(/(?<=[.!])\s/)[0].slice(0, 300);
          if (role === 'assistant') {
            memories.push({ content: sentence, kind: 'fact', source: 'assistant_suggested', message: label, quote: sentence });
          } else if (!sentence.trim().endsWith('?') && /\b(is|are|uses?|runs?|decided|prefer|on|asub|kasutab|otsustasime|eelistan)\b/i.test(sentence)) {
            const kind = /\b(decided|otsustasime)\b/i.test(sentence) ? 'decision' : /\b(prefer|eelistan)\b/i.test(sentence) ? 'preference' : 'fact';
            memories.push({ content: sentence.replace(/[.!]$/, ''), kind, source: 'user_stated', message: label, quote: sentence });
          }
        }
        words = [JSON.stringify({ memories })];
      } else if (body.format) {
        const props = typeof body.format === 'object' ? Object.keys(body.format.properties ?? {}) : ['answer'];
        words = [JSON.stringify(Object.fromEntries(props.map((k) => [k, k === 'capital' ? 'Tallinn' : k === 'population' ? 1370000 : 'mock'])))];
      } else if (/Check your answer above/.test(last)) {
        words = ['OK'];
      } else if (/exactly one word/i.test(last)) {
        words = ['OK'];
      } else if (/pealinn|capital of Estonia/i.test(last)) {
        words = ['Tallinn', '.'];
      } else if (/17 \* 23/.test(last)) {
        words = ['391'];
      } else if (/Count from 1 to/i.test(last)) {
        words = Array.from({ length: 200 }, (_, i) => `${i + 1}\n`);
      } else {
        words = 'This is scripted text from the mock Ollama server, not a model. '.repeat(last.includes('LONG') ? 12 : 1).split(/(?<= )/);
      }
      if (body.stream === false) {
        return json(res, 200, { model: body.model, message: { role: 'assistant', content: words.join(''), ...(toolCalls ? { tool_calls: toolCalls } : {}) }, ...final, eval_count: words.length, eval_duration: words.length * 2e7 });
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const send = (o) => res.write(JSON.stringify({ model: body.model, ...o }) + '\n');
      if (body.think === true && m.caps.includes('thinking')) {
        send({ message: { role: 'assistant', content: '', thinking: 'scripted reasoning text ' }, done: false });
        await sleep(20);
      }
      if (toolCalls) send({ message: { role: 'assistant', content: '', tool_calls: toolCalls }, done: false });
      for (const w of words) {
        if (res.destroyed) return;
        send({ message: { role: 'assistant', content: w }, done: false });
        await sleep(20);
      }
      send({ message: { role: 'assistant', content: '' }, ...final, eval_count: Math.max(words.length, 1), eval_duration: Math.max(words.length, 1) * 2e7 });
      return res.end();
    }

    json(res, 404, { error: 'not found' });
  })
  .listen(port, '127.0.0.1', () => console.log(`mock Ollama (scripted replies, no model) on http://127.0.0.1:${port}`));
