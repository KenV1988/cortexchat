import 'server-only';
import { conversations } from '@cortexchat/db';
import { DocumentError, SUPPORTED_FORMATS, checkFolder, type Collection, type CollectionFolder, type StoredDocument } from '@cortexchat/documents';
import { presentFolder, runFolderSync } from './folderSync';
import { AnalysisError, ArtifactError, type Artifact } from '@cortexchat/artifacts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { loadSecurityConfig } from '../security/config';
import { getDb } from './db';
import { PublicError, readBytes } from './http';
import { cancelDocument, dataDir, documentLimits, enqueueDocument, getDocumentPipeline, getDocumentStore, processingState } from './knowledge';
import { getProjectStore } from './memory';

/** Shapes and rules shared by the knowledge, document and artifact routes. */

const idSchema = z.string().min(1).max(100);

export const uploadQuerySchema = z
  .object({
    filename: z.string().min(1).max(255),
    collectionId: idSchema.optional(),
    conversationId: idSchema.optional(),
    /** An attachment for a conversation that does not exist yet; the first message binds it. */
    attachment: z.enum(['1']).optional(),
  })
  .strict()
  .refine((q) => !(q.collectionId && (q.conversationId || q.attachment)), { message: 'a file goes either into a collection or into a conversation' });

const HTTP_STATUS: Record<string, number> = {
  too_large: 413,
  unsupported_type: 415,
  dangerous_type: 415,
  empty: 400,
  missing: 404,
  not_found: 404,
};

/** Turns the engines' own refusals into messages the person can act on. Anything else stays an internal error. */
export function publicError(error: unknown): unknown {
  if (error instanceof DocumentError) return new PublicError(`The file was not accepted: ${error.message}.`, HTTP_STATUS[error.code] ?? 422);
  if (error instanceof ArtifactError) return new PublicError(error.message, HTTP_STATUS[error.code] ?? 422);
  if (error instanceof AnalysisError) return new PublicError(error.message, HTTP_STATUS[error.code] ?? 422);
  return error;
}

/** A document as the UI sees it. Storage paths stay on the server. */
export function presentDocument(doc: StoredDocument) {
  const { storagePath: _storagePath, ...rest } = doc;
  void _storagePath;
  const state = processingState();
  return { ...rest, active: state.active === doc.id };
}

export function presentCollection(collection: Collection, folders: CollectionFolder[] = []) {
  return { ...collection, folders: folders.map(presentFolder) };
}

export function presentArtifact(artifact: Artifact) {
  const { storagePath: _storagePath, spec: _spec, ...rest } = artifact;
  void _storagePath;
  void _spec;
  return rest;
}

export function requireDocument(id: string): StoredDocument {
  const doc = getDocumentStore().getDocument(id);
  if (!doc) throw new PublicError('document not found', 404);
  return doc;
}

export function requireCollection(id: string): Collection {
  const collection = getDocumentStore().getCollection(id);
  if (!collection) throw new PublicError('collection not found', 404);
  return collection;
}

export function requireProject(projectId: string | null | undefined): void {
  if (projectId && !getProjectStore().get(projectId)) throw new PublicError('project not found', 404);
}

/** The largest upload this computer accepts: the smaller of the request cap and the document engine's limit. */
export function maxUploadBytes(): number {
  return Math.min(loadSecurityConfig().maxUploadBytes, documentLimits().maxFileBytes);
}

/**
 * Stores an uploaded file and queues it. The type is decided from the
 * bytes; the file name is a label. A file identical to one already in the
 * same place is not stored twice.
 */
export async function acceptUpload(req: Request, target: { filename: string; collectionId?: string; conversationId?: string; replaces?: string }) {
  const bytes = await readBytes(req, maxUploadBytes());
  let temporary = false;
  let projectId: string | undefined;
  if (target.collectionId) projectId = requireCollection(target.collectionId).projectId;
  if (target.conversationId) {
    const row = getDb().select().from(conversations).where(eq(conversations.id, target.conversationId)).get();
    if (!row) throw new PublicError('conversation not found', 404);
    temporary = row.temporary;
    projectId = row.projectId ?? undefined;
  }
  try {
    const result = await getDocumentPipeline().ingest({
      bytes,
      filename: target.filename,
      source: target.collectionId ? 'upload' : 'attachment',
      ...(target.collectionId ? { collectionId: target.collectionId } : {}),
      ...(target.conversationId ? { conversationId: target.conversationId } : {}),
      ...(projectId ? { projectId } : {}),
      temporary,
      ...(target.replaces ? { replaces: target.replaces } : {}),
    });
    if (!result.duplicate) enqueueDocument(result.document.id);
    return { document: presentDocument(result.document), duplicate: result.duplicate };
  } catch (error) {
    throw publicError(error);
  }
}

/** Checks a folder the user wants to add: it must exist, be a real folder, and not be a place where secrets live. */
export function approveFolder(input: string): string {
  const check = checkFolder(input, { dataDir: dataDir() });
  if (!check.ok) throw new PublicError(`That folder cannot be added: ${check.reason}.`, 422);
  return check.path;
}

/** Runs a folder scan now and queues what it found. Reads only inside the approved folder. */
export async function syncFolderNow(folderId: string) {
  try {
    // The folder's exclusion rules apply to a pass the user asks for, too.
    const result = await runFolderSync(folderId, { bounded: false });
    const { queued, manifest: _manifest, ...counts } = result;
    void _manifest;
    return { ...counts, queued: queued.length };
  } catch (error) {
    throw publicError(error);
  }
}

export function stopDocument(id: string): boolean {
  return cancelDocument(id);
}

export function formats() {
  return { formats: SUPPORTED_FORMATS, maxFileBytes: maxUploadBytes(), limits: documentLimits() };
}

/** Bytes as a download. The name is sent RFC 5987-encoded; the type is never one a browser would run. */
export function fileResponse(bytes: Uint8Array, filename: string, mime: string, options: { inline?: boolean } = {}): Response {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const safeInline = options.inline === true && /^(image\/(png|jpeg|webp)|application\/pdf|text\/plain)/.test(mime);
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': safeInline ? mime : mime.startsWith('text/html') || mime.includes('svg') || mime.includes('xml') ? 'application/octet-stream' : mime,
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': `${safeInline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store',
    },
  });
}
