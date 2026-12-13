'use client';

import { useEffect, useState } from 'react';
import { followPicture, type PictureProgress, type PictureStatus } from '../../lib/client/pictures';
import { useI18n } from '../../lib/i18n/client';
import { Spinner } from '../ui';

/** The id of a picture the application queued for this reply, from the link it wrote into the reply. */
export function pictureIdIn(content: string): string | undefined {
  return /\(\/files\?id=([0-9a-f-]{36})&picture=1\)/i.exec(content)?.[1];
}

/** A picture asked for in chat: its progress while it is made, then the picture itself. */
export function ChatPicture({ id, description }: { id: string; description: string }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<PictureStatus>('queued');
  const [result, setResult] = useState<PictureProgress | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    const controller = new AbortController();
    followPicture(id, setStatus, controller.signal)
      .then((progress) => {
        setResult(progress);
        setStatus(progress.status);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [id]);

  if (error) return <p className="text-danger mt-2 text-sm">{t('artifacts.pictures.failed', { reason: error })}</p>;
  if (status === 'ready') {
    return (
      <a href={`/files?id=${encodeURIComponent(id)}`} className="mt-2 block w-fit" data-testid="chat-picture">
        <img src={`/api/artifacts/${encodeURIComponent(id)}/file`} alt={t('artifacts.pictures.alt', { prompt: description })} className="border-line max-h-[28rem] max-w-full rounded-md border" />
      </a>
    );
  }
  if (status === 'failed') return <p className="text-danger mt-2 text-sm" data-testid="chat-picture-failed">{t('artifacts.pictures.failed', { reason: result?.artifact?.error ?? '' })}</p>;
  if (status === 'discarded') return <p className="text-fg-muted mt-2 text-sm">{t('artifacts.pictures.discarded')}</p>;
  return (
    <p className="text-fg-muted mt-2 flex items-center gap-2 text-sm" aria-live="polite" data-testid="chat-picture-status">
      <Spinner size={14} />
      {status === 'queued' ? t('artifacts.pictures.queued') : t('artifacts.pictures.generating')}
    </p>
  );
}
