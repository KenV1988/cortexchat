// Runs inside Electron's Node (ELECTRON_RUN_AS_NODE) as a child process.
// Loads Next.js from the deployed web bundle and serves it on PORT, on
// this computer's loopback address only.
const http = require('node:http');

const dir = process.env.CORTEXCHAT_WEB_DIR;
if (!dir) throw new Error('CORTEXCHAT_WEB_DIR not set');
const port = Number(process.env.PORT ?? 31700);
const token = process.env.CORTEXCHAT_DESKTOP_TOKEN ?? '';

// Resolve next from the bundle itself, not from this file's node_modules —
// the desktop shell deliberately has no runtime dependencies of its own.
const next = require(require.resolve('next', { paths: [dir] }));

const app = next({ dev: false, dir, hostname: '127.0.0.1', port });
app.prepare().then(() => {
  const handler = app.getRequestHandler();
  const server = http.createServer((req, res) => {
    // Lets the shell confirm that the answer on this port comes from the
    // process it started. Requires the per-start token; reveals only the pid.
    if (req.url === '/__desktop/whoami') {
      const ok = token.length > 0 && req.headers['x-cortexchat-desktop'] === token;
      res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
      res.end(ok ? JSON.stringify({ pid: process.pid }) : '{}');
      return;
    }
    handler(req, res);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`cortexchat server listening on http://127.0.0.1:${port}`);
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    // Open streams are given a moment; SQLite commits are synchronous, so nothing is half-written.
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('message', (m) => {
    if (m && m.type === 'shutdown') shutdown();
  });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.on('disconnect', shutdown); // the shell is gone: do not linger
});
