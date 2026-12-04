import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PublicError, errorResponse, readBytes, readJson, readQuery, route } from '../http';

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

describe('readBytes', () => {
  const upload = (body: BodyInit | null, contentType = 'application/octet-stream', extra: Record<string, unknown> = {}) =>
    new Request('http://localhost:3000/api/documents', { method: 'POST', headers: { 'content-type': contentType }, body, ...extra });

  it('returns exactly the bytes that were sent', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 255, 10]);
    expect(Array.from(await readBytes(upload(bytes), 100))).toEqual(Array.from(bytes));
    expect((await readBytes(upload(new Uint8Array(100)), 100)).byteLength).toBe(100);
  });

  it('accepts only application/octet-stream', async () => {
    expect((await failure(readBytes(upload('x', 'application/json'), 100))).status).toBe(415);
    expect((await failure(readBytes(upload('x', 'multipart/form-data; boundary=a'), 100))).status).toBe(415);
    expect((await readBytes(upload('x', 'application/octet-stream; charset=binary'), 100)).byteLength).toBe(1);
  });

  it('refuses an empty file', async () => {
    expect((await failure(readBytes(upload(null), 100))).status).toBe(400);
    expect((await failure(readBytes(upload(new Uint8Array(0)), 100))).status).toBe(400);
  });

  it('refuses a file over the limit', async () => {
    expect((await failure(readBytes(upload(new Uint8Array(101)), 100))).status).toBe(413);
  });

  it('enforces the limit on the bytes actually read: a streamed body with no declared length is stopped', async () => {
    let sent = 0;
    const streamed = upload(
      new ReadableStream({
        pull(controller) {
          sent += 1;
          if (sent > 1000) controller.close();
          else controller.enqueue(new Uint8Array(1024));
        },
      }),
      'application/octet-stream',
      { duplex: 'half' },
    );
    expect((await failure(readBytes(streamed, 4096))).status).toBe(413);
    // Reading stopped soon after the limit instead of buffering the whole megabyte.
    expect(sent).toBeLessThan(50);
  });

  it('a small declared length does not let a larger body through', async () => {
    const lying = new Request('http://localhost:3000/api/documents', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(500) });
    Object.defineProperty(lying.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'content-length' ? '10' : name.toLowerCase() === 'content-type' ? 'application/octet-stream' : null) });
    expect((await failure(readBytes(lying, 100))).status).toBe(413);
  });
});

describe('readQuery', () => {
  const query = z.object({ kind: z.enum(['original', 'text']).default('original'), count: z.coerce.number().int().min(1).max(50).optional() }).strict();
  const get = (qs: string) => new Request(`http://localhost:3000/api/x${qs}`);

  it('returns validated values with defaults', () => {
    expect(readQuery(get(''), query)).toEqual({ kind: 'original' });
    expect(readQuery(get('?kind=text&count=7'), query)).toEqual({ kind: 'text', count: 7 });
  });

  it('rejects wrong values and unknown parameters with a 400 that names the field', () => {
    for (const qs of ['?kind=secret', '?count=0', '?count=abc', '?count=51', '?path=../../etc/passwd']) {
      let caught: unknown;
      try {
        readQuery(get(qs), query);
      } catch (err) {
        caught = err;
      }
      expect(caught, qs).toBeInstanceOf(PublicError);
      expect((caught as PublicError).status).toBe(400);
    }
    try {
      readQuery(get('?kind=secret'), query);
    } catch (err) {
      expect((err as PublicError).message).toMatch(/kind/);
    }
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

describe('error codes', () => {
  it('sends a stable code beside the message when the error has one, and none otherwise', async () => {
    const coded = errorResponse(new PublicError('Ollama is not running.', 503, 'runtime_unavailable'), 'test');
    expect(coded.status).toBe(503);
    expect(await coded.json()).toEqual({ error: 'Ollama is not running.', code: 'runtime_unavailable' });
    expect(await errorResponse(new PublicError('nope', 404), 'test').json()).toEqual({ error: 'nope' });
  });
});
