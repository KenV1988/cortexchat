'use client';

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { api } from '../../lib/client/api';
import { STATUS_LABEL, formatSize, uploadDocument, type CollectionRow, type DocumentRow, type FolderRow } from '../../lib/client/knowledgeTypes';
import { DataAnalysis } from './DataAnalysis';

interface ProjectRow {
  id: string;
  name: string;
}

interface Detail {
  document: DocumentRow;
  versions: Array<{ id: string; version: number; filename: string; sizeBytes: number; superseded: boolean; status: string; createdAt: number }>;
  tables: Array<{ name: string; columns: string[]; rows: number; truncated: boolean }>;
  hasThumbnail: boolean;
}

interface Part {
  id: number;
  seq: number;
  kind: string;
  heading: string;
  where: string;
  text: string;
}

interface SearchHit {
  chunkId: number;
  documentId: string;
  filename: string;
  where: string;
  heading: string;
  text: string;
  matched: string[];
}

interface Formats {
  formats: Array<{ kind: string; label: string; extensions: string[] }>;
  maxFileBytes: number;
}

const button = 'rounded-md border border-[var(--border)] px-2 py-0.5 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-50';
const input = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';

function statusText(doc: DocumentRow): string {
  if (doc.status === 'failed') return `could not be read${doc.error ? `: ${doc.error}` : ''}`;
  if (doc.status === 'ready') {
    if (doc.extractionStatus === 'ocr_unavailable') return 'stored; text recognition is not available, so it cannot be searched';
    const index = doc.indexStatus === 'embedded' ? 'keyword and meaning search' : 'keyword search';
    return doc.chunkCount > 0 ? `ready — ${doc.chunkCount} part${doc.chunkCount === 1 ? '' : 's'}, ${index}${doc.ocrUsed ? ', OCR used' : ''}` : 'ready — no text found in it';
  }
  if (doc.status === 'processing' || doc.active) return 'being read…';
  return STATUS_LABEL[doc.status];
}

/** Preview of one document: what was extracted, part by part, its versions, and calculations over its tables. */
function DocumentPreview({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<Detail | undefined>();
  const [parts, setParts] = useState<Part[]>([]);
  const [error, setError] = useState<string | undefined>();

  const loadParts = useCallback(
    async (from: number) => {
      const res = await api<{ parts: Part[] }>(`/api/documents/${encodeURIComponent(id)}/chunks?from=${from}&count=10`);
      setParts((prev) => (from === 0 ? res.parts : [...prev, ...res.parts]));
    },
    [id],
  );

  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    setParts([]);
    setError(undefined);
    api<Detail>(`/api/documents/${encodeURIComponent(id)}`)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        if (d.document.chunkCount > 0) void loadParts(0).catch(() => undefined);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : 'Could not open the document.'));
    return () => {
      cancelled = true;
    };
  }, [id, loadParts]);

  const doc = detail?.document;
  return (
    <aside className="mt-4 rounded-lg border border-[var(--border)] p-3" data-testid="document-preview">
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 break-words text-sm font-semibold">{doc?.filename ?? 'Document'}</h2>
        <button type="button" className={button} onClick={onClose}>
          Close
        </button>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {doc && detail && (
        <>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {doc.kind} · {formatSize(doc.sizeBytes)} · version {doc.version}
            {doc.meta.pages ? ` · ${doc.meta.pages} page${doc.meta.pages === 1 ? '' : 's'}` : ''} · {statusText(doc)}
          </p>
          {detail.hasThumbnail && (
            // The preview picture is made by the application from the stored file and served from this app only.
            <img src={`/api/documents/${encodeURIComponent(doc.id)}/file?kind=thumbnail`} alt={`Preview of ${doc.filename}`} className="mt-2 max-h-48 rounded border border-[var(--border)]" data-testid="document-thumbnail" />
          )}
          {(doc.meta.warnings ?? []).length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs text-amber-600" data-testid="document-warnings">
              {doc.meta.warnings!.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {doc.meta.ocr && doc.meta.ocr.length > 0 && (
            <p className="mt-1 text-xs text-[var(--text-muted)]" data-testid="document-ocr">
              Text recognised by OCR on {doc.meta.ocr.length} page{doc.meta.ocr.length === 1 ? '' : 's'}
              {doc.meta.ocr.some((o) => o.confidence !== undefined) ? ` (engine confidence ${Math.round(Math.min(...doc.meta.ocr.map((o) => o.confidence ?? 100)))}–${Math.round(Math.max(...doc.meta.ocr.map((o) => o.confidence ?? 0)))} %)` : ''}. Recognised text can contain mistakes.
            </p>
          )}
          <p className="mt-2 flex flex-wrap gap-2 text-xs">
            <a className="underline" href={`/api/documents/${encodeURIComponent(doc.id)}/file`}>
              Download original
            </a>
            <a className="underline" href={`/api/documents/${encodeURIComponent(doc.id)}/file?kind=text`}>
              Export extracted text
            </a>
          </p>
          {detail.versions.length > 1 && (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer">Versions ({detail.versions.length})</summary>
              <ul className="mt-1">
                {detail.versions.map((v) => (
                  <li key={v.id}>
                    Version {v.version}: {v.filename} · {formatSize(v.sizeBytes)} · {new Date(v.createdAt).toLocaleString()} {v.superseded ? '(kept as history, not searched)' : '(current)'}{' '}
                    <a className="underline" href={`/api/documents/${encodeURIComponent(v.id)}/file`}>
                      download
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {detail.tables.length > 0 && doc.status === 'ready' && <DataAnalysis documentId={doc.id} tables={detail.tables} />}
          {parts.length > 0 && (
            <section className="mt-3">
              <h3 className="text-sm font-semibold">Extracted text</h3>
              <p className="text-xs text-[var(--text-muted)]">This is what cortexchat read from the file and searches in. Each part shows where in the file it comes from.</p>
              <ul className="mt-1 max-h-96 space-y-2 overflow-y-auto">
                {parts.map((p) => (
                  <li key={p.id} className="rounded border border-[var(--border)] p-2 text-xs" data-testid="document-part">
                    <p className="text-[11px] text-[var(--text-muted)]">{p.where || `part ${p.seq + 1}`}</p>
                    <p className="whitespace-pre-wrap">{p.text}</p>
                  </li>
                ))}
              </ul>
              {parts.length < doc.chunkCount && (
                <button type="button" className={`${button} mt-2`} onClick={() => void loadParts(parts.length).catch(() => undefined)}>
                  Show more ({parts.length} of {doc.chunkCount})
                </button>
              )}
            </section>
          )}
          <p className="mt-3">
            <button
              type="button"
              className={`${button} text-red-500`}
              onClick={() => {
                if (!confirm(`Delete "${doc.filename}" with all its versions, its extracted text and its search index entries? The file is removed from cortexchat only.`)) return;
                void api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' }).then(() => {
                  onChanged();
                  onClose();
                });
              }}
            >
              Delete document
            </button>
          </p>
        </>
      )}
    </aside>
  );
}

/** Knowledge collections: the user's own documents, grouped, searchable, and tied to projects when wanted. */
export function KnowledgeCenter() {
  const [collections, setCollections] = useState<CollectionRow[]>([]);
  const [formats, setFormats] = useState<Formats | undefined>();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [name, setName] = useState('');
  const [folderPath, setFolderPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ results: SearchHit[]; meaningSearch: boolean } | undefined>();
  const [preview, setPreview] = useState<string | undefined>();
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | undefined>(undefined);

  const fail = (e: unknown, fallback: string) => setError(e instanceof Error ? e.message : fallback);

  const loadCollections = useCallback(async () => {
    const res = await api<{ collections: CollectionRow[] } & Formats>('/api/collections');
    setCollections(res.collections);
    setFormats({ formats: res.formats, maxFileBytes: res.maxFileBytes });
    setSelectedId((current) => (current && res.collections.some((c) => c.id === current) ? current : res.collections[0]?.id));
  }, []);

  const loadDocuments = useCallback(async (collectionId: string) => {
    const res = await api<{ documents: DocumentRow[] }>(`/api/collections/${encodeURIComponent(collectionId)}`);
    setDocuments(res.documents);
  }, []);

  useEffect(() => {
    loadCollections().catch((e: unknown) => fail(e, 'Could not load the collections.'));
    api<{ projects: ProjectRow[] }>('/api/projects')
      .then((p) => setProjects(p.projects))
      .catch(() => undefined);
  }, [loadCollections]);

  useEffect(() => {
    setDocuments([]);
    setHits(undefined);
    setPreview(undefined);
    if (selectedId) loadDocuments(selectedId).catch((e: unknown) => fail(e, 'Could not load the documents.'));
  }, [selectedId, loadDocuments]);

  // While something is being read, refresh its state.
  const working = documents.some((d) => d.status === 'queued' || d.status === 'processing');
  useEffect(() => {
    if (!working || !selectedId) return;
    const timer = setInterval(() => {
      loadDocuments(selectedId).catch(() => undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, [working, selectedId, loadDocuments]);

  const selected = collections.find((c) => c.id === selectedId);

  async function createCollection() {
    if (!name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const { collection } = await api<{ collection: CollectionRow }>('/api/collections', { method: 'POST', body: { name: name.trim() } });
      setName('');
      await loadCollections();
      setSelectedId(collection.id);
    } catch (e) {
      fail(e, 'The collection could not be created.');
    } finally {
      setBusy(false);
    }
  }

  async function upload(files: File[]) {
    if (!selectedId || files.length === 0) return;
    setError(undefined);
    setNotice(undefined);
    setUploading((n) => n + files.length);
    const problems: string[] = [];
    let duplicates = 0;
    for (const file of files) {
      try {
        const res = await uploadDocument(file, file.name, { collectionId: selectedId });
        if (res.duplicate) duplicates += 1;
      } catch (e) {
        problems.push(`${file.name}: ${e instanceof Error ? e.message : 'upload failed'}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (problems.length) setError(problems.join(' '));
    if (duplicates) setNotice(`${duplicates} file${duplicates === 1 ? ' was' : 's were'} already in this collection with the same content and ${duplicates === 1 ? 'was' : 'were'} not stored again.`);
    await loadDocuments(selectedId).catch(() => undefined);
    await loadCollections().catch(() => undefined);
  }

  async function act(doc: DocumentRow, action: 'cancel' | 'reprocess') {
    setError(undefined);
    try {
      await api(`/api/documents/${encodeURIComponent(doc.id)}/actions`, { method: 'POST', body: { action } });
      if (selectedId) await loadDocuments(selectedId);
    } catch (e) {
      fail(e, 'That did not work.');
    }
  }

  async function removeDocument(doc: DocumentRow) {
    if (!confirm(`Delete "${doc.filename}" with all its versions, its extracted text and its search index entries? The file is removed from cortexchat only.`)) return;
    try {
      await api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      if (preview === doc.id) setPreview(undefined);
      if (selectedId) await loadDocuments(selectedId);
      await loadCollections();
    } catch (e) {
      fail(e, 'The document could not be deleted.');
    }
  }

  async function replace(file: File) {
    const id = replaceTarget.current;
    if (!id || !selectedId) return;
    setError(undefined);
    try {
      const res = await uploadDocument(file, file.name, { replaces: id });
      setNotice(res.duplicate ? 'That file has the same content as the current version; nothing was replaced.' : 'The new version is being read. The previous version is kept as history.');
      await loadDocuments(selectedId);
    } catch (e) {
      fail(e, 'The file could not be replaced.');
    }
  }

  async function addFolder() {
    if (!selectedId || !folderPath.trim()) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const res = await api<{ result: Record<string, number | boolean> }>(`/api/collections/${encodeURIComponent(selectedId)}/folders`, { method: 'POST', body: { path: folderPath.trim(), sync: true } });
      setFolderPath('');
      setNotice(describeScan(res.result));
      await loadCollections();
      await loadDocuments(selectedId);
    } catch (e) {
      fail(e, 'The folder could not be added.');
    } finally {
      setBusy(false);
    }
  }

  async function syncFolder(folder: FolderRow) {
    if (!selectedId) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = await api<{ result: Record<string, number | boolean> }>(`/api/collections/${encodeURIComponent(selectedId)}/folders/${encodeURIComponent(folder.id)}`, { method: 'POST' });
      setNotice(describeScan(res.result));
      await loadCollections();
      await loadDocuments(selectedId);
    } catch (e) {
      fail(e, 'The folder could not be read.');
    } finally {
      setBusy(false);
    }
  }

  async function removeFolder(folder: FolderRow) {
    if (!selectedId) return;
    const removeDocs = confirm(`Stop using "${folder.rootPath}".\n\nOK: also remove the documents that came from it from this collection.\nCancel: keep those documents.\n\nFiles on disk are never touched.`);
    try {
      await api(`/api/collections/${encodeURIComponent(selectedId)}/folders/${encodeURIComponent(folder.id)}?documents=${removeDocs ? 'remove' : 'keep'}`, { method: 'DELETE' });
      await loadCollections();
      await loadDocuments(selectedId);
    } catch (e) {
      fail(e, 'The folder could not be removed.');
    }
  }

  async function search() {
    if (!selectedId || query.trim().length < 2) return;
    setError(undefined);
    try {
      setHits(await api<{ results: SearchHit[]; meaningSearch: boolean }>('/api/documents/search', { method: 'POST', body: { query: query.trim(), collectionIds: [selectedId] } }));
    } catch (e) {
      fail(e, 'The search failed.');
    }
  }

  async function patchCollection(patch: { name?: string; projectId?: string | null }) {
    if (!selectedId) return;
    try {
      await api(`/api/collections/${encodeURIComponent(selectedId)}`, { method: 'PATCH', body: patch });
      await loadCollections();
    } catch (e) {
      fail(e, 'The collection could not be changed.');
    }
  }

  async function deleteCollection() {
    if (!selected) return;
    if (!confirm(`Delete the collection "${selected.name}" and its ${selected.documentCount} document(s)? Stored copies, extracted text and index entries are removed. Files in folders on disk are not touched.`)) return;
    try {
      await api(`/api/collections/${encodeURIComponent(selected.id)}`, { method: 'DELETE' });
      setSelectedId(undefined);
      await loadCollections();
    } catch (e) {
      fail(e, 'The collection could not be deleted.');
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    void upload([...e.dataTransfer.files]);
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl p-4">
        <h1 className="text-xl font-semibold">Knowledge</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Your own documents, grouped into collections. Files are stored, read and indexed on this computer; nothing is uploaded anywhere. Documents are source material for answers — they do not become memories.
        </p>
        <div aria-live="polite">
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-500" data-testid="knowledge-error">
              {error}
            </p>
          )}
          {notice && (
            <p className="mt-2 text-sm text-[var(--text-muted)]" data-testid="knowledge-notice">
              {notice}
            </p>
          )}
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-[220px_1fr]">
          <nav aria-label="Collections">
            <ul className="space-y-0.5" data-testid="collection-list">
              {collections.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-[var(--bg-subtle)] ${c.id === selectedId ? 'bg-[var(--bg-subtle)] font-medium' : ''}`}
                    aria-current={c.id === selectedId}
                  >
                    <span className="truncate">{c.name}</span>
                    <span className="shrink-0 text-xs text-[var(--text-muted)]">{c.documentCount}</span>
                  </button>
                </li>
              ))}
              {collections.length === 0 && <li className="px-2 py-1 text-sm text-[var(--text-muted)]">No collections yet.</li>}
            </ul>
            <form
              className="mt-3 flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void createCollection();
              }}
            >
              <input className={`${input} min-w-0 flex-1`} value={name} onChange={(e) => setName(e.target.value)} placeholder="New collection" aria-label="New collection name" maxLength={120} data-testid="collection-name" />
              <button type="submit" className={button} disabled={busy || !name.trim()} data-testid="collection-create">
                Add
              </button>
            </form>
          </nav>

          <main>
            {!selected && <p className="text-sm text-[var(--text-muted)]">Create a collection, then add documents to it.</p>}
            {selected && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold" data-testid="collection-title">
                    {selected.name}
                  </h2>
                  <button
                    type="button"
                    className={button}
                    onClick={() => {
                      const next = prompt('Collection name', selected.name)?.trim();
                      if (next && next !== selected.name) void patchCollection({ name: next });
                    }}
                  >
                    Rename
                  </button>
                  <label className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
                    Project
                    <select
                      className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[var(--text)]"
                      value={selected.projectId ?? ''}
                      onChange={(e) => void patchCollection({ projectId: e.target.value || null })}
                      title="Conversations of this project search this collection without it being selected. Other projects never see it unless you select it."
                      data-testid="collection-project"
                    >
                      <option value="">(none)</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className={`${button} text-red-500`} onClick={() => void deleteCollection()} data-testid="collection-delete">
                    Delete collection
                  </button>
                </div>

                <div
                  className={`mt-3 rounded-lg border border-dashed p-3 text-sm ${dragging ? 'border-[var(--accent)] bg-[var(--bg-subtle)]' : 'border-[var(--border)]'}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                  data-testid="upload-area"
                >
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    data-testid="upload-input"
                    onChange={(e) => {
                      void upload([...(e.target.files ?? [])]);
                      e.target.value = '';
                    }}
                  />
                  <input
                    ref={replaceRef}
                    type="file"
                    className="hidden"
                    data-testid="replace-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void replace(file);
                      e.target.value = '';
                    }}
                  />
                  <button type="button" className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white" onClick={() => fileRef.current?.click()}>
                    Add files
                  </button>{' '}
                  <span className="text-[var(--text-muted)]">or drop them here.{uploading > 0 ? ` Uploading ${uploading}…` : ''}</span>
                  {formats && (
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      Accepted: {formats.formats.map((f) => f.label).join(', ')}. Up to {formatSize(formats.maxFileBytes)} per file. A file is recognised by its content, not its name; programs and scripts are refused.
                    </p>
                  )}
                </div>

                <details className="mt-3 text-sm" data-testid="folders">
                  <summary className="cursor-pointer">Folders on this computer ({selected.folders.length})</summary>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    A folder you add here is read for supported files; nothing else on the computer is ever scanned. Password stores, key files, browser profiles and system folders are refused. &quot;Synchronise&quot; reads the folder again: new and changed files are added, files that are gone are removed
                    from the collection.
                  </p>
                  <ul className="mt-1 space-y-1">
                    {selected.folders.map((f) => (
                      <li key={f.id} className="flex flex-wrap items-center gap-2 text-xs" data-testid="folder-row">
                        <span className="break-all font-mono">{f.rootPath}</span>
                        <span className="text-[var(--text-muted)]">{f.lastError ? `last read failed: ${f.lastError}` : f.lastSyncedAt ? `read ${new Date(f.lastSyncedAt).toLocaleString()}` : 'not read yet'}</span>
                        <button type="button" className={button} disabled={busy} onClick={() => void syncFolder(f)} data-testid="folder-sync">
                          Synchronise
                        </button>
                        <button type="button" className={button} onClick={() => void removeFolder(f)}>
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                  <form
                    className="mt-2 flex gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void addFolder();
                    }}
                  >
                    <input className={`${input} min-w-0 flex-1 font-mono text-xs`} value={folderPath} onChange={(e) => setFolderPath(e.target.value)} placeholder="Full path, e.g. C:\Users\you\Documents\Contracts" aria-label="Folder path" data-testid="folder-path" />
                    <button type="submit" className={button} disabled={busy || !folderPath.trim()} data-testid="folder-add">
                      Add folder
                    </button>
                  </form>
                </details>

                <form
                  className="mt-3 flex gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void search();
                  }}
                >
                  <input className={`${input} min-w-0 flex-1`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search in this collection" aria-label="Search in this collection" data-testid="knowledge-search" />
                  <button type="submit" className={button} disabled={query.trim().length < 2}>
                    Search
                  </button>
                  {hits && (
                    <button type="button" className={button} onClick={() => setHits(undefined)}>
                      Clear
                    </button>
                  )}
                </form>
                {hits && (
                  <section className="mt-2" data-testid="search-results">
                    <p className="text-xs text-[var(--text-muted)]">
                      {hits.results.length} passage{hits.results.length === 1 ? '' : 's'} found by {hits.meaningSearch ? 'keyword and meaning search' : 'keyword search (no local embedding model is ready, so meaning search is off)'}.
                    </p>
                    <ul className="mt-1 space-y-2">
                      {hits.results.map((h) => (
                        <li key={h.chunkId} className="rounded border border-[var(--border)] p-2 text-xs" data-testid="search-hit">
                          <button type="button" className="font-medium hover:underline" onClick={() => setPreview(h.documentId)}>
                            {h.filename}
                          </button>
                          {h.where ? ` — ${h.where}` : ''}
                          <p className="mt-1 whitespace-pre-wrap text-[var(--text-muted)]">{h.text.length > 500 ? `${h.text.slice(0, 500)}…` : h.text}</p>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <table className="mt-4 w-full text-left text-sm" data-testid="document-table">
                  <thead className="text-xs text-[var(--text-muted)]">
                    <tr>
                      <th className="py-1 font-medium">Document</th>
                      <th className="py-1 font-medium">Size</th>
                      <th className="py-1 font-medium">State</th>
                      <th className="py-1 font-medium">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {documents.map((d) => {
                      const inProgress = d.status === 'queued' || d.status === 'processing';
                      return (
                        <tr key={d.id} className="border-t border-[var(--border)] align-top" data-testid="document-row" data-status={d.status}>
                          <td className="py-1.5 pr-2">
                            <button type="button" className="break-all text-left hover:underline" onClick={() => setPreview(d.id)} data-testid="document-open">
                              {d.filename}
                            </button>
                            <span className="block text-xs text-[var(--text-muted)]">
                              {d.kind}
                              {d.version > 1 ? ` · version ${d.version}` : ''}
                              {d.source === 'folder' ? ' · from a folder' : ''}
                            </span>
                          </td>
                          <td className="py-1.5 pr-2 text-xs text-[var(--text-muted)]">{formatSize(d.sizeBytes)}</td>
                          <td className={`py-1.5 pr-2 text-xs ${d.status === 'failed' ? 'text-red-500' : 'text-[var(--text-muted)]'}`} data-testid="document-status">
                            {statusText(d)}
                          </td>
                          <td className="py-1.5 text-right">
                            <span className="flex flex-wrap justify-end gap-1">
                              {inProgress ? (
                                <button type="button" className={button} onClick={() => void act(d, 'cancel')} data-testid="document-cancel">
                                  Cancel
                                </button>
                              ) : (
                                <button type="button" className={button} onClick={() => void act(d, 'reprocess')} title="Read the stored file again from the start">
                                  Read again
                                </button>
                              )}
                              <button
                                type="button"
                                className={button}
                                onClick={() => {
                                  replaceTarget.current = d.id;
                                  replaceRef.current?.click();
                                }}
                                title="Upload a new version; the current one is kept as history"
                              >
                                Replace
                              </button>
                              <button type="button" className={`${button} text-red-500`} onClick={() => void removeDocument(d)} data-testid="document-delete">
                                Delete
                              </button>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {documents.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-3 text-sm text-[var(--text-muted)]">
                          No documents in this collection yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>

                {preview && <DocumentPreview id={preview} onClose={() => setPreview(undefined)} onChanged={() => void loadDocuments(selected.id).catch(() => undefined)} />}
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

function describeScan(result: Record<string, number | boolean>): string {
  const n = (key: string) => Number(result[key] ?? 0);
  const parts = [`${n('added')} added`, `${n('updated')} updated`, `${n('removed')} removed`, `${n('unchanged')} unchanged`];
  if (n('refused')) parts.push(`${n('refused')} not a supported document`);
  if (n('skippedSecret')) parts.push(`${n('skippedSecret')} skipped because they look like password or key files`);
  if (result.truncated) parts.push('the folder holds more files than are read in one go');
  return `Folder read: ${parts.join(', ')}.`;
}
