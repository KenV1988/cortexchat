'use client';

import { FileUp, Library, MoreHorizontal, Pencil, Plus, RefreshCw, Replace, Search, Trash2, Upload, X } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { api } from '../../lib/client/api';
import { uploadDocument, type CollectionRow, type DocumentRow, type DocumentStatus as Status } from '../../lib/client/knowledgeTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Button, cn, ConfirmDialog, Dialog, EmptyState, ErrorNotice, Field, IconButton, Input, Menu, MenuItem, MenuSeparator, Notice, Page, PageHeader, Select, Spinner, useToast } from '../ui';
import { DocumentStatus } from './DocumentStatus';
import { DocumentView } from './DocumentView';
import { FolderPanel } from './FolderPanel';

interface ProjectRow {
  id: string;
  name: string;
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

const STATES: Status[] = ['ready', 'processing', 'queued', 'failed', 'cancelled'];
const STATE_LABEL: Record<Status, MessageKey> = {
  ready: 'artifacts.status.ready',
  processing: 'documents.status.processing',
  queued: 'documents.status.queued',
  failed: 'documents.status.failed',
  cancelled: 'documents.status.cancelled',
};
/** Rows drawn at once; a large collection stays cheap to render. */
const PAGE = 50;

/**
 * Knowledge collections: the user's own documents, grouped, searchable,
 * and tied to projects when wanted.
 *
 * Address: `/knowledge?collection=<id>&doc=<document id>&chunk=<passage id>`.
 * `doc` opens that document; `chunk` opens it at the cited passage and
 * highlights it. `collection` may be left out when `doc` is given.
 */
export function KnowledgeCenter() {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paramCollection = params.get('collection') ?? undefined;
  const paramDoc = params.get('doc') ?? undefined;
  const chunkRaw = params.get('chunk') ?? params.get('loc');
  const paramChunk = chunkRaw !== null && /^\d+$/.test(chunkRaw) ? Number(chunkRaw) : undefined;

  const [collections, setCollections] = useState<CollectionRow[] | null>(null);
  const [formats, setFormats] = useState<Formats | undefined>();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>(paramCollection);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string | undefined>();
  const [problems, setProblems] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ results: SearchHit[]; meaningSearch: boolean } | undefined>();
  const [filter, setFilter] = useState('');
  const [filterText, setFilterText] = useState('');
  const [stateFilter, setStateFilter] = useState<Status | ''>('');
  const [shown, setShown] = useState(PAGE);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deletingCollection, setDeletingCollection] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState<DocumentRow | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | undefined>(undefined);
  const resolvedDoc = useRef<string | undefined>(undefined);

  const open = useCallback(
    (next: { collection?: string | undefined; doc?: string | undefined; chunk?: number | undefined }) => {
      const query = new URLSearchParams();
      if (next.collection) query.set('collection', next.collection);
      if (next.doc) query.set('doc', next.doc);
      if (next.doc && next.chunk !== undefined) query.set('chunk', String(next.chunk));
      const text = query.toString();
      router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
    },
    [router, pathname],
  );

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
    loadCollections().catch(setError);
    api<{ projects: ProjectRow[] }>('/api/projects')
      .then((p) => setProjects(p.projects))
      .catch(() => undefined);
  }, [loadCollections]);

  // The address decides the collection when it names one.
  useEffect(() => {
    if (paramCollection) setSelectedId(paramCollection);
  }, [paramCollection]);

  // A link that names only a document: find its collection.
  useEffect(() => {
    if (!paramDoc || paramCollection || resolvedDoc.current === paramDoc) return;
    resolvedDoc.current = paramDoc;
    api<{ document: DocumentRow }>(`/api/documents/${encodeURIComponent(paramDoc)}`)
      .then((d) => d.document.collectionId && setSelectedId(d.document.collectionId))
      .catch(() => undefined);
  }, [paramDoc, paramCollection]);

  useEffect(() => {
    setDocuments([]);
    setHits(undefined);
    setShown(PAGE);
    if (selectedId) loadDocuments(selectedId).catch(setError);
  }, [selectedId, loadDocuments]);

  // While something is being read, refresh its state.
  const working = documents.some((d) => d.status === 'queued' || d.status === 'processing');
  useEffect(() => {
    if (!working || !selectedId) return;
    const timer = setInterval(() => void loadDocuments(selectedId).catch(() => undefined), 1500);
    return () => clearInterval(timer);
  }, [working, selectedId, loadDocuments]);

  // The name filter waits for a pause in typing.
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilter(filterText.trim().toLowerCase());
      setShown(PAGE);
    }, 200);
    return () => clearTimeout(timer);
  }, [filterText]);

  const selected = collections?.find((c) => c.id === selectedId);
  const visible = useMemo(() => documents.filter((d) => (!filter || d.filename.toLowerCase().includes(filter)) && (!stateFilter || d.status === stateFilter)), [documents, filter, stateFilter]);

  const refresh = useCallback(async () => {
    await loadCollections();
    if (selectedId) await loadDocuments(selectedId);
  }, [loadCollections, loadDocuments, selectedId]);

  async function attempt(action: () => Promise<void>) {
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e);
    }
  }

  async function createCollection() {
    if (!name.trim()) return;
    setBusy(true);
    await attempt(async () => {
      const { collection } = await api<{ collection: CollectionRow }>('/api/collections', { method: 'POST', body: { name: name.trim() } });
      setName('');
      await loadCollections();
      setSelectedId(collection.id);
      open({ collection: collection.id });
    });
    setBusy(false);
  }

  async function upload(files: File[]) {
    if (!selectedId || files.length === 0) return;
    setError(undefined);
    setNotice(undefined);
    setProblems([]);
    setUploading((n) => n + files.length);
    const failed: string[] = [];
    let duplicates = 0;
    for (const file of files) {
      try {
        const res = await uploadDocument(file, file.name, { collectionId: selectedId });
        if (res.duplicate) duplicates += 1;
      } catch (e) {
        failed.push(`${file.name}: ${e instanceof Error && e.message ? e.message : t('knowledge.uploadFailed', { name: file.name })}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    setProblems(failed);
    if (duplicates) setNotice(t('knowledge.duplicates', { count: duplicates }));
    await refresh().catch(() => undefined);
  }

  const act = (doc: DocumentRow, action: 'cancel' | 'reprocess') =>
    attempt(async () => {
      await api(`/api/documents/${encodeURIComponent(doc.id)}/actions`, { method: 'POST', body: { action } });
      if (selectedId) await loadDocuments(selectedId);
    });

  const removeDocument = (doc: DocumentRow) =>
    attempt(async () => {
      await api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      setDeletingDoc(null);
      if (paramDoc === doc.id) open({ collection: selectedId });
      await refresh();
      toast({ message: t('documents.deleted', { name: doc.filename }) });
    });

  async function replace(file: File) {
    const id = replaceTarget.current;
    if (!id || !selectedId) return;
    setNotice(undefined);
    await attempt(async () => {
      const res = await uploadDocument(file, file.name, { replaces: id });
      setNotice(res.duplicate ? t('documents.sameContent') : t('documents.newVersion'));
      await loadDocuments(selectedId);
      // The new version has a new id: follow it if the old one was open.
      if (paramDoc === id && !res.duplicate) open({ collection: selectedId, doc: res.document.id });
    });
  }

  const search = () =>
    attempt(async () => {
      if (!selectedId || query.trim().length < 2) return;
      setHits(await api<{ results: SearchHit[]; meaningSearch: boolean }>('/api/documents/search', { method: 'POST', body: { query: query.trim(), collectionIds: [selectedId] } }));
    });

  const patchCollection = (patch: { name?: string; projectId?: string | null }) =>
    attempt(async () => {
      if (!selectedId) return;
      await api(`/api/collections/${encodeURIComponent(selectedId)}`, { method: 'PATCH', body: patch });
      await loadCollections();
    });

  const deleteCollection = () =>
    attempt(async () => {
      if (!selected) return;
      await api(`/api/collections/${encodeURIComponent(selected.id)}`, { method: 'DELETE' });
      setDeletingCollection(false);
      setSelectedId(undefined);
      open({});
      await loadCollections();
    });

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    void upload([...e.dataTransfer.files]);
  }

  return (
    <Page width="wide">
      <PageHeader title={t('knowledge.title')} description={t('knowledge.intro')} />

      <div aria-live="polite" className="flex flex-col gap-2 empty:hidden">
        {error !== undefined && (
          <div data-testid="knowledge-error">
            <ErrorNotice error={error} />
          </div>
        )}
        {problems.length > 0 && (
          <Notice tone="danger" data-testid="knowledge-error">
            <ul>
              {problems.map((p, i) => (
                <li key={i} className="break-words">
                  {p}
                </li>
              ))}
            </ul>
          </Notice>
        )}
        {notice && (
          <Notice tone="info" data-testid="knowledge-notice">
            {notice}
          </Notice>
        )}
      </div>

      <div className="mt-4 grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label={t('knowledge.collections')}>
          <h2 className="text-fg-subtle px-2 pb-1 text-xs font-medium">{t('knowledge.collections')}</h2>
          <ul className="flex flex-col gap-px" data-testid="collection-list">
            {(collections ?? []).map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(c.id);
                    open({ collection: c.id });
                  }}
                  className={cn('text-fg-muted hover:bg-surface-2 hover:text-fg flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-base', c.id === selectedId && 'bg-surface-2 text-fg font-medium')}
                  aria-current={c.id === selectedId ? 'true' : undefined}
                >
                  <span className="truncate">{c.name}</span>
                  <span className="text-fg-subtle shrink-0 text-xs">{fmt.number(c.documentCount)}</span>
                </button>
              </li>
            ))}
            {collections !== null && collections.length === 0 && <li className="text-fg-muted px-2 py-1 text-sm">{t('knowledge.noCollections')}</li>}
          </ul>
          <form
            className="mt-3 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void createCollection();
            }}
          >
            <Input className="h-control-sm min-w-0 flex-1 text-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('knowledge.newCollection')} aria-label={t('knowledge.newCollectionLabel')} maxLength={120} data-testid="collection-name" />
            <IconButton type="submit" label={t('common.add')} variant="secondary" size="sm" disabled={busy || !name.trim()} data-testid="collection-create">
              <Plus size={15} aria-hidden />
            </IconButton>
          </form>
        </nav>

        <div className="min-w-0">
          {collections !== null && !selected && <EmptyState icon={<Library size={28} aria-hidden />} title={t('knowledge.emptyPick')} />}
          {selected && (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 className="text-fg min-w-0 text-lg font-semibold break-words" data-testid="collection-title">
                  {selected.name}
                </h2>
                <label className="text-fg-muted flex items-center gap-1.5 text-sm" title={t('knowledge.projectHint')}>
                  {t('knowledge.project')}
                  <Select className="h-control-sm w-auto max-w-44 text-sm" value={selected.projectId ?? ''} onChange={(e) => void patchCollection({ projectId: e.target.value || null })} data-testid="collection-project">
                    <option value="">{t('knowledge.projectNone')}</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <div className="ml-auto flex gap-2">
                  <Button size="sm" icon={<Pencil size={14} aria-hidden />} onClick={() => setRenaming(selected.name)}>
                    {t('common.rename')}
                  </Button>
                  <Button size="sm" variant="danger-ghost" icon={<Trash2 size={14} aria-hidden />} onClick={() => setDeletingCollection(true)} data-testid="collection-delete">
                    {t('knowledge.deleteCollection')}
                  </Button>
                </div>
              </div>

              <div
                className={cn('mt-3 rounded-lg border border-dashed p-4 text-sm transition-colors', dragging ? 'border-accent bg-accent-soft' : 'border-line-strong')}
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
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="primary" icon={<Upload size={15} aria-hidden />} onClick={() => fileRef.current?.click()}>
                    {t('knowledge.addFiles')}
                  </Button>
                  <span className="text-fg-muted flex items-center gap-1.5">
                    <FileUp size={15} aria-hidden />
                    {t('knowledge.dropHere')}
                  </span>
                  {uploading > 0 && (
                    <span className="text-fg-muted flex items-center gap-1.5" role="status">
                      <Spinner size={13} />
                      {t('knowledge.uploading', { count: uploading })}
                    </span>
                  )}
                </div>
                {formats && <p className="text-fg-muted mt-2 text-xs">{t('knowledge.accepted', { formats: formats.formats.map((f) => f.label).join(', '), size: fmt.bytes(formats.maxFileBytes) })}</p>}
              </div>

              <FolderPanel collection={selected} onChanged={refresh} />

              <form
                className="mt-4 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void search();
                }}
              >
                <div className="relative min-w-0 flex-1 basis-56">
                  <Search size={15} className="text-fg-subtle pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" aria-hidden />
                  <Input className="pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('knowledge.searchPlaceholder')} aria-label={t('knowledge.searchPlaceholder')} data-testid="knowledge-search" />
                </div>
                <Button type="submit" disabled={query.trim().length < 2}>
                  {t('common.search')}
                </Button>
                {hits && (
                  <Button variant="ghost" icon={<X size={14} aria-hidden />} onClick={() => setHits(undefined)}>
                    {t('knowledge.clear')}
                  </Button>
                )}
              </form>
              {hits && (
                <section className="mt-2" data-testid="search-results" aria-live="polite">
                  <p className="text-fg-muted text-sm">
                    {t('knowledge.hits', { count: hits.results.length })} {hits.results.length > 0 ? (hits.meaningSearch ? t('knowledge.hitsMeaning') : t('knowledge.hitsKeyword')) : ''}
                  </p>
                  <ul className="mt-2 flex flex-col gap-2">
                    {hits.results.map((h) => (
                      <li key={h.chunkId} className="border-line rounded-md border p-2.5 text-sm" data-testid="search-hit">
                        <button type="button" className="text-accent-fg font-medium underline-offset-2 hover:underline" onClick={() => open({ collection: selected.id, doc: h.documentId, chunk: h.chunkId })}>
                          {h.filename}
                        </button>
                        {h.where ? <span className="text-fg-muted"> — {h.where}</span> : null}
                        <p className="text-fg-muted mt-1 break-words whitespace-pre-wrap">{h.text.length > 500 ? `${h.text.slice(0, 500)}…` : h.text}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {documents.length > 8 && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <Input className="h-control-sm min-w-0 flex-1 basis-48 text-sm" value={filterText} onChange={(e) => setFilterText(e.target.value)} placeholder={t('knowledge.filterPlaceholder')} aria-label={t('knowledge.filterLabel')} data-testid="document-filter" />
                  <Select
                    className="h-control-sm w-auto text-sm"
                    value={stateFilter}
                    aria-label={t('knowledge.stateFilterLabel')}
                    onChange={(e) => {
                      setStateFilter(e.target.value as Status | '');
                      setShown(PAGE);
                    }}
                  >
                    <option value="">{t('knowledge.stateAll')}</option>
                    {STATES.map((s) => (
                      <option key={s} value={s}>
                        {t(STATE_LABEL[s])}
                      </option>
                    ))}
                  </Select>
                </div>
              )}

              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-base" data-testid="document-table">
                  <thead className="text-fg-muted text-xs">
                    <tr>
                      <th scope="col" className="py-1.5 pr-3 font-medium">
                        {t('documents.columnDocument')}
                      </th>
                      <th scope="col" className="hidden py-1.5 pr-3 font-medium sm:table-cell">
                        {t('documents.columnSize')}
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-medium">
                        {t('documents.columnState')}
                      </th>
                      <th scope="col" className="py-1.5 font-medium">
                        <span className="sr-only">{t('documents.columnActions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.slice(0, shown).map((d) => {
                      const inProgress = d.status === 'queued' || d.status === 'processing';
                      return (
                        <tr key={d.id} className={cn('border-line border-t align-top', paramDoc === d.id && 'bg-surface-2')} data-testid="document-row" data-status={d.status}>
                          <td className="py-2 pr-3">
                            <button type="button" className="text-fg text-left font-medium break-all underline-offset-2 hover:underline" onClick={() => open({ collection: selected.id, doc: d.id })} data-testid="document-open">
                              {d.filename}
                            </button>
                            <span className="text-fg-muted block text-xs">
                              {d.kind}
                              {d.version > 1 ? ` · ${t('documents.version', { n: d.version })}` : ''}
                              {d.source === 'folder' ? ` · ${t('documents.fromFolder')}` : ''}
                              <span className="sm:hidden"> · {fmt.bytes(d.sizeBytes)}</span>
                            </span>
                          </td>
                          <td className="text-fg-muted hidden py-2 pr-3 text-sm whitespace-nowrap sm:table-cell">{fmt.bytes(d.sizeBytes)}</td>
                          <td className="py-2 pr-3" data-testid="document-status">
                            <DocumentStatus doc={d} />
                          </td>
                          <td className="py-1.5 text-right">
                            <Menu
                              align="end"
                              trigger={
                                <IconButton label={t('documents.actionsFor', { name: d.filename })} size="sm" data-testid="document-menu">
                                  <MoreHorizontal size={16} aria-hidden />
                                </IconButton>
                              }
                            >
                              {inProgress ? (
                                <MenuItem icon={<X size={14} aria-hidden />} onSelect={() => void act(d, 'cancel')} data-testid="document-cancel">
                                  {t('documents.cancel')}
                                </MenuItem>
                              ) : (
                                <MenuItem icon={<RefreshCw size={14} aria-hidden />} onSelect={() => void act(d, 'reprocess')}>
                                  {t('documents.readAgain')}
                                </MenuItem>
                              )}
                              <MenuItem
                                icon={<Replace size={14} aria-hidden />}
                                onSelect={() => {
                                  replaceTarget.current = d.id;
                                  replaceRef.current?.click();
                                }}
                              >
                                {t('documents.replace')}
                              </MenuItem>
                              <MenuSeparator />
                              <MenuItem danger icon={<Trash2 size={14} aria-hidden />} onSelect={() => setDeletingDoc(d)} data-testid="document-delete">
                                {t('documents.delete')}
                              </MenuItem>
                            </Menu>
                          </td>
                        </tr>
                      );
                    })}
                    {visible.length === 0 && (
                      <tr>
                        <td colSpan={4} className="text-fg-muted py-4 text-sm">
                          {documents.length === 0 ? t('knowledge.noDocuments') : t('knowledge.noMatch')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {visible.length > shown && (
                <Button size="sm" className="mt-2" onClick={() => setShown((n) => n + PAGE)}>
                  {t('knowledge.showMoreDocs', { shown, total: visible.length })}
                </Button>
              )}

              {paramDoc && <DocumentView key={`${paramDoc}:${paramChunk ?? ''}`} id={paramDoc} chunk={paramChunk} onClose={() => open({ collection: selected.id })} onDelete={setDeletingDoc} />}
            </>
          )}
        </div>
      </div>

      <Dialog
        open={renaming !== null}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={t('knowledge.renameTitle')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!renaming?.trim()}
              onClick={() => {
                const next = renaming?.trim();
                setRenaming(null);
                if (next && next !== selected?.name) void patchCollection({ name: next });
              }}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <Field label={t('knowledge.nameLabel')}>{(ids) => <Input {...ids} autoFocus maxLength={120} value={renaming ?? ''} onChange={(e) => setRenaming(e.target.value)} />}</Field>
      </Dialog>

      <ConfirmDialog
        open={deletingCollection}
        onOpenChange={setDeletingCollection}
        title={selected ? t('knowledge.deleteCollectionTitle', { name: selected.name }) : ''}
        description={selected ? t('knowledge.deleteCollectionBody', { count: selected.documentCount }) : undefined}
        confirmLabel={t('knowledge.deleteCollection')}
        variant="danger"
        onConfirm={() => void deleteCollection()}
      />
      <ConfirmDialog
        open={deletingDoc !== null}
        onOpenChange={(o) => !o && setDeletingDoc(null)}
        title={deletingDoc ? t('documents.deleteTitle', { name: deletingDoc.filename }) : ''}
        description={t('documents.deleteBody')}
        confirmLabel={t('documents.delete')}
        variant="danger"
        onConfirm={() => deletingDoc && void removeDocument(deletingDoc)}
      />
    </Page>
  );
}
