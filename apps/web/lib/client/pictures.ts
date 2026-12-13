import { api } from './api';
import type { ArtifactRow } from './knowledgeTypes';

/** What a picture made by the picture generator records (packages/artifacts/src/pictures.ts). */
export interface PictureSpec {
  kind: 'picture';
  prompt: string;
  width: number;
  height: number;
  model?: string;
  local?: boolean;
  seed?: number;
}

export function isPictureSpec(spec: unknown): spec is PictureSpec {
  return typeof spec === 'object' && spec !== null && (spec as { kind?: unknown }).kind === 'picture' && typeof (spec as { prompt?: unknown }).prompt === 'string';
}

/** `GET /api/system` → `imageGeneration`. */
export interface ImageGenerationState {
  configured: boolean;
  available: boolean;
  local?: boolean;
  reason?: string;
}

export const PICTURE_SIZES = [
  { id: 'square', width: 512, height: 512 },
  { id: 'wide', width: 768, height: 512 },
  { id: 'tall', width: 512, height: 768 },
] as const;
export type PictureSizeId = (typeof PICTURE_SIZES)[number]['id'];

export type PictureStatus = 'queued' | 'generating' | 'ready' | 'failed' | 'discarded';

export interface PictureProgress {
  id: string;
  status: PictureStatus;
  artifact?: ArtifactRow & { spec: unknown };
}

export async function requestPicture(body: { prompt: string; width: number; height: number; previousId?: string; conversationId?: string; projectId?: string }): Promise<{ id: string }> {
  return api<{ id: string }>('/api/images', { method: 'POST', body });
}

export async function pictureProgress(id: string): Promise<PictureProgress> {
  return api<PictureProgress>(`/api/images/${encodeURIComponent(id)}`);
}

/**
 * Follows a queued picture until it is ready, failed or discarded. Reports
 * each status change. Stops when the signal fires.
 */
export async function followPicture(id: string, onStatus: (status: PictureStatus) => void, signal: AbortSignal, intervalMs = 1500): Promise<PictureProgress> {
  let last: PictureStatus | undefined;
  for (;;) {
    const progress = await pictureProgress(id);
    if (progress.status !== last) {
      last = progress.status;
      onStatus(progress.status);
    }
    if (progress.status !== 'queued' && progress.status !== 'generating') return progress;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, intervalMs);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('stopped', 'AbortError'));
        },
        { once: true },
      );
    });
  }
}
