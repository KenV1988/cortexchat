import { afterEach, describe, expect, it, vi } from 'vitest';
import { followPicture, isPictureSpec } from '../pictures';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('client picture helpers', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('recognises a picture record and nothing else', () => {
    expect(isPictureSpec({ kind: 'picture', prompt: 'a cat', width: 512, height: 512 })).toBe(true);
    expect(isPictureSpec({ kind: 'chart' })).toBe(false);
    expect(isPictureSpec({ kind: 'picture' })).toBe(false);
    expect(isPictureSpec(null)).toBe(false);
  });

  it('follows a picture until it is ready, reporting each change once', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'p', status: 'queued' }))
      .mockResolvedValueOnce(json({ id: 'p', status: 'generating' }))
      .mockResolvedValueOnce(json({ id: 'p', status: 'generating' }))
      .mockResolvedValueOnce(json({ id: 'p', status: 'ready', artifact: { id: 'p' } }));
    const seen: string[] = [];
    const result = await followPicture('p', (s) => seen.push(s), new AbortController().signal, 1);
    expect(seen).toEqual(['queued', 'generating', 'ready']);
    expect(result.status).toBe('ready');
  });

  it('stops when the signal fires', async () => {
    global.fetch = vi.fn().mockResolvedValue(json({ id: 'p', status: 'queued' }));
    const controller = new AbortController();
    const following = followPicture('p', () => controller.abort(), controller.signal, 50);
    await expect(following).rejects.toThrow();
  });
});
