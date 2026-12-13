import sharp from 'sharp';
import type { ValidationResult } from './validate.js';

/**
 * Pictures made by the picture generator (docs/adr/0004-image-generation.md).
 * Unlike every other artifact they are not built from a specification by
 * this package: the bytes come from a local diffusion runtime. They are
 * stored here so they get the same treatment — checked before they are
 * offered, never overwritten, new versions beside old ones — and their
 * record keeps what produced them instead of a specification.
 */
export const PICTURE_SPEC_KIND = 'picture';

export interface PictureSpec {
  kind: typeof PICTURE_SPEC_KIND;
  prompt: string;
  width: number;
  height: number;
  /** "provider:model" that produced the picture; absent on a failed generation. */
  model?: string;
  /** True when it was produced on this computer. */
  local?: boolean;
  seed?: number;
}

export function isPictureSpec(spec: unknown): spec is PictureSpec {
  return typeof spec === 'object' && spec !== null && (spec as { kind?: unknown }).kind === PICTURE_SPEC_KIND;
}

/**
 * Reopens the bytes with an independent PNG decoder (sharp/libvips) and
 * checks the real size against the size the generator reported.
 */
export async function validatePicture(bytes: Uint8Array, expected: { width: number; height: number }): Promise<ValidationResult> {
  const signature = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!signature) return { ok: false, checks: [{ name: 'signature', ok: false, detail: 'not a PNG file' }] };
  try {
    // Decoding the pixels, not only the header, proves the file is complete.
    const { info } = await sharp(bytes, { failOn: 'error', limitInputPixels: 16384 * 16384 }).raw().toBuffer({ resolveWithObject: true });
    const sizeOk = info.width === expected.width && info.height === expected.height;
    return {
      ok: sizeOk,
      checks: [
        { name: 'signature', ok: true, detail: 'PNG' },
        { name: 'decodes', ok: true, detail: `${info.width}×${info.height}, ${info.channels} channels` },
        { name: 'size', ok: sizeOk, detail: sizeOk ? 'matches the reported size' : `reported ${expected.width}×${expected.height}, file is ${info.width}×${info.height}` },
      ],
    };
  } catch (error) {
    return {
      ok: false,
      checks: [
        { name: 'signature', ok: true, detail: 'PNG' },
        { name: 'decodes', ok: false, detail: error instanceof Error ? error.message.slice(0, 200) : 'could not be read' },
      ],
    };
  }
}
