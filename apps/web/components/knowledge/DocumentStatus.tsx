'use client';

import { Ban, CheckCircle2, Clock, XCircle } from 'lucide-react';
import type { DocumentRow } from '../../lib/client/knowledgeTypes';
import { useI18n } from '../../lib/i18n/client';
import { Spinner } from '../ui';

/**
 * The real processing state of a document — reading, text recognition and
 * indexing — as an icon with words, never colour alone.
 */
export function DocumentStatus({ doc }: { doc: DocumentRow }) {
  const { t } = useI18n();
  const base = 'flex items-start gap-1.5 text-sm';
  if (doc.status === 'failed') {
    return (
      <span className={`${base} text-danger`}>
        <XCircle size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span className="break-words">
          {t('documents.status.failed')}
          {doc.error ? `: ${doc.error}` : ''}
        </span>
      </span>
    );
  }
  if (doc.status === 'processing' || (doc.active && doc.status !== 'ready')) {
    return (
      <span className={`${base} text-fg-muted`}>
        <Spinner size={13} className="mt-0.5" />
        {t('documents.status.processing')}
      </span>
    );
  }
  if (doc.status === 'queued') {
    return (
      <span className={`${base} text-fg-muted`}>
        <Clock size={14} className="mt-0.5 shrink-0" aria-hidden />
        {t('documents.status.queued')}
      </span>
    );
  }
  if (doc.status === 'cancelled') {
    return (
      <span className={`${base} text-fg-muted`}>
        <Ban size={14} className="mt-0.5 shrink-0" aria-hidden />
        {t('documents.status.cancelled')}
      </span>
    );
  }
  if (doc.extractionStatus === 'ocr_unavailable') {
    return (
      <span className={`${base} text-warning`}>
        <Ban size={14} className="mt-0.5 shrink-0" aria-hidden />
        {t('documents.status.ocrUnavailable')}
      </span>
    );
  }
  const extras = doc.chunkCount > 0 ? [doc.indexStatus === 'embedded' ? t('documents.status.indexMeaning') : t('documents.status.indexKeyword'), ...(doc.ocrUsed ? [t('documents.status.ocrUsed')] : [])] : [];
  return (
    <span className={`${base} text-fg-muted`}>
      <CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" aria-hidden />
      <span>
        {doc.chunkCount > 0 ? t('documents.status.ready', { count: doc.chunkCount }) : t('documents.status.readyEmpty')}
        {extras.length > 0 ? `, ${extras.join(', ')}` : ''}
      </span>
    </span>
  );
}
