import { describe, expect, it } from 'vitest';
import { IMAGE_GENERATION_LIMITS, normalizeImageSize, readImageSize } from '../imageGeneration.js';

/** The first bytes of a PNG: signature, IHDR length and type, width, height. */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe('readImageSize', () => {
  it('reads width and height from a PNG header', () => {
    expect(readImageSize(pngHeader(512, 768))).toEqual({ mime: 'image/png', width: 512, height: 768 });
  });

  it('refuses bytes that are not a PNG', () => {
    expect(readImageSize(new TextEncoder().encode('<html>not a picture</html>'))).toBeUndefined();
    expect(readImageSize(new Uint8Array(0))).toBeUndefined();
  });

  it('refuses a PNG signature without an IHDR chunk', () => {
    const bytes = pngHeader(10, 10);
    bytes[12] = 0x58; // "XHDR"
    expect(readImageSize(bytes)).toBeUndefined();
  });

  it('refuses a zero or absurd size', () => {
    expect(readImageSize(pngHeader(0, 10))).toBeUndefined();
    expect(readImageSize(pngHeader(100_000, 10))).toBeUndefined();
  });
});

describe('normalizeImageSize', () => {
  it('uses the default square when nothing is asked', () => {
    expect(normalizeImageSize()).toEqual({ width: IMAGE_GENERATION_LIMITS.defaultSize, height: IMAGE_GENERATION_LIMITS.defaultSize });
  });

  it('rounds to multiples of 64 and clamps to the limits', () => {
    expect(normalizeImageSize(500, 700)).toEqual({ width: 512, height: 704 });
    expect(normalizeImageSize(10, 5000)).toEqual({ width: IMAGE_GENERATION_LIMITS.minSize, height: IMAGE_GENERATION_LIMITS.maxSize });
  });

  it('ignores values that are not finite numbers', () => {
    expect(normalizeImageSize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      width: IMAGE_GENERATION_LIMITS.defaultSize,
      height: IMAGE_GENERATION_LIMITS.defaultSize,
    });
  });
});
