'use client';

import type { SpecChange } from '@cortexchat/artifacts';
import { Download, ExternalLink, FileText, PencilLine } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { ArtifactRow } from '../../lib/client/knowledgeTypes';
import { useI18n } from '../../lib/i18n/client';
import { Badge, Button, Dialog, ErrorNotice, Notice, Skeleton, Spinner, Textarea } from '../ui';
import { ArtifactStatusBadge, type ArtifactDetail } from './ArtifactPreview';
import { changeLine } from './revisionText';

/** What POST /api/artifacts/<id>/revise answers. */
export interface RevisionResponse {
  artifact: ArtifactRow;
  previous: ArtifactRow;
  versions: ArtifactRow[];
  changes: SpecChange[];
  newNumbers: { count: number; examples: string[] };
  formulaCells: number;
  model: { id: string; provider: string; local: boolean };
  attempts: number;
}

/**
 * What a revision produced, as the application counted and checked it:
 * changed parts of the specification, numbers the model wrote, formula
 * cells, the model that wrote the specification (marked when hosted).
 */
export function RevisionSummary({ result }: { result: RevisionResponse }) {
  const { t } = useI18n();
  return (
    <div className="text-sm" data-testid="revision-summary">
      <p>
        {t('artifacts.revision.created', {
          name: result.artifact.filename,
          n: result.artifact.version,
          previous: result.previous.version,
        })}
      </p>
      <p className="text-fg-muted mt-1">
        {result.model.local
          ? t('artifacts.revision.model', { model: result.model.id })
          : t('artifacts.revision.modelCloud', { model: result.model.id })}
      </p>
      <p className="text-fg-muted mt-1">{t('artifacts.revision.honesty')}</p>
      <p className="mt-2 font-medium">{t('artifacts.revision.changesTitle')}</p>
      <ul className="mt-1 list-disc pl-5" data-testid="revision-changes">
        {result.changes.length === 0 && <li>{t('artifacts.revision.noChanges')}</li>}
        {result.changes.map((c, i) => (
          <li key={i} className="break-words">
            {changeLine(t, c)}
          </li>
        ))}
      </ul>
      {result.newNumbers.count > 0 && (
        <Notice tone="warning" className="mt-2">
          {t('artifacts.revision.newNumbers', {
            count: result.newNumbers.count,
            examples: result.newNumbers.examples.join(', '),
          })}
        </Notice>
      )}
      {result.formulaCells > 0 && (
        <p className="text-fg-muted mt-2">
          {t('artifacts.revision.formulas', { count: result.formulaCells })}
        </p>
      )}
    </div>
  );
}

/**
 * Asks for a revised version of a generated file: one instruction in
 * words. The request goes to the server, which asks a model for a revised
 * specification, validates it and generates a new version.
 */
export function ReviseDialog({
  artifact,
  open,
  onOpenChange,
  onRevised,
}: {
  artifact: ArtifactRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRevised: (result: RevisionResponse) => void;
}) {
  const { t } = useI18n();
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    if (open) setError(undefined);
  }, [open]);

  async function submit() {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api<RevisionResponse>(
        `/api/artifacts/${encodeURIComponent(artifact.id)}/revise`,
        { method: 'POST', body: { instruction: instruction.trim() } },
      );
      setInstruction('');
      onRevised(result);
      onOpenChange(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title={t('artifacts.revision.dialogTitle', { name: artifact.filename })}
      description={t('artifacts.revision.dialogNote')}
      data-testid="revise-dialog"
      footer={
        <Button
          variant="primary"
          busy={busy}
          disabled={!instruction.trim()}
          onClick={() => void submit()}
          data-testid="revise-submit"
        >
          {t('artifacts.revision.submit')}
        </Button>
      }
    >
      <label className="text-fg text-sm font-medium" htmlFor="revise-instruction">
        {t('artifacts.revision.instructionLabel')}
      </label>
      <Textarea
        id="revise-instruction"
        className="mt-1 h-28"
        value={instruction}
        maxLength={2000}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder={t('artifacts.revision.instructionPlaceholder')}
        data-testid="revise-instruction"
      />
      {busy && (
        <p className="text-fg-muted mt-2 flex items-center gap-1.5 text-sm" role="status">
          <Spinner size={12} />
          {t('artifacts.revision.working')}
        </p>
      )}
      {error !== undefined && (
        <div className="mt-2">
          <ErrorNotice error={error} />
        </div>
      )}
    </Dialog>
  );
}

/**
 * A generated file shown inside a conversation (under the reply that links
 * it): real download link, its versions, and a way to ask for another
 * revision. Loaded from the server, so it shows what is stored now.
 */
export function ArtifactRevisionCard({ artifactId }: { artifactId: string }) {
  const { t, fmt } = useI18n();
  const [id, setId] = useState(artifactId);
  const [detail, setDetail] = useState<ArtifactDetail | undefined>();
  const [error, setError] = useState<unknown>();
  const [revising, setRevising] = useState(false);
  const [result, setResult] = useState<RevisionResponse | undefined>();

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

  if (error !== undefined) return null; // deleted since, or not reachable: the message text still says what happened
  if (!detail) return <Skeleton className="mt-1 h-12 w-full max-w-md" />;
  const { artifact, versions } = detail;
  return (
    <section
      className="border-line bg-surface mt-1 max-w-xl rounded-lg border p-3 text-sm"
      aria-label={t('artifacts.revision.card.label')}
      data-testid="artifact-card"
      data-artifact-id={artifact.id}
    >
      <div className="flex flex-wrap items-center gap-2">
        <FileText size={15} className="text-fg-subtle shrink-0" aria-hidden />
        <span className="text-fg min-w-0 flex-1 font-medium break-all">{artifact.filename}</span>
        <Badge tone="neutral">{t('artifacts.version', { n: artifact.version })}</Badge>
        <ArtifactStatusBadge artifact={artifact} />
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {artifact.status === 'ready' && (
          <a
            className="border-line-strong hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium"
            href={`/api/artifacts/${encodeURIComponent(artifact.id)}/file`}
            data-testid="artifact-card-download"
          >
            <Download size={14} aria-hidden />
            {t('common.download')}
          </a>
        )}
        {artifact.status === 'ready' && (
          <Button
            size="sm"
            icon={<PencilLine size={14} aria-hidden />}
            title={t('artifacts.revision.reviseHint')}
            onClick={() => setRevising(true)}
            data-testid="artifact-card-revise"
          >
            {t('artifacts.revision.revise')}
          </Button>
        )}
        <Link
          href={`/files?id=${encodeURIComponent(artifact.id)}`}
          className="border-line-strong hover:bg-surface-2 inline-flex h-control-sm items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium"
        >
          <ExternalLink size={14} aria-hidden />
          {t('artifacts.openInFiles')}
        </Link>
      </div>
      {versions.length > 1 && (
        <details className="mt-2">
          <summary className="text-fg-muted cursor-pointer text-xs">
            {t('artifacts.revision.card.versions')}
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5 text-xs" data-testid="artifact-card-versions">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-2">
                <span className={v.id === artifact.id ? 'font-medium' : ''}>
                  {t('artifacts.version', { n: v.version })}
                </span>
                <span className="text-fg-muted">
                  {fmt.date(v.createdAt, 'datetime')} ·{' '}
                  {v.status === 'ready' ? fmt.bytes(v.sizeBytes) : t('artifacts.status.failed')}
                </span>
                {v.status === 'ready' && (
                  <a
                    className="text-accent-fg underline underline-offset-2"
                    href={`/api/artifacts/${encodeURIComponent(v.id)}/file`}
                  >
                    {t('common.download')}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {result && (
        <div className="border-line mt-2 border-t pt-2">
          <RevisionSummary result={result} />
        </div>
      )}
      <ReviseDialog
        artifact={artifact}
        open={revising}
        onOpenChange={setRevising}
        onRevised={(r) => {
          setResult(r);
          setId(r.artifact.id);
        }}
      />
    </section>
  );
}
