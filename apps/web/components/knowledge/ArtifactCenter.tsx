'use client';

import { Download, Eye, FileText, Trash2 } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { ArtifactRow } from '../../lib/client/knowledgeTypes';
import { SAVE_FORMATS, artifactRequest, type SaveFormat } from '../../lib/client/markdownSpec';
import { useI18n } from '../../lib/i18n/client';
import { Button, Card, cn, ConfirmDialog, EmptyState, ErrorNotice, IconButton, Input, Notice, Page, PageHeader, Select, Skeleton, Textarea, useToast } from '../ui';
import { ArtifactStatusBadge, ArtifactWorkspace, type ArtifactDetail } from './ArtifactPreview';
import { PictureCreate, useImageGeneration } from './PictureCreate';

/**
 * Generated files as a workspace: the list on one side, the selected file's
 * content, checks and versions on the other (stacked on a narrow screen).
 *
 * Address: `/files?id=<artifact id>` opens that file.
 */
export function ArtifactCenter() {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const openId = useSearchParams().get('id') ?? undefined;
  const [artifacts, setArtifacts] = useState<ArtifactRow[] | null>(null);
  const [error, setError] = useState<unknown>();
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [format, setFormat] = useState<SaveFormat>('docx');
  const [detail, setDetail] = useState<ArtifactDetail | undefined>();
  const [deleting, setDeleting] = useState<ArtifactRow | null>(null);
  const imageGeneration = useImageGeneration();

  const show = useCallback(
    (id: string | undefined) => {
      router.replace(id ? `${pathname}?id=${encodeURIComponent(id)}` : pathname, { scroll: false });
    },
    [router, pathname],
  );

  const load = useCallback(async () => {
    setArtifacts((await api<{ artifacts: ArtifactRow[] }>('/api/artifacts')).artifacts);
  }, []);

  useEffect(() => {
    load().catch(setError);
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    if (!openId) {
      setDetail(undefined);
      return;
    }
    api<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(openId)}`)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: unknown) => {
        if (cancelled) return;
        setDetail(undefined);
        setError(e);
      });
    return () => {
      cancelled = true;
    };
  }, [openId]);

  async function create() {
    setError(undefined);
    setProblem(undefined);
    const request = artifactRequest(format, text, title.trim() || undefined);
    if ('error' in request) {
      setProblem(request.error);
      return;
    }
    setBusy(true);
    try {
      const { artifact } = await api<{ artifact: ArtifactRow }>('/api/artifacts', { method: 'POST', body: request });
      if (artifact.status !== 'ready') setProblem(artifact.error ? t('artifacts.notCreated', { reason: artifact.error }) : t('artifacts.notCreatedUnknown'));
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function remove(artifact: ArtifactRow) {
    setError(undefined);
    try {
      await api(`/api/artifacts/${encodeURIComponent(artifact.id)}`, { method: 'DELETE' });
      setDeleting(null);
      if (detail?.artifact.lineageId === artifact.lineageId) show(undefined);
      await load();
      toast({ message: t('artifacts.deleted', { name: artifact.filename }) });
    } catch (e) {
      setDeleting(null);
      setError(e);
    }
  }

  const openLineage = detail?.artifact.lineageId;

  return (
    <Page width="wide">
      <PageHeader title={t('artifacts.title')} description={t('artifacts.intro')} />
      <div aria-live="polite" className="flex flex-col gap-2 empty:hidden" data-testid="files-error">
        {error !== undefined && <ErrorNotice error={error} />}
        {problem && <Notice tone="danger">{problem}</Notice>}
      </div>

      <details className="border-line mt-4 rounded-lg border" data-testid="file-create">
        <summary className="cursor-pointer px-3 py-2.5 text-base font-medium">{t('artifacts.create.title')}</summary>
        <div className="border-line border-t px-3 py-3">
          <p className="text-fg-muted text-sm">{t('artifacts.create.note')}</p>
          <Input className="mt-2" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('artifacts.create.titlePlaceholder')} aria-label={t('artifacts.create.titleLabel')} maxLength={120} data-testid="file-title" />
          <Textarea className="mt-2 h-40 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={'# Heading\n\nText…\n\n| Item | Amount |\n| --- | --- |\n| A | 10 |'} aria-label={t('artifacts.create.textLabel')} data-testid="file-text" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Select className="w-auto" value={format} onChange={(e) => setFormat(e.target.value as SaveFormat)} aria-label={t('artifacts.create.formatLabel')} data-testid="file-format">
              {SAVE_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </Select>
            <Button variant="primary" busy={busy} disabled={!text.trim()} onClick={() => void create()} data-testid="file-create-button">
              {t('artifacts.create.button')}
            </Button>
          </div>
        </div>
      </details>

      <PictureCreate
        state={imageGeneration}
        onCreated={(id) => {
          void load();
          show(id);
        }}
      />

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0">
          {artifacts === null && error === undefined && <Skeleton className="h-16 w-full" />}
          <ul className="flex flex-col gap-2" aria-label={t('artifacts.listLabel')} data-testid="file-list">
            {(artifacts ?? []).map((a) => {
              const isOpen = openLineage === a.lineageId;
              return (
                <li key={a.id} className={cn('rounded-lg border p-3', isOpen ? 'border-accent bg-accent-soft' : 'border-line bg-surface')} data-testid="file-row" data-status={a.status}>
                  <div className="flex items-start gap-2">
                    <FileText size={16} className="text-fg-subtle mt-0.5 shrink-0" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-fg font-medium break-all">{a.filename}</p>
                      <p className="text-fg-muted mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <ArtifactStatusBadge artifact={a} />
                        <span>
                          {t('artifacts.version', { n: a.version })}
                          {a.status === 'ready' ? ` · ${fmt.bytes(a.sizeBytes)}` : ''} · {fmt.relative(a.createdAt)}
                        </span>
                      </p>
                      {a.validation && <p className={cn('mt-0.5 text-xs', a.validation.ok ? 'text-fg-muted' : 'text-danger')}>{a.validation.ok ? t('artifacts.checkedOk') : t('artifacts.checkedProblems')}</p>}
                      {a.status === 'failed' && a.error && <p className="text-danger mt-0.5 text-xs break-words">{a.error}</p>}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" icon={<Eye size={14} aria-hidden />} onClick={() => show(isOpen ? undefined : a.id)} aria-expanded={isOpen} data-testid="file-preview">
                      {isOpen ? t('artifacts.closePreview') : t('artifacts.preview')}
                    </Button>
                    {a.status === 'ready' && (
                      <a className="border-line-strong hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium" href={`/api/artifacts/${encodeURIComponent(a.id)}/file`} data-testid="file-download">
                        <Download size={14} aria-hidden />
                        {t('common.download')}
                      </a>
                    )}
                    <IconButton label={`${t('artifacts.delete')}: ${a.filename}`} size="sm" variant="danger-ghost" className="ml-auto" onClick={() => setDeleting(a)} data-testid="file-delete">
                      <Trash2 size={14} aria-hidden />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
          {artifacts !== null && artifacts.length === 0 && <EmptyState icon={<FileText size={28} aria-hidden />} title={t('artifacts.empty')} />}
        </div>

        <div className="min-w-0">
          {detail ? (
            <Card>
              <ArtifactWorkspace
                detail={detail}
                onShowVersion={show}
                onNewVersion={(artifact) => {
                  void load();
                  show(artifact.id);
                }}
              />
            </Card>
          ) : (
            artifacts !== null && artifacts.length > 0 && <p className="text-fg-muted hidden px-2 py-6 text-center text-sm lg:block">{t('artifacts.selectPrompt')}</p>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={deleting ? t('artifacts.deleteTitle', { name: deleting.filename }) : ''}
        description={t('artifacts.deleteBody')}
        confirmLabel={t('artifacts.delete')}
        variant="danger"
        onConfirm={() => deleting && void remove(deleting)}
      />
    </Page>
  );
}
