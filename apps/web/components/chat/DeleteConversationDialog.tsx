'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { DeletePreview } from '../../lib/client/types';
import { useT } from '../../lib/i18n/client';
import { ConfirmDialog, Skeleton, useToast } from '../ui';

export interface DeleteTarget {
  /** One or more conversations. With more than one, the bulk route is used and no per-item preview is shown. */
  ids: string[];
  title: string;
}

/**
 * Asks before deleting conversations and says what goes with them (from
 * `delete-preview`). The memories that came only from this conversation are
 * kept unless the user ticks the box. After deleting, a toast offers Undo for
 * as long as the server keeps the conversation restorable (`undoUntil`).
 */
export function DeleteConversationDialog({
  target,
  onClose,
  onDone,
  onDeleted,
}: {
  target: DeleteTarget | null;
  onClose: () => void;
  /** After a delete or an undo: the list should be read again. */
  onDone: (ids: string[]) => void;
  /** After a delete only (e.g. leave the page of a deleted conversation). */
  onDeleted?: ((ids: string[]) => void) | undefined;
}) {
  const t = useT();
  const toast = useToast();
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [memories, setMemories] = useState(false);
  const [busy, setBusy] = useState(false);
  const single = target?.ids.length === 1 ? target.ids[0] : undefined;

  useEffect(() => {
    setPreview(null);
    setFailed(false);
    setMemories(false);
    if (!single) return;
    let cancelled = false;
    api<DeletePreview>(`/api/conversations/${encodeURIComponent(single)}/delete-preview`)
      .then((p) => !cancelled && setPreview(p))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [single]);

  async function restore(ids: string[]) {
    try {
      if (ids.length === 1) await api(`/api/conversations/${encodeURIComponent(ids[0]!)}/restore`, { method: 'POST' });
      else await api('/api/conversations/bulk', { method: 'POST', body: { ids, action: 'restore' } });
      toast({ tone: 'success', message: t('conversations.restored', { count: ids.length }) });
      onDone(ids);
    } catch {
      toast({ tone: 'danger', message: t('conversations.restoreFailed') });
    }
  }

  async function confirm() {
    if (!target) return;
    setBusy(true);
    try {
      const result = single
        ? await api<{ undoUntil: number | null; deletedMemories: number }>(`/api/conversations/${encodeURIComponent(single)}?mode=undo&memories=${memories ? 1 : 0}`, { method: 'DELETE' })
        : await api<{ undoUntil: number | null; deletedMemories: number }>('/api/conversations/bulk', { method: 'POST', body: { ids: target.ids, action: 'delete', deleteMemories: memories } });
      const ids = target.ids;
      onClose();
      onDeleted?.(ids);
      onDone(ids);
      toast({
        message: single ? t('conversations.deleted', { title: target.title || t('nav.untitled') }) : t('conversations.deletedMany', { count: ids.length }),
        ...(result.undoUntil ? { action: { label: t('common.undo'), onClick: () => void restore(ids) }, duration: Math.max(4000, Math.min(result.undoUntil - Date.now(), 15000)) } : {}),
      });
    } catch {
      toast({ tone: 'danger', message: t('conversations.deleteFailed') });
    } finally {
      setBusy(false);
    }
  }

  const removed = preview?.removed;
  const lines = removed
    ? [
        t('conversations.preview.messages', { count: removed.messages }),
        removed.earlierVersions ? t('conversations.preview.versions', { count: removed.earlierVersions }) : undefined,
        removed.attachments ? t('conversations.preview.attachments', { count: removed.attachments }) : undefined,
        removed.generatedFiles ? t('conversations.preview.files', { count: removed.generatedFiles }) : undefined,
        removed.agentTasks ? t('conversations.preview.tasks', { count: removed.agentTasks }) : undefined,
        removed.summaries ? t('conversations.preview.summaries', { count: removed.summaries }) : undefined,
      ].filter(Boolean)
    : [];
  const temporary = preview?.temporary === true;

  return (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      title={single ? t('conversations.deleteTitle', { title: target?.title || t('nav.untitled') }) : t('conversations.deleteManyTitle', { count: target?.ids.length ?? 0 })}
      description={temporary ? t('conversations.deleteNow') : t('conversations.deleteUndo')}
      confirmLabel={t('common.delete')}
      variant="danger"
      busy={busy}
      onConfirm={() => void confirm()}
    >
      <div className="text-fg-muted space-y-2 text-sm" data-testid="delete-preview">
        {single && !preview && !failed && <Skeleton className="h-4 w-2/3" />}
        {failed && <p>{t('conversations.previewFailed')}</p>}
        {lines.length > 0 && (
          <ul className="list-disc pl-5">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {preview && preview.memories.alsoFromElsewhere > 0 && <p>{t('conversations.preview.sharedMemories', { count: preview.memories.alsoFromElsewhere })}</p>}
        {!temporary && (!preview || preview.memories.onlyFromThisConversation > 0) && (
          <label className="text-fg flex items-start gap-2">
            <input type="checkbox" className="accent-accent mt-1" checked={memories} onChange={(e) => setMemories(e.target.checked)} data-testid="delete-memories" />
            <span>
              {preview ? t('conversations.preview.alsoMemories', { count: preview.memories.onlyFromThisConversation }) : t('conversations.preview.alsoMemoriesMany')}
              <span className="text-fg-muted block text-xs">{t('conversations.preview.memoriesKept')}</span>
            </span>
          </label>
        )}
      </div>
    </ConfirmDialog>
  );
}
