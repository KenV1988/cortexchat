'use client';

import { ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client/api';
import { followPicture, PICTURE_SIZES, requestPicture, type ImageGenerationState, type PictureSizeId, type PictureStatus } from '../../lib/client/pictures';
import { IMAGE_GENERATION_LIMITS } from '../../lib/client/pictureLimits';
import { useI18n } from '../../lib/i18n/client';
import { Button, ErrorNotice, Notice, Select, Textarea } from '../ui';

/** Reads whether the picture generator can run now (`GET /api/system`). */
export function useImageGeneration(): ImageGenerationState | undefined {
  const [state, setState] = useState<ImageGenerationState | undefined>();
  useEffect(() => {
    let cancelled = false;
    api<{ imageGeneration?: ImageGenerationState }>('/api/system')
      .then((s) => !cancelled && setState(s.imageGeneration ?? { configured: false, available: false }))
      .catch(() => !cancelled && setState({ configured: false, available: false }));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

/**
 * "Create a picture" on the Files page (docs/adr/0004-image-generation.md).
 * Shown only when the configured picture generator says it can run now; when
 * one is configured but cannot run, only its reason is shown, with no
 * control. When none is configured, nothing is shown at all.
 */
export function PictureCreate({ state, onCreated }: { state: ImageGenerationState | undefined; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState<PictureSizeId>('square');
  const [status, setStatus] = useState<PictureStatus | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [error, setError] = useState<unknown>();
  const stop = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => stop.current?.abort(), []);

  if (!state?.configured) return null;
  if (!state.available) {
    return (
      <Notice tone="warning" className="mt-4" data-testid="picture-unavailable">
        {t('artifacts.pictures.unavailable', { reason: state.reason ?? '' })}
      </Notice>
    );
  }

  const working = status === 'queued' || status === 'generating';

  async function create() {
    setError(undefined);
    setProblem(undefined);
    const chosen = PICTURE_SIZES.find((s) => s.id === size) ?? PICTURE_SIZES[0];
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    try {
      setStatus('queued');
      const { id } = await requestPicture({ prompt: prompt.trim(), width: chosen.width, height: chosen.height });
      const result = await followPicture(id, setStatus, controller.signal);
      if (result.status === 'ready') {
        setPrompt('');
        onCreated(id);
      } else if (result.status === 'discarded') setProblem(t('artifacts.pictures.discarded'));
      else {
        setProblem(t('artifacts.pictures.failed', { reason: result.artifact?.error ?? '' }));
        onCreated(id);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e);
    } finally {
      setStatus((s) => (s === 'queued' || s === 'generating' ? undefined : s));
    }
  }

  return (
    <details className="border-line mt-4 rounded-lg border" data-testid="picture-create">
      <summary className="cursor-pointer px-3 py-2.5 text-base font-medium">{t('artifacts.pictures.createTitle')}</summary>
      <div className="border-line border-t px-3 py-3">
        <p className="text-fg-muted text-sm">{t('artifacts.pictures.createNote')}</p>
        <Textarea
          className="mt-2 h-24"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t('artifacts.pictures.promptPlaceholder')}
          aria-label={t('artifacts.pictures.promptLabel')}
          maxLength={IMAGE_GENERATION_LIMITS.maxPromptChars}
          disabled={working}
          data-testid="picture-prompt"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Select className="w-auto" value={size} onChange={(e) => setSize(e.target.value as PictureSizeId)} aria-label={t('artifacts.pictures.sizeLabel')} disabled={working} data-testid="picture-size">
            <option value="square">{t('artifacts.pictures.sizeSquare')}</option>
            <option value="wide">{t('artifacts.pictures.sizeWide')}</option>
            <option value="tall">{t('artifacts.pictures.sizeTall')}</option>
          </Select>
          <Button variant="primary" busy={working} disabled={!prompt.trim() || working} icon={<ImagePlus size={14} aria-hidden />} onClick={() => void create()} data-testid="picture-create-button">
            {t('artifacts.pictures.button')}
          </Button>
        </div>
        <div aria-live="polite" className="mt-2 flex flex-col gap-2 empty:hidden" data-testid="picture-status">
          {working && <p className="text-fg-muted text-sm">{status === 'queued' ? t('artifacts.pictures.queued') : t('artifacts.pictures.generating')}</p>}
          {problem && <Notice tone="danger">{problem}</Notice>}
          {error !== undefined && <ErrorNotice error={error} />}
        </div>
      </div>
    </details>
  );
}
