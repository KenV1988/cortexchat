import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Local text recognition. The engine runs on this computer; no image is
 * sent anywhere, and language data is read from the installed packages —
 * it is never downloaded at run time.
 */
export interface OcrResult {
  text: string;
  /** Mean confidence the engine reports, 0–100. Not a measure of correctness. */
  confidence?: number;
  /** Text lines with their own confidence, top to bottom. */
  lines: Array<{ text: string; confidence?: number }>;
}

export interface OcrEngine {
  readonly id: string;
  /** Whether the engine can run here, and with which languages. */
  availability(): Promise<{ available: true; languages: string[] } | { available: false; reason: string }>;
  recognize(png: Uint8Array, options?: { languages?: string[]; signal?: AbortSignal; timeoutMs?: number }): Promise<OcrResult>;
  close(): Promise<void>;
}

const require = createRequire(import.meta.url);

/** Folder of a `@tesseract.js-data/<lang>` package's "fast" integer model, or undefined when the package is not installed. */
function languageDataDir(lang: string): string | undefined {
  try {
    const pkg = require.resolve(`@tesseract.js-data/${lang}/package.json`);
    const dir = path.join(path.dirname(pkg), '4.0.0_best_int');
    return existsSync(path.join(dir, `${lang}.traineddata.gz`)) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Languages whose data is installed locally. Estonian and English ship with
 * the application. Estonian comes first on purpose: the engine favours the
 * first language's alphabet, and with English first it read "tähtaeg" as
 * "tahtaeg" and "OÜ" as "OU" on the test pages, while Estonian first read
 * both languages' pages correctly.
 */
export function installedOcrLanguages(candidates: readonly string[] = ['est', 'eng']): string[] {
  return candidates.filter((l) => languageDataDir(l) !== undefined);
}

/**
 * Tesseract compiled to WebAssembly (tesseract.js), running in a worker
 * thread. Printed text in the installed languages; handwriting is not
 * supported and is not claimed.
 */
export class TesseractOcrEngine implements OcrEngine {
  readonly id = 'tesseract.js';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private worker: Promise<any> | undefined;
  private workerLanguages = '';
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: { cacheDir: string; languages?: string[] }) {}

  async availability(): Promise<{ available: true; languages: string[] } | { available: false; reason: string }> {
    const languages = installedOcrLanguages(this.options.languages ?? ['est', 'eng']);
    if (!languages.length) return { available: false, reason: 'no OCR language data is installed (the @tesseract.js-data packages are missing)' };
    try {
      require.resolve('tesseract.js');
    } catch {
      return { available: false, reason: 'the OCR engine (tesseract.js) is not installed' };
    }
    return { available: true, languages };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async getWorker(languages: string[]): Promise<any> {
    const key = languages.join('+');
    if (this.worker && this.workerLanguages === key) return this.worker;
    if (this.worker) await this.close();
    this.workerLanguages = key;
    this.worker = (async () => {
      const { createWorker } = await import('tesseract.js');
      // All language files must sit in one folder for the engine; they are linked from the installed packages into the cache.
      const dirs = languages.map((l) => languageDataDir(l)!);
      mkdirSync(this.options.cacheDir, { recursive: true });
      const { copyFileSync } = await import('node:fs');
      for (let i = 0; i < languages.length; i++) {
        const target = path.join(this.options.cacheDir, `${languages[i]}.traineddata.gz`);
        if (!existsSync(target)) copyFileSync(path.join(dirs[i]!, `${languages[i]}.traineddata.gz`), target);
      }
      // langPath is a local folder: with the files present nothing is requested from the network.
      return createWorker(languages, 1, { langPath: this.options.cacheDir, cachePath: this.options.cacheDir, gzip: true, cacheMethod: 'none' });
    })();
    return this.worker;
  }

  async recognize(png: Uint8Array, options: { languages?: string[]; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<OcrResult> {
    const availability = await this.availability();
    if (!availability.available) throw new Error(availability.reason);
    const languages = (options.languages ?? availability.languages).filter((l) => availability.languages.includes(l));
    const use = languages.length ? languages : availability.languages;
    // One page at a time: the engine is single-threaded and each page needs a lot of memory.
    const run = async (): Promise<OcrResult> => {
      if (options.signal?.aborted) throw new Error('cancelled');
      const worker = await this.getWorker(use);
      const timeoutMs = options.timeoutMs ?? 120_000;
      let timer: NodeJS.Timeout | undefined;
      const abort = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`text recognition took longer than ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
        options.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      });
      try {
        const result = (await Promise.race([worker.recognize(Buffer.from(png), {}, { text: true, blocks: true }), abort])) as { data: { text: string; confidence: number; blocks?: Array<{ paragraphs?: Array<{ lines?: Array<{ text: string; confidence: number }> }> }> | null } };
        const lines: OcrResult['lines'] = [];
        for (const block of result.data.blocks ?? []) for (const paragraph of block.paragraphs ?? []) for (const line of paragraph.lines ?? []) {
          const text = line.text.replace(/\s+$/, '');
          if (text.trim()) lines.push({ text, confidence: Math.round(line.confidence) });
        }
        const text = result.data.text ?? '';
        if (!lines.length) for (const t of text.split('\n')) if (t.trim()) lines.push({ text: t.trim() });
        return { text, lines, ...(Number.isFinite(result.data.confidence) ? { confidence: Math.round(result.data.confidence) } : {}) };
      } catch (error) {
        // A timed-out or cancelled recognition leaves the worker busy: replace it.
        await this.close();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    this.workerLanguages = '';
    if (worker) {
      try {
        await (await worker).terminate();
      } catch {
        /* already gone */
      }
    }
  }
}
