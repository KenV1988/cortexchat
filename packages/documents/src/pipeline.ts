import { readFileSync } from 'node:fs';
import { estimateTokens, type DataTable, type DocumentBlock, type NormalizedDocument } from '@cortexchat/core';
import { chunkDocument, type Chunk } from './chunker.js';
import { detectType, type DetectedType } from './detect.js';
import { checkFolder, scanFolder } from './folders.js';
import { prepareImage } from './image.js';
import { parseIsolated } from './isolated.js';
import { DocumentError, PARSER_VERSION, type DocumentLimits } from './limits.js';
import type { OcrEngine } from './ocr.js';
import { sha256Hex, type CreateDocumentInput, type DocumentStore, type ExtractionStatus, type StoredDocument } from './store.js';

export type IngestInput = Omit<CreateDocumentInput, "kind" | "mime" | "detail">;

export interface IngestResult {
  document: StoredDocument;
  /** True when the same content was already stored in the same place; nothing new was written. */
  duplicate: boolean;
}

export interface ProcessResult {
  status: 'ready' | 'failed' | 'cancelled' | 'missing';
  chunks: number;
  ocrPages: number;
  error?: string;
  code?: string;
}

export interface FolderSyncResult {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  /** Files that are not a supported document type, or were refused (too large, dangerous, unreadable). */
  refused: number;
  skippedSecret: number;
  skippedOther: number;
  /** Entries left out by this folder's exclusion rules. */
  skippedExcluded: number;
  /** Files that were renamed or moved inside the folder: the document followed, nothing was indexed again. */
  renamed: number;
  /** Files whose content the collection already holds under another name. */
  duplicates: number;
  /** New or changed files left for the next pass because this pass reached its limit or was interrupted. */
  deferred: number;
  truncated: boolean;
  /** True when another pass is needed to finish (see `deferred`). */
  more: boolean;
  /** Documents that now need processing. */
  queued: string[];
  /** What this pass saw, to hand to the next one. */
  manifest?: FolderManifest;
}

/** What a sync pass remembers about each file: enough to tell "unchanged" without reading it. `sha256: null` marks a file that was refused. */
export type FolderManifest = Record<string, { size: number; mtime: number; sha256: string | null }>;

export interface FolderSyncOptions {
  /** Exclusion rules of this folder (see `compileExclusions`). */
  exclude?: readonly string[];
  maxFiles?: number;
  maxDepth?: number;
  /** New or changed files stored in one pass; the rest is deferred. */
  maxIngest?: number;
  manifest?: FolderManifest;
  /** Stops the pass between files; what is left is deferred. */
  signal?: AbortSignal;
}

/** Lines below this engine confidence are counted and reported; they are still kept, because dropping text silently is worse. */
const LOW_CONFIDENCE = 50;

/** A description of a typed table computed by the application: names, types, counts and ranges. No model is involved. */
export function profileTable(table: DataTable): string {
  const lines = [`Table "${table.name}": ${table.rows.length} data row(s), ${table.columns.length} column(s)${table.truncated ? ' (more rows exist in the file than were kept)' : ''}.`];
  table.columns.forEach((column, index) => {
    const values = table.rows.map((r) => r[index]).filter((v) => v !== null && v !== undefined && v !== '');
    const numbers = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const empty = table.rows.length - values.length;
    let detail: string;
    if (values.length && numbers.length === values.length) {
      detail = `number, min ${Math.min(...numbers)}, max ${Math.max(...numbers)}`;
    } else if (values.length && values.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v))) {
      const sorted = (values as string[]).map((v) => v.slice(0, 10)).sort();
      detail = `date, ${sorted[0]} to ${sorted[sorted.length - 1]}`;
    } else if (values.length && values.every((v) => typeof v === 'boolean')) {
      detail = 'true/false';
    } else {
      const distinct = [...new Set(values.map((v) => String(v)))];
      detail = `text, ${distinct.length} distinct value(s)${distinct.length && distinct.length <= 8 ? `: ${distinct.map((d) => d.slice(0, 40)).join(', ')}` : ''}${numbers.length ? ` (${numbers.length} of them numbers)` : ''}`;
    }
    lines.push(`- ${column || `column ${index + 1}`}: ${detail}${empty ? `, ${empty} empty` : ''}`);
  });
  if (table.formulas && Object.keys(table.formulas).length) lines.push(`Formulas in the file: ${Object.keys(table.formulas).length} (values are those stored when the file was last saved).`);
  lines.push('Sums, averages and other calculations over this table are done by the application on request, not estimated.');
  return lines.join('\n');
}

/**
 * Takes a file from bytes to searchable chunks: detect the real type,
 * store the original, parse it in a limited worker, recognise text on
 * scanned pages and pictures locally, chunk by structure, index.
 *
 * It opens no network connection and starts no program. Everything it
 * extracts is stored as data; nothing in a file can change what the
 * pipeline does next.
 */
export class DocumentPipeline {
  constructor(private readonly deps: { store: DocumentStore; limits: DocumentLimits; ocr?: OcrEngine }) {}

  get limits(): DocumentLimits {
    return this.deps.limits;
  }

  /** Detects what the bytes are (not what the name says) and refuses what is not a supported document. */
  async detect(bytes: Uint8Array, filename: string): Promise<DetectedType> {
    if (!bytes.length) throw new DocumentError('the file is empty', 'empty');
    if (bytes.length > this.deps.limits.maxFileBytes) throw new DocumentError(`the file is larger than the limit of ${Math.round(this.deps.limits.maxFileBytes / 1024 / 1024)} MB`, 'too_large');
    return detectType(bytes, filename, this.deps.limits);
  }

  /** Stores a file and leaves it queued for `process`. */
  async ingest(input: IngestInput): Promise<IngestResult> {
    const type = await this.detect(input.bytes, input.filename);
    return this.deps.store.createDocument({ ...input, kind: type.kind, mime: type.mime, ...(type.detail ? { detail: type.detail } : {}) });
  }

  private cancelled(id: string, signal?: AbortSignal): boolean {
    if (signal?.aborted) return true;
    const doc = this.deps.store.getDocument(id);
    return !doc || doc.status === 'cancelled';
  }

  /** Processes one stored document. Safe to run again: the previous result is replaced as a whole. */
  async process(id: string, signal?: AbortSignal): Promise<ProcessResult> {
    const { store, limits, ocr } = this.deps;
    const doc = store.getDocument(id);
    if (!doc) return { status: 'missing', chunks: 0, ocrPages: 0 };
    if (doc.status === 'cancelled') return { status: 'cancelled', chunks: 0, ocrPages: 0 };
    store.setStatus(id, 'processing', { error: null });
    try {
      const bytes = store.readOriginal(id);
      if (!bytes) throw new DocumentError('the stored file is missing', 'malformed');
      // Detected again from the stored bytes: the type recorded at upload is not trusted blindly either.
      const type = await this.detect(bytes, doc.filename);
      const ocrState = ocr ? await ocr.availability() : ({ available: false, reason: 'no OCR engine is configured' } as const);

      let document: NormalizedDocument;
      let extractionStatus: ExtractionStatus = 'done';
      let ocrPages = 0;
      const ocrChunkPages = new Set<number>();
      let imageOcr = false;

      if (type.kind === 'image') {
        const image = await prepareImage(bytes, limits);
        store.saveAsset(id, 'thumbnail', image.thumbnail, 'image/jpeg');
        store.saveAsset(id, 'model_image', image.png, 'image/png');
        document = { kind: 'image', metadata: { width: image.originalWidth, height: image.originalHeight }, blocks: [], links: [], tables: [], warnings: [] };
        if (image.pages > 1) document.warnings.push(`The file has ${image.pages} pages or frames; only the first was read.`);
        if (this.cancelled(id, signal)) return this.finishCancelled(id);
        if (ocrState.available && ocr) {
          const result = await ocr.recognize(image.png, { timeoutMs: limits.ocrTimeoutMs, ...(signal ? { signal } : {}) });
          const added = this.appendOcr(document, result.lines, {});
          if (added.lines) {
            imageOcr = true;
            ocrPages = 1;
            document.ocr = [{ page: 1, ...(result.confidence !== undefined ? { confidence: result.confidence } : {}) }];
            document.warnings.push(`Text in the picture was read by local text recognition (engine confidence ${result.confidence ?? '?'} of 100${added.low ? `; ${added.low} line(s) below ${LOW_CONFIDENCE}` : ''}). Recognised text can contain errors. This is the printed text only, not a description of the picture.`);
          } else {
            document.warnings.push('No printed text was recognised in the picture. Describing what a picture shows needs a vision-capable model.');
          }
        } else {
          extractionStatus = 'ocr_unavailable';
          document.warnings.push(`Text in the picture was not read: ${ocrState.available ? 'no OCR engine' : ocrState.reason}.`);
        }
      } else {
        const parsed = await parseIsolated(bytes, type, limits, { name: doc.filename, renderScanned: ocrState.available, ...(signal ? { signal } : {}) });
        document = parsed.document;
        if (this.cancelled(id, signal)) return this.finishCancelled(id);
        if (parsed.scannedPages.length) {
          if (!ocrState.available || !ocr) {
            extractionStatus = document.blocks.length ? 'done' : 'ocr_unavailable';
            document.warnings.push(`Text on ${parsed.scannedPages.length} scanned page(s) was not read: ${ocrState.available ? 'no OCR engine' : ocrState.reason}.`);
          } else if (!parsed.pageImages.length) {
            extractionStatus = document.blocks.length ? 'done' : 'ocr_unavailable';
            document.warnings.push(`Text on ${parsed.scannedPages.length} scanned page(s) was not read: ${parsed.renderUnavailable ?? 'the pages could not be rendered on this computer'}.`);
          } else {
            const done: Array<{ page: number; confidence?: number }> = [];
            let low = 0;
            for (const image of parsed.pageImages.slice(0, limits.maxOcrPages)) {
              if (this.cancelled(id, signal)) return this.finishCancelled(id);
              const result = await ocr.recognize(image.png, { timeoutMs: limits.ocrTimeoutMs, ...(signal ? { signal } : {}) });
              const added = this.appendOcr(document, result.lines, { page: image.page });
              low += added.low;
              if (added.lines) {
                done.push({ page: image.page, ...(result.confidence !== undefined ? { confidence: result.confidence } : {}) });
                ocrChunkPages.add(image.page);
              }
            }
            ocrPages = done.length;
            if (done.length) document.ocr = done;
            const left = parsed.scannedPages.length - Math.min(parsed.pageImages.length, limits.maxOcrPages);
            if (done.length) document.warnings.push(`Text on ${done.length} scanned page(s) was read by local text recognition${low ? `; ${low} line(s) had an engine confidence below ${LOW_CONFIDENCE}` : ''}. Recognised text can contain errors.`);
            if (left > 0) document.warnings.push(`${left} scanned page(s) were not read (the limit is ${limits.maxOcrPages} pages per document).`);
            // Blocks are kept in page order so the chunks read like the document.
            document.blocks = document.blocks
              .map((block, index) => ({ block, index }))
              .sort((a, b) => (a.block.locator.page ?? 0) - (b.block.locator.page ?? 0) || a.index - b.index)
              .map(({ block }, index) => ({ ...block, locator: { ...block.locator, block: index } }));
          }
        }
      }

      if (this.cancelled(id, signal)) return this.finishCancelled(id);
      const chunks: Chunk[] = chunkDocument(document).map((chunk) => (imageOcr || (chunk.locator.page !== undefined && ocrChunkPages.has(chunk.locator.page)) ? { ...chunk, kind: 'ocr' as const } : chunk));
      const sheetLike = document.kind === 'xlsx' || document.kind === 'ods';
      for (const table of document.tables) {
        const text = profileTable(table);
        chunks.push({ seq: chunks.length, kind: 'profile', heading: table.name, text, tokens: estimateTokens(text), locator: sheetLike ? { sheet: table.name, block: chunks.length } : { block: chunks.length } });
      }
      if (!chunks.length && extractionStatus === 'done' && document.kind !== 'image') document.warnings.push('No text was found in the file.');
      if (this.cancelled(id, signal)) return this.finishCancelled(id);
      store.saveExtraction(id, { metadata: document.metadata, warnings: document.warnings, ...(document.ocr ? { ocr: document.ocr } : {}), chunks, tables: document.tables, extractionStatus, ocrUsed: ocrPages > 0, parserVersion: PARSER_VERSION });
      return { status: 'ready', chunks: chunks.length, ocrPages };
    } catch (error) {
      if (this.cancelled(id, signal) || (error instanceof DocumentError && error.code === 'cancelled')) return this.finishCancelled(id);
      const message = error instanceof DocumentError ? error.message : 'the file could not be processed';
      const code = error instanceof DocumentError ? error.code : 'failed';
      // The original file stays stored, so the user can retry or download it; nothing half-extracted is kept.
      store.setStatus(id, 'failed', { error: message, extractionStatus: 'failed' });
      return { status: 'failed', chunks: 0, ocrPages: 0, error: message, code };
    }
  }

  private finishCancelled(id: string): ProcessResult {
    const doc = this.deps.store.getDocument(id);
    if (doc && doc.status !== 'cancelled') {
      this.deps.store.setStatus(id, 'queued');
      this.deps.store.cancel(id);
    }
    return { status: 'cancelled', chunks: 0, ocrPages: 0 };
  }

  private appendOcr(document: NormalizedDocument, lines: Array<{ text: string; confidence?: number }>, locator: { page?: number }): { lines: number; low: number } {
    let low = 0;
    let count = 0;
    let paragraph: string[] = [];
    const flush = () => {
      if (!paragraph.length) return;
      const block: DocumentBlock = { type: 'paragraph', text: paragraph.join('\n'), locator: { ...locator, block: document.blocks.length } };
      document.blocks.push(block);
      paragraph = [];
    };
    for (const line of lines) {
      const text = line.text.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
      if (!text) {
        flush();
        continue;
      }
      count += 1;
      if (line.confidence !== undefined && line.confidence < LOW_CONFIDENCE) low += 1;
      paragraph.push(text);
      if (paragraph.length >= 12) flush();
    }
    flush();
    return { lines: count, low };
  }

  /** Marks a document for processing again (after a failure, a cancel, or a newer parser). */
  requeue(id: string): boolean {
    const doc = this.deps.store.getDocument(id);
    if (!doc || doc.superseded) return false;
    this.deps.store.setStatus(id, 'queued', { error: null, extractionStatus: 'pending' });
    return true;
  }

  /**
   * Brings a collection in line with an approved folder: new files are
   * added, changed files become new versions, files that are gone are
   * removed. The folder is checked again every time, because what a path
   * points at can change after approval.
   *
   * With a `manifest` (what the last pass saw) the pass is incremental: a
   * file whose size and modification time are unchanged is not read again.
   * A file that did change is compared by content, so a file that was only
   * touched, renamed or moved is not indexed a second time.
   */
  async syncFolder(folderId: string, options: FolderSyncOptions = {}): Promise<FolderSyncResult> {
    const { store, limits } = this.deps;
    const result: FolderSyncResult = { added: 0, updated: 0, removed: 0, unchanged: 0, refused: 0, skippedSecret: 0, skippedOther: 0, skippedExcluded: 0, renamed: 0, duplicates: 0, deferred: 0, truncated: false, more: false, queued: [] };
    const folder = store.getFolder(folderId);
    if (!folder) throw new DocumentError('the folder is not registered', 'missing');
    const check = checkFolder(folder.rootPath, { dataDir: store.dataDir });
    if (!check.ok || check.path !== folder.rootPath) {
      const reason = check.ok ? 'the folder now points somewhere else and was not read' : check.reason;
      store.recordFolderScan(folderId, undefined, reason);
      throw new DocumentError(reason, 'folder_refused');
    }
    const scan = scanFolder(folder.rootPath, {
      maxFileBytes: limits.maxFileBytes,
      ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
      ...(options.maxDepth !== undefined ? { maxDepth: options.maxDepth } : {}),
      ...(options.exclude ? { exclude: options.exclude } : {}),
    });
    result.skippedSecret = scan.skippedSecret;
    result.skippedOther = scan.skippedOther;
    result.skippedExcluded = scan.skippedExcluded;
    result.truncated = scan.truncated;
    const previous = options.manifest ?? {};
    const manifest: FolderManifest = {};
    const existing = new Map(store.listDocuments({ folderId, limit: 100_000 }).map((d) => [d.sourcePath ?? '', d]));
    const onDisk = new Set(scan.files.map((f) => f.relativePath));
    const seen = new Set<string>();
    const maxIngest = options.maxIngest ?? Number.POSITIVE_INFINITY;
    let ingested = 0;
    let stopped = false;
    for (const file of scan.files) {
      const current = existing.get(file.relativePath);
      const known = previous[file.relativePath];
      const sameStat = known !== undefined && known.size === file.sizeBytes && known.mtime === file.modifiedAt;
      // Not read at all: the file looks as it did last time and its document is still the one made from it.
      if (sameStat && known.sha256 !== null && current && current.sha256 === known.sha256) {
        seen.add(file.relativePath);
        manifest[file.relativePath] = known;
        result.unchanged += 1;
        continue;
      }
      // Refused last time and untouched since: refusing it again would only cost a read.
      if (sameStat && known.sha256 === null && !current) {
        manifest[file.relativePath] = known;
        result.refused += 1;
        continue;
      }
      if (stopped || options.signal?.aborted || ingested >= maxIngest) {
        // Left for the next pass. Its old document (if any) stays as it is meanwhile.
        stopped = true;
        if (current) seen.add(file.relativePath);
        result.deferred += 1;
        continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(readFileSync(file.absolutePath));
      } catch {
        result.refused += 1;
        continue;
      }
      const hash = sha256Hex(bytes);
      const entry = { size: file.sizeBytes, mtime: file.modifiedAt, sha256: hash };
      if (current && current.sha256 === hash) {
        seen.add(file.relativePath);
        manifest[file.relativePath] = entry;
        result.unchanged += 1;
        continue;
      }
      try {
        const name = file.relativePath.split('/').pop() ?? file.relativePath;
        const created = await this.ingest({ bytes, filename: name, collectionId: folder.collectionId, source: 'folder', folderId, sourcePath: file.relativePath, ...(current ? { replaces: current.id } : {}) });
        if (created.duplicate) {
          const twin = created.document;
          const twinPath = twin.sourcePath ?? '';
          if (!current && twin.folderId === folderId && twinPath && !onDisk.has(twinPath) && existing.get(twinPath)?.id === twin.id) {
            // The same content under a new name, and the old name is gone: the file was renamed or moved. The document follows it.
            store.moveFolderDocument(twin.id, file.relativePath, name);
            existing.delete(twinPath);
            existing.set(file.relativePath, { ...twin, sourcePath: file.relativePath, filename: name });
            seen.add(file.relativePath);
            result.renamed += 1;
          } else {
            // The collection already holds this content (another file, or an upload): it is not indexed twice.
            if (current) seen.add(file.relativePath);
            result.duplicates += 1;
          }
          manifest[file.relativePath] = entry;
          continue;
        }
        seen.add(file.relativePath);
        manifest[file.relativePath] = entry;
        ingested += 1;
        if (current) result.updated += 1;
        else result.added += 1;
        result.queued.push(created.document.id);
      } catch {
        // Not a supported document, too large or unreadable. Remembered, so it is not read again until it changes.
        manifest[file.relativePath] = { size: file.sizeBytes, mtime: file.modifiedAt, sha256: null };
        if (current) seen.add(file.relativePath);
        result.refused += 1;
      }
    }
    result.more = result.deferred > 0;
    // Documents whose file is gone are removed — but only after a complete
    // pass. While files are still waiting, a "missing" file may be one that
    // was renamed and has not been looked at yet.
    if (!scan.truncated && !result.more) {
      for (const [relative, doc] of existing) {
        if (seen.has(relative)) continue;
        store.deleteDocument(doc.id);
        result.removed += 1;
      }
    }
    result.manifest = manifest;
    const { queued: _queued, manifest: _manifest, truncated, more, ...counts } = result;
    store.recordFolderScan(folderId, { ...counts, truncated: truncated ? 1 : 0, more: more ? 1 : 0 });
    return result;
  }
}
