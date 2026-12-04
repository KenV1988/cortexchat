// Starts the cortexchat web server with a safe network binding.
//
//   node scripts/start.mjs          production server (after `next build`)
//   node scripts/start.mjs dev      development server
//
// By default the server listens on 127.0.0.1 only: other devices cannot
// connect at all. It listens on the network only when network access has
// been switched on explicitly AND a password is set — see docs/SECURITY.md.
//
// Plain Node, no dependencies, so it behaves the same on Windows, macOS and
// Linux and can be launched directly from a .bat file.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootEnv = path.resolve(webDir, '../../.env');
const localEnv = path.resolve(webDir, '.env');
for (const file of [localEnv, rootEnv]) {
  if (existsSync(file) && typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(file); // never overrides variables that are already set
    } catch (error) {
      console.warn(`[cortexchat] could not read ${file}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

const flag = (value) => /^(1|true|yes|on)$/i.test((value ?? '').trim());
const MIN_PASSWORD_LENGTH = 12;

const mode = process.argv[2] === 'dev' ? 'dev' : 'start';
const port = process.env.PORT || '3000';
const networkAccess = flag(process.env.CORTEXCHAT_NETWORK_ACCESS);
const password = (process.env.CORTEXCHAT_ACCESS_PASSWORD ?? '').trim();

if (networkAccess && password.length < MIN_PASSWORD_LENGTH) {
  console.error(
    `[cortexchat] Network access is enabled (CORTEXCHAT_NETWORK_ACCESS) but CORTEXCHAT_ACCESS_PASSWORD is missing or shorter than ` +
      `${MIN_PASSWORD_LENGTH} characters.\n` +
      `             Set a long password in .env, or remove CORTEXCHAT_NETWORK_ACCESS to use cortexchat on this computer only.`,
  );
  process.exit(1);
}

// CORTEXCHAT_BIND_HOST exists for containers, where the process must listen
// on the container's own interface and the port is published to the host's
// loopback by Docker. It does not turn off any request checks.
const host = process.env.CORTEXCHAT_BIND_HOST || (networkAccess ? '0.0.0.0' : '127.0.0.1');

const require = createRequire(path.join(webDir, 'package.json'));
const nextBin = require.resolve('next/dist/bin/next');

console.log(
  networkAccess
    ? `[cortexchat] Network access ON (password required). Listening on ${host}:${port}`
    : `[cortexchat] Listening on http://localhost:${port} (this computer only)`,
);

const child = spawn(process.execPath, [nextBin, mode, '-H', host, '-p', port], { cwd: webDir, stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
