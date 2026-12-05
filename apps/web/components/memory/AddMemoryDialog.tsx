'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { KINDS, type Kind, type ProjectRow } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { Button, Checkbox, Dialog, ErrorNotice, Field, Select, Textarea } from '../ui';

const ADDABLE = KINDS.filter((k) => k !== 'summary' && k !== 'entity_relation');

/** Adds one memory through `POST /api/memory`, which passes it through the ingestion gate like every other memory. */
export function AddMemoryDialog({
  open,
  onOpenChange,
  projects,
  defaultProjectId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: ProjectRow[];
  defaultProjectId: string;
  onSaved: (message: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState({
    content: '',
    kind: 'fact' as Kind,
    projectId: '',
    pinned: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    if (open) {
      setDraft({ content: '', kind: 'fact', projectId: defaultProjectId, pinned: false });
      setError(undefined);
    }
  }, [open, defaultProjectId]);

  async function save() {
    if (!draft.content.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = await api<{
        results: Array<{ status: string; superseded: string[]; conflicts: string[] }>;
      }>('/api/memory', {
        method: 'POST',
        body: {
          kind: draft.kind,
          content: draft.content.trim(),
          ...(draft.projectId ? { projectId: draft.projectId } : {}),
          ...(draft.pinned ? { pinned: true } : {}),
        },
      });
      const r = res.results[0];
      onSaved(
        !r
          ? t('memory.add.saved')
          : r.status === 'duplicate'
            ? t('memory.add.duplicate')
            : r.superseded.length > 0
              ? t('memory.add.superseded')
              : r.conflicts.length > 0
                ? t('memory.add.conflict')
                : t('memory.add.saved'),
      );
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
      onOpenChange={onOpenChange}
      title={t('memory.add.title')}
      description={t('memory.add.description')}
      size="md"
      data-testid="memory-add-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!draft.content.trim()}
            onClick={() => void save()}
            data-testid="memory-add-submit"
          >
            {t('memory.add.submit')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label={t('memory.add.content')}>
          {(ids) => (
            <Textarea
              {...ids}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void save();
              }}
              placeholder={t('memory.add.placeholder')}
              rows={3}
              maxLength={10_000}
              autoFocus
              data-testid="memory-add-content"
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('memory.add.kind')}>
            {(ids) => (
              <Select
                {...ids}
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })}
              >
                {ADDABLE.map((k) => (
                  <option key={k} value={k}>
                    {t(`memory.kinds.${k}` as MessageKey)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('memory.add.project')}>
            {(ids) => (
              <Select
                {...ids}
                value={draft.projectId}
                onChange={(e) => setDraft({ ...draft, projectId: e.target.value })}
              >
                <option value="">{t('memory.filters.noProject')}</option>
                {projects
                  .filter((p) => p.status !== 'archived')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        </div>
        <label className="text-fg flex items-center gap-2 text-sm">
          <Checkbox
            checked={draft.pinned}
            onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })}
          />
          {t('memory.add.pin')}
        </label>
        {error !== undefined && <ErrorNotice error={error} />}
      </form>
    </Dialog>
  );
}
