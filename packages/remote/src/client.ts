import { WebSocket, type RawData } from 'ws';
import type { StaticKeypair } from './keys.js';
import { RELAY_LIMITS, SESSION_LIMITS, type SessionLimits } from './limits.js';
import { hostMessageSchema, type ClientKind, type ClientMessage } from './messages.js';
import type { PairingOffer } from './pairing.js';
import { Handshake, KIND_BYTE, type SecureChannel } from './secure.js';

/**
 * The device side of the protocol in Node: used by the simulated devices of
 * the acceptance tests and as the reference for the native clients
 * (Phase 8C/8D), which must implement the same steps with their bundled
 * code. It is not a mobile application.
 */

export class RemoteRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: RELAY_LIMITS.maxMessageBytes, handshakeTimeout: 10_000 });
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => reject(new RemoteRequestError('relay_refused', `relay refused (${res.statusCode})`)));
    ws.once('error', (error) => reject(error));
  });
}

const toBuffer = (data: RawData): Buffer => (Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));

/** Reads binary messages in order, one at a time. */
class Inbox {
  private queue: Buffer[] = [];
  private waiter: { resolve: (b: Buffer) => void; reject: (e: Error) => void } | null = null;
  private ended: Error | null = null;
  constructor(ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const buf = toBuffer(data);
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w.resolve(buf);
      } else this.queue.push(buf);
    });
    ws.on('close', (code, reason) => this.end(new RemoteRequestError('closed', `connection closed (${code}${reason.length ? ` ${reason.toString()}` : ''})`)));
  }
  end(error: Error): void {
    this.ended ??= error;
    this.waiter?.reject(error);
    this.waiter = null;
  }
  next(timeoutMs: number): Promise<Buffer> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.ended) return Promise.reject(this.ended);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new RemoteRequestError('timeout', 'no answer from the PC'));
      }, timeoutMs);
      this.waiter = {
        resolve: (b) => {
          clearTimeout(timer);
          resolve(b);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
  }
}

export interface PairResult {
  deviceId: string;
  sas: string;
}

/**
 * Pairs this device with the PC named by a QR offer. `onSas` receives the
 * six-digit code to compare with the PC's screen before the owner approves.
 */
export async function pairDevice(
  offer: PairingOffer,
  deviceKeys: StaticKeypair,
  options: { name: string; kind: ClientKind; onSas?: (sas: string) => void; approvalTimeoutMs?: number; now?: () => number },
): Promise<PairResult> {
  if ((options.now ?? Date.now)() >= offer.expiresAt) throw new RemoteRequestError('expired', 'the pairing code has expired');
  const ws = await openSocket(`${offer.relayUrl.replace(/\/+$/, '')}/v1/client/${offer.rendezvousId.toString('hex')}`);
  const inbox = new Inbox(ws);
  const hs = Handshake.devicePairing(offer.rendezvousId, deviceKeys, offer.pcPublicKey, offer.secret);
  try {
    ws.send(Buffer.concat([Buffer.from([KIND_BYTE.pair]), hs.write()]));
    hs.read(await inbox.next(SESSION_LIMITS.handshakeMs));
    ws.send(hs.write());
    const { channel, sas } = hs.finish();
    options.onSas?.(sas);
    ws.send(channel.seal({ t: 'pair', name: options.name, kind: options.kind } satisfies ClientMessage));
    for (;;) {
      const message = hostMessageSchema.parse(channel.open(await inbox.next(options.approvalTimeoutMs ?? 3 * 60_000)));
      if (message.t === 'pair_wait') continue;
      channel.destroy();
      if (message.t === 'pair_ok') return { deviceId: message.deviceId, sas };
      throw new RemoteRequestError('pair_refused', 'the PC did not approve this device');
    }
  } finally {
    hs.destroy();
    ws.close();
  }
}

interface Pending {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  onChunk?: (data: unknown) => void;
  received: number;
}

export interface SessionOptions {
  relayUrl: string;
  rendezvousId: Buffer;
  pcPublicKey: Buffer;
  deviceKeys: StaticKeypair;
  limits?: Partial<SessionLimits>;
  /** Test hook: every raw message this device sends and receives (to inspect what travels through the relay). */
  tap?: (direction: 'out' | 'in', bytes: Buffer) => void;
  /** Test hook: false stops acknowledging stream chunks (to prove the PC waits instead of queueing). */
  autoCredit?: boolean;
}

/** One encrypted session (Noise IK) with the PC. */
export class RemoteSession {
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private closedReason: string | null = null;
  renewRequested = false;

  private constructor(
    private readonly ws: WebSocket,
    private readonly channel: SecureChannel,
    private readonly tap?: SessionOptions['tap'],
    private readonly autoCredit = true,
  ) {
    ws.removeAllListeners('message');
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const buf = toBuffer(data);
      this.tap?.('in', buf);
      this.onFrame(buf);
    });
    ws.on('close', () => this.shutdown('closed'));
  }

  static async connect(options: SessionOptions): Promise<RemoteSession> {
    const limits = { ...SESSION_LIMITS, ...options.limits };
    const ws = await openSocket(`${options.relayUrl.replace(/\/+$/, '')}/v1/client/${options.rendezvousId.toString('hex')}`);
    const inbox = new Inbox(ws);
    const hs = Handshake.deviceSession(options.rendezvousId, options.deviceKeys, options.pcPublicKey, limits);
    try {
      const first = Buffer.concat([Buffer.from([KIND_BYTE.session]), hs.write()]);
      options.tap?.('out', first);
      ws.send(first);
      const reply = await inbox.next(limits.handshakeMs);
      options.tap?.('in', reply);
      hs.read(reply);
      const { channel } = hs.finish();
      return new RemoteSession(ws, channel, options.tap, options.autoCredit ?? true);
    } catch (error) {
      hs.destroy();
      ws.terminate();
      throw error instanceof RemoteRequestError ? error : new RemoteRequestError('handshake_failed', (error as Error).message);
    }
  }

  get closed(): string | null {
    return this.closedReason;
  }

  /** Sends one request; `onChunk` receives streamed parts before the result. */
  request(op: string, args?: unknown, options: { onChunk?: (data: unknown) => void; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
    if (this.closedReason) return Promise.reject(new RemoteRequestError('closed', `session closed (${this.closedReason})`));
    const id = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(() => reject(new RemoteRequestError('timeout', 'no answer from the PC'))), options.timeoutMs ?? 60_000);
      const finish = (fn: () => void) => {
        clearTimeout(timer);
        this.pending.delete(id);
        fn();
      };
      this.pending.set(id, {
        resolve: (d) => finish(() => resolve(d)),
        reject: (e) => finish(() => reject(e)),
        ...(options.onChunk ? { onChunk: options.onChunk } : {}),
        received: 0,
      });
      options.signal?.addEventListener('abort', () => this.sendMessage({ t: 'cancel', id }), { once: true });
      this.sendMessage({ t: 'req', id, op, ...(args !== undefined ? { args } : {}) });
    });
  }

  ping(): void {
    this.sendMessage({ t: 'ping' });
  }

  close(): void {
    this.shutdown('closed by device');
    this.ws.close(1000);
  }

  /** Test hook: send raw bytes as if from this device (to prove the PC rejects them). */
  sendRaw(bytes: Buffer): void {
    this.ws.send(bytes);
  }

  /** Test hook: seal a message without sending it. */
  sealForTest(message: unknown): Buffer {
    return this.channel.seal(message);
  }

  private sendMessage(message: ClientMessage): void {
    if (this.closedReason) return;
    try {
      const frame = this.channel.seal(message);
      this.tap?.('out', frame);
      this.ws.send(frame);
    } catch (error) {
      this.shutdown((error as Error).message);
      this.ws.close();
    }
  }

  private onFrame(buf: Buffer): void {
    let parsed;
    try {
      parsed = hostMessageSchema.parse(this.channel.open(buf));
    } catch {
      this.shutdown('invalid frame from the PC');
      this.ws.close();
      return;
    }
    switch (parsed.t) {
      case 'chunk': {
        const p = this.pending.get(parsed.id);
        if (!p) return;
        p.onChunk?.(parsed.data);
        p.received++;
        // Acknowledge in batches: the PC may run ahead by a window of chunks.
        if (this.autoCredit && p.received % 8 === 0) this.sendMessage({ t: 'credit', id: parsed.id, n: 8 });
        return;
      }
      case 'res': {
        const p = this.pending.get(parsed.id);
        if (!p) return;
        if (parsed.ok) p.resolve(parsed.data);
        else p.reject(new RemoteRequestError(parsed.error.code, parsed.error.message));
        return;
      }
      case 'renew':
        this.renewRequested = true;
        return;
      case 'bye':
        this.shutdown(parsed.reason);
        return;
      default:
        return;
    }
  }

  private shutdown(reason: string): void {
    if (this.closedReason) return;
    this.closedReason = reason;
    this.channel.destroy();
    for (const p of [...this.pending.values()]) p.reject(new RemoteRequestError('closed', `session closed (${reason})`));
    this.pending.clear();
  }
}

/**
 * A paired device that keeps a session open: it reconnects (new handshake,
 * new keys) when the session was renewed, expired or the link dropped, but
 * never retries a request on its own — a request whose session ended is
 * reported as failed and the user decides.
 */
export class RemoteDevice {
  private session: RemoteSession | null = null;
  constructor(private readonly options: SessionOptions) {}

  async current(): Promise<RemoteSession> {
    if (this.session && !this.session.closed && !this.session.renewRequested) return this.session;
    this.session?.close();
    this.session = await RemoteSession.connect(this.options);
    return this.session;
  }

  async request(op: string, args?: unknown, options?: Parameters<RemoteSession['request']>[2]): Promise<unknown> {
    return (await this.current()).request(op, args, options);
  }

  close(): void {
    this.session?.close();
    this.session = null;
  }
}
