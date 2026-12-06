/**
 * Fixed limits of the remote protocol (Phase 8A). Each one is enforced in
 * code, at both ends of an encrypted session or in the relay, and tested.
 * They are far below the limits of the Noise library this package uses
 * (65,535-byte messages, a 32-bit message counter).
 */
export interface SessionLimits {
  readonly maxPlaintextBytes: number;
  readonly renewAfterFrames: number;
  readonly maxFrames: number;
  readonly renewAfterMs: number;
  readonly maxAgeMs: number;
  readonly idleMs: number;
  readonly handshakeMs: number;
  readonly maxInFlight: number;
  readonly streamWindow: number;
  readonly creditStallMs: number;
  readonly sessionWindowBytes: number;
}

export interface RelayLimits {
  readonly maxMessageBytes: number;
  readonly maxHosts: number;
  readonly maxClientsPerHost: number;
  readonly maxConnections: number;
  readonly messagesPerSecond: number;
  readonly messageBurst: number;
  readonly connectionsPerMinutePerAddress: number;
  readonly maxBufferedBytes: number;
  readonly heartbeatMs: number;
}

export const SESSION_LIMITS: SessionLimits = Object.freeze({
  /** Largest plaintext in one encrypted frame. */
  maxPlaintextBytes: 60_000,
  /** After this many frames in either direction the host asks for a new handshake (fresh keys). */
  renewAfterFrames: 9_000,
  /** The session is closed at this many frames, renewed or not. */
  maxFrames: 10_000,
  /** The host asks for a new handshake after this long. */
  renewAfterMs: 30 * 60_000,
  /** The session is closed at this age, renewed or not. */
  maxAgeMs: 35 * 60_000,
  /** Closed after this long without a request from the device. */
  idleMs: 15 * 60_000,
  /** A handshake must complete within this time. */
  handshakeMs: 10_000,
  /** Requests running at the same time in one session. */
  maxInFlight: 4,
  /** Stream chunks the host may send ahead of the device's acknowledgements. */
  streamWindow: 32,
  /** A stream whose device stops acknowledging is cancelled after this long. */
  creditStallMs: 60_000,
  /**
   * Bytes of stream chunks the host may send ahead of the device's acknowledgements, across all
   * streams of a session. Kept well below the relay's per-connection buffer (RELAY_LIMITS.maxBufferedBytes)
   * so that a slow device is slowed down, not cut off by the relay.
   */
  sessionWindowBytes: 512 * 1024,
});

export const PAIRING_LIMITS = Object.freeze({
  /** A pairing code is valid this long. */
  offerTtlMs: 5 * 60_000,
  /** The owner must approve at the PC within this time after the handshake. */
  approvalMs: 2 * 60_000,
  /** Device names are cut to this length. */
  maxNameLength: 60,
});

export const RELAY_LIMITS: RelayLimits = Object.freeze({
  /** Largest WebSocket message: one encrypted frame plus routing header. */
  maxMessageBytes: 66 * 1024,
  maxHosts: 32,
  maxClientsPerHost: 16,
  maxConnections: 256,
  /** Messages per second per connection (token bucket), and its burst. */
  messagesPerSecond: 200,
  messageBurst: 400,
  /** New connections per minute from one address. */
  connectionsPerMinutePerAddress: 120,
  /** A connection whose unsent data exceeds this is closed (the relay never queues without bound). */
  maxBufferedBytes: 1024 * 1024,
  /** WebSocket ping interval; a connection that misses one pong is closed. */
  heartbeatMs: 25_000,
});

