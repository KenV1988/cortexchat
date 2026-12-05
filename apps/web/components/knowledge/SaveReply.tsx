'use client';

import { FileDown } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/client/api';
import type { ArtifactRow } from '../../lib/client/knowledgeTypes';
import { SAVE_FORMATS, artifactRequest, type SaveFormat } from '../../lib/client/markdownSpec';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Spinner } from '../ui';
import { ArtifactRevisionCard } from './ArtifactRevision';
import { linkedArtifactIds } from './revisionText';

interface Props {
  content: string;
  conversationId?: string | undefined;
}

/**
 * Turns a reply into a real file. The application converts the reply's
 * text (headings, lists, tables) itself and then reopens the generated
 * file to check it; the model is not asked again and nothing is invented.
 */
export function SaveReply({ content, conversationId }: Props) {
  const { t, fmt } = useI18n();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ArtifactRow | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function save(format: SaveFormat) {
    setError(undefined);
    setResult(undefined);
    const request = artifactRequest(format, content);
    if ('error' in request) {
      setError(request.error);
      return;
    }
    setBusy(true);
    try {
      const { artifact } = await api<{ artifact: ArtifactRow }>('/api/artifacts', { method: 'POST', body: { ...request, ...(conversationId ? { conversationId } : {}) } });
      setResult(artifact);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t('chat.saveReply.failed'));
    } finally {
      setBusy(false);
    }
  }

  // A reply that links a generated file (a revision made through chat) shows that file with its versions.
  const linked = linkedArtifactIds(content);

  return (
    <>
      {linked.map((id) => (
        <ArtifactRevisionCard key={id} artifactId={id} />
      ))}
      <div className="text-fg-muted mt-1 flex flex-wrap items-center gap-2 px-1 text-xs" data-testid="save-reply">
      <label className="flex items-center gap-1">
        <FileDown size={13} aria-hidden />
        {t('chat.saveReply.label')}
        <select
          value=""
          disabled={busy}
          onChange={(e) => {
            if (e.target.value) void save(e.target.value as SaveFormat);
          }}
          className="border-line bg-surface text-fg h-6 rounded-md border px-1 text-xs"
          data-testid="save-reply-format"
        >
          <option value="">{t('chat.saveReply.choose')}</option>
          {SAVE_FORMATS.map((f) => (
            <option key={f.id} value={f.id}>
              {t(`chat.saveReply.format.${f.id}` as MessageKey)}
            </option>
          ))}
        </select>
      </label>
      {busy && (
        <span className="flex items-center gap-1">
          <Spinner size={12} />
          {t('chat.saveReply.creating')}
        </span>
      )}
      {error && (
        <span className="text-danger" role="alert">
          {error}
        </span>
      )}
      {result && result.status === 'ready' && (
        <span data-testid="save-reply-result">
          <a href={`/api/artifacts/${encodeURIComponent(result.id)}/file`} className="text-accent-fg underline" data-testid="artifact-download">
            {t('chat.saveReply.download', { name: result.filename })}
          </a>{' '}
          ({fmt.bytes(result.sizeBytes)}
          {result.validation ? ` · ${result.validation.ok ? t('chat.saveReply.checkedOk') : t('chat.saveReply.checkedProblems')}` : ''}){result.warnings.length > 0 ? ` — ${result.warnings.join(' ')}` : ''}
        </span>
      )}
      {result && result.status === 'failed' && (
        <span className="text-danger" role="alert">
          {t('chat.saveReply.notCreated')} {result.error}
        </span>
      )}
      </div>
    </>
  );
}
