'use client';

import { AlertTriangle, Download, FileText, ScanText, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import type { DocumentRow } from '../../lib/client/knowledgeTypes';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, Card, ErrorNotice, IconButton, Notice, Skeleton } from '../ui';
import { DataAnalysis } from './DataAnalysis';
import { DocumentStatus } from './DocumentStatus';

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

const PAGE = 10;

/**
 * One document: what was extracted from it part by part (a text preview,
 * never the file's own layout or any active content), its details and
 * versions, and — for tables — exact calculations beside the text.
 * `chunk` opens the document at a cited passage and highlights it.
 */
export function DocumentView({ id, chunk, onClose, onDelete }: { id: string; chunk?: number | undefined; onClose: () => void; onDelete: (doc: DocumentRow) => void }) {
  const { t, fmt } = useI18n();
  const [detail, setDetail] = useState<Detail | undefined>();
  const [parts, setParts] = useState<Part[]>([]);
  const [first, setFirst] = useState(0);
  const [focus, setFocus] = useState<number | undefined>();
  const [citedMissing, setCitedMissing] = useState(false);
  const [error, setError] = useState<unknown>();
  const cited = useRef<HTMLLIElement>(null);
  const base = `/api/documents/${encodeURIComponent(id)}`;

  const loadParts = useCallback(
    async (from: number, mode: 'replace' | 'append') => {
      const res = await api<{ parts: Part[] }>(`${base}/chunks?from=${from}&count=${PAGE}`);
      setParts((prev) => (mode === 'replace' ? res.parts : [...prev, ...res.parts]));
      if (mode === 'replace') setFirst(from);
    },
    [base],
  );

  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    setParts([]);
    setFocus(undefined);
    setCitedMissing(false);
    setError(undefined);
    (async () => {
      try {
        const d = await api<Detail>(base);
        if (cancelled) return;
        setDetail(d);
        if (d.document.chunkCount === 0) return;
        if (chunk !== undefined) {
          try {
            const res = await api<{ focus?: number; parts: Part[] }>(`${base}/chunks?chunk=${chunk}&count=${PAGE}`);
            if (cancelled) return;
            setParts(res.parts);
            setFirst(res.parts[0]?.seq ?? 0);
            setFocus(res.focus);
            return;
          } catch {
            if (cancelled) return;
            setCitedMissing(true);
          }
        }
        await loadParts(0, 'replace');
      } catch (e) {
        if (!cancelled) setError(e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [base, chunk, loadParts]);

  useEffect(() => {
    if (focus !== undefined) cited.current?.scrollIntoView({ block: 'center' });
  }, [focus, parts]);

  const doc = detail?.document;
  const last = parts.length ? parts[parts.length - 1]!.seq + 1 : 0;
  const ocr = doc?.meta.ocr ?? [];
  const confidences = ocr.map((o) => o.confidence).filter((c): c is number => c !== undefined);

  return (
    <Card as="section" padded={false} className="mt-4 overflow-hidden" data-testid="document-preview">
      <div className="border-line flex items-start justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-fg flex items-center gap-2 text-md font-semibold">
            <FileText size={16} className="text-fg-subtle shrink-0" aria-hidden />
            <span className="break-all">{doc?.filename ?? t('documents.preview.label')}</span>
          </h2>
          {doc && (
            <div className="mt-1">
              <DocumentStatus doc={doc} />
            </div>
          )}
        </div>
        <IconButton label={t('documents.preview.close')} size="sm" onClick={onClose}>
          <X size={16} aria-hidden />
        </IconButton>
      </div>

      {error !== undefined && <ErrorNotice error={error} className="m-4" />}
      {!detail && error === undefined && (
        <div className="flex flex-col gap-2 p-4">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )}

      {doc && detail && (
        <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {/* Left: the document's text. */}
          <div className="border-line min-w-0 p-4 lg:border-r">
            <h3 className="text-fg text-base font-semibold">{t('documents.preview.textTitle')}</h3>
            <p className="text-fg-muted text-xs">{t('documents.preview.textNote')}</p>
            {citedMissing && (
              <Notice tone="warning" className="mt-2">
                {t('documents.preview.citedMissing')}
              </Notice>
            )}
            {doc.chunkCount === 0 && doc.status === 'ready' && <p className="text-fg-muted mt-3 text-sm">{t('documents.preview.noText')}</p>}
            {first > 0 && (
              <Button size="sm" className="mt-2" onClick={() => void loadParts(0, 'replace').then(() => setFocus(undefined))}>
                {t('documents.preview.showFromStart')}
              </Button>
            )}
            {parts.length > 0 && (
              <ul className="mt-2 flex max-h-[32rem] flex-col gap-2 overflow-y-auto pr-1">
                {parts.map((p) => {
                  const isCited = focus !== undefined && p.seq === focus;
                  return (
                    <li
                      key={p.id}
                      ref={isCited ? cited : undefined}
                      className={`rounded-md border p-2.5 text-sm ${isCited ? 'border-accent bg-accent-soft' : 'border-line'}`}
                      data-testid="document-part"
                      {...(isCited ? { 'data-cited': 'true' } : {})}
                    >
                      <p className="text-fg-muted mb-1 flex flex-wrap items-center gap-2 text-xs">
                        <span>{p.where || t('documents.preview.part', { n: p.seq + 1 })}</span>
                        {isCited && <Badge tone="accent">{t('documents.preview.cited')}</Badge>}
                      </p>
                      <p className="break-words whitespace-pre-wrap">{p.text}</p>
                    </li>
                  );
                })}
              </ul>
            )}
            {parts.length > 0 && last < doc.chunkCount && (
              <Button size="sm" className="mt-2" onClick={() => void loadParts(last, 'append').catch(() => undefined)}>
                {t('documents.preview.showMore', { shown: last, total: doc.chunkCount })}
              </Button>
            )}
          </div>

          {/* Right: details, notes, versions and calculations. */}
          <div className="border-line min-w-0 border-t p-4 lg:border-t-0">
            <h3 className="text-fg text-base font-semibold">{t('documents.preview.details')}</h3>
            {detail.hasThumbnail && (
              // The preview picture is made by the application from the stored file and served from this app only.
              <img src={`${base}/file?kind=thumbnail`} alt={t('documents.preview.thumbnailAlt', { name: doc.filename })} className="border-line mt-2 max-h-48 max-w-full rounded-md border" data-testid="document-thumbnail" />
            )}
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-fg-muted">{t('documents.preview.type')}</dt>
              <dd>{doc.kind}</dd>
              <dt className="text-fg-muted">{t('documents.columnSize')}</dt>
              <dd>
                {fmt.bytes(doc.sizeBytes)}
                {doc.meta.pages ? ` · ${t('documents.preview.pages', { count: doc.meta.pages })}` : ''}
              </dd>
              <dt className="text-fg-muted">{t('documents.preview.added')}</dt>
              <dd>{fmt.date(doc.createdAt, 'datetime')}</dd>
              <dt className="text-fg-muted">{t('documents.preview.source')}</dt>
              <dd className="break-all">{doc.source === 'folder' ? `${t('documents.preview.sourceFolder')}${doc.sourcePath ? `: ${doc.sourcePath}` : ''}` : t('documents.preview.sourceUpload')}</dd>
            </dl>

            {(doc.meta.warnings ?? []).length > 0 && (
              <Notice tone="warning" title={t('documents.preview.warnings')} className="mt-3" data-testid="document-warnings">
                <ul className="list-disc pl-4">
                  {doc.meta.warnings!.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {ocr.length > 0 && (
              <p className="text-fg-muted mt-3 flex items-start gap-1.5 text-sm" data-testid="document-ocr">
                <ScanText size={15} className="mt-0.5 shrink-0" aria-hidden />
                <span>
                  {t('documents.preview.ocr', { count: ocr.length })} {confidences.length > 0 ? t('documents.preview.ocrConfidence', { min: Math.round(Math.min(...confidences)), max: Math.round(Math.max(...confidences)) }) : ''} {t('documents.preview.ocrCaution')}
                </span>
              </p>
            )}

            <div className="mt-3 flex flex-wrap gap-2">
              <a className="border-line-strong hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium" href={`${base}/file`}>
                <Download size={14} aria-hidden />
                {t('documents.downloadOriginal')}
              </a>
              <a className="border-line-strong hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium" href={`${base}/file?kind=text`}>
                <Download size={14} aria-hidden />
                {t('documents.exportText')}
              </a>
              <Button size="sm" variant="danger-ghost" icon={<Trash2 size={14} aria-hidden />} onClick={() => onDelete(doc)}>
                {t('documents.delete')}
              </Button>
            </div>

            {detail.versions.length > 1 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-medium">{t('documents.preview.versions', { count: detail.versions.length })}</summary>
                <ul className="mt-1 flex flex-col gap-1">
                  {detail.versions.map((v) => (
                    <li key={v.id} className="text-fg-muted">
                      <a className="text-accent-fg underline underline-offset-2" href={`/api/documents/${encodeURIComponent(v.id)}/file`}>
                        {t('documents.version', { n: v.version })}
                      </a>{' '}
                      · {v.filename} · {fmt.bytes(v.sizeBytes)} · {fmt.date(v.createdAt, 'datetime')} · {v.superseded ? t('documents.preview.versionHistory') : t('documents.preview.versionCurrent')}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {doc.status === 'failed' && doc.error && (
              <p className="text-danger mt-3 flex items-start gap-1.5 text-sm">
                <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                {doc.error}
              </p>
            )}

            {detail.tables.length > 0 && doc.status === 'ready' && (
              <div className="mt-4">
                <h3 className="text-fg text-base font-semibold">{t('documents.preview.analysisTitle')}</h3>
                <DataAnalysis documentId={doc.id} tables={detail.tables} />
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
