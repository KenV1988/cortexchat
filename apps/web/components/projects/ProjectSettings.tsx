'use client';

import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { ProjectRow } from '../../lib/client/memoryTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import {
  Button,
  Card,
  ConfirmDialog,
  ErrorNotice,
  Field,
  Input,
  Select,
  Switch,
  Textarea,
  useToast,
} from '../ui';

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

const STATUSES: Array<ProjectRow['status']> = ['active', 'paused', 'done', 'archived'];

/** The project's own fields. Saving also accepts a project that was suggested automatically. */
export function ProjectSettings({
  project: p,
  onSaved,
}: {
  project: ProjectRow;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [form, setForm] = useState(() => toForm(p));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [deleting, setDeleting] = useState(false);

  useEffect(() => setForm(toForm(p)), [p]);

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await api(`/api/projects/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: {
          name: form.name.trim(),
          description: form.description.trim(),
          instructions: form.instructions.trim(),
          aliases: lines(form.aliases),
          urls: lines(form.urls),
          repository: form.repository.trim() || null,
          status: form.status,
          confirmed: true,
          confidential: form.confidential,
        },
      });
      toast({ tone: 'success', message: t('projects.settings.saved') });
      onSaved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api(`/api/projects/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      toast({ message: t('projects.settings.deleted') });
      router.push('/projects');
    } catch (e) {
      setError(e);
      setDeleting(false);
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4" data-testid="project-settings">
      <Card>
        <form
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (form.name.trim()) void save();
          }}
        >
          <Field label={t('projects.settings.name')}>
            {(ids) => (
              <Input
                {...ids}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                maxLength={120}
                required
              />
            )}
          </Field>
          <Field label={t('projects.settings.status')}>
            {(ids) => (
              <Select
                {...ids}
                value={form.status}
                onChange={(e) =>
                  setForm({ ...form, status: e.target.value as ProjectRow['status'] })
                }
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`projects.status.${s}` as MessageKey)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('projects.settings.description')} className="md:col-span-2">
            {(ids) => (
              <Textarea
                {...ids}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                rows={2}
                maxLength={2000}
              />
            )}
          </Field>
          <Field
            label={t('projects.settings.instructions')}
            hint={t('projects.overview.instructionsHint')}
            className="md:col-span-2"
          >
            {(ids) => (
              <Textarea
                {...ids}
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                rows={5}
                maxLength={8000}
                placeholder={t('projects.settings.instructionsPlaceholder')}
                data-testid="project-instructions"
              />
            )}
          </Field>
          <Field label={t('projects.settings.aliases')} hint={t('projects.settings.aliasesHint')}>
            {(ids) => (
              <Textarea
                {...ids}
                value={form.aliases}
                onChange={(e) => setForm({ ...form, aliases: e.target.value })}
                rows={3}
              />
            )}
          </Field>
          <Field label={t('projects.settings.urls')}>
            {(ids) => (
              <Textarea
                {...ids}
                value={form.urls}
                onChange={(e) => setForm({ ...form, urls: e.target.value })}
                rows={3}
              />
            )}
          </Field>
          <Field label={t('projects.settings.repository')} className="md:col-span-2">
            {(ids) => (
              <Input
                {...ids}
                value={form.repository}
                onChange={(e) => setForm({ ...form, repository: e.target.value })}
                maxLength={500}
              />
            )}
          </Field>
          <Switch
            className="md:col-span-2"
            checked={form.confidential}
            onChange={(confidential) => setForm({ ...form, confidential })}
            label={t('projects.settings.confidential')}
            description={t('projects.settings.confidentialHint')}
            data-testid="project-confidential"
          />
          {error !== undefined && (
            <div className="md:col-span-2">
              <ErrorNotice error={error} />
            </div>
          )}
          <div className="md:col-span-2">
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              disabled={!form.name.trim()}
              data-testid="project-save"
            >
              {t('projects.settings.save')}
            </Button>
          </div>
        </form>
      </Card>

      <Card as="section" className="border-danger/40">
        <h2 className="text-fg text-md font-semibold">{t('projects.settings.danger')}</h2>
        <p className="text-fg-muted mt-1 text-sm">
          {t(p.confidential ? 'projects.settings.deleteConfidentialHint' : 'projects.settings.deleteHint')}
        </p>
        <Button
          variant="danger-ghost"
          className="mt-3"
          icon={<Trash2 size={15} aria-hidden />}
          onClick={() => setDeleting(true)}
          disabled={p.confidential === true}
          data-testid="project-delete"
        >
          {t('projects.settings.danger')}
        </Button>
      </Card>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t('projects.settings.deleteTitle', { name: p.name })}
        description={t('projects.settings.deleteBody')}
        confirmLabel={t('projects.settings.danger')}
        variant="danger"
        busy={busy}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

function toForm(p: ProjectRow) {
  return {
    name: p.name,
    description: p.description,
    instructions: p.instructions,
    aliases: p.aliases.join('\n'),
    urls: p.urls.join('\n'),
    repository: p.repository ?? '',
    status: p.status,
    confidential: p.confidential === true,
  };
}
