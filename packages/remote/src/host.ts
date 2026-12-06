import { WebSocket, type RawData } from 'ws';
import type { StaticKeypair } from './keys.js';
import { PAIRING_LIMITS, RELAY_LIMITS, SESSION_LIMITS, type SessionLimits } from './limits.js';
import { clientMessageSchema, RemoteError, ERROR_CODES, type ClientKind, type ErrorCode, type HostMessage } from './messages.js';
import { RELAY_OP, type RelayLog } from './relay.js';
import { Handshake, KIND_BYTE, type HandshakeKind, type SecureChannel } from './secure.js';

/**
 * The PC side ("desktop connector"): one outbound WebSocket to the relay,
 * reconnected with backoff, and one encrypted session per device connection
 * routed through it. The PC never listens on a port for this.
 *
 * Who a device is comes only from the static key that completed its
 * handshake, looked up by `authorize` in the PC's own records — on the
 * handshake, again on every request, and again before every streamed chunk,
 * so a revoked or narrowed device loses access at the next step of whatever
 * it is doing. Requests reach only `dispatch`, which the application
 * implements as an allowlist; there is no path to the local HTTP API.
 */

export interface Authorized {
  deviceId: string;
}

export interface DispatchContext<A extends Authorized = Authorized> {
  /** The device as the PC's records describe it now. */
  auth: A;
  op: string;
  args: unknown;
  /** Fires on cancel, disconnect, revocation, or switch-off. */
  signal: AbortSignal;
  /** Sends one stream chunk; waits for the device's acknowledgements (backpressure) and re-authorizes first. */
  emit(data: unknown): Promise<void>;
}

export interface PairingClaim {
  offerId: string;
  secret: Buffer;
}

export interface PairingHooks {
  /** Locks the open offer for one handshake; null when there is none or one is already in progress. */
  claim(): PairingClaim | null;
  /** The handshake failed before the secret was proven: unlock the offer. */
  release(offerId: string): void;
  /** The device proved the secret: the offer can never be used again. */
  consume(offerId: string): void;
  /** Ask the owner at the PC. Resolves with the new device id, or null when refused, expired or cancelled. */
  requestApproval(input: { offerId: string; deviceKey: Buffer; name: string; kind: ClientKind; sas: string; signal: AbortSignal }): Promise<{ deviceId: string } | null>;
}

export interface HostOptions<A extends Authorized = Authorized> {
  /** ws://127.0.0.1:<port> in this version. */
  relayUrl: string;
  rendezvousId: Buffer;
  keys: StaticKeypair;
  hostToken?: string;
  authorize(deviceKey: Buffer): A | null;
  dispatch(context: DispatchContext<A>): Promise<unknown>;
  pairing?: PairingHooks;
  log?: RelayLog;
  limits?: Partial<SessionLimits>;
  now?: () => number;
  reconnect?: { minMs?: number; maxMs?: number };
  /** How long the owner has to approve a pairing at the PC. */
  approvalMs?: number;
  /** Called whenever sessions open or close (for the status in Settings). */
  onChange?(): void;
}

export type HostState = 'stopped' | 'connecting' | 'connected' | 'waiting';

export interface SessionInfo {
  deviceId: string;
  openedAt: number;
  lastActivityAt: number;
  inFlight: number;
  framesSent: number;
  framesReceived: number;
}

export interface HostStatus {
  state: HostState;
  since: number;
  lastError: string | null;
  reconnects: number;
  sessions: SessionInfo[];
  pairingInProgress: boolean;
}

interface RequestState {
  controller: AbortController;
  credit: number;
  wake: (() => void) | null;
  /** Sizes of the chunks sent and not yet acknowledged, oldest first. */
  unacked: number[];
}

interface Conn {
  id: number;
  phase: 'first' | 'pair_handshake' | 'pair_request' | 'pair_wait' | 'session' | 'closed';
  openedAt: number;
  lastActivityAt: number;
  hs?: Handshake | undefined;
  kind?: HandshakeKind;
  channel?: SecureChannel;
  deviceKey?: Buffer;
  deviceId?: string;
  offerId?: string | undefined;
  offerConsumed?: boolean;
  pairAbort?: AbortController;
  renewSent: boolean;
  requests: Map<string, RequestState>;
  /** Bytes of stream chunks sent in this session and not yet acknowledged by the device. */
  unackedBytes: number;
}

const HOST_CLOSE_REASONS = new Set(['revoked', 'disabled', 'expired', 'idle', 'renew', 'stopped', 'error']);

export class RemoteHost<A extends Authorized = Authorized> {
  private ws: WebSocket | null = null;
  private state: HostState = 'stopped';
  private since: number;
  private lastError: string | null = null;
  private reconnects = 0;
  private attempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private readonly conns = new Map<number, Conn>();
  private readonly limits: SessionLimits;
  private readonly now: () => number;
  private readonly log: RelayLog;

  constructor(private readonly options: HostOptions<A>) {
    if (options.rendezvousId.length !== 32) throw new Error('rendezvous id must be 32 bytes');
    this.limits = { ...SESSION_LIMITS, ...options.limits };
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    this.since = this.now();
  }

  start(): void {
    if (this.state !== 'stopped') return;
    this.connect();
    this.sweepTimer = setInterval(() => this.sweep(), Math.min(5_000, this.limits.handshakeMs));
    this.sweepTimer.unref();
  }

  /** Closes every session (keys overwritten) and the relay connection. Nothing reconnects. */
  stop(): void {
    this.setState('stopped');
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.reconnectTimer = this.sweepTimer = this.stableTimer = null;
    this.terminateAll('stopped');
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'stopped');
  }

  status(): HostStatus {
    return {
      state: this.state,
      since: this.since,
      lastError: this.lastError,
      reconnects: this.reconnects,
      pairingInProgress: [...this.conns.values()].some((c) => c.phase.startsWith('pair')),
      sessions: [...this.conns.values()]
        .filter((c) => c.phase === 'session' && c.deviceId)
        .map((c) => ({ deviceId: c.deviceId!, openedAt: c.openedAt, lastActivityAt: c.lastActivityAt, inFlight: c.requests.size, framesSent: c.channel?.frames.sent ?? 0, framesReceived: c.channel?.frames.received ?? 0 })),
    };
  }

  /** Ends every session of one device at once: running requests are cancelled, keys overwritten. */
  terminateDevice(deviceId: string, reason: 'revoked' | 'disabled' | 'expired' = 'revoked'): number {
    let n = 0;
    for (const conn of [...this.conns.values()]) {
      if (conn.deviceId === deviceId) {
        this.closeConn(conn, reason, true);
        n++;
      }
    }
    return n;
  }

  terminateAll(reason: 'revoked' | 'disabled' | 'stopped' = 'stopped'): void {
    for (const conn of [...this.conns.values()]) this.closeConn(conn, reason, true);
  }

  // ---------------------------------------------------------------- relay link

  private connect(): void {
    this.setState('connecting');
    const url = `${this.options.relayUrl.replace(/\/+$/, '')}/v1/host/${this.options.rendezvousId.toString('hex')}`;
    const ws = new WebSocket(url, {
      perMessageDeflate: false,
      maxPayload: RELAY_LIMITS.maxMessageBytes,
      handshakeTimeout: 10_000,
      ...(this.options.hostToken ? { headers: { 'x-cortexchat-host-token': this.options.hostToken } } : {}),
    });
    this.ws = ws;
    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.setState('connected');
      this.lastError = null;
      this.log('connector_connected');
      // The backoff resets only after the link has stayed up for a while.
      this.stableTimer = setTimeout(() => (this.attempt = 0), 30_000);
      this.stableTimer.unref();
    });
    ws.on('message', (data: RawData, isBinary) => {
      if (this.ws !== ws || !isBinary) return;
      this.onRelayFrame(Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));
    });
    ws.on('unexpected-response', (_req, res) => {
      this.lastError = `relay refused (${res.statusCode ?? 'unknown'})`;
    });
    ws.on('error', (error) => {
      this.lastError ??= error.message.slice(0, 120);
    });
    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stableTimer) clearTimeout(this.stableTimer);
      // Without the relay link no session can continue: end them all, keys overwritten.
      for (const conn of [...this.conns.values()]) this.closeConn(conn, 'error', false);
      if (code === 4409) this.lastError = 'another connection registered this address';
      this.log('connector_disconnected', { code });
      if (this.state !== 'stopped') this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    this.setState('waiting');
    const min = this.options.reconnect?.minMs ?? 500;
    const max = this.options.reconnect?.maxMs ?? 30_000;
    const base = Math.min(max, min * 2 ** this.attempt);
    const delay = Math.round(base / 2 + Math.random() * (base / 2));
    this.attempt++;
    this.reconnects++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.state !== 'stopped') this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private setState(state: HostState): void {
    if (this.state === state) return;
    this.state = state;
    this.since = this.now();
    this.options.onChange?.();
  }

  private toRelay(op: number, connId: number, payload?: Buffer): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const header = Buffer.alloc(5);
    header.writeUInt8(op, 0);
    header.writeUInt32BE(connId, 1);
    ws.send(payload ? Buffer.concat([header, payload]) : header, { binary: true });
  }

  private onRelayFrame(buf: Buffer): void {
    if (buf.length < 5) return;
    const op = buf.readUInt8(0);
    const id = buf.readUInt32BE(1);
    if (op === RELAY_OP.open) {
      const t = this.now();
      this.conns.set(id, { id, phase: 'first', openedAt: t, lastActivityAt: t, renewSent: false, requests: new Map(), unackedBytes: 0 });
      return;
    }
    const conn = this.conns.get(id);
    if (!conn) return;
    if (op === RELAY_OP.close) {
      this.closeConn(conn, 'error', false);
      return;
    }
    if (op !== RELAY_OP.data) return;
    try {
      this.onData(conn, buf.subarray(5));
    } catch (error) {
      this.log('session_error', { conn: id, phase: conn.phase, error: error instanceof Error ? error.constructor.name : 'error' });
      this.closeConn(conn, 'error', true);
    }
  }

  // ---------------------------------------------------------------- sessions

  private onData(conn: Conn, payload: Buffer): void {
    switch (conn.phase) {
      case 'first':
        return this.onFirst(conn, payload);
      case 'pair_handshake': {
        conn.hs!.read(payload);
        const { channel, remoteStatic, sas } = conn.hs!.finish();
        conn.hs = undefined;
        conn.channel = channel;
        conn.deviceKey = remoteStatic;
        conn.phase = 'pair_request';
        (conn as Conn & { sas?: string }).sas = sas;
        return;
      }
      case 'pair_request':
        return this.onPairRequest(conn, payload);
      case 'session':
        return this.onSessionFrame(conn, payload);
      default:
        // pair_wait: the device must not send anything while the owner decides.
        throw new Error('unexpected frame');
    }
  }

  private onFirst(conn: Conn, payload: Buffer): void {
    if (payload.length < 2) throw new Error('empty first message');
    const kindByte = payload.readUInt8(0);
    const message = payload.subarray(1);
    if (kindByte === KIND_BYTE.session) {
      conn.kind = 'session';
      const hs = Handshake.hostSession(this.options.rendezvousId, this.options.keys, this.limits, this.now);
      hs.read(message);
      const deviceKey = hs.remoteStatic!;
      const auth = this.options.authorize(deviceKey);
      if (!auth) {
        hs.destroy();
        this.log('session_refused', { conn: conn.id });
        this.closeConn(conn, 'error', true);
        return;
      }
      const reply = hs.write();
      const { channel } = hs.finish();
      conn.channel = channel;
      conn.deviceKey = deviceKey;
      conn.deviceId = auth.deviceId;
      conn.phase = 'session';
      this.toRelay(RELAY_OP.data, conn.id, reply);
      this.log('session_open', { conn: conn.id, device: auth.deviceId });
      this.options.onChange?.();
      return;
    }
    if (kindByte === KIND_BYTE.pair) {
      conn.kind = 'pair';
      const claim = this.options.pairing?.claim() ?? null;
      if (!claim) {
        this.log('pairing_refused', { conn: conn.id, reason: 'no_open_offer' });
        this.closeConn(conn, 'error', true);
        return;
      }
      conn.offerId = claim.offerId;
      const hs = Handshake.hostPairing(this.options.rendezvousId, this.options.keys, claim.secret, this.limits, this.now);
      try {
        hs.read(message);
      } catch (error) {
        // Wrong secret: the offer stays open for the real device.
        this.options.pairing!.release(claim.offerId);
        conn.offerId = undefined;
        this.log('pairing_refused', { conn: conn.id, reason: 'secret_not_proven' });
        throw error;
      }
      this.options.pairing!.consume(claim.offerId);
      conn.offerConsumed = true;
      conn.hs = hs;
      conn.phase = 'pair_handshake';
      this.toRelay(RELAY_OP.data, conn.id, hs.write());
      return;
    }
    throw new Error('unknown handshake kind');
  }

  private onPairRequest(conn: Conn, payload: Buffer): void {
    const parsed = clientMessageSchema.safeParse(conn.channel!.open(payload));
    if (!parsed.success || parsed.data.t !== 'pair') throw new Error('expected a pairing request');
    const { name, kind } = parsed.data;
    conn.phase = 'pair_wait';
    this.send(conn, { t: 'pair_wait' });
    const abort = new AbortController();
    conn.pairAbort = abort;
    const sas = (conn as Conn & { sas?: string }).sas!;
    this.log('pairing_awaiting_approval', { conn: conn.id });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.options.approvalMs ?? PAIRING_LIMITS.approvalMs);
      timer.unref();
    });
    Promise.race([this.options.pairing!.requestApproval({ offerId: conn.offerId!, deviceKey: conn.deviceKey!, name, kind, sas, signal: abort.signal }), timeout])
      .then((result) => {
        if (conn.phase === 'closed') return;
        if (result) {
          this.send(conn, { t: 'pair_ok', deviceId: result.deviceId });
          this.log('pairing_approved', { conn: conn.id });
        } else {
          this.send(conn, { t: 'pair_refused', reason: 'refused' });
          this.log('pairing_refused', { conn: conn.id, reason: 'owner_or_timeout' });
        }
        // A paired device opens a normal session next.
        this.closeConn(conn, 'stopped', false);
      })
      .catch(() => this.closeConn(conn, 'error', true))
      .finally(() => {
        clearTimeout(timer);
        abort.abort();
      });
  }

  private onSessionFrame(conn: Conn, payload: Buffer): void {
    const parsed = clientMessageSchema.safeParse(conn.channel!.open(payload));
    if (!parsed.success) throw new Error('malformed message');
    const message = parsed.data;
    switch (message.t) {
      case 'ping':
        this.send(conn, { t: 'pong' });
        break;
      case 'cancel':
        conn.requests.get(message.id)?.controller.abort(new RemoteError('cancelled'));
        break;
      case 'credit': {
        const request = conn.requests.get(message.id);
        if (request) {
          request.credit = Math.min(this.limits.streamWindow * 2, request.credit + message.n);
          for (const size of request.unacked.splice(0, message.n)) conn.unackedBytes -= size;
          // Acknowledged bytes free the session's byte window for every stream in it.
          for (const other of conn.requests.values()) other.wake?.();
        }
        break;
      }
      case 'req':
        conn.lastActivityAt = this.now();
        this.startRequest(conn, message.id, message.op, message.args);
        break;
      case 'pair':
        throw new Error('pairing request inside a session');
    }
    this.checkRenewal(conn);
  }

  /** Looks the device up again; ends the session if it is no longer allowed at all. */
  private reauthorize(conn: Conn): A | null {
    if (conn.phase !== 'session' || !conn.deviceKey) return null;
    const auth = this.options.authorize(conn.deviceKey);
    if (!auth || auth.deviceId !== conn.deviceId) {
      this.closeConn(conn, 'revoked', true);
      return null;
    }
    return auth;
  }

  private startRequest(conn: Conn, id: string, op: string, args: unknown): void {
    const fail = (code: ErrorCode) => this.send(conn, { t: 'res', id, ok: false, error: { code, message: ERROR_CODES[code] } });
    if (conn.requests.has(id)) throw new Error('duplicate request id');
    if (conn.renewSent) return fail('renew');
    if (conn.requests.size >= this.limits.maxInFlight) return fail('busy');
    const auth = this.reauthorize(conn);
    if (!auth) return;
    const state: RequestState = { controller: new AbortController(), credit: this.limits.streamWindow, wake: null, unacked: [] };
    conn.requests.set(id, state);
    const signal = state.controller.signal;
    const emit = async (data: unknown): Promise<void> => {
      // Upper bound of the encrypted frame (JSON envelope, tag, header): the byte window must
      // hold the relay's buffer for this device below its limit, whatever the chunk sizes are.
      const size = Buffer.byteLength(JSON.stringify(data ?? null)) + 128;
      for (;;) {
        if (signal.aborted) throw signal.reason ?? new RemoteError('cancelled');
        const fits = conn.unackedBytes === 0 || conn.unackedBytes + size <= this.limits.sessionWindowBytes;
        if (state.credit > 0 && fits) break;
        await new Promise<void>((resolve, reject) => {
          const stall = setTimeout(() => {
            state.controller.abort(new RemoteError('cancelled'));
            reject(new RemoteError('cancelled'));
          }, this.limits.creditStallMs);
          state.wake = () => {
            clearTimeout(stall);
            state.wake = null;
            resolve();
          };
          signal.addEventListener('abort', () => state.wake?.(), { once: true });
        });
      }
      // Authorization at the operation boundary: before every chunk.
      if (!this.reauthorize(conn)) throw new RemoteError('forbidden');
      state.credit--;
      state.unacked.push(size);
      conn.unackedBytes += size;
      this.send(conn, { t: 'chunk', id, data });
    };
    let settled = false;
    signal.addEventListener('abort', () => state.wake?.(), { once: true });
    this.options
      .dispatch({ auth, op, args, signal, emit })
      .then((data) => {
        settled = true;
        if (signal.aborted) throw signal.reason ?? new RemoteError('cancelled');
        // A result is sent only if the device is still allowed when it is ready.
        if (!this.reauthorize(conn)) return;
        this.send(conn, { t: 'res', id, ok: true, data: data ?? null });
      })
      .catch((error: unknown) => {
        if (conn.phase === 'closed') return;
        const code: ErrorCode = error instanceof RemoteError ? error.code : signal.aborted ? 'cancelled' : 'failed';
        if (!settled && !(error instanceof RemoteError)) this.log('request_failed', { conn: conn.id, op });
        fail(code);
      })
      .finally(() => {
        for (const size of state.unacked) conn.unackedBytes -= size;
        state.unacked = [];
        conn.requests.delete(id);
        for (const other of conn.requests.values()) other.wake?.();
        this.checkRenewal(conn);
      });
  }

  private checkRenewal(conn: Conn): void {
    if (conn.phase !== 'session' || !conn.channel) return;
    if (conn.channel.expired()) {
      this.closeConn(conn, 'expired', false);
      return;
    }
    if (conn.channel.shouldRenew() && !conn.renewSent) {
      conn.renewSent = true;
      this.send(conn, { t: 'renew' });
    }
    // Renewal asked for and nothing left running: close; the device reconnects with a fresh handshake.
    if (conn.renewSent && conn.requests.size === 0) this.closeConn(conn, 'renew', true);
  }

  private send(conn: Conn, message: HostMessage): void {
    if (conn.phase === 'closed' || !conn.channel || conn.channel.closed) return;
    let frame: Buffer;
    try {
      frame = conn.channel.seal(message);
    } catch {
      this.closeConn(conn, 'expired', false);
      return;
    }
    this.toRelay(RELAY_OP.data, conn.id, frame);
  }

  private closeConn(conn: Conn, reason: string, notify: boolean): void {
    if (conn.phase === 'closed') return;
    const wasSession = conn.phase === 'session';
    if (notify && conn.channel && !conn.channel.closed && HOST_CLOSE_REASONS.has(reason) && reason !== 'error') {
      try {
        this.toRelay(RELAY_OP.data, conn.id, conn.channel.seal({ t: 'bye', reason }));
      } catch {
        // expired channel: nothing more can be said
      }
    }
    conn.phase = 'closed';
    for (const request of conn.requests.values()) request.controller.abort(new RemoteError(reason === 'revoked' ? 'forbidden' : reason === 'disabled' ? 'disabled' : 'cancelled'));
    conn.requests.clear();
    conn.pairAbort?.abort();
    if (conn.offerId && !conn.offerConsumed) this.options.pairing?.release(conn.offerId);
    conn.hs?.destroy();
    conn.channel?.destroy();
    this.conns.delete(conn.id);
    this.toRelay(RELAY_OP.close, conn.id);
    if (wasSession) {
      this.log('session_closed', { conn: conn.id, reason, ...(conn.deviceId ? { device: conn.deviceId } : {}) });
      this.options.onChange?.();
    }
  }

  private sweep(): void {
    const t = this.now();
    for (const conn of [...this.conns.values()]) {
      if (conn.phase === 'first' || conn.phase === 'pair_handshake' || conn.phase === 'pair_request') {
        if (t - conn.openedAt > this.limits.handshakeMs) this.closeConn(conn, 'error', false);
      } else if (conn.phase === 'session') {
        if (conn.requests.size === 0 && t - conn.lastActivityAt > this.limits.idleMs) this.closeConn(conn, 'idle', true);
        else this.checkRenewal(conn);
      }
    }
  }
}
