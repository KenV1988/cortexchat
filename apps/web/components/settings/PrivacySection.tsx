'use client';

import { Cloud, Cpu, Globe, KeyRound, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type SystemInfo } from '../../lib/client/api';
import { desktop, type DesktopSecretName } from '../../lib/client/desktop';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { useApi } from '../system/useApi';
import { Badge, Button, Card, ConfirmDialog, Dialog, ErrorNotice, Field, Input, Notice, Rows, Skeleton, Switch, useToast, type Tone } from '../ui';
import { useSettings } from './shared';

interface ResearchInfo {
  available: boolean;
  provider?: { name: string };
  limits: { research: { maxSearches: number; maxSources: number }; deep_research: { maxSearches: number; maxSources: number } };
}
interface SecretInfo {
  storage: 'os-keystore' | 'env-file';
  canChange: boolean;
  set: Record<DesktopSecretName, boolean>;
}

function Channel({ icon, title, body, state, tone, children }: { icon: ReactNode; title: string; body: string; state: string; tone: Tone; children?: ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className="text-fg-muted mt-0.5 shrink-0">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-fg text-base font-medium">{title}</h3>
          <Badge tone={tone}>{state}</Badge>
        </div>
        <p className="text-fg-muted mt-0.5 text-sm">{body}</p>
        {children}
      </div>
    </div>
  );
}

export function PrivacySection() {
  const { t } = useI18n();
  const cfg = useSettings();
  const system = useApi<SystemInfo>('/api/system');
  const research = useApi<ResearchInfo>('/api/research');
  const { reload: reloadSystem } = system;
  const { reload: reloadResearch } = research;

  if (cfg.failure || system.failure) return <ErrorNotice error={cfg.failure ?? system.failure} onRetry={() => void Promise.all([cfg.reload(), system.reload()])} />;
  if (!cfg.data || !system.data) return <Skeleton className="h-56 w-full" />;

  const localOnly = cfg.data.localOnly;
  const byEnv = cfg.data.localOnlyByEnvironment;
  const hosted = system.data.privacy.hostedProvidersConfigured;
  const r = research.data;

  return (
    <>
      <Card>
        <Switch
          checked={localOnly}
          disabled={byEnv || cfg.saving}
          onChange={(on) => void cfg.save({ mode: on ? 'private' : 'auto' }).then(() => Promise.all([reloadSystem(), reloadResearch()]))}
          label={t('settings.privacy.offline')}
          description={t('settings.privacy.offlineHint')}
          data-testid="settings-local-only"
        />
        {byEnv && <p className="text-fg-muted mt-2 text-sm">{t('settings.privacy.offlineEnv')}</p>}
        <Notice className="mt-3">{t('settings.privacy.offlineTruth')}</Notice>
      </Card>

      <Card className="mt-4">
        <Rows>
          <Channel icon={<Cpu size={18} aria-hidden />} title={t('settings.privacy.localTitle')} body={t('settings.privacy.localBody')} state={t('settings.privacy.localAlways')} tone="local" />
          <Channel
            icon={<Cloud size={18} aria-hidden />}
            title={t('settings.privacy.hostedTitle')}
            body={t('settings.privacy.hostedBody')}
            state={localOnly ? t('settings.privacy.hostedOff') : hosted.length ? t('settings.privacy.hostedOn', { providers: hosted.join(', ') }) : t('settings.privacy.hostedNone')}
            tone={localOnly || hosted.length === 0 ? 'neutral' : 'cloud'}
          />
          <Channel
            icon={<Globe size={18} aria-hidden />}
            title={t('settings.privacy.researchTitle')}
            body={t('settings.privacy.researchBody')}
            state={localOnly ? t('settings.privacy.researchOffline') : r?.available && r.provider ? t('settings.privacy.researchReady', { provider: r.provider.name }) : t('settings.privacy.researchNoProvider')}
            tone={!localOnly && r?.available ? 'cloud' : 'neutral'}
          >
            {r && (
              <p className="text-fg-muted mt-1 text-sm">
                {t('settings.privacy.researchLimits', { searches: r.limits.research.maxSearches, sources: r.limits.research.maxSources, deepSearches: r.limits.deep_research.maxSearches, deepSources: r.limits.deep_research.maxSources })}
              </p>
            )}
          </Channel>
          <div className="flex gap-3">
            <ShieldCheck size={18} className="text-fg-muted mt-0.5 shrink-0" aria-hidden />
            <div>
              <h3 className="text-fg text-base font-medium">{t('settings.privacy.disclosureTitle')}</h3>
              <p className="text-fg-muted mt-0.5 text-sm">{t('settings.privacy.disclosureBody')}</p>
            </div>
          </div>
        </Rows>
      </Card>

      <Secrets onChanged={() => void Promise.all([reloadSystem(), reloadResearch()])} />
    </>
  );
}

const SECRET_ORDER: DesktopSecretName[] = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'BRAVE_SEARCH_API_KEY', 'CORTEXCHAT_ACCESS_PASSWORD'];

/**
 * Which keys are set, never their values. They can be changed here only in
 * the desktop application, where the operating system encrypts them; in a
 * plain server installation the page says where they live instead.
 */
function Secrets({ onChanged }: { onChanged: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [info, setInfo] = useState<SecretInfo | null>(null);
  const [editing, setEditing] = useState<DesktopSecretName | null>(null);
  const [removing, setRemoving] = useState<DesktopSecretName | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>();

  const load = useCallback(async () => {
    try {
      setInfo(await api<SecretInfo>('/api/secrets'));
    } catch {
      setInfo(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!info) return null;
  const bridge = desktop();
  const canChange = info.canChange && bridge !== null;
  const name = (secret: DesktopSecretName) => t(`settings.privacy.keyNames.${secret}` as MessageKey);

  const apply = async (secret: DesktopSecretName, next: string | null) => {
    if (!bridge) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = next === null ? await bridge.secrets.remove(secret) : await bridge.secrets.set(secret, next);
      toast({ tone: 'success', message: result.applied === 'now' ? t('settings.privacy.keyNow') : t('settings.privacy.keyRestart') });
      setEditing(null);
      setRemoving(null);
      setValue('');
      await load();
      onChanged();
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mt-4" data-testid="settings-secrets">
      <div className="flex items-start gap-3">
        <KeyRound size={18} className="text-fg-muted mt-0.5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 className="text-fg text-base font-medium">{t('settings.privacy.keysTitle')}</h3>
          <p className="text-fg-muted mt-0.5 text-sm">{canChange ? t('settings.privacy.keysSecure') : t('settings.privacy.keysEnv')}</p>
          <ul className="divide-line mt-3 divide-y">
            {SECRET_ORDER.map((secret) => (
              <li key={secret} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-fg text-base">{name(secret)}</span>
                <span className="flex items-center gap-2">
                  <Badge tone={info.set[secret] ? 'success' : 'neutral'}>{info.set[secret] ? t('settings.privacy.keySet') : t('settings.privacy.keyNotSet')}</Badge>
                  {canChange && (
                    <>
                      <Button size="sm" onClick={() => setEditing(secret)}>
                        {info.set[secret] ? t('settings.privacy.keyReplace') : t('settings.privacy.keySetAction')}
                      </Button>
                      {info.set[secret] && (
                        <Button size="sm" variant="danger-ghost" onClick={() => setRemoving(secret)}>
                          {t('common.remove')}
                        </Button>
                      )}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
            setValue('');
            setFailure(undefined);
          }
        }}
        title={editing ? t('settings.privacy.keyDialogTitle', { name: name(editing) }) : ''}
        description={t('settings.privacy.keyDialogBody')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" busy={busy} disabled={value.trim().length < 8} onClick={() => editing && void apply(editing, value.trim())}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <Field label={t('settings.privacy.keyValue')}>{(ids) => <Input {...ids} type="password" autoComplete="off" value={value} onChange={(event) => setValue(event.target.value)} />}</Field>
        {failure !== undefined && <ErrorNotice error={failure} className="mt-3" />}
      </Dialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={removing ? t('settings.privacy.keyRemoveTitle', { name: name(removing) }) : ''}
        description={t('settings.privacy.keyRemoveBody')}
        confirmLabel={t('common.remove')}
        variant="danger"
        busy={busy}
        onConfirm={() => removing && void apply(removing, null)}
      />
    </Card>
  );
}
