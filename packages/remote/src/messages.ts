import { z } from 'zod';
import { PAIRING_LIMITS } from './limits.js';

/**
 * Messages inside the encrypted channel. Every message is validated; an
 * unknown type or field closes the session (malformed input is refused,
 * never repaired). Nothing in a device's message names who it is: the PC
 * knows the device only from the key that completed the handshake.
 */

const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
/** Operation names: dotted lower-case words. Which exist is decided by the PC's allowlist. */
const operation = z.string().regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){0,3}$/).max(64);

export const CLIENT_KINDS = ['native', 'pwa', 'test'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export const clientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('req'), id: requestId, op: operation, args: z.unknown().optional() }).strict(),
  z.object({ t: z.literal('cancel'), id: requestId }).strict(),
  z.object({ t: z.literal('credit'), id: requestId, n: z.number().int().min(1).max(256) }).strict(),
  z.object({ t: z.literal('ping') }).strict(),
  z
    .object({
      t: z.literal('pair'),
      name: z.string().trim().min(1).max(PAIRING_LIMITS.maxNameLength),
      kind: z.enum(CLIENT_KINDS),
    })
    .strict(),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

const errorBody = z.object({ code: z.string().max(40), message: z.string().max(300) }).strict();

export const hostMessageSchema = z.union([
  z.object({ t: z.literal('res'), id: requestId, ok: z.literal(true), data: z.unknown() }).strict(),
  z.object({ t: z.literal('res'), id: requestId, ok: z.literal(false), error: errorBody }).strict(),
  z.object({ t: z.literal('chunk'), id: requestId, data: z.unknown() }).strict(),
  z.object({ t: z.literal('pong') }).strict(),
  z.object({ t: z.literal('renew') }).strict(),
  z.object({ t: z.literal('bye'), reason: z.string().max(40) }).strict(),
  z.object({ t: z.literal('pair_wait') }).strict(),
  z.object({ t: z.literal('pair_ok'), deviceId: z.string().max(64) }).strict(),
  z.object({ t: z.literal('pair_refused'), reason: z.string().max(40) }).strict(),
]);
export type HostMessage = z.infer<typeof hostMessageSchema>;

/** Error codes a request can end with. Messages are fixed texts, never data. */
export const ERROR_CODES = {
  forbidden: 'Not permitted for this device.',
  not_found: 'Not found.',
  unknown_operation: 'Unknown operation.',
  bad_request: 'Invalid request.',
  busy: 'Too many requests at once.',
  renew: 'The session is being renewed; retry on the new session.',
  cancelled: 'Cancelled.',
  failed: 'The request failed.',
  approval_required: 'This needs approval at the PC.',
  disabled: 'Remote access is switched off.',
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

/** A refusal the dispatcher throws; its code and fixed text are all the device learns. */
export class RemoteError extends Error {
  constructor(readonly code: ErrorCode) {
    super(ERROR_CODES[code]);
  }
}
