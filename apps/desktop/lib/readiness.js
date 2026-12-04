// Waiting for the backend to be really ready: the health endpoint must
// answer and report a working database — an open TCP port is not enough.
const http = require('node:http');

function getJson(url, { timeoutMs = 15000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 1024 * 1024) req.destroy(new Error('response too large'));
        else chunks.push(c);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: res.statusCode, body: JSON.parse(text) });
        } catch {
          resolve({ status: res.statusCode, body: undefined, text: text.slice(0, 200) });
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

/** Turns a health answer into ready / not ready / failed-for-good. */
function assessHealth(answer) {
  if (!answer || answer.status !== 200 || !answer.body || typeof answer.body !== 'object') return { ready: false };
  const database = answer.body.database;
  if (database === 'ok') return { ready: true };
  if (typeof database === 'string' && database.startsWith('ERROR')) {
    return { ready: false, fatal: /migrat/i.test(database) ? 'MIGRATION_FAILED' : 'DATABASE_FAILED', detail: database.slice(0, 200) };
  }
  return { ready: false };
}

/**
 * Polls `check` until it reports ready. Stops early when the process has
 * exited (`exited()` true) or the answer says the failure is permanent.
 */
async function waitForReady(check, { timeoutMs = 90000, intervalMs = 500, exited = () => false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const deadline = now() + timeoutMs;
  let last;
  for (;;) {
    if (exited()) {
      const error = new Error('the backend process ended before it was ready');
      error.code = 'BACKEND_EXITED';
      throw error;
    }
    try {
      last = assessHealth(await check());
    } catch {
      last = { ready: false };
    }
    if (last.ready) return;
    if (last.fatal) {
      const error = new Error(last.detail || last.fatal);
      error.code = last.fatal;
      throw error;
    }
    if (now() >= deadline) {
      const error = new Error('the backend did not become ready in time');
      error.code = 'BACKEND_TIMEOUT';
      throw error;
    }
    await sleep(intervalMs);
  }
}

module.exports = { getJson, assessHealth, waitForReady };
