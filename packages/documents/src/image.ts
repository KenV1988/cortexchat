import sharp from 'sharp';
import { DocumentError, type DocumentLimits } from './limits.js';

export interface PreparedImage {
  /** Re-encoded PNG without metadata, at most `maxImageEdge` on its longest side. This is what OCR and a vision model receive. */
  png: Uint8Array;
  width: number;
  height: number;
  /** The size of the file as uploaded. */
  originalWidth: number;
  originalHeight: number;
  format: string;
  /** Number of pages or frames in the file (multi-page TIFF, animated GIF); only the first is used. */
  pages: number;
  resized: boolean;
  /** Small JPEG for lists and previews. */
  thumbnail: Uint8Array;
}

/**
 * Decodes an image with hard limits and re-encodes it. Re-encoding drops
 * EXIF, GPS position, colour profiles and anything else stored beside the
 * pixels, and guarantees that what is passed on is a plain image.
 */
export async function prepareImage(bytes: Uint8Array, limits: DocumentLimits): Promise<PreparedImage> {
  if (bytes.length > limits.maxImageBytes) throw new DocumentError(`the image is larger than the limit of ${Math.round(limits.maxImageBytes / 1024 / 1024)} MB`, 'too_large');
  let meta: import("sharp").Metadata;
  try {
    // limitInputPixels makes the decoder refuse a "pixel bomb" before allocating memory for it.
    meta = await sharp(bytes, { limitInputPixels: limits.maxImagePixels, failOn: 'error', pages: 1 }).metadata();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/pixel limit|too large/i.test(message)) throw new DocumentError(`the image has more than ${Math.round(limits.maxImagePixels / 1_000_000)} million pixels and was not opened`, 'too_large');
    throw new DocumentError('the image could not be read (it may be damaged)', 'malformed');
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) throw new DocumentError('the image has no size', 'malformed');
  if (width * height > limits.maxImagePixels) throw new DocumentError(`the image has more than ${Math.round(limits.maxImagePixels / 1_000_000)} million pixels and was not opened`, 'too_large');
  const resized = Math.max(width, height) > limits.maxImageEdge;
  try {
    const base = () => sharp(bytes, { limitInputPixels: limits.maxImagePixels, failOn: 'error', pages: 1 }).rotate(); // applies the EXIF orientation, then drops EXIF
    const main = await base().resize({ width: limits.maxImageEdge, height: limits.maxImageEdge, fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 6 }).toBuffer({ resolveWithObject: true });
    const thumbnail = await base().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 72 }).toBuffer();
    return { png: new Uint8Array(main.data), width: main.info.width, height: main.info.height, originalWidth: width, originalHeight: height, format: meta.format ?? 'unknown', pages: meta.pages ?? 1, resized, thumbnail: new Uint8Array(thumbnail) };
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError('the image could not be decoded (it may be damaged)', 'malformed');
  }
}

/** Splits a tall or wide image into overlapping tiles for a vision model that works at a fixed resolution. Used only when asked for. */
export async function tileImage(png: Uint8Array, tileEdge: number, maxTiles = 6): Promise<Uint8Array[]> {
  const meta = await sharp(png).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (Math.max(width, height) <= tileEdge) return [png];
  const tiles: Uint8Array[] = [];
  const overlap = Math.floor(tileEdge * 0.1);
  const step = tileEdge - overlap;
  for (let top = 0; top < height && tiles.length < maxTiles; top += step) {
    for (let left = 0; left < width && tiles.length < maxTiles; left += step) {
      const w = Math.min(tileEdge, width - left);
      const h = Math.min(tileEdge, height - top);
      if (w < overlap * 2 || h < overlap * 2) continue;
      tiles.push(new Uint8Array(await sharp(png).extract({ left, top, width: w, height: h }).png().toBuffer()));
    }
  }
  return tiles.length ? tiles : [png];
}
