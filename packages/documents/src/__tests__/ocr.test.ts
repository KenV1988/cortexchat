import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TesseractOcrEngine, installedOcrLanguages, type OcrEngine } from '../ocr.js';
import { prepareImage } from '../image.js';
import { DEFAULT_LIMITS } from '../limits.js';
import { createEnv, fixture, type TestEnv } from './helpers.js';

// Real local text recognition (tesseract.js with the installed English and Estonian data). Nothing is downloaded.
describe('local OCR', () => {
  let env: TestEnv;
  let ocr: TesseractOcrEngine;
  beforeAll(() => {
    env = createEnv();
    ocr = new TesseractOcrEngine({ cacheDir: path.join(env.dir, 'ocr-cache') });
    env = { ...env, pipeline: new (env.pipeline.constructor as new (deps: object) => TestEnv['pipeline'])({ store: env.store, limits: DEFAULT_LIMITS, ocr }) };
  });
  afterAll(async () => {
    await ocr.close();
    env.close();
  });
  const add = async (name: string) => {
    const { document } = await env.pipeline.ingest({ bytes: fixture(name), filename: name });
    const result = await env.pipeline.process(document.id);
    return { id: document.id, result };
  };

  it('English and Estonian language data are installed locally', async () => {
    expect(installedOcrLanguages()).toEqual(['est', 'eng']);
    expect(await ocr.availability()).toEqual({ available: true, languages: ['est', 'eng'] });
  });

  it('reads a scanned PDF page by page, in English and Estonian, and marks the text as recognised', async () => {
    const { id, result } = await add('scanned.pdf');
    expect(result).toMatchObject({ status: 'ready', ocrPages: 2 });
    const doc = env.store.getDocument(id)!;
    expect(doc).toMatchObject({ ocrUsed: true, extractionStatus: 'done' });
    expect(doc.meta.ocr?.map((o) => o.page)).toEqual([1, 2]);
    expect(doc.meta.ocr?.every((o) => typeof o.confidence === 'number')).toBe(true);
    expect(doc.meta.warnings?.join(' ')).toMatch(/local text recognition/);
    const chunks = env.store.chunks(id);
    expect(chunks.every((c) => c.kind === 'ocr')).toBe(true);
    const page1 = chunks.filter((c) => c.locator.page === 1).map((c) => c.text).join('\n');
    const page2 = chunks.filter((c) => c.locator.page === 2).map((c) => c.text).join('\n');
    expect(page1).toContain('Invoice number 2026-0417');
    expect(page1).toMatch(/1 284,50 EUR/);
    expect(page2).toContain('tähtaeg on 28. aprill');
    expect(page2).toContain('Nordwind Logistics OÜ');
    expect(env.retriever.search('invoice number', { documentIds: [id] }).chunks[0]!.locator.page).toBe(1);
  }, 180_000);

  it('reads the text of a screenshot and keeps a thumbnail and a model-ready image without metadata', async () => {
    const { id, result } = await add('error-screenshot.png');
    expect(result.status).toBe('ready');
    const text = env.store.extractedText(id);
    expect(text).toContain('ERROR 0x80070005');
    expect(text).toContain('Access is denied.');
    expect(env.store.getDocument(id)!.meta).toMatchObject({ width: 900, height: 320 });
    expect(env.store.readAsset(id, 'thumbnail')?.mime).toBe('image/jpeg');
    expect(env.store.readAsset(id, 'model_image')?.mime).toBe('image/png');
    expect(env.store.getDocument(id)!.meta.warnings?.join(' ')).toMatch(/not a description of the picture/);
  }, 120_000);

  it('reads a JPEG', async () => {
    const { id } = await add('photo.jpg');
    expect(env.store.extractedText(id)).toContain('Makse saaja');
  }, 120_000);
});

describe('without an OCR engine', () => {
  it('a scanned PDF and a picture are stored, reported as not read, and nothing is invented', async () => {
    const env = createEnv();
    try {
      const pdf = await env.add('scanned.pdf');
      expect(env.store.getDocument(pdf)).toMatchObject({ status: 'ready', extractionStatus: 'ocr_unavailable', chunkCount: 0, ocrUsed: false });
      expect(env.store.getDocument(pdf)!.meta.warnings?.join(' ')).toMatch(/was not read/);
      const image = await env.add('receipt.png');
      expect(env.store.getDocument(image)).toMatchObject({ status: 'ready', extractionStatus: 'ocr_unavailable', chunkCount: 0 });
      expect(env.store.readAsset(image, 'model_image')).toBeDefined();
    } finally {
      env.close();
    }
  });

  it('a failing engine fails the document, not the application', async () => {
    const broken: OcrEngine = { id: 'broken', availability: async () => ({ available: true, languages: ['eng'] }), recognize: async () => Promise.reject(new Error('engine crashed')), close: async () => undefined };
    const env = createEnv({ ocr: broken });
    try {
      const id = await env.add('receipt.png');
      expect(env.store.getDocument(id)).toMatchObject({ status: 'failed', chunkCount: 0 });
    } finally {
      env.close();
    }
  });
});

describe('images', () => {
  it('refuses a picture with more pixels than the limit before decoding it', async () => {
    await expect(prepareImage(fixture('receipt.png'), { ...DEFAULT_LIMITS, maxImagePixels: 1000 })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('downscales to the longest allowed edge and drops metadata', async () => {
    const image = await prepareImage(fixture('receipt.png'), { ...DEFAULT_LIMITS, maxImageEdge: 400 });
    expect(Math.max(image.width, image.height)).toBe(400);
    expect(image).toMatchObject({ resized: true, originalWidth: 1240, originalHeight: 700 });
  });

  it('refuses data that is not an image', async () => {
    await expect(prepareImage(new Uint8Array([1, 2, 3, 4, 5]), DEFAULT_LIMITS)).rejects.toMatchObject({ code: 'malformed' });
  });
});
