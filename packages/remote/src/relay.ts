import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { RELAY_LIMITS, type RelayLimits } from './limits.js';

/**
 * The relay: a rendezvous that forwards opaque encrypted frames between the
 * PC (which connects out to it) and paired devices. It holds no key, sees
 * no plaintext and decides nothing about access — the PC does that, end to
 * end. What it can do is drop, delay or reorder frames, and see metadata
 * (which PC address is used, when, how many bytes); the protocol detects
 * the first three and the last is documented.
 *
 * This build binds only to a loopback address. In a hosted deployment the
 * relay still listens on loopback, behind the host's TLS reverse proxy
 * (docs/PHASE8-RELAY.md); nothing here opens a public port.
 *
 * Wire format to the PC: [op u8][connection u32 BE][payload]. To a device:
 * the payload alone.
 */

export const RELAY_OP = Object.freeze({ open: 1, data: 2, close: 3 });

export interface RelayLog {
  (event: string, fields?: Record<string, string | number | boolean>): void;
}

export interface RelayOptions {
  /** Must be a loopback address. */
  host?: string;
  /** 0: any free port. */
  port?: number;
  limits?: Partial<RelayLimits>;
  /** SHA-256 hashes of tokens a PC must present to register. None: any PC may register an address. */
  hostTokenHashes?: Buffer[];
  log?: RelayLog;
  now?: () => number;
}

export interface RelayStats {
  hosts: number;
  clients: number;
  forwardedMessages: number;
  forwardedBytes: number;
  refused: number;
}

export interface RunningRelay {
  port: number;
  host: string;
  url: string;
  stats(): RelayStats;
  close(): Promise<void>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1']);

export function isLoopbackAddress(host: string): boolean {
  return LOOPBACK.has(host);
}

const ROUTE_RE = /^\/v1\/(host|client)\/([0-9a-f]{64})$/;

/** A short, one-way label for a routing id in logs. */
export function routeLabel(rendezvousHex: string): string {
  return createHash('sha256').update(rendezvousHex).digest('hex').slice(0, 8);
}

export function hashHostToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private readonly rate: number,
    private readonly burst: number,
    private readonly now: () => number,
  ) {
    this.tokens = burst;
    this.last = now();
  }
  take(): boolean {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

interface Peer {
  ws: WebSocket;
  alive: boolean;
  bucket: TokenBucket;
}

interface HostEntry extends Peer {
  route: string;
  clients: Map<number, Peer>;
}

export function startRelay(options: RelayOptions = {}): Promise<RunningRelay> {
  const host = options.host ?? '127.0.0.1';
  if (!isLoopbackAddress(host)) return Promise.reject(new Error(`The relay binds only to a loopback address in this version (refused: ${host}).`));
  const limits: RelayLimits = { ...RELAY_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const log: RelayLog = options.log ?? (() => {});
  const hosts = new Map<string, HostEntry>();
  const recentByAddress = new Map<string, number[]>();
  let nextConnection = 1;
  const stats: RelayStats = { hosts: 0, clients: 0, forwardedMessages: 0, forwardedBytes: 0, refused: 0 };

  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.maxMessageBytes, perMessageDeflate: false, clientTracking: true });

  const server: Server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('ok');
      return;
    }
    res.writeHead(404, { 'cache-control': 'no-store' });
    res.end();
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;

  const refuse = (socket: Duplex, status: number, reason: string, route?: string) => {
    stats.refused++;
    log('upgrade_refused', { status, reason, ...(route ? { route } : {}) });
    socket.write(`HTTP/1.1 ${status} ${status === 429 ? 'Too Many Requests' : status === 503 ? 'Service Unavailable' : status === 401 ? 'Unauthorized' : 'Not Found'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  const connectionCount = () => wss.clients.size;

  const addressAllowed = (address: string): boolean => {
    const t = now();
    const recent = (recentByAddress.get(address) ?? []).filter((at) => t - at < 60_000);
    if (recent.length >= limits.connectionsPerMinutePerAddress) {
      recentByAddress.set(address, recent);
      return false;
    }
    recent.push(t);
    recentByAddress.set(address, recent);
    return true;
  };

  const tokenAccepted = (req: IncomingMessage): boolean => {
    const hashes = options.hostTokenHashes ?? [];
    if (hashes.length === 0) return true;
    const given = req.headers['x-cortexchat-host-token'];
    if (typeof given !== 'string' || given.length === 0 || given.length > 256) return false;
    const digest = hashHostToken(given);
    return hashes.some((h) => h.length === digest.length && timingSafeEqual(h, digest));
  };

  /** Sends, or closes the connection when its unsent data has grown past the limit (bounded queue). */
  const deliver = (peer: Peer, data: Buffer, label: string): boolean => {
    if (peer.ws.readyState !== WebSocket.OPEN) return false;
    if (peer.ws.bufferedAmount + data.length > limits.maxBufferedBytes) {
      log('buffer_limit', { side: label });
      peer.ws.close(1013, 'backpressure');
      return false;
    }
    peer.ws.send(data, { binary: true });
    stats.forwardedMessages++;
    stats.forwardedBytes += data.length;
    return true;
  };

  const frame = (op: number, connection: number, payload?: Buffer): Buffer => {
    const header = Buffer.alloc(5);
    header.writeUInt8(op, 0);
    header.writeUInt32BE(connection, 1);
    return payload ? Buffer.concat([header, payload]) : header;
  };

  const asBuffer = (data: RawData): Buffer => (Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));

  const attachHost = (ws: WebSocket, rendezvousHex: string) => {
    const route = routeLabel(rendezvousHex);
    const previous = hosts.get(rendezvousHex);
    if (previous) {
      // The newest registration wins (a PC that restarted must not wait for its old connection to time out).
      log('host_replaced', { route });
      previous.ws.close(4409, 'replaced');
    }
    const entry: HostEntry = { ws, alive: true, bucket: new TokenBucket(limits.messagesPerSecond, limits.messageBurst, now), route, clients: new Map() };
    hosts.set(rendezvousHex, entry);
    stats.hosts = hosts.size;
    log('host_registered', { route });
    ws.on('pong', () => (entry.alive = true));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return ws.close(1003, 'binary only');
      if (!entry.bucket.take()) return ws.close(1008, 'rate limit');
      const buf = asBuffer(data);
      if (buf.length < 5) return ws.close(1002, 'bad frame');
      const op = buf.readUInt8(0);
      const connection = buf.readUInt32BE(1);
      const client = entry.clients.get(connection);
      if (!client) return; // already gone; the close notice is on its way
      if (op === RELAY_OP.data) deliver(client, buf.subarray(5), 'client');
      else if (op === RELAY_OP.close) client.ws.close(4000, 'closed by host');
      else ws.close(1002, 'bad op');
    });
    ws.on('close', () => {
      if (hosts.get(rendezvousHex) === entry) hosts.delete(rendezvousHex);
      for (const client of entry.clients.values()) client.ws.close(4502, 'host gone');
      entry.clients.clear();
      stats.hosts = hosts.size;
      log('host_closed', { route });
    });
    ws.on('error', () => ws.terminate());
  };

  const attachClient = (ws: WebSocket, entry: HostEntry) => {
    const connection = nextConnection++;
    if (nextConnection > 0xffffffff) nextConnection = 1;
    const peer: Peer = { ws, alive: true, bucket: new TokenBucket(limits.messagesPerSecond, limits.messageBurst, now) };
    entry.clients.set(connection, peer);
    stats.clients++;
    log('client_open', { route: entry.route, conn: connection });
    deliver(entry, frame(RELAY_OP.open, connection), 'host');
    ws.on('pong', () => (peer.alive = true));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return ws.close(1003, 'binary only');
      if (!peer.bucket.take()) return ws.close(1008, 'rate limit');
      deliver(entry, frame(RELAY_OP.data, connection, asBuffer(data)), 'host');
    });
    ws.on('close', (code) => {
      if (entry.clients.delete(connection)) {
        stats.clients--;
        deliver(entry, frame(RELAY_OP.close, connection), 'host');
      }
      log('client_closed', { route: entry.route, conn: connection, code });
    });
    ws.on('error', () => ws.terminate());
    return peer;
  };

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const address = req.socket.remoteAddress ?? 'unknown';
    const match = ROUTE_RE.exec((req.url ?? '').split('?')[0] ?? '');
    if (!match) return refuse(socket, 404, 'unknown path');
    const [, side, rendezvousHex] = match as unknown as [string, 'host' | 'client', string];
    const route = routeLabel(rendezvousHex);
    if (!addressAllowed(address)) return refuse(socket, 429, 'connection rate', route);
    if (connectionCount() >= limits.maxConnections) return refuse(socket, 503, 'relay full', route);
    if (side === 'host') {
      if (!tokenAccepted(req)) return refuse(socket, 401, 'host token', route);
      if (!hosts.has(rendezvousHex) && hosts.size >= limits.maxHosts) return refuse(socket, 503, 'too many hosts', route);
      wss.handleUpgrade(req, socket, head, (ws) => attachHost(ws, rendezvousHex));
      return;
    }
    const entry = hosts.get(rendezvousHex);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) return refuse(socket, 503, 'host offline', route);
    if (entry.clients.size >= limits.maxClientsPerHost) return refuse(socket, 503, 'too many devices', route);
    wss.handleUpgrade(req, socket, head, (ws) => attachClient(ws, entry));
  });

  const heartbeat = setInterval(() => {
    const peers: Peer[] = [];
    for (const entry of hosts.values()) {
      peers.push(entry, ...entry.clients.values());
    }
    for (const peer of peers) {
      if (!peer.alive) {
        peer.ws.terminate();
        continue;
      }
      peer.alive = false;
      try {
        peer.ws.ping();
      } catch {
        peer.ws.terminate();
      }
    }
  }, limits.heartbeatMs);
  heartbeat.unref();

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const hostPart = host.includes(':') ? `[${host}]` : host;
      log('relay_listening', { port });
      resolve({
        port,
        host,
        url: `ws://${hostPart}:${port}`,
        stats: () => ({ ...stats }),
        close: () =>
          new Promise<void>((done) => {
            clearInterval(heartbeat);
            for (const ws of wss.clients) ws.terminate();
            wss.close();
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
