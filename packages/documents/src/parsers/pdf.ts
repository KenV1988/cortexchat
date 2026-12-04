import type { NormalizedDocument } from '@cortexchat/core';
import { DocumentError, type DocumentLimits } from '../limits.js';
import { DocumentBuilder, clean1 } from './builder.js';

/** A page image rendered for OCR because the page has no usable text layer. */
export interface PageImage {
  page: number;
  png: Uint8Array;
  width: number;
  height: number;
}

export interface PdfResult {
  document: NormalizedDocument;
  /** Pages (1-based) without a usable text layer. */
  scannedPages: number[];
  /** Rendered images of scanned pages, when rendering was asked for and is possible on this machine. */
  pageImages: PageImage[];
  /** Why pages could not be rendered, when they could not. */
  renderUnavailable?: string;
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

interface Line {
  y: number;
  x: number;
  size: number;
  text: string;
}

/** A page counts as scanned when it has almost no extractable characters. */
const MIN_CHARS_FOR_TEXT_PAGE = 20;

function pdfDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(raw);
  if (!m) return undefined;
  const iso = `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}Z`;
  return Number.isNaN(Date.parse(iso)) ? undefined : new Date(iso).toISOString();
}

function linesOf(items: TextItem[]): Line[] {
  const rows: Array<{ y: number; size: number; parts: Array<{ x: number; w: number; text: string }> }> = [];
  for (const item of items) {
    if (!item.str) continue;
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const size = Math.abs(item.transform[3] ?? item.height ?? 0) || item.height || 10;
    let row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2, size * 0.35));
    if (!row) {
      row = { y, size, parts: [] };
      rows.push(row);
    }
    row.size = Math.max(row.size, size);
    row.parts.push({ x, w: item.width ?? 0, text: item.str });
  }
  // Top of the page first (PDF y grows upwards), left to right inside a line.
  rows.sort((a, b) => b.y - a.y);
  return rows.map((row) => {
    row.parts.sort((a, b) => a.x - b.x);
    let text = '';
    let end = -Infinity;
    for (const part of row.parts) {
      const gap = part.x - end;
      if (text && gap > row.size * 0.25 && !text.endsWith(' ') && !part.text.startsWith(' ')) text += gap > row.size * 2.5 ? '\t' : ' ';
      text += part.text;
      end = part.x + part.w;
    }
    return { y: row.y, x: row.parts[0]?.x ?? 0, size: row.size, text: text.replace(/\s+$/, '') };
  });
}

/**
 * Reads a PDF's text layer page by page. Every block carries the page it
 * came from. Headings are recognised from the font size relative to the
 * body text of the same document — a heuristic, stated as such. Tables are
 * kept as tab-separated lines; cell structure is not reconstructed.
 *
 * JavaScript inside the PDF is never run, and no external resource is fetched.
 */
export async function parsePdf(bytes: Uint8Array, limits: DocumentLimits, options: { renderScanned?: boolean; signal?: AbortSignal } = {}): Promise<PdfResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const b = new DocumentBuilder('pdf', limits);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pdf: any;
  try {
    pdf = await pdfjs.getDocument({
      data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer
      enableXfa: false,
      disableFontFace: true,
      useSystemFonts: false,
      stopAtErrors: false,
      verbosity: 0,
    }).promise;
  } catch (error) {
    const name = (error as { name?: string })?.name ?? '';
    if (name === 'PasswordException') throw new DocumentError('the PDF is password-protected and cannot be read', 'encrypted');
    throw new DocumentError('the PDF could not be opened (it may be damaged)', 'malformed');
  }
  try {
    const total: number = pdf.numPages;
    b.metadata.pageCount = total;
    try {
      const meta = await pdf.getMetadata();
      const info = (meta?.info ?? {}) as Record<string, unknown>;
      if (typeof info.Title === 'string' && clean1(info.Title)) b.metadata.title = clean1(info.Title).slice(0, 300);
      if (typeof info.Author === 'string' && clean1(info.Author)) b.metadata.author = clean1(info.Author).slice(0, 200);
      const created = pdfDate(info.CreationDate);
      const modified = pdfDate(info.ModDate);
      if (created) b.metadata.createdAt = created;
      if (modified) b.metadata.modifiedAt = modified;
    } catch {
      /* metadata is optional */
    }
    if (total > limits.maxPages) b.warn(`Only the first ${limits.maxPages} of ${total} pages were read.`);
    const pages: Line[][] = [];
    const scannedPages: number[] = [];
    const count = Math.min(total, limits.maxPages);
    for (let n = 1; n <= count; n++) {
      if (options.signal?.aborted) throw new DocumentError('cancelled', 'cancelled');
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const lines = linesOf(content.items as TextItem[]);
      const chars = lines.reduce((sum, l) => sum + l.text.replace(/\s/g, '').length, 0);
      if (chars < MIN_CHARS_FOR_TEXT_PAGE) scannedPages.push(n);
      pages.push(lines);
      page.cleanup();
    }

    // Body size: the font size carrying the most characters.
    const weight = new Map<number, number>();
    for (const lines of pages) for (const l of lines) {
      const key = Math.round(l.size * 2) / 2;
      weight.set(key, (weight.get(key) ?? 0) + l.text.length);
    }
    const bodySize = [...weight.entries()].sort((a, c) => c[1] - a[1])[0]?.[0] ?? 10;
    const headingSizes = [...weight.keys()].filter((s) => s >= bodySize * 1.15).sort((a, c) => c - a).slice(0, 4);

    pages.forEach((lines, index) => {
      const at = { page: index + 1 };
      let para: string[] = [];
      let lastY: number | undefined;
      let lastSize = bodySize;
      const flush = () => {
        if (para.length) {
          const tabular = para.filter((l) => l.includes('\t')).length >= Math.max(2, para.length * 0.6);
          b.paragraph(tabular ? para.join('\n') : para.join(' ').replace(/(\p{L})-\s+(\p{Ll})/gu, '$1$2'), at);
        }
        para = [];
      };
      for (const line of lines) {
        if (b.truncated) break;
        const text = line.text.trim();
        if (!text) continue;
        const key = Math.round(line.size * 2) / 2;
        const level = headingSizes.indexOf(key);
        if (level >= 0 && text.length <= 200 && !/[.;,]$/.test(text)) {
          flush();
          b.heading(level + 1, text, at);
          lastY = line.y;
          lastSize = line.size;
          continue;
        }
        const gap = lastY === undefined ? 0 : lastY - line.y;
        if (para.length && gap > Math.max(lastSize, line.size) * 1.9) flush();
        para.push(text);
        lastY = line.y;
        lastSize = line.size;
      }
      flush();
    });

    const pageImages: PageImage[] = [];
    let renderUnavailable: string | undefined;
    if (scannedPages.length) {
      b.warn(`${scannedPages.length} page(s) contain no text layer (scanned or image-only): ${compactPages(scannedPages)}.`);
      if (options.renderScanned) {
        const wanted = scannedPages.slice(0, limits.maxOcrPages);
        if (scannedPages.length > wanted.length) b.warn(`Only the first ${wanted.length} scanned pages are sent to text recognition.`);
        try {
          const canvasModule = await import('@napi-rs/canvas');
          for (const n of wanted) {
            if (options.signal?.aborted) throw new DocumentError('cancelled', 'cancelled');
            const page = await pdf.getPage(n);
            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(limits.maxImageEdge / Math.max(base.width, base.height), 3);
            const viewport = page.getViewport({ scale });
            const canvas = canvasModule.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
            const context = canvas.getContext('2d');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await page.render({ canvasContext: context as any, canvas: canvas as any, viewport }).promise;
            pageImages.push({ page: n, png: new Uint8Array(canvas.toBuffer('image/png')), width: canvas.width, height: canvas.height });
            page.cleanup();
          }
        } catch (error) {
          if (error instanceof DocumentError) throw error;
          renderUnavailable = `pages could not be rendered for text recognition (${error instanceof Error ? error.message.slice(0, 160) : 'renderer unavailable'})`;
        }
      }
    }
    b.warn('PDF: headings are recognised from font size; tables are kept as lines of text, their cells are not reconstructed.');
    const document = b.build();
    return { document, scannedPages, pageImages, ...(renderUnavailable ? { renderUnavailable } : {}) };
  } finally {
    await (pdf.loadingTask?.destroy?.() ?? pdf.destroy?.())?.catch?.(() => undefined);
  }
}

function compactPages(pages: number[]): string {
  const out: string[] = [];
  let start = pages[0]!;
  let prev = start;
  for (const p of [...pages.slice(1), NaN]) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    out.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = p;
    prev = p;
  }
  return out.slice(0, 12).join(', ') + (out.length > 12 ? ', …' : '');
}
