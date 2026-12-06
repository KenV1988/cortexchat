import Noise from 'noise-handshake';
import CipherState from 'noise-handshake/cipher.js';
import sodium from 'sodium-universal';
import { equalBytes, labelledHash, type StaticKeypair } from './keys.js';
import { SESSION_LIMITS, type SessionLimits } from './limits.js';

/**
 * The encrypted channel between a device and the PC, end to end through the
 * relay. The handshakes are the Noise Protocol Framework as implemented by
 * `noise-handshake` (Holepunch), suite 25519 / ChaChaPoly / BLAKE2b, on
 * libsodium. This module only sequences the library's handshake, binds
 * context into the prologue, pins identities and frames the transport
 * messages; it constructs no cryptographic primitive.
 *
 *  - Pairing:  Noise XXpsk0. The 32-byte random secret from the QR code is
 *    the PSK; the device checks that the PC's static key equals the one in
 *    the QR code. A six-digit code derived from the handshake hash is shown
 *    on both screens for the owner to compare; it is a check, not the secret.
 *  - Session:  Noise IK. The device knows the PC's static key from pairing;
 *    the PC identifies the device by its static key and looks it up in its
 *    own records — nothing the device says about itself is trusted.
 *
 * Transport frames carry a cleartext header (version, sequence number) that
 * is authenticated as associated data. The sequence number must equal the
 * receiver's counter: a replayed, reordered, dropped or modified frame fails
 * and closes the channel. Keys are overwritten when the channel closes.
 */

export type HandshakeKind = 'pair' | 'session';

/** First byte of the first message on a new connection: which handshake follows. */
export const KIND_BYTE: Record<HandshakeKind, number> = Object.freeze({ pair: 0x70, session: 0x73 });

export class HandshakeError extends Error {}
export class ChannelError extends Error {}

const PROTOCOL_LABEL = 'cortexchat/remote/v1';
const FRAME_VERSION = 1;
const HEADER_BYTES = 5;
const TAG_BYTES = 16;

/** Binds the protocol version, the kind of handshake and the PC's relay address into the handshake. */
export function prologue(kind: HandshakeKind, rendezvousId: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`${PROTOCOL_LABEL}/${kind}/`, 'utf8'), rendezvousId]);
}

/** The six-digit comparison code for a pairing, derived from the authenticated handshake hash. */
export function deriveSas(handshakeHash: Buffer): string {
  const bytes = labelledHash(`${PROTOCOL_LABEL}/pairing-sas`, handshakeHash, 8);
  const value = bytes.readBigUInt64BE(0) % 1_000_000n;
  return value.toString().padStart(6, '0');
}

export interface HandshakeResult {
  channel: SecureChannel;
  /** The other side's static public key, authenticated by the handshake. */
  remoteStatic: Buffer;
  /** Six-digit comparison code (meaningful for pairing). */
  sas: string;
}

/**
 * One handshake, either side. The caller alternates `write` and `read` in
 * the order of the pattern; any failure throws `HandshakeError` and the
 * handshake must be discarded.
 */
export class Handshake {
  private readonly noise: Noise;
  private failed = false;

  private constructor(
    readonly kind: HandshakeKind,
    readonly initiator: boolean,
    keys: StaticKeypair,
    rendezvousId: Buffer,
    private readonly expectedRemote: Buffer | undefined,
    psk: Buffer | undefined,
    private readonly limits: SessionLimits,
    private readonly now: () => number,
  ) {
    const pattern = kind === 'pair' ? 'XXpsk0' : 'IK';
    if (kind === 'pair' && (!psk || psk.length !== 32)) throw new HandshakeError('pairing needs a 32-byte secret');
    // The library keeps a reference to the key pair; give it a copy so destroying it never touches the caller's.
    const own = { publicKey: Buffer.from(keys.publicKey), secretKey: Buffer.from(keys.secretKey) };
    this.noise = new Noise(pattern, initiator, own, psk ? { psk: Buffer.from(psk) } : {});
    try {
      // IK: the initiator (device) knows the responder's (PC's) static key in advance.
      this.noise.initialise(prologue(kind, rendezvousId), kind === 'session' && initiator ? expectedRemote : undefined);
    } catch (error) {
      throw new HandshakeError(`handshake could not start: ${(error as Error).message}`);
    }
  }

  /** Device side of pairing: XXpsk0 with the QR secret; the PC must prove the key from the QR code. */
  static devicePairing(rendezvousId: Buffer, deviceKeys: StaticKeypair, pcPublicKey: Buffer, secret: Buffer, limits = SESSION_LIMITS, now = Date.now): Handshake {
    return new Handshake('pair', true, deviceKeys, rendezvousId, pcPublicKey, secret, limits, now);
  }

  /** Device side of a session: IK to the pinned PC key. */
  static deviceSession(rendezvousId: Buffer, deviceKeys: StaticKeypair, pcPublicKey: Buffer, limits = SESSION_LIMITS, now = Date.now): Handshake {
    return new Handshake('session', true, deviceKeys, rendezvousId, pcPublicKey, undefined, limits, now);
  }

  static hostPairing(rendezvousId: Buffer, pcKeys: StaticKeypair, secret: Buffer, limits = SESSION_LIMITS, now = Date.now): Handshake {
    return new Handshake('pair', false, pcKeys, rendezvousId, undefined, secret, limits, now);
  }

  static hostSession(rendezvousId: Buffer, pcKeys: StaticKeypair, limits = SESSION_LIMITS, now = Date.now): Handshake {
    return new Handshake('session', false, pcKeys, rendezvousId, undefined, undefined, limits, now);
  }

  get complete(): boolean {
    return this.noise.complete;
  }

  /** The other side's static key once the handshake has carried it (IK responder: after the first message). */
  get remoteStatic(): Buffer | null {
    return this.noise.rs ? Buffer.from(this.noise.rs) : null;
  }

  write(): Buffer {
    this.assertUsable();
    try {
      return this.noise.send(Buffer.alloc(0));
    } catch (error) {
      this.fail();
      throw new HandshakeError(`handshake message could not be written: ${(error as Error).message}`);
    }
  }

  read(message: Buffer): void {
    this.assertUsable();
    try {
      const payload = this.noise.recv(message);
      // Handshake payloads are always empty in this protocol.
      if (payload.length !== 0) throw new Error('unexpected handshake payload');
    } catch (error) {
      this.fail();
      throw new HandshakeError(`handshake message rejected: ${(error as Error).message}`);
    }
    // Pairing: as soon as the PC's static key arrives, it must be the one from the QR code.
    if (this.kind === 'pair' && this.initiator && this.noise.rs && !equalBytes(Buffer.from(this.noise.rs), this.expectedRemote)) {
      this.fail();
      throw new HandshakeError('the PC presented a different key than the pairing code names');
    }
  }

  /** The channel, once complete. The handshake state is discarded. */
  finish(): HandshakeResult {
    this.assertUsable();
    if (!this.noise.complete || !this.noise.tx || !this.noise.rx || !this.noise.hash || !this.noise.rs) throw new HandshakeError('handshake not complete');
    const remoteStatic = Buffer.from(this.noise.rs);
    if (this.kind === 'session' && this.initiator && !equalBytes(remoteStatic, this.expectedRemote)) {
      this.fail();
      throw new HandshakeError('the PC key does not match the pinned key');
    }
    const hash = Buffer.from(this.noise.hash);
    const channel = new SecureChannel(Buffer.from(this.noise.tx), Buffer.from(this.noise.rx), hash, remoteStatic, this.limits, this.now);
    const sas = deriveSas(hash);
    this.destroy();
    return { channel, remoteStatic, sas };
  }

  /** Overwrites everything secret the handshake still holds. */
  destroy(): void {
    for (const buf of [this.noise.tx, this.noise.rx, this.noise.s?.secretKey]) if (buf) sodium.sodium_memzero(buf);
    this.failed = true;
  }

  private fail(): void {
    this.destroy();
  }

  private assertUsable(): void {
    if (this.failed) throw new HandshakeError('handshake already failed or finished');
  }
}

/** Ordered, authenticated, encrypted frames carrying JSON messages. */
export class SecureChannel {
  private readonly tx: CipherState;
  private readonly rx: CipherState;
  private sentFrames = 0;
  private receivedFrames = 0;
  private destroyed = false;
  readonly createdAt: number;

  constructor(
    txKey: Buffer,
    rxKey: Buffer,
    readonly handshakeHash: Buffer,
    readonly remoteStatic: Buffer,
    private readonly limits: SessionLimits = SESSION_LIMITS,
    private readonly now: () => number = Date.now,
  ) {
    this.tx = new CipherState(txKey);
    this.rx = new CipherState(rxKey);
    this.createdAt = now();
  }

  get closed(): boolean {
    return this.destroyed;
  }

  get frames(): { sent: number; received: number } {
    return { sent: this.sentFrames, received: this.receivedFrames };
  }

  /** Time for a fresh handshake: new keys (and new forward secrecy). */
  shouldRenew(): boolean {
    return Math.max(this.sentFrames, this.receivedFrames) >= this.limits.renewAfterFrames || this.now() - this.createdAt >= this.limits.renewAfterMs;
  }

  /** The channel must not be used any more. */
  expired(): boolean {
    return Math.max(this.sentFrames, this.receivedFrames) >= this.limits.maxFrames || this.now() - this.createdAt >= this.limits.maxAgeMs;
  }

  seal(message: unknown): Buffer {
    if (this.destroyed) throw new ChannelError('channel closed');
    if (this.expired()) {
      this.destroy();
      throw new ChannelError('session expired');
    }
    const plaintext = Buffer.from(JSON.stringify(message), 'utf8');
    if (plaintext.length > this.limits.maxPlaintextBytes) throw new ChannelError('message too large');
    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt8(FRAME_VERSION, 0);
    header.writeUInt32BE(this.sentFrames, 1);
    const ciphertext = this.tx.encrypt(plaintext, header);
    this.sentFrames++;
    return Buffer.concat([header, ciphertext]);
  }

  /** Decrypts the next frame. Anything wrong closes the channel for good. */
  open(frame: Buffer): unknown {
    if (this.destroyed) throw new ChannelError('channel closed');
    try {
      if (this.expired()) throw new ChannelError('session expired');
      if (frame.length < HEADER_BYTES + TAG_BYTES || frame.length > HEADER_BYTES + this.limits.maxPlaintextBytes + TAG_BYTES) throw new ChannelError('frame size out of bounds');
      if (frame.readUInt8(0) !== FRAME_VERSION) throw new ChannelError('unknown frame version');
      if (frame.readUInt32BE(1) !== this.receivedFrames) throw new ChannelError('frame out of sequence (replayed, reordered or dropped)');
      let plaintext: Buffer;
      try {
        plaintext = this.rx.decrypt(frame.subarray(HEADER_BYTES), frame.subarray(0, HEADER_BYTES));
      } catch {
        throw new ChannelError('frame failed authentication');
      }
      this.receivedFrames++;
      try {
        return JSON.parse(plaintext.toString('utf8')) as unknown;
      } catch {
        throw new ChannelError('frame is not a message');
      }
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  /** Overwrites both keys. Idempotent. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.tx._clear();
    this.rx._clear();
  }
}
