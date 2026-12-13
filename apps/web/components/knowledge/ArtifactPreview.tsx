'use client';

import { CheckCircle2, Download, ExternalLink, FolderDown, ImagePlus, PencilLine, RefreshCw, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { desktop } from '../../lib/client/desktop';
import type { ArtifactRow } from '../../lib/client/knowledgeTypes';
import { followPicture, isPictureSpec, requestPicture, type PictureSpec, type PictureStatus } from '../../lib/client/pictures';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, cn, ErrorNotice, Notice, Skeleton, Spinner, Textarea, useToast } from '../ui';
import { ReviseDialog, RevisionSummary, type RevisionResponse } from './ArtifactRevision';
import { useImageGeneration } from './PictureCreate';

export interface ArtifactDetail {
  artifact: ArtifactRow & { spec: unknown };
  versions: ArtifactRow[];
}

type Cell = string | number | boolean | null | { formula: string };
interface AnySpec {
  kind?: string;
  title?: string;
  content?: string;
  blocks?: Array<{ type: string; level?: number; text?: string; items?: string[]; ordered?: boolean; columns?: string[]; rows?: string[][]; caption?: string; chart?: { title?: string; type: string } }>;
  sheets?: Array<{ name: string; columns: Array<{ header: string }>; rows: Cell[][]; totals?: { label?: string; columns: Record<string, string> } }>;
  slides?: Array<{ layout: string; title: string; subtitle?: string; bullets?: string[]; columns?: string[]; rows?: string[][]; notes?: string }>;
}

const LINK_BUTTON = 'border-line-strong hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium';

function TablePreview({ columns, rows }: { columns: string[]; rows: Cell[][] }) {
  const { t } = useI18n();
  return (
    <div className="border-line my-2 max-h-72 overflow-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-2 sticky top-0">
          <tr>
            {columns.map((c, i) => (
              <th key={i} scope="col" className="px-2 py-1 font-medium whitespace-nowrap">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 100).map((row, r) => (
            <tr key={r} className="border-line border-t">
              {columns.map((_, i) => {
                const cell = row[i];
                return (
                  <td key={i} className={cn('px-2 py-1', typeof cell === 'number' && 'text-right font-mono')}>
                    {cell === null || cell === undefined ? '' : typeof cell === 'object' ? cell.formula : String(cell)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 100 && <p className="text-fg-muted px-2 py-1 text-xs">{t('artifacts.moreRows', { count: rows.length - 100 })}</p>}
    </div>
  );
}

/** A chart or picture the application itself generated, shown as an image: never inlined, so nothing in it can run. */
function ImagePreview({ artifact, alt }: { artifact: ArtifactRow; alt?: string | undefined }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | undefined>();
  useEffect(() => {
    let revoked = false;
    let made: string | undefined;
    fetch(`/api/artifacts/${encodeURIComponent(artifact.id)}/file`)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('unavailable'))))
      .then((blob) => {
        if (revoked) return;
        made = URL.createObjectURL(new Blob([blob], { type: artifact.format === 'svg' ? 'image/svg+xml' : 'image/png' }));
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      revoked = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [artifact.id, artifact.format]);
  if (!url) return <Skeleton className="h-40 w-full" />;
  return <img src={url} alt={alt ?? t('artifacts.chartAlt', { name: artifact.filename })} className="border-line max-h-96 max-w-full rounded-md border bg-white" data-testid="file-image" />;
}

/**
 * Shows what a generated file contains, from the specification it was made
 * from. Everything is rendered as text by this page; the generated file
 * itself (which may be HTML or SVG) is never opened inside the application.
 */
export function SpecPreview({ spec, artifact }: { spec: unknown; artifact?: ArtifactRow | undefined }) {
  const { t } = useI18n();
  const s = (spec ?? {}) as AnySpec;
  if (isPictureSpec(spec)) return artifact && artifact.status === 'ready' ? <ImagePreview artifact={artifact} alt={t('artifacts.pictures.alt', { prompt: spec.prompt })} /> : null;
  if (artifact && artifact.status === 'ready' && (artifact.format === 'svg' || artifact.format === 'png')) return <ImagePreview artifact={artifact} />;
  if (s.kind === 'text') return <pre className="border-line bg-code max-h-[28rem] overflow-auto rounded-md border p-3 font-mono text-sm break-words whitespace-pre-wrap">{(s.content ?? '').slice(0, 20_000)}</pre>;
  if (s.kind === 'document') {
    return (
      <div className="max-h-[28rem] overflow-auto text-base">
        <p className="text-lg font-semibold">{s.title}</p>
        {(s.blocks ?? []).slice(0, 300).map((b, i) => {
          if (b.type === 'heading') return <p key={i} className={cn('mt-3 font-semibold', b.level === 1 ? 'text-md' : 'text-base')}>{b.text}</p>;
          if (b.type === 'paragraph') return <p key={i} className="mt-1.5 break-words whitespace-pre-wrap">{b.text}</p>;
          if (b.type === 'list') {
            const items = (b.items ?? []).map((item, j) => <li key={j}>{item}</li>);
            return b.ordered ? <ol key={i} className="mt-1.5 list-decimal pl-5">{items}</ol> : <ul key={i} className="mt-1.5 list-disc pl-5">{items}</ul>;
          }
          if (b.type === 'table') return <TablePreview key={i} columns={b.columns ?? []} rows={b.rows ?? []} />;
          if (b.type === 'chart') return <p key={i} className="text-fg-muted mt-1.5 text-sm">{b.chart?.title ? t('artifacts.chartTitled', { type: b.chart.type, title: b.chart.title }) : t('artifacts.chartPlaceholder', { type: b.chart?.type ?? '' })}</p>;
          if (b.type === 'image') return <p key={i} className="text-fg-muted mt-1.5 text-sm">{t('artifacts.picturePlaceholder')}{b.caption ? `: ${b.caption}` : ''}</p>;
          return <hr key={i} className="border-line my-3" />;
        })}
      </div>
    );
  }
  if (s.kind === 'spreadsheet') {
    return (
      <div className="text-base">
        {(s.sheets ?? []).map((sheet, i) => (
          <div key={i} className="mb-3">
            <p className="font-medium">{t('artifacts.sheet', { name: sheet.name, count: sheet.rows.length })}</p>
            <TablePreview columns={sheet.columns.map((c) => c.header)} rows={sheet.rows} />
            {sheet.totals && <p className="text-fg-muted text-xs">{t('artifacts.totals')}</p>}
          </div>
        ))}
      </div>
    );
  }
  if (s.kind === 'presentation') {
    return (
      <ol className="flex max-h-[28rem] flex-col gap-2 overflow-auto text-base">
        {(s.slides ?? []).map((slide, i) => (
          <li key={i} className="border-line rounded-md border p-3">
            <p className="text-fg-muted text-xs">{t('artifacts.slide', { n: i + 1 })}</p>
            <p className="font-semibold">{slide.title}</p>
            {slide.subtitle && <p className="text-fg-muted">{slide.subtitle}</p>}
            {slide.bullets && (
              <ul className="mt-1 list-disc pl-5">
                {slide.bullets.map((b, j) => (
                  <li key={j}>{b}</li>
                ))}
              </ul>
            )}
            {slide.columns && <TablePreview columns={slide.columns} rows={slide.rows ?? []} />}
            {slide.notes && <p className="text-fg-muted mt-1 text-xs">{t('artifacts.notes', { text: slide.notes })}</p>}
          </li>
        ))}
      </ol>
    );
  }
  return <p className="text-fg-muted text-sm">{t('artifacts.noPreview')}</p>;
}

export function ArtifactStatusBadge({ artifact }: { artifact: ArtifactRow }) {
  const { t } = useI18n();
  if (artifact.status === 'ready') return <Badge tone="success" icon={<CheckCircle2 size={12} aria-hidden />}>{t('artifacts.status.ready')}</Badge>;
  if (artifact.status === 'failed') return <Badge tone="danger" icon={<XCircle size={12} aria-hidden />}>{t('artifacts.status.failed')}</Badge>;
  return <Badge tone="neutral" icon={<Spinner size={11} />}>{t('artifacts.status.generating')}</Badge>;
}

/**
 * One generated file: content preview (read-only), checks, versions,
 * download, save to a folder (desktop app only), generate again, and
 * editing of the content source — which creates a new version.
 */
/** What made a generated picture: its description, the model, where it ran, the seed. */
function PictureDetails({ spec }: { spec: PictureSpec }) {
  const { t } = useI18n();
  return (
    <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm" data-testid="picture-details">
      <dt className="text-fg-muted">{t('artifacts.pictures.description')}</dt>
      <dd className="text-fg break-words">{spec.prompt}</dd>
      {spec.model && (
        <>
          <dt className="text-fg-muted">{t('artifacts.pictures.model')}</dt>
          <dd className="text-fg break-all">
            {spec.model} · {spec.local === false ? t('artifacts.pictures.madeHosted') : t('artifacts.pictures.madeHere')}
          </dd>
        </>
      )}
      {spec.seed !== undefined && (
        <>
          <dt className="text-fg-muted">{t('artifacts.pictures.seed')}</dt>
          <dd className="text-fg" title={t('artifacts.pictures.seedHint')}>
            {spec.seed}
          </dd>
        </>
      )}
    </dl>
  );
}

export function ArtifactWorkspace({
  detail,
  onShowVersion,
  onNewVersion,
  compact = false,
}: {
  detail: ArtifactDetail;
  /** Show another stored version of the same file. */
  onShowVersion: (id: string) => void;
  /** A new version was generated. */
  onNewVersion: (artifact: ArtifactRow) => void;
  /** Side-panel layout: no source editing, a link to the Files page instead. */
  compact?: boolean | undefined;
}) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const { artifact, versions } = detail;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [problem, setProblem] = useState<string | undefined>();
  const [specText, setSpecText] = useState<string | undefined>();
  const [canSave, setCanSave] = useState(false);
  const [revising, setRevising] = useState(false);
  const [revision, setRevision] = useState<RevisionResponse | undefined>();
  const fileUrl = `/api/artifacts/${encodeURIComponent(artifact.id)}/file`;
  const picture = isPictureSpec(artifact.spec) ? artifact.spec : undefined;
  const imageGeneration = useImageGeneration();
  const [pictureStatus, setPictureStatus] = useState<PictureStatus | undefined>();

  /** A new picture from the same description with a new seed, stored as the next version. */
  async function makeAnother() {
    if (!picture) return;
    setError(undefined);
    setProblem(undefined);
    setPictureStatus('queued');
    try {
      const { id } = await requestPicture({ prompt: picture.prompt, width: picture.width, height: picture.height, previousId: artifact.id });
      const result = await followPicture(id, setPictureStatus, new AbortController().signal);
      if (result.status === 'discarded') setProblem(t('artifacts.pictures.discarded'));
      if (result.artifact) onNewVersion(result.artifact);
    } catch (e) {
      setError(e);
    } finally {
      setPictureStatus(undefined);
    }
  }

  useEffect(() => {
    setCanSave(typeof desktop()?.exportArtifact === 'function');
  }, []);
  useEffect(() => {
    setSpecText(undefined);
    setError(undefined);
    setProblem(undefined);
    setRevision((r) => (r && r.artifact.id === artifact.id ? r : undefined));
  }, [artifact.id]);

  async function regenerate(spec?: unknown) {
    setBusy(true);
    setError(undefined);
    setProblem(undefined);
    try {
      const res = await api<{ artifact: ArtifactRow }>(`/api/artifacts/${encodeURIComponent(artifact.id)}/regenerate`, { method: 'POST', body: spec === undefined ? {} : { spec } });
      if (res.artifact.status !== 'ready') setProblem(res.artifact.error ? t('artifacts.notCreated', { reason: res.artifact.error }) : t('artifacts.notCreatedUnknown'));
      setSpecText(undefined);
      onNewVersion(res.artifact);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function saveToFolder() {
    const bridge = desktop();
    if (!bridge) return;
    try {
      const res = await bridge.exportArtifact(artifact.id, artifact.filename);
      if (res.saved) toast({ tone: 'success', message: res.path ? t('artifacts.savedTo', { path: res.path }) : t('artifacts.saved') });
      else if (res.error) toast({ tone: 'danger', message: t('artifacts.saveFailed') });
    } catch {
      toast({ tone: 'danger', message: t('artifacts.saveFailed') });
    }
  }

  return (
    <div data-testid="file-preview-panel">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-fg min-w-0 flex-1 text-md font-semibold break-all">{artifact.filename}</h2>
        <ArtifactStatusBadge artifact={artifact} />
      </div>
      <p className="text-fg-muted mt-0.5 text-sm">
        {t('artifacts.version', { n: artifact.version })} · {fmt.date(artifact.createdAt, 'datetime')}
        {artifact.status === 'ready' ? ` · ${fmt.bytes(artifact.sizeBytes)}` : ''}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        {artifact.status === 'ready' && (
          <a className={LINK_BUTTON} href={fileUrl} data-testid="file-download-open">
            <Download size={14} aria-hidden />
            {t('common.download')}
          </a>
        )}
        {artifact.status === 'ready' && canSave && (
          <Button size="sm" icon={<FolderDown size={14} aria-hidden />} onClick={() => void saveToFolder()} data-testid="file-save-to-folder">
            {t('artifacts.saveToFolder')}
          </Button>
        )}
        {picture && imageGeneration?.available && (
          <Button size="sm" busy={pictureStatus !== undefined} title={t('artifacts.pictures.anotherHint')} icon={<ImagePlus size={14} aria-hidden />} onClick={() => void makeAnother()} data-testid="picture-another">
            {t('artifacts.pictures.another')}
          </Button>
        )}
        {!picture && (
          <Button size="sm" busy={busy} title={t('artifacts.regenerateHint')} icon={<RefreshCw size={14} aria-hidden />} onClick={() => void regenerate()} data-testid="file-regenerate">
            {t('artifacts.regenerate')}
          </Button>
        )}
        {!picture && artifact.status === 'ready' && (
          <Button size="sm" title={t('artifacts.revision.reviseHint')} icon={<PencilLine size={14} aria-hidden />} onClick={() => setRevising(true)} data-testid="file-revise">
            {t('artifacts.revision.revise')}
          </Button>
        )}
        {!compact && !picture && (
          <Button size="sm" onClick={() => setSpecText(specText === undefined ? JSON.stringify(artifact.spec, null, 2) : undefined)} data-testid="file-edit-spec">
            {specText === undefined ? t('artifacts.editSpec') : t('artifacts.cancelEdit')}
          </Button>
        )}
        {compact && (
          <Link href={`/files?id=${encodeURIComponent(artifact.id)}`} className={LINK_BUTTON}>
            <ExternalLink size={14} aria-hidden />
            {t('artifacts.openInFiles')}
          </Link>
        )}
      </div>

      {picture && <PictureDetails spec={picture} />}
      {pictureStatus !== undefined && (
        <p className="text-fg-muted mt-3 text-sm" aria-live="polite" data-testid="picture-another-status">
          {pictureStatus === 'queued' ? t('artifacts.pictures.queued') : t('artifacts.pictures.generating')}
        </p>
      )}
      {artifact.status === 'failed' && (
        <Notice tone="danger" className="mt-3">
          {artifact.error ? t('artifacts.notCreated', { reason: artifact.error }) : t('artifacts.notCreatedUnknown')}
        </Notice>
      )}
      {artifact.warnings.length > 0 && (
        <Notice tone="warning" className="mt-3">
          {artifact.warnings.join(' ')}
        </Notice>
      )}
      {problem && (
        <Notice tone="danger" className="mt-3">
          {problem}
        </Notice>
      )}
      {error !== undefined && <ErrorNotice error={error} className="mt-3" />}
      {revision && (
        <div className="border-line mt-3 rounded-md border p-3">
          <RevisionSummary result={revision} />
        </div>
      )}
      <ReviseDialog
        artifact={artifact}
        open={revising}
        onOpenChange={setRevising}
        onRevised={(result) => {
          setRevision(result);
          onNewVersion(result.artifact);
        }}
      />

      {specText !== undefined && (
        <div className="mt-3">
          <p className="text-fg-muted text-sm">{t('artifacts.specNote')}</p>
          <Textarea className="mt-1 h-64 font-mono text-sm" value={specText} onChange={(e) => setSpecText(e.target.value)} aria-label={t('artifacts.specLabel')} spellCheck={false} data-testid="file-spec" />
          <Button
            variant="primary"
            size="sm"
            className="mt-2"
            busy={busy}
            onClick={() => {
              let parsed: unknown;
              try {
                parsed = JSON.parse(specText);
              } catch {
                setProblem(t('artifacts.invalidJson'));
                return;
              }
              void regenerate(parsed);
            }}
          >
            {t('artifacts.generateNew')}
          </Button>
        </div>
      )}

      <section className="mt-4">
        <h3 className="text-fg text-base font-semibold">{t('artifacts.preview')}</h3>
        <p className="text-fg-muted mb-2 text-xs">
          {t('artifacts.previewNote')} {t('artifacts.nativeNote')}
        </p>
        <SpecPreview spec={artifact.spec} artifact={artifact} />
      </section>

      {artifact.validation && (
        <section className="mt-4">
          <h3 className="text-fg text-base font-semibold">{t('artifacts.checks')}</h3>
          <ul className="mt-1 flex flex-col gap-0.5 text-sm" data-testid="file-checks">
            {artifact.validation.checks.map((c, i) => (
              <li key={i} className={cn('flex items-start gap-1.5', c.ok ? 'text-fg-muted' : 'text-danger')}>
                {c.ok ? <CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" aria-label={t('artifacts.checkPassed')} /> : <XCircle size={14} className="mt-0.5 shrink-0" aria-label={t('artifacts.checkFailed')} />}
                <span className="break-words">
                  {c.name}
                  {c.detail ? ` — ${c.detail}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {versions.length > 1 && (
        <section className="mt-4">
          <h3 className="text-fg text-base font-semibold">{t('artifacts.versions')}</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm" data-testid="file-versions">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {v.id === artifact.id ? (
                  <span className="font-medium">{t('artifacts.version', { n: v.version })}</span>
                ) : (
                  <button type="button" className="text-accent-fg font-medium underline underline-offset-2" onClick={() => onShowVersion(v.id)} aria-label={t('artifacts.showVersion', { n: v.version })}>
                    {t('artifacts.version', { n: v.version })}
                  </button>
                )}
                {v.id === artifact.id && <Badge tone="accent">{t('artifacts.current')}</Badge>}
                <span className="text-fg-muted">
                  {fmt.date(v.createdAt, 'datetime')} · {v.status === 'ready' ? fmt.bytes(v.sizeBytes) : v.status === 'failed' ? t('artifacts.status.failed') : t('artifacts.status.generating')}
                </span>
                {v.status === 'ready' && (
                  <a className="text-accent-fg underline underline-offset-2" href={`/api/artifacts/${encodeURIComponent(v.id)}/file`}>
                    {t('common.download')}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * A generated file beside a conversation: preview, checks, versions,
 * download. Mount it inside the shell's `ContextPanel`.
 */
export function ArtifactSidePanel({ artifactId, onChanged }: { artifactId: string; onChanged?: ((artifact: ArtifactRow) => void) | undefined }) {
  const [id, setId] = useState(artifactId);
  const [detail, setDetail] = useState<ArtifactDetail | undefined>();
  const [error, setError] = useState<unknown>();

  useEffect(() => setId(artifactId), [artifactId]);

  const load = useCallback(async (target: string) => {
    setError(undefined);
    try {
      setDetail(await api<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(target)}`));
    } catch (e) {
      setDetail(undefined);
      setError(e);
    }
  }, []);

  useEffect(() => {
    void load(id);
  }, [id, load]);

  return (
    <div className="p-4" data-testid="artifact-side-panel">
      {error !== undefined && <ErrorNotice error={error} onRetry={() => void load(id)} />}
      {!detail && error === undefined && (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-32 w-full" />
        </div>
      )}
      {detail && (
        <ArtifactWorkspace
          compact
          detail={detail}
          onShowVersion={setId}
          onNewVersion={(artifact) => {
            setId(artifact.id);
            onChanged?.(artifact);
          }}
        />
      )}
    </div>
  );
}
