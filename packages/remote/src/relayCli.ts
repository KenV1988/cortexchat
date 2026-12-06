#!/usr/bin/env node
import { hashHostToken, isLoopbackAddress, startRelay } from './relay.js';

/*
 * Starts the relay. Configuration from the environment:
 *   CORTEXCHAT_RELAY_HOST   loopback address to bind (default 127.0.0.1; anything else is refused)
 *   CORTEXCHAT_RELAY_PORT   port (default 8790)
 *   CORTEXCHAT_RELAY_HOST_TOKENS  comma-separated tokens a PC must present to register (optional)
 * Logs are JSON lines with metadata only: never frame contents, keys or full routing ids.
 * TLS is the job of the reverse proxy in front of it (docs/PHASE8-RELAY.md).
 */
const host = process.env.CORTEXCHAT_RELAY_HOST?.trim() || '127.0.0.1';
const port = Number(process.env.CORTEXCHAT_RELAY_PORT ?? 8790);
if (!isLoopbackAddress(host)) {
  console.error(`Refusing to bind ${host}: the relay listens on loopback only; put a TLS reverse proxy in front of it.`);
  process.exit(2);
}
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('CORTEXCHAT_RELAY_PORT must be a port number.');
  process.exit(2);
}
const tokens = (process.env.CORTEXCHAT_RELAY_HOST_TOKENS ?? '')
  .split(',')
  .map((t) => t.trim())
  .filter((t) => t.length > 0);
if (tokens.some((t) => t.length < 32)) {
  console.error('Each host token must be at least 32 characters.');
  process.exit(2);
}

const relay = await startRelay({
  host,
  port,
  hostTokenHashes: tokens.map(hashHostToken),
  log: (event, fields) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields })),
});
console.log(JSON.stringify({ at: new Date().toISOString(), event: 'relay_started', url: relay.url, hostTokens: tokens.length }));
const shutdown = () => void relay.close().then(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
