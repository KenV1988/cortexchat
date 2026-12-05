/** Shapes of the document, collection, artifact and research API responses, as the UI uses them. */

export type DocumentStatus = 'queued' | 'processing' | 'ready' | 'failed' | 'cancelled';

export interface DocumentRow {
  id: string;
  collectionId?: string;
  conversationId?: string;
  temporary: boolean;
  source: 'upload' | 'folder' | 'attachment' | 'web';
  sourcePath?: string;
  filename: string;
  kind: string;
  mime: string;
  sizeBytes: number;
  title?: string;
  meta: { pages?: number; warnings?: string[]; ocr?: Array<{ page: number; confidence?: number }> };
  status: DocumentStatus;
  extractionStatus: 'pending' | 'done' | 'failed' | 'ocr_unavailable';
  indexStatus: 'none' | 'text' | 'embedded';
  ocrUsed: boolean;
  error?: string;
  version: number;
  superseded: boolean;
  chunkCount: number;
  createdAt: number;
  updatedAt: number;
  /** True while this file is the one being read right now. */
  active: boolean;
}

export interface FolderRow {
  id: string;
  collectionId: string;
  rootPath: string;
  sync: boolean;
  lastSyncedAt?: number;
  lastResult?: Record<string, number>;
  lastError?: string;
  /** Automatic updating of this folder; absent on servers without folder watching. */
  watching?: FolderWatching;
}

export interface FolderWatching {
  watch: boolean;
  exclude: string[];
  mode: 'events' | 'polling' | 'off';
  changePending: boolean;
  syncing: boolean;
  lastChangeAt?: number;
}

export interface FolderWatchOverview {
  paused: boolean;
  backgroundPaused: boolean;
  watchedCount: number;
  limits: Record<string, number>;
}

export interface CollectionRow {
  id: string;
  projectId?: string;
  name: string;
  description: string;
  documentCount: number;
  folders: FolderRow[];
}

export interface SourceRow {
  n: number;
  kind: string;
  title: string;
  where: string;
  snippet: string;
  cited: boolean;
  /** For a document source: the passage's id, to open it in the document. */
  refId?: string;
  documentId?: string;
  url?: string;
}

export interface AttachmentInfo {
  id: string;
  filename: string;
  kind: string;
  status: string;
  sizeBytes: number;
}

export interface ArtifactRow {
  id: string;
  conversationId?: string;
  projectId?: string;
  taskId?: string;
  filename: string;
  format: string;
  mime: string;
  sizeBytes: number;
  status: 'generating' | 'ready' | 'failed';
  validation?: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail?: string }> };
  warnings: string[];
  error?: string;
  version: number;
  lineageId: string;
  createdAt: number;
}

export interface ResearchInfo {
  available: boolean;
  reason?: string;
  provider?: { id: string; name: string; requiresKey: boolean; costNote: string; destination: string };
  limits: { research: { maxSearches: number; maxSources: number; rounds: number }; deep_research: { maxSearches: number; maxSources: number; rounds: number }; ceiling: { maxSearches: number; maxSources: number } };
}

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  queued: 'waiting to be read',
  processing: 'being read',
  ready: 'ready',
  failed: 'could not be read',
  cancelled: 'cancelled',
};

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function errorOf(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      return (JSON.parse(text) as { error?: string }).error ?? text.slice(0, 300);
    } catch {
      return text.slice(0, 300) || `Request failed (${res.status})`;
    }
  } catch {
    return `Request failed (${res.status})`;
  }
}

/**
 * Uploads one file as raw bytes. The server decides what the file is from
 * its content; the name is only a label.
 */
export async function uploadDocument(
  file: Blob,
  filename: string,
  target: { collectionId?: string; conversationId?: string; replaces?: string },
  signal?: AbortSignal,
): Promise<{ document: DocumentRow; duplicate: boolean }> {
  const query = new URLSearchParams({ filename });
  if (target.collectionId) query.set('collectionId', target.collectionId);
  else if (target.conversationId) query.set('conversationId', target.conversationId);
  else if (!target.replaces) query.set('attachment', '1');
  const url = target.replaces ? `/api/documents/${encodeURIComponent(target.replaces)}/replace?${new URLSearchParams({ filename })}` : `/api/documents?${query}`;
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(await errorOf(res));
  return (await res.json()) as { document: DocumentRow; duplicate: boolean };
}

/** A name for a pasted picture, which arrives without one. */
export function pastedName(type: string, now: Date = new Date()): string {
  const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
  const stamp = now.toISOString().slice(0, 19).replace(/[-:T]/g, '');
  return `pasted-${stamp}.${ext}`;
}
