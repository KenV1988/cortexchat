'use client';

import { STATUS_LABEL, formatSize, type AttachmentInfo, type DocumentRow } from '../../lib/client/knowledgeTypes';

/** A file being attached in the composer: uploading, being read, ready or refused. */
export interface PendingAttachment {
  /** Local id until the upload answers. */
  key: string;
  filename: string;
  sizeBytes: number;
  /** A local preview for pictures (an object URL of the user's own file). */
  previewUrl?: string;
  uploading: boolean;
  error?: string;
  document?: DocumentRow;
}

interface Props {
  items: PendingAttachment[];
  onRemove: (key: string) => void;
}

function describe(item: PendingAttachment): string {
  if (item.error) return item.error;
  if (item.uploading) return 'uploading…';
  const doc = item.document;
  if (!doc) return '';
  if (doc.status === 'failed') return `could not be read${doc.error ? `: ${doc.error}` : ''}`;
  if (doc.status === 'ready') {
    if (doc.kind === 'image') return doc.chunkCount > 0 ? 'picture — text recognised (OCR)' : 'picture — no text recognised';
    return `${doc.chunkCount} part${doc.chunkCount === 1 ? '' : 's'} read${doc.ocrUsed ? ' (OCR used)' : ''}`;
  }
  return STATUS_LABEL[doc.status];
}

/** Files waiting to be sent with the next message. Each can be removed; removing one that is still being read cancels it. */
export function AttachmentChips({ items, onRemove }: Props) {
  if (items.length === 0) return null;
  return (
    <ul className="mx-auto mb-2 flex max-w-3xl flex-wrap gap-2" data-testid="composer-attachments">
      {items.map((item) => {
        const bad = Boolean(item.error) || item.document?.status === 'failed';
        const busy = item.uploading || item.document?.status === 'queued' || item.document?.status === 'processing';
        return (
          <li
            key={item.key}
            data-testid="attachment-chip"
            data-status={item.error ? 'refused' : item.uploading ? 'uploading' : item.document?.status}
            className={`flex max-w-full items-center gap-2 rounded-lg border px-2 py-1 text-xs ${bad ? 'border-red-400' : 'border-[var(--border)]'}`}
          >
            {item.previewUrl && <img src={item.previewUrl} alt="" className="h-8 w-8 rounded object-cover" />}
            <span className="min-w-0">
              <span className="block truncate font-medium text-[var(--text)]">{item.filename}</span>
              <span className={bad ? 'text-red-500' : 'text-[var(--text-muted)]'}>
                {formatSize(item.sizeBytes)} · {describe(item)}
              </span>
            </span>
            <button type="button" onClick={() => onRemove(item.key)} className="shrink-0 rounded px-1 text-[var(--text-muted)] hover:text-red-500" aria-label={`${busy ? 'Cancel' : 'Remove'} ${item.filename}`} title={busy ? 'Cancel' : 'Remove'}>
              ✕
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Files that were sent with a message, shown under it. */
export function MessageAttachments({ items }: { items: AttachmentInfo[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap justify-end gap-1" data-testid="message-attachments">
      {items.map((a) => (
        <li key={a.id} className="rounded-md border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
          <a href={`/api/documents/${encodeURIComponent(a.id)}/file`} className="hover:underline" title="Download the file">
            📎 {a.filename}
          </a>{' '}
          · {formatSize(a.sizeBytes)}
        </li>
      ))}
    </ul>
  );
}
