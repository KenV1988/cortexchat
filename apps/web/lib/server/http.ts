import 'server-only';
import { randomUUID } from 'node:crypto';
import type { ZodType } from 'zod';
import { loadSecurityConfig } from '../security/config';

/** An error whose message is safe and useful to show to the person using the app. */
export class PublicError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    /** A stable identifier the interface can translate (see lib/client/errors.ts). */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'PublicError';
  }
}

const isProduction = () => process.env.NODE_ENV === 'production';

/**
 * Converts any thrown value into a response. Known, user-facing errors pass
 * through. Everything else is logged in full on the server and reported to
 * the client as a generic message with a reference id — no stack traces,
 * file paths or internal details leave the process in production.
 */
export function errorResponse(error: unknown, context: string): Response {
  if (error instanceof PublicError) {
    return Response.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
  }
  const reference = randomUUID().slice(0, 8);
  console.error(`[${context}] internal error (ref ${reference}):`, error);
  const detail = !isProduction() && error instanceof Error ? ` ${error.message}` : '';
  return Response.json(
    { error: `Something went wrong inside cortexchat (ref ${reference}). The details are in the server log.${detail}` },
    { status: 500 },
  );
}

/** Same sanitization for errors that have to be reported inside an already-started stream. */
export function publicErrorMessage(error: unknown, context: string): string {
  if (error instanceof PublicError) return error.message;
  const reference = randomUUID().slice(0, 8);
  console.error(`[${context}] internal error (ref ${reference}):`, error);
  const detail = !isProduction() && error instanceof Error ? ` ${error.message}` : '';
  return `Something went wrong inside cortexchat (ref ${reference}). The details are in the server log.${detail}`;
}

/**
 * Reads, size-limits, parses and validates a JSON request body.
 *
 * The size limit is enforced while reading, not from Content-Length, so a
 * chunked or mislabelled body cannot exceed it.
 */
export async function readJson<T>(req: Request, schema: ZodType<T>, maxBytes: number = loadSecurityConfig().maxBodyBytes): Promise<T> {
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
  if (!/^application\/json\s*(;|$)/.test(contentType)) {
    throw new PublicError('Request bodies must be sent as application/json.', 415);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PublicError(`Request body is larger than the ${maxBytes}-byte limit.`, 413);
      }
      chunks.push(value);
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    throw new PublicError('Request body is not valid JSON.', 400);
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new PublicError(`Invalid request: ${issues}`, 400);
  }
  return result.data;
}

/**
 * Reads an uploaded file sent as raw bytes. The size limit is enforced
 * while reading; the declared content type must be the one the admission
 * policy allows for uploads. What the bytes really are is decided later,
 * from their signature — never from this header or the file name.
 */
export async function readBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
  if (!/^application\/octet-stream\s*(;|$)/.test(contentType)) {
    throw new PublicError('Files must be uploaded as application/octet-stream.', 415);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PublicError(`The file is larger than the ${Math.floor(maxBytes / (1024 * 1024))} MB limit.`, 413);
      }
      chunks.push(value);
    }
  }
  if (total === 0) throw new PublicError('The file is empty.', 400);
  return new Uint8Array(Buffer.concat(chunks));
}

/** Validates the query string of a request against a schema (all values arrive as strings). */
export function readQuery<T>(req: Request, schema: ZodType<T>): T {
  const params = Object.fromEntries(new URL(req.url).searchParams.entries());
  const result = schema.safeParse(params);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'query'}: ${i.message}`)
      .join('; ');
    throw new PublicError(`Invalid request: ${issues}`, 400);
  }
  return result.data;
}

/** Wraps a route handler so every failure goes through `errorResponse`. */
export function route<Args extends unknown[]>(context: string, handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (error) {
      return errorResponse(error, context);
    }
  };
}

/** Like `readJson`, for routes where the body may be left out: an absent body is validated as `{}`. */
export async function readOptionalJson<T>(req: Request, schema: ZodType<T>, maxBytes?: number): Promise<T> {
  const hasBody = (req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');
  if (hasBody) return readJson(req, schema, maxBytes);
  const result = schema.safeParse({});
  if (!result.success) throw new PublicError('Invalid request: a JSON body is required.', 400);
  return result.data;
}
