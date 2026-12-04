import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DataTable, DocumentKind, DocumentMetadata, SourceLocator } from '@cortexchat/core';
import { collectionFolders, documentAssets, documentChunks, documents, documentTables, knowledgeCollections, messageDocuments, type Db } from '@cortexchat/db';
import type { Chunk } from './chunker.js';

const LOCAL_OWNER = 'local';

export type DocumentStatus = 'queued' | 'processing' | 'ready' | 'failed' | 'cancelled';
export type ExtractionStatus = 'pending' | 'done' | 'failed' | 'ocr_unavailable';
export type IndexStatus = 'none' | 'text' | 'embedded';
export type DocumentSource = 'upload' | 'folder' | 'attachment' | 'web';

export interface Collection {
  id: string;
  projectId?: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  documentCount: number;
}

export interface CollectionFolder {
  id: string;
  collectionId: string;
  rootPath: string;
  sync: boolean;
  lastSyncedAt?: number;
  lastResult?: Record<string, number>;
  lastError?: string;
  createdAt: number;
}

export interface StoredDocument {
  id: string;
  collectionId?: string;
  projectId?: string;
  conversationId?: string;
  temporary: boolean;
  source: DocumentSource;
  folderId?: string;
  sourcePath?: string;
  sourceUrl?: string;
  filename: string;
  kind: DocumentKind;
  mime: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
  title?: string;
  author?: string;
  meta: DocumentMetadata & { warnings?: string[]; ocr?: Array<{ page: number; confidence?: number }>; detail?: string };
  status: DocumentStatus;
  extractionStatus: ExtractionStatus;
  indexStatus: IndexStatus;
  parserVersion?: string;
  ocrUsed: boolean;
  error?: string;
  version: number;
  lineageId: string;
  superseded: boolean;
  chunkCount: number;
  createdAt: number;
  updatedAt: number;
  processedAt?: number;
}

export interface StoredChunk {
  id: number;
  documentId: string;
  seq: number;
  parentSeq?: number;
  kind: Chunk['kind'];
  heading: string;
  text: string;
  tokens: number;
  locator: SourceLocator;
  embeddingModel?: string;
}

export interface CreateDocumentInput {
  bytes: Uint8Array;
  filename: string;
  kind: DocumentKind;
  mime: string;
  detail?: string;
  collectionId?: string;
  projectId?: string;
  conversationId?: string;
  temporary?: boolean;
  source?: DocumentSource;
  folderId?: string;
  sourcePath?: string;
  sourceUrl?: string;
  /** Replace this document: the new file becomes the next version, the old one is kept as history. */
  replaces?: string;
}

export interface SaveExtractionInput {
  metadata: DocumentMetadata;
  warnings: string[];
  ocr?: Array<{ page: number; confidence?: number }>;
  chunks: Chunk[];
  tables: DataTable[];
  extractionStatus: ExtractionStatus;
  ocrUsed: boolean;
  parserVersion: string;
}

type DocRow = typeof documents.$inferSelect;
type ChunkRow = typeof documentChunks.$inferSelect;

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function toDocument(row: DocRow): StoredDocument {
  return {
    id: row.id,
    ...(row.collectionId ? { collectionId: row.collectionId } : {}),
    ...(row.projectId ? { projectId: row.projectId } : {}),
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    temporary: row.temporary,
    source: row.source as DocumentSource,
    ...(row.folderId ? { folderId: row.folderId } : {}),
    ...(row.sourcePath ? { sourcePath: row.sourcePath } : {}),
    ...(row.sourceUrl ? { sourceUrl: row.sourceUrl } : {}),
    filename: row.filename,
    kind: row.kind as DocumentKind,
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    storagePath: row.storagePath,
    ...(row.title ? { title: row.title } : {}),
    ...(row.author ? { author: row.author } : {}),
    meta: parseJson(row.meta, {}),
    status: row.status as DocumentStatus,
    extractionStatus: row.extractionStatus as ExtractionStatus,
    indexStatus: row.indexStatus as IndexStatus,
    ...(row.parserVersion ? { parserVersion: row.parserVersion } : {}),
    ocrUsed: row.ocrUsed,
    ...(row.error ? { error: row.error } : {}),
    version: row.version,
    lineageId: row.lineageId ?? row.id,
    superseded: row.superseded,
    chunkCount: row.chunkCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.processedAt ? { processedAt: row.processedAt } : {}),
  };
}

function toChunk(row: Pick<ChunkRow, 'id' | 'documentId' | 'seq' | 'parentSeq' | 'kind' | 'heading' | 'text' | 'tokens' | 'locator' | 'embeddingModel'>): StoredChunk {
  return {
    id: row.id,
    documentId: row.documentId,
    seq: row.seq,
    ...(row.parentSeq !== null && row.parentSeq !== undefined ? { parentSeq: row.parentSeq } : {}),
    kind: row.kind as Chunk['kind'],
    heading: row.heading,
    text: row.text,
    tokens: row.tokens,
    locator: parseJson<SourceLocator>(row.locator, {}),
    ...(row.embeddingModel ? { embeddingModel: row.embeddingModel } : {}),
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function vectorToBuffer(vector: ArrayLike<number>): Buffer {
  const floats = Float32Array.from(vector);
  return Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
}

export function bufferToVector(buffer: Buffer): Float32Array {
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

interface RawSqlite {
  prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown; run(...params: unknown[]): unknown };
}

/**
 * Documents, their extracted chunks, typed tables and derived files.
 *
 * The original file and everything derived from it live in one folder per
 * document under the data directory, so deleting a document is one row
 * delete (chunks, tables, assets, message links and supplied-evidence
 * copies cascade; a trigger removes the full-text entries) plus one folder
 * delete. Nothing derived is stored anywhere else.
 *
 * Document chunks are not memories: they are never written to the memory
 * tables and are searched only through `DocumentRetriever`.
 */
export class DocumentStore {
  readonly ownerId: string;
  readonly dataDir: string;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    options: { dataDir: string; ownerId?: string; now?: () => number },
  ) {
    this.ownerId = options.ownerId ?? LOCAL_OWNER;
    this.dataDir = path.resolve(options.dataDir);
    this.now = options.now ?? Date.now;
  }

  get sqlite(): RawSqlite {
    return (this.db as unknown as { $client: RawSqlite }).$client;
  }

  // ---------------------------------------------------------------- files

  /** Absolute path of a path stored relative to the data directory. Refuses anything that would leave it. */
  absolute(relative: string): string {
    const full = path.resolve(this.dataDir, relative);
    if (full !== this.dataDir && !full.startsWith(this.dataDir + path.sep)) throw new Error('stored path is outside the data directory');
    return full;
  }

  private documentDir(id: string): string {
    return path.join('files', 'documents', id);
  }

  // ---------------------------------------------------------- collections

  createCollection(input: { name: string; description?: string; projectId?: string }): Collection {
    const now = this.now();
    const id = randomUUID();
    this.db
      .insert(knowledgeCollections)
      .values({ id, ownerId: this.ownerId, name: input.name.trim().slice(0, 120), description: (input.description ?? '').slice(0, 2000), projectId: input.projectId ?? null, createdAt: now, updatedAt: now })
      .run();
    return this.getCollection(id)!;
  }

  getCollection(id: string): Collection | undefined {
    return this.listCollections().find((c) => c.id === id);
  }

  listCollections(filter: { projectId?: string } = {}): Collection[] {
    const rows = this.db.select().from(knowledgeCollections).where(eq(knowledgeCollections.ownerId, this.ownerId)).orderBy(asc(knowledgeCollections.name)).all();
    const counts = new Map(
      (
        this.sqlite.prepare('SELECT collection_id AS id, count(*) AS n FROM documents WHERE owner_id = ? AND superseded = 0 AND collection_id IS NOT NULL GROUP BY collection_id').all(this.ownerId) as Array<{
          id: string;
          n: number;
        }>
      ).map((r) => [r.id, r.n]),
    );
    return rows
      .filter((r) => filter.projectId === undefined || r.projectId === filter.projectId)
      .map((r) => ({ id: r.id, ...(r.projectId ? { projectId: r.projectId } : {}), name: r.name, description: r.description, createdAt: r.createdAt, updatedAt: r.updatedAt, documentCount: counts.get(r.id) ?? 0 }));
  }

  updateCollection(id: string, patch: { name?: string; description?: string; projectId?: string | null }): Collection | undefined {
    const set: Partial<typeof knowledgeCollections.$inferInsert> = { updatedAt: this.now() };
    if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 120);
    if (patch.description !== undefined) set.description = patch.description.slice(0, 2000);
    if (patch.projectId !== undefined) set.projectId = patch.projectId;
    this.db
      .update(knowledgeCollections)
      .set(set)
      .where(and(eq(knowledgeCollections.id, id), eq(knowledgeCollections.ownerId, this.ownerId)))
      .run();
    return this.getCollection(id);
  }

  /** Deletes a collection with every document in it, their files included. Returns the number of documents removed. */
  deleteCollection(id: string): number {
    if (!this.getCollection(id)) return 0;
    const ids = this.db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.ownerId, this.ownerId), eq(documents.collectionId, id)))
      .all();
    for (const row of ids) this.deleteDocument(row.id, { wholeLineage: false });
    this.db
      .delete(knowledgeCollections)
      .where(and(eq(knowledgeCollections.id, id), eq(knowledgeCollections.ownerId, this.ownerId)))
      .run();
    return ids.length;
  }

  // -------------------------------------------------------------- folders

  addFolder(collectionId: string, rootPath: string, sync: boolean): CollectionFolder {
    const id = randomUUID();
    this.db.insert(collectionFolders).values({ id, ownerId: this.ownerId, collectionId, rootPath, sync, createdAt: this.now() }).run();
    return this.getFolder(id)!;
  }

  getFolder(id: string): CollectionFolder | undefined {
    const row = this.db
      .select()
      .from(collectionFolders)
      .where(and(eq(collectionFolders.id, id), eq(collectionFolders.ownerId, this.ownerId)))
      .get();
    return row ? this.toFolder(row) : undefined;
  }

  listFolders(collectionId?: string): CollectionFolder[] {
    return this.db
      .select()
      .from(collectionFolders)
      .where(and(eq(collectionFolders.ownerId, this.ownerId), ...(collectionId ? [eq(collectionFolders.collectionId, collectionId)] : [])))
      .orderBy(asc(collectionFolders.createdAt))
      .all()
      .map((r) => this.toFolder(r));
  }

  private toFolder(row: typeof collectionFolders.$inferSelect): CollectionFolder {
    const result = parseJson<Record<string, number> | undefined>(row.lastResult, undefined);
    return {
      id: row.id,
      collectionId: row.collectionId,
      rootPath: row.rootPath,
      sync: row.sync,
      ...(row.lastSyncedAt ? { lastSyncedAt: row.lastSyncedAt } : {}),
      ...(result ? { lastResult: result } : {}),
      ...(row.lastError ? { lastError: row.lastError } : {}),
      createdAt: row.createdAt,
    };
  }

  recordFolderScan(id: string, result: Record<string, number> | undefined, error?: string): void {
    this.db
      .update(collectionFolders)
      .set({ lastSyncedAt: this.now(), lastResult: result ? JSON.stringify(result) : null, lastError: error ?? null })
      .where(eq(collectionFolders.id, id))
      .run();
  }

  /** A file was renamed or moved inside its approved folder: the document keeps its text and index and gets the new place and name. */
  moveFolderDocument(id: string, sourcePath: string, filename: string): void {
    this.db
      .update(documents)
      .set({ sourcePath, filename: filename.slice(0, 255), updatedAt: this.now() })
      .where(and(eq(documents.id, id), eq(documents.ownerId, this.ownerId)))
      .run();
  }

  /** Stops using a folder. With `removeDocuments`, the documents imported from it are deleted too; otherwise they stay as ordinary documents. */
  removeFolder(id: string, removeDocuments: boolean): number {
    let removed = 0;
    if (removeDocuments) {
      const rows = this.db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.ownerId, this.ownerId), eq(documents.folderId, id)))
        .all();
      for (const row of rows) removed += this.deleteDocument(row.id) ? 1 : 0;
    }
    this.db
      .delete(collectionFolders)
      .where(and(eq(collectionFolders.id, id), eq(collectionFolders.ownerId, this.ownerId)))
      .run();
    return removed;
  }

  // ------------------------------------------------------------ documents

  /** A current document with the same content in the same place (collection, or conversation for attachments). */
  findDuplicate(sha256: string, scope: { collectionId?: string; conversationId?: string }): StoredDocument | undefined {
    const rows = this.db
      .select()
      .from(documents)
      .where(and(eq(documents.ownerId, this.ownerId), eq(documents.sha256, sha256), eq(documents.superseded, false)))
      .all();
    const row = rows.find((r) => (scope.collectionId ? r.collectionId === scope.collectionId : scope.conversationId ? r.conversationId === scope.conversationId : !r.collectionId && !r.conversationId));
    return row ? toDocument(row) : undefined;
  }

  /**
   * Stores a file and queues it. The same content in the same place is not
   * stored twice: the existing document is returned with `duplicate: true`.
   */
  createDocument(input: CreateDocumentInput): { document: StoredDocument; duplicate: boolean } {
    const hash = sha256Hex(input.bytes);
    const scope = { ...(input.collectionId ? { collectionId: input.collectionId } : {}), ...(input.conversationId ? { conversationId: input.conversationId } : {}) };
    const previous = input.replaces ? this.getDocument(input.replaces) : undefined;
    const existing = this.findDuplicate(hash, scope);
    if (existing && (!previous || existing.id === previous.id || existing.lineageId === previous.lineageId)) return { document: existing, duplicate: true };

    const id = randomUUID();
    const now = this.now();
    const dir = this.documentDir(id);
    const storagePath = path.join(dir, 'original');
    mkdirSync(this.absolute(dir), { recursive: true });
    writeFileSync(this.absolute(storagePath), input.bytes);
    try {
      this.db.transaction((tx) => {
        if (previous) {
          tx.update(documents).set({ superseded: true, updatedAt: now }).where(eq(documents.id, previous.id)).run();
          // An older version is history: it is kept as a file, but no longer searched or cited.
          tx.delete(documentChunks).where(eq(documentChunks.documentId, previous.id)).run();
          tx.delete(documentTables).where(eq(documentTables.documentId, previous.id)).run();
          tx.update(documents).set({ chunkCount: 0, indexStatus: 'none' }).where(eq(documents.id, previous.id)).run();
        }
        tx.insert(documents)
          .values({
            id,
            ownerId: this.ownerId,
            collectionId: input.collectionId ?? previous?.collectionId ?? null,
            projectId: input.projectId ?? previous?.projectId ?? null,
            conversationId: input.conversationId ?? previous?.conversationId ?? null,
            temporary: input.temporary ?? false,
            source: input.source ?? previous?.source ?? 'upload',
            folderId: input.folderId ?? previous?.folderId ?? null,
            sourcePath: input.sourcePath ?? previous?.sourcePath ?? null,
            sourceUrl: input.sourceUrl ?? null,
            filename: input.filename.slice(0, 255),
            kind: input.kind,
            mime: input.mime,
            sizeBytes: input.bytes.length,
            sha256: hash,
            storagePath,
            meta: JSON.stringify(input.detail ? { detail: input.detail } : {}),
            version: previous ? previous.version + 1 : 1,
            lineageId: previous ? previous.lineageId : id,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      });
    } catch (error) {
      rmSync(this.absolute(dir), { recursive: true, force: true });
      throw error;
    }
    return { document: this.getDocument(id)!, duplicate: false };
  }

  getDocument(id: string): StoredDocument | undefined {
    const row = this.db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.ownerId, this.ownerId)))
      .get();
    return row ? toDocument(row) : undefined;
  }

  listDocuments(filter: { collectionId?: string; conversationId?: string; folderId?: string; status?: DocumentStatus; includeSuperseded?: boolean; unfiled?: boolean; limit?: number } = {}): StoredDocument[] {
    const where = [eq(documents.ownerId, this.ownerId)];
    if (filter.collectionId) where.push(eq(documents.collectionId, filter.collectionId));
    if (filter.conversationId) where.push(eq(documents.conversationId, filter.conversationId));
    if (filter.folderId) where.push(eq(documents.folderId, filter.folderId));
    if (filter.status) where.push(eq(documents.status, filter.status));
    if (!filter.includeSuperseded) where.push(eq(documents.superseded, false));
    if (filter.unfiled) where.push(isNull(documents.collectionId), isNull(documents.conversationId));
    return this.db
      .select()
      .from(documents)
      .where(and(...where))
      .orderBy(desc(documents.createdAt))
      .limit(filter.limit ?? 1000)
      .all()
      .map(toDocument);
  }

  /** All versions of one document, newest first. */
  versions(id: string): StoredDocument[] {
    const doc = this.getDocument(id);
    if (!doc) return [];
    return this.db
      .select()
      .from(documents)
      .where(and(eq(documents.ownerId, this.ownerId), eq(documents.lineageId, doc.lineageId)))
      .orderBy(desc(documents.version))
      .all()
      .map(toDocument);
  }

  readOriginal(id: string): Uint8Array | undefined {
    const doc = this.getDocument(id);
    if (!doc) return undefined;
    const file = this.absolute(doc.storagePath);
    return existsSync(file) ? new Uint8Array(readFileSync(file)) : undefined;
  }

  setStatus(id: string, status: DocumentStatus, extra: { error?: string | null; extractionStatus?: ExtractionStatus } = {}): void {
    this.db
      .update(documents)
      .set({ status, updatedAt: this.now(), ...(extra.error !== undefined ? { error: extra.error } : {}), ...(extra.extractionStatus ? { extractionStatus: extra.extractionStatus } : {}) })
      .where(and(eq(documents.id, id), eq(documents.ownerId, this.ownerId)))
      .run();
  }

  /** Moves a document to another collection (or out of all of them), or renames it. */
  updateDocument(id: string, patch: { filename?: string; collectionId?: string | null; projectId?: string | null; conversationId?: string | null; temporary?: boolean }): StoredDocument | undefined {
    this.db
      .update(documents)
      .set({
        updatedAt: this.now(),
        ...(patch.filename !== undefined ? { filename: patch.filename.slice(0, 255) } : {}),
        ...(patch.collectionId !== undefined ? { collectionId: patch.collectionId } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.conversationId !== undefined ? { conversationId: patch.conversationId } : {}),
        ...(patch.temporary !== undefined ? { temporary: patch.temporary } : {}),
      })
      .where(and(eq(documents.id, id), eq(documents.ownerId, this.ownerId)))
      .run();
    return this.getDocument(id);
  }

  /**
   * Stops processing. The pipeline checks the status between stages and
   * leaves nothing half-indexed behind: a cancelled document has no chunks.
   */
  cancel(id: string): boolean {
    const doc = this.getDocument(id);
    if (!doc || (doc.status !== 'queued' && doc.status !== 'processing')) return false;
    this.db.transaction((tx) => {
      tx.delete(documentChunks).where(eq(documentChunks.documentId, id)).run();
      tx.delete(documentTables).where(eq(documentTables.documentId, id)).run();
      tx.update(documents).set({ status: 'cancelled', chunkCount: 0, indexStatus: 'none', error: null, updatedAt: this.now() }).where(eq(documents.id, id)).run();
    });
    return true;
  }

  /** Documents that were being processed when the application stopped. They are queued again. */
  recoverInterrupted(): string[] {
    const rows = this.db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.ownerId, this.ownerId), inArray(documents.status, ['processing', 'queued'])))
      .all();
    if (rows.length)
      this.db
        .update(documents)
        .set({ status: 'queued', updatedAt: this.now() })
        .where(
          inArray(
            documents.id,
            rows.map((r) => r.id),
          ),
        )
        .run();
    return rows.map((r) => r.id);
  }

  /**
   * Replaces everything extracted from a document in one transaction: the
   * old chunks (and their full-text entries) go, the new ones come, or
   * nothing changes at all.
   */
  saveExtraction(id: string, input: SaveExtractionInput): void {
    const doc = this.getDocument(id);
    if (!doc) return;
    const now = this.now();
    const title = (input.metadata.title ?? '').slice(0, 300);
    const insertFts = this.sqlite.prepare('INSERT INTO document_fts(rowid, text, heading, title) VALUES (?, ?, ?, ?)');
    this.db.transaction((tx) => {
      tx.delete(documentChunks).where(eq(documentChunks.documentId, id)).run();
      tx.delete(documentTables).where(eq(documentTables.documentId, id)).run();
      for (const chunk of input.chunks) {
        const row = tx
          .insert(documentChunks)
          .values({ ownerId: this.ownerId, documentId: id, seq: chunk.seq, parentSeq: chunk.parentSeq ?? null, kind: chunk.kind, heading: chunk.heading, text: chunk.text, tokens: chunk.tokens, locator: JSON.stringify(chunk.locator) })
          .returning({ id: documentChunks.id })
          .get();
        insertFts.run(row.id, chunk.text, chunk.heading, title || doc.filename);
      }
      input.tables.forEach((table, seq) => {
        tx.insert(documentTables).values({ id: randomUUID(), documentId: id, seq, name: table.name.slice(0, 200), data: JSON.stringify(table), rowCount: table.rows.length }).run();
      });
      tx.update(documents)
        .set({
          title: title || null,
          author: input.metadata.author?.slice(0, 200) ?? null,
          meta: JSON.stringify({ ...input.metadata, ...(doc.meta.detail ? { detail: doc.meta.detail } : {}), warnings: input.warnings, ...(input.ocr?.length ? { ocr: input.ocr } : {}) }),
          status: 'ready',
          extractionStatus: input.extractionStatus,
          indexStatus: input.chunks.length ? 'text' : 'none',
          parserVersion: input.parserVersion,
          ocrUsed: input.ocrUsed,
          error: null,
          chunkCount: input.chunks.length,
          updatedAt: now,
          processedAt: now,
        })
        .where(eq(documents.id, id))
        .run();
    });
  }

  /**
   * Deletes a document: rows, extracted text, vectors, full-text entries,
   * typed tables, thumbnails, the copy of its text kept beside replies that
   * were given it, and the stored file. With `wholeLineage` (the default)
   * older versions go too.
   */
  deleteDocument(id: string, options: { wholeLineage?: boolean } = {}): boolean {
    const doc = this.getDocument(id);
    if (!doc) return false;
    const targets = options.wholeLineage === false ? [doc] : this.versions(id);
    for (const target of targets) {
      this.db
        .delete(documents)
        .where(and(eq(documents.id, target.id), eq(documents.ownerId, this.ownerId)))
        .run();
      rmSync(this.absolute(this.documentDir(target.id)), { recursive: true, force: true });
    }
    return true;
  }

  /** Removes every attachment of a conversation, files included. Used when a conversation is deleted or was temporary. */
  deleteConversationDocuments(conversationId: string): number {
    const rows = this.db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.ownerId, this.ownerId), eq(documents.conversationId, conversationId)))
      .all();
    for (const row of rows) this.deleteDocument(row.id, { wholeLineage: false });
    return rows.length;
  }

  // --------------------------------------------------------------- chunks

  chunks(documentId: string, range?: { from?: number; to?: number }): StoredChunk[] {
    const rows = this.sqlite
      .prepare(
        `SELECT c.id, c.document_id AS documentId, c.seq, c.parent_seq AS parentSeq, c.kind, c.heading, c.text, c.tokens, c.locator, c.embedding_model AS embeddingModel
           FROM document_chunks c JOIN documents d ON d.id = c.document_id
          WHERE c.document_id = ? AND d.owner_id = ? AND c.seq >= ? AND c.seq <= ? ORDER BY c.seq`,
      )
      .all(documentId, this.ownerId, range?.from ?? 0, range?.to ?? Number.MAX_SAFE_INTEGER) as Array<Parameters<typeof toChunk>[0]>;
    return rows.map(toChunk);
  }

  chunkById(id: number): StoredChunk | undefined {
    const row = this.sqlite
      .prepare(
        `SELECT c.id, c.document_id AS documentId, c.seq, c.parent_seq AS parentSeq, c.kind, c.heading, c.text, c.tokens, c.locator, c.embedding_model AS embeddingModel
           FROM document_chunks c JOIN documents d ON d.id = c.document_id WHERE c.id = ? AND d.owner_id = ?`,
      )
      .get(id, this.ownerId) as Parameters<typeof toChunk>[0] | undefined;
    return row ? toChunk(row) : undefined;
  }

  /** The extracted text of a document in reading order, as Markdown-like plain text. */
  extractedText(documentId: string, maxChars = 2_000_000): string {
    let out = '';
    for (const chunk of this.chunks(documentId)) {
      if (chunk.kind === 'profile') continue;
      out += (out ? '\n\n' : '') + chunk.text;
      if (out.length > maxChars) return out.slice(0, maxChars);
    }
    return out;
  }

  tables(documentId: string): DataTable[] {
    if (!this.getDocument(documentId)) return [];
    return this.db
      .select()
      .from(documentTables)
      .where(eq(documentTables.documentId, documentId))
      .orderBy(asc(documentTables.seq))
      .all()
      .map((r) => parseJson<DataTable>(r.data, { name: r.name, columns: [], rows: [] }));
  }

  // ----------------------------------------------------------- embeddings

  /** Chunks of ready documents that have no vector from `model` yet. */
  chunksToEmbed(model: string, limit: number): Array<{ id: number; documentId: string; text: string }> {
    return this.sqlite
      .prepare(
        `SELECT c.id, c.document_id AS documentId, c.text
           FROM document_chunks c JOIN documents d ON d.id = c.document_id
          WHERE d.owner_id = ? AND d.status = 'ready' AND d.superseded = 0 AND (c.embedding_model IS NULL OR c.embedding_model != ?)
          ORDER BY c.id LIMIT ?`,
      )
      .all(this.ownerId, model, limit) as Array<{ id: number; documentId: string; text: string }>;
  }

  setEmbeddings(model: string, vectors: Array<{ id: number; vector: ArrayLike<number> }>): void {
    if (!vectors.length) return;
    const touched = new Set<string>();
    this.db.transaction((tx) => {
      for (const v of vectors) {
        const row = tx
          .update(documentChunks)
          .set({ embedding: vectorToBuffer(v.vector), embeddingModel: model })
          .where(and(eq(documentChunks.id, v.id), eq(documentChunks.ownerId, this.ownerId)))
          .returning({ documentId: documentChunks.documentId })
          .get();
        if (row) touched.add(row.documentId);
      }
    });
    for (const documentId of touched) {
      const left = this.sqlite.prepare('SELECT count(*) AS n FROM document_chunks WHERE document_id = ? AND (embedding_model IS NULL OR embedding_model != ?)').get(documentId, model) as { n: number };
      if (left.n === 0) this.db.update(documents).set({ indexStatus: 'embedded' }).where(eq(documents.id, documentId)).run();
    }
  }

  /** Forgets every vector (the embedding model changed). Full-text search is unaffected. */
  clearEmbeddings(): void {
    this.db.update(documentChunks).set({ embedding: null, embeddingModel: null }).where(eq(documentChunks.ownerId, this.ownerId)).run();
    this.db
      .update(documents)
      .set({ indexStatus: sql`CASE WHEN ${documents.chunkCount} > 0 THEN 'text' ELSE 'none' END` })
      .where(eq(documents.ownerId, this.ownerId))
      .run();
  }

  // --------------------------------------------------------------- assets

  saveAsset(documentId: string, kind: 'thumbnail' | 'model_image', bytes: Uint8Array, mime: string): void {
    if (!this.getDocument(documentId)) return;
    const storagePath = path.join(this.documentDir(documentId), kind === 'thumbnail' ? 'thumbnail.jpg' : 'model.png');
    mkdirSync(path.dirname(this.absolute(storagePath)), { recursive: true });
    writeFileSync(this.absolute(storagePath), bytes);
    this.db
      .delete(documentAssets)
      .where(and(eq(documentAssets.documentId, documentId), eq(documentAssets.kind, kind)))
      .run();
    this.db.insert(documentAssets).values({ id: randomUUID(), documentId, kind, storagePath, mime, createdAt: this.now() }).run();
  }

  readAsset(documentId: string, kind: 'thumbnail' | 'model_image'): { bytes: Uint8Array; mime: string } | undefined {
    if (!this.getDocument(documentId)) return undefined;
    const row = this.db
      .select()
      .from(documentAssets)
      .where(and(eq(documentAssets.documentId, documentId), eq(documentAssets.kind, kind)))
      .get();
    if (!row) return undefined;
    const file = this.absolute(row.storagePath);
    return existsSync(file) ? { bytes: new Uint8Array(readFileSync(file)), mime: row.mime } : undefined;
  }

  // ------------------------------------------------------------- messages

  attachToMessage(messageId: string, documentIds: string[]): void {
    for (const documentId of documentIds) {
      if (!this.getDocument(documentId)) continue;
      this.db.insert(messageDocuments).values({ messageId, documentId }).onConflictDoNothing().run();
    }
  }

  messageAttachments(messageIds: string[]): Map<string, StoredDocument[]> {
    const out = new Map<string, StoredDocument[]>();
    if (!messageIds.length) return out;
    const rows = this.db.select().from(messageDocuments).where(inArray(messageDocuments.messageId, messageIds)).all();
    for (const row of rows) {
      const doc = this.getDocument(row.documentId);
      if (doc) out.set(row.messageId, [...(out.get(row.messageId) ?? []), doc]);
    }
    return out;
  }

  /** Counts for diagnostics. No names, no text. */
  stats(): { collections: number; documents: number; chunks: number; embedded: number; failed: number } {
    const one = (query: string) => (this.sqlite.prepare(query).get(this.ownerId) as { n: number }).n;
    return {
      collections: one('SELECT count(*) AS n FROM knowledge_collections WHERE owner_id = ?'),
      documents: one('SELECT count(*) AS n FROM documents WHERE owner_id = ? AND superseded = 0'),
      chunks: one('SELECT count(*) AS n FROM document_chunks WHERE owner_id = ?'),
      embedded: one('SELECT count(*) AS n FROM document_chunks WHERE owner_id = ? AND embedding_model IS NOT NULL'),
      failed: one("SELECT count(*) AS n FROM documents WHERE owner_id = ? AND status = 'failed'"),
    };
  }
}
