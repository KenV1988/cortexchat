// Port selection. No Electron here: unit-tested with `node --test`.
const net = require('node:net');

/** True when nothing is listening on 127.0.0.1:port (checked by binding it). */
function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * The preferred port when it is free, otherwise the next free one above it.
 * `avoid` lists ports that must never be chosen (the model runtime's).
 * Returns { port, preferredTaken }.
 */
async function choosePort(preferred, { attempts = 50, avoid = [11434], isFree = isPortFree } = {}) {
  if (!Number.isInteger(preferred) || preferred < 1024 || preferred > 65535) throw new Error(`invalid port ${preferred}`);
  for (let i = 0; i < attempts; i++) {
    const port = preferred + i;
    if (port > 65535) break;
    if (avoid.includes(port)) continue;
    if (await isFree(port)) return { port, preferredTaken: i > 0 };
  }
  const error = new Error(`no free port between ${preferred} and ${preferred + attempts - 1}`);
  error.code = 'PORT_CONFLICT';
  throw error;
}

module.exports = { isPortFree, choosePort };
