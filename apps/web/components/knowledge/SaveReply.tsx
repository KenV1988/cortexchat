'use client';

import { useState } from 'react';
import { api } from '../../lib/client/api';
import { formatSize, type ArtifactRow } from '../../lib/client/knowledgeTypes';
import { SAVE_FORMATS, artifactRequest, type SaveFormat } from '../../lib/client/markdownSpec';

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
      setError(e instanceof Error ? e.message : 'The file could not be created.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 px-1 text-xs text-[var(--text-muted)]" data-testid="save-reply">
      <label className="flex items-center gap-1">
        Save as file
        <select
          value=""
          disabled={busy}
          onChange={(e) => {
            if (e.target.value) void save(e.target.value as SaveFormat);
          }}
          className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-1 py-0.5 text-[var(--text)]"
          data-testid="save-reply-format"
        >
          <option value="">choose…</option>
          {SAVE_FORMATS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      {busy && <span>Creating the file…</span>}
      {error && (
        <span className="text-red-500" role="alert">
          {error}
        </span>
      )}
      {result && result.status === 'ready' && (
        <span data-testid="save-reply-result">
          <a href={`/api/artifacts/${encodeURIComponent(result.id)}/file`} className="text-[var(--accent)] underline" data-testid="artifact-download">
            Download {result.filename}
          </a>{' '}
          ({formatSize(result.sizeBytes)}
          {result.validation ? ` · reopened and checked: ${result.validation.ok ? 'ok' : 'problems found'}` : ''})
          {result.warnings.length > 0 ? ` — ${result.warnings.join(' ')}` : ''}
        </span>
      )}
      {result && result.status === 'failed' && <span className="text-red-500">The file was not created: {result.error}</span>}
    </div>
  );
}
