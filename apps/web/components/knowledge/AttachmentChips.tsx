'use client';

import { Paperclip, X } from 'lucide-react';
import type { AttachmentInfo, DocumentRow } from '../../lib/client/knowledgeTypes';
import type { MessageKey, Translate } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { cn } from '../ui';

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

function describe(item: PendingAttachment, t: Translate): string {
  if (item.error) return item.error;
  if (item.uploading) return t('composer.file.uploading');
  const doc = item.document;
  if (!doc) return '';
  if (doc.status === 'failed') return doc.error ? `${t('composer.file.failed')}: ${doc.error}` : t('composer.file.failed');
  if (doc.status === 'ready') {
    if (doc.kind === 'image') return doc.chunkCount > 0 ? t('composer.file.pictureText') : t('composer.file.pictureNoText');
    return `${t('composer.file.parts', { count: doc.chunkCount })}${doc.ocrUsed ? ` ${t('composer.file.ocr')}` : ''}`;
  }
  return t(`composer.file.${doc.status}` as MessageKey);
}

/** Files waiting to be sent with the next message. Each can be removed; removing one that is still being read cancels it. */
export function AttachmentChips({ items, onRemove }: Props) {
  const { t, fmt } = useI18n();
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" data-testid="composer-attachments">
      {items.map((item) => {
        const bad = Boolean(item.error) || item.document?.status === 'failed';
        const busy = item.uploading || item.document?.status === 'queued' || item.document?.status === 'processing';
        const label = busy ? t('composer.file.cancel', { name: item.filename }) : t('composer.file.remove', { name: item.filename });
        return (
          <li key={item.key} data-testid="attachment-chip" data-status={item.error ? 'refused' : item.uploading ? 'uploading' : item.document?.status} className={cn('bg-surface-2 flex max-w-full items-center gap-2 rounded-lg border px-2 py-1 text-xs', bad ? 'border-danger' : 'border-line')}>
            {/* A local preview of the user's own file (an object URL). */}
            {item.previewUrl && <img src={item.previewUrl} alt="" className="size-8 rounded object-cover" />}
            <span className="min-w-0">
              <span className="text-fg block truncate font-medium">{item.filename}</span>
              <span className={bad ? 'text-danger' : 'text-fg-muted'}>
                {fmt.bytes(item.sizeBytes)} · {describe(item, t)}
              </span>
            </span>
            <button type="button" onClick={() => onRemove(item.key)} className="text-fg-muted hover:text-danger shrink-0 rounded p-0.5" aria-label={label} title={label}>
              <X size={14} aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Files that were sent with a message, shown under it. */
export function MessageAttachments({ items }: { items: AttachmentInfo[] }) {
  const { t, fmt } = useI18n();
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap justify-end gap-1" data-testid="message-attachments">
      {items.map((a) => (
        <li key={a.id} className="border-line text-fg-muted flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
          <Paperclip size={12} aria-hidden />
          <a href={`/api/documents/${encodeURIComponent(a.id)}/file`} className="hover:underline" title={t('composer.file.download')}>
            {a.filename}
          </a>
          · {fmt.bytes(a.sizeBytes)}
        </li>
      ))}
    </ul>
  );
}
