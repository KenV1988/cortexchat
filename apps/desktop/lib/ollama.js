// Finding and probing the Ollama runtime. Starting it is done by the
// service manager, which also records that this app owns the process.
const fs = require('node:fs');
const path = require('node:path');
const { getJson } = require('./readiness');

const DEFAULT_URL = 'http://127.0.0.1:11434';

/** Where the Ollama program is, or undefined. Looks in PATH and the standard install folders; runs nothing. */
function findOllamaBinary({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const exe = platform === 'win32' ? 'ollama.exe' : 'ollama';
  const P = platform === 'win32' ? path.win32 : path.posix;
  const candidates = [];
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) candidates.push(P.join(env.LOCALAPPDATA, 'Programs', 'Ollama', exe));
    if (env.ProgramFiles) candidates.push(P.join(env.ProgramFiles, 'Ollama', exe));
  } else if (platform === 'darwin') {
    candidates.push('/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama');
  } else {
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama');
  }
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of String(env.PATH ?? env.Path ?? '').split(sep)) if (dir) candidates.push(P.join(dir, exe));
  return candidates.find((c) => exists(c));
}

/** True only for an address on this computer: the app never starts or probes a runtime elsewhere from here. */
function isLoopbackUrl(url) {
  try {
    const { hostname, protocol } = new URL(url);
    return protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname);
  } catch {
    return false;
  }
}

async function probeOllama(baseUrl = DEFAULT_URL, { timeoutMs = 2000, get = getJson } = {}) {
  try {
    const answer = await get(`${baseUrl.replace(/\/$/, '')}/api/version`, { timeoutMs });
    if (answer.status === 200 && answer.body && typeof answer.body.version === 'string') return { running: true, version: answer.body.version.slice(0, 40) };
    return { running: false };
  } catch {
    return { running: false };
  }
}

/**
 * What to do about the runtime at start:
 *  running            → use it, do not claim it
 *  installed, stopped → start it (owned by this app)
 *  not installed      → open anyway; onboarding explains
 *  remote address     → leave alone
 */
function planOllama({ running, binary, baseUrl = DEFAULT_URL, manage = true }) {
  if (!isLoopbackUrl(baseUrl)) return { action: 'leave', reason: 'remote' };
  if (running) return { action: 'use', reason: 'already-running' };
  if (!binary) return { action: 'missing', reason: 'not-installed' };
  if (!manage) return { action: 'leave', reason: 'management-off' };
  return { action: 'start', binary };
}

module.exports = { findOllamaBinary, probeOllama, planOllama, isLoopbackUrl, DEFAULT_URL };
