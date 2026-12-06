import { randomUUID } from 'node:crypto';
import { fromBase64Url, KEY_BYTES, randomBytes, toBase64Url } from './keys.js';
import { PAIRING_LIMITS } from './limits.js';
import type { ClientKind } from './messages.js';
import type { PairingClaim, PairingHooks } from './host.js';

/**
 * Pairing offers: what the QR code on the PC carries, and the PC-side state
 * that makes each offer single-use, short-lived and one-at-a-time.
 *
 * The QR code holds the relay address, the PC's routing id, the PC's static
 * public key and a 32-byte random secret. The secret is the Noise PSK of the
 * pairing handshake (256 bits; the six-digit code is only a comparison).
 * A new device is created only after the owner approves it at the PC.
 */

export interface PairingOffer {
  relayUrl: string;
  rendezvousId: Buffer;
  pcPublicKey: Buffer;
  secret: Buffer;
  expiresAt: number;
}

const SCHEME = 'cortexchat-pair:';

export function encodeOffer(offer: PairingOffer): string {
  const params = new URLSearchParams({
    v: '1',
    r: offer.relayUrl,
    h: toBase64Url(offer.rendezvousId),
    k: toBase64Url(offer.pcPublicKey),
    s: toBase64Url(offer.secret),
    e: String(offer.expiresAt),
  });
  return `${SCHEME}?${params.toString()}`;
}

export function decodeOffer(text: string): PairingOffer {
  if (!text.startsWith(`${SCHEME}?`) || text.length > 1000) throw new Error('not a CortexChat pairing code');
  const params = new URLSearchParams(text.slice(SCHEME.length + 1));
  if (params.get('v') !== '1') throw new Error('unsupported pairing code version');
  const relayUrl = params.get('r') ?? '';
  if (!/^wss?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(relayUrl)) throw new Error('invalid relay address');
  const expiresAt = Number(params.get('e'));
  if (!Number.isSafeInteger(expiresAt)) throw new Error('invalid expiry');
  return {
    relayUrl,
    rendezvousId: fromBase64Url(params.get('h') ?? '', 32),
    pcPublicKey: fromBase64Url(params.get('k') ?? '', KEY_BYTES),
    secret: fromBase64Url(params.get('s') ?? '', 32),
    expiresAt,
  };
}

export interface PendingApproval {
  id: string;
  name: string;
  kind: ClientKind;
  sas: string;
  deviceKey: Buffer;
  createdAt: number;
}

export type OfferState = 'open' | 'in_progress' | 'awaiting_approval' | 'used' | 'expired' | 'cancelled';

interface OfferRecord {
  id: string;
  secret: Buffer;
  createdAt: number;
  expiresAt: number;
  locked: boolean;
  consumed: boolean;
  cancelled: boolean;
}

/** PC-side pairing state. One offer at a time; each is used at most once. */
export class PairingRegistry implements PairingHooks {
  private offer: OfferRecord | null = null;
  private pending: { approval: PendingApproval; resolve: (r: { deviceId: string } | null) => void } | null = null;
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: { now?: () => number; ttlMs?: number; onChange?: () => void } = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? PAIRING_LIMITS.offerTtlMs;
    this.onChange = options.onChange ?? (() => {});
  }

  private readonly onChange: () => void;

  /** Opens a new offer; any earlier one stops working. */
  createOffer(): { offerId: string; secret: Buffer; expiresAt: number } {
    this.cancel();
    const t = this.now();
    this.offer = { id: randomUUID(), secret: randomBytes(32), createdAt: t, expiresAt: t + this.ttlMs, locked: false, consumed: false, cancelled: false };
    this.onChange();
    return { offerId: this.offer.id, secret: Buffer.from(this.offer.secret), expiresAt: this.offer.expiresAt };
  }

  cancel(): void {
    if (this.offer) {
      this.offer.cancelled = true;
      this.offer.secret.fill(0);
    }
    this.pending?.resolve(null);
    this.pending = null;
    this.offer = null;
    this.onChange();
  }

  state(): { offerId: string; state: OfferState; expiresAt: number } | null {
    const o = this.offer;
    if (!o) return null;
    const state: OfferState = o.cancelled ? 'cancelled' : this.pending ? 'awaiting_approval' : o.consumed ? 'used' : this.now() >= o.expiresAt ? 'expired' : o.locked ? 'in_progress' : 'open';
    return { offerId: o.id, state, expiresAt: o.expiresAt };
  }

  pendingApproval(): Omit<PendingApproval, 'deviceKey'> | null {
    if (!this.pending) return null;
    const { deviceKey: _key, ...rest } = this.pending.approval;
    return rest;
  }

  claim(): PairingClaim | null {
    const o = this.offer;
    if (!o || o.cancelled || o.consumed || o.locked || this.now() >= o.expiresAt) return null;
    o.locked = true;
    return { offerId: o.id, secret: Buffer.from(o.secret) };
  }

  release(offerId: string): void {
    if (this.offer?.id === offerId && !this.offer.consumed) this.offer.locked = false;
  }

  consume(offerId: string): void {
    if (this.offer?.id !== offerId) return;
    this.offer.consumed = true;
    this.offer.secret.fill(0);
    this.onChange();
  }

  requestApproval(input: { offerId: string; deviceKey: Buffer; name: string; kind: ClientKind; sas: string; signal: AbortSignal }): Promise<{ deviceId: string } | null> {
    if (this.offer?.id !== input.offerId || this.pending) return Promise.resolve(null);
    return new Promise((resolve) => {
      const approval: PendingApproval = { id: randomUUID(), name: input.name, kind: input.kind, sas: input.sas, deviceKey: Buffer.from(input.deviceKey), createdAt: this.now() };
      const finish = (result: { deviceId: string } | null) => {
        if (this.pending?.approval.id !== approval.id) return;
        this.pending = null;
        if (this.offer?.id === input.offerId) this.offer = null;
        this.onChange();
        resolve(result);
      };
      this.pending = { approval, resolve: finish };
      input.signal.addEventListener('abort', () => finish(null), { once: true });
      this.onChange();
    });
  }

  /**
   * The owner approved at the PC. `create` makes the device record (the PC's
   * own store) and returns its id; the pending request must still be the one
   * the owner saw (its id).
   */
  approve(approvalId: string, create: (approval: PendingApproval) => string): string | null {
    const pending = this.pending;
    if (!pending || pending.approval.id !== approvalId) return null;
    const deviceId = create(pending.approval);
    pending.resolve({ deviceId });
    return deviceId;
  }

  refuse(approvalId: string): boolean {
    const pending = this.pending;
    if (!pending || pending.approval.id !== approvalId) return false;
    pending.resolve(null);
    return true;
  }
}
