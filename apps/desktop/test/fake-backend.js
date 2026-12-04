// A stand-in for the backend: answers /api/health and /__desktop/whoami.
// MODE: ok | slow (ready after 600 ms) | migration | crash (exits after becoming ready) | never
const http = require('node:http');
const mode = process.env.FAKE_MODE || 'ok';
const started = Date.now();
if (mode === 'dies') process.exit(3);
const server = http.createServer((req, res) => {
  if (req.url === '/__desktop/whoami') {
    const ok = req.headers['x-cortexchat-desktop'] === process.env.CORTEXCHAT_DESKTOP_TOKEN;
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
    return res.end(ok ? JSON.stringify({ pid: process.pid }) : '{}');
  }
  let database = 'ok';
  if (mode === 'migration') database = 'ERROR: migration 0007 failed';
  if (mode === 'slow' && Date.now() - started < 600) database = 'starting';
  if (mode === 'never') database = 'starting';
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ database }));
  if (mode === 'crash' && database === 'ok') setTimeout(() => process.exit(7), 150);
});
server.listen(Number(process.env.PORT), '127.0.0.1');
process.on('message', (m) => {
  if (m && m.type === 'shutdown') {
    if (process.env.FAKE_IGNORE_SHUTDOWN) return;
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  }
});
