import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PublicError, errorResponse, readJson, route } from '../http';

const schema = z.object({ message: z.string().min(1).max(50) }).strict();

function post(body: BodyInit, contentType = 'application/json'): Request {
  return new Request('http://localhost:3000/api/x', { method: 'POST', headers: { 'content-type': contentType }, body });
}

async function failure(promise: Promise<unknown>): Promise<PublicError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof PublicError) return err;
    throw err;
  }
  throw new Error('expected a PublicError');
}

describe('readJson', () => {
  it('returns the validated body', async () => {
    expect(await readJson(post('{"message":"tere"}'), schema)).toEqual({ message: 'tere' });
  });

  it('rejects non-JSON content types', async () => {
    expect((await failure(readJson(post('{"message":"x"}', 'text/plain'), schema))).status).toBe(415);
  });

  it('rejects invalid JSON, wrong types, missing and unknown fields with a 400 that names the field', async () => {
    expect((await failure(readJson(post('{oops'), schema))).status).toBe(400);
    const wrongType = await failure(readJson(post('{"message":42}'), schema));
    expect(wrongType.status).toBe(400);
    expect(wrongType.message).toMatch(/message/);
    expect((await failure(readJson(post('{}'), schema))).status).toBe(400);
    expect((await failure(readJson(post('{"message":"x","admin":true}'), schema))).status).toBe(400);
    expect((await failure(readJson(post(JSON.stringify({ message: 'x'.repeat(51) })), schema))).status).toBe(400);
  });

  it('enforces the size limit on the bytes actually read, not on a declared length', async () => {
    const big = JSON.stringify({ message: 'x'.repeat(5000) });
    // A streamed body carries no Content-Length at all.
    const streamed = new Request('http://localhost:3000/api/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big));
          controller.close();
        },
      }),
      // @ts-expect-error -- required by Node's fetch for streamed request bodies; not in the DOM typings
      duplex: 'half',
    });
    expect((await failure(readJson(streamed, schema, 1000))).status).toBe(413);
  });
});

describe('error responses', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('passes user-facing errors through with their status', async () => {
    const res = errorResponse(new PublicError('Conversation not found.', 404), 'test');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Conversation not found.' });
  });

  it('never leaks internal error details in production, but logs them with a reference', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = route('test', async () => {
      throw new Error('SQLITE_CANTOPEN: unable to open C:\\Users\\ken\\secret\\cortexchat.sqlite');
    });
    const res = await handler();
    const body = (await res.json()) as { error: string };
    expect(res.status).toBe(500);
    expect(body.error).not.toMatch(/SQLITE|Users|secret/);
    const ref = /ref ([0-9a-f]{8})/.exec(body.error)?.[1];
    expect(ref).toBeTruthy();
    expect(String(log.mock.calls[0]?.[0])).toContain(ref!);
  });
});
