'use client';

import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, type ModelRow, type ModelsInfo, type SettingsInfo, type SystemInfo, type TestResult } from '../../lib/client/api';
import { useI18n } from '../../lib/i18n/client';
import { LanguagePicker, ThemePicker } from '../shell/Preferences';
import { Badge, Button, Card, ErrorNotice, Notice, Skeleton, Spinner, Switch } from '../ui';
import { ModelDownload } from './ModelDownload';
import { useApi } from './useApi';

const STEPS = ['welcome', 'language', 'privacy', 'computer', 'model', 'done'] as const;
type Step = (typeof STEPS)[number];
type Check = { state: 'idle' | 'running' | 'ok' | 'failed'; model?: string; text?: string; detail?: string };
const MB = 1024 * 1024;

/**
 * First-run setup, one step at a time: language, what may leave the
 * computer, what was detected, a model that fits (downloaded only after
 * approval) and one short real request that proves it answers. Every step
 * can be skipped; Settings has the detailed controls.
 */
export function Onboarding({ start = 'welcome' }: { start?: Step }) {
  const { t, fmt } = useI18n();
  const router = useRouter();
  const system = useApi<SystemInfo>('/api/system');
  const models = useApi<ModelsInfo>('/api/models');
  const settings = useApi<SettingsInfo>('/api/settings');
  const [step, setStep] = useState<Step>(start);
  const [downloading, setDownloading] = useState<string | undefined>();
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<unknown>();

  const s = system.data;
  const m = models.data;
  const index = STEPS.indexOf(step);
  const go = (delta: number) => setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, index + delta))]!);

  const recheck = () => Promise.all([system.reload(true), models.reload(true)]);

  async function verify(row: ModelRow) {
    setCheck({ state: 'running', model: row.id, text: t('onboarding.model.testing', { model: row.id }) });
    try {
      const result = await api<TestResult>('/api/models/test', { method: 'POST', body: { model: row.key } });
      if (result.ok) {
        const seconds = fmt.number(result.totalMs / 1000, { maximumFractionDigits: 1 });
        setCheck({
          state: 'ok',
          model: row.id,
          text: result.tokensPerSecond !== undefined ? t('onboarding.model.worksSpeed', { model: row.id, seconds, speed: fmt.number(result.tokensPerSecond, { maximumFractionDigits: 1 }) }) : t('onboarding.model.works', { model: row.id, seconds }),
        });
      } else {
        setCheck({ state: 'failed', model: row.id, text: t('onboarding.model.failed', { model: row.id }), ...(result.error ? { detail: result.error } : {}) });
      }
      await models.reload(true);
    } catch (error) {
      setCheck({ state: 'failed', model: row.id, text: t('onboarding.model.failed', { model: row.id }), ...(error instanceof Error ? { detail: error.message } : {}) });
    }
  }

  async function finish() {
    setSaving(true);
    setFailure(undefined);
    try {
      await api<SettingsInfo>('/api/settings', { method: 'PUT', body: { setupCompleted: true } });
      router.push('/');
    } catch (error) {
      setFailure(error);
      setSaving(false);
    }
  }

  async function setLocalOnly(on: boolean) {
    try {
      settings.setData(await api<SettingsInfo>('/api/settings', { method: 'PUT', body: { mode: on ? 'private' : 'auto' } }));
    } catch (error) {
      setFailure(error);
    }
  }

  const usable = m?.models.filter((x) => x.installed && !x.hosted && x.available) ?? [];
  const unusable = m?.models.filter((x) => x.installed && !x.hosted && !x.available) ?? [];
  const needsData = step === 'computer' || step === 'model';
  const loadFailure = system.failure ?? models.failure;

  return (
    <div className="bg-canvas h-full overflow-y-auto" data-testid="onboarding">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 py-8 sm:px-6 sm:py-12">
        <div className="mb-6">
          <p className="text-fg-muted text-sm" aria-live="polite">
            {t('onboarding.progress', { current: index + 1, total: STEPS.length })}
          </p>
          <div className="bg-surface-3 mt-2 h-1 overflow-hidden rounded-full" aria-hidden>
            <div className="bg-accent h-full transition-[width]" style={{ width: `${((index + 1) / STEPS.length) * 100}%` }} />
          </div>
        </div>

        <div className="flex-1" data-testid={`onboarding-step-${step}`}>
          {step === 'welcome' && (
            <>
              <h1 className="text-fg text-2xl font-semibold">{t('onboarding.welcome.title')}</h1>
              <p className="text-fg-muted mt-2 text-base">{t('onboarding.welcome.lead')}</p>
              <ul className="mt-5 flex flex-col gap-3">
                {(['a', 'b', 'c', 'd'] as const).map((key) => (
                  <li key={key} className="text-fg flex gap-2.5 text-base">
                    <Check size={18} className="text-success mt-0.5 shrink-0" aria-hidden />
                    {t(`onboarding.welcome.${key}`)}
                  </li>
                ))}
              </ul>
            </>
          )}

          {step === 'language' && (
            <>
              <Heading title={t('onboarding.language.title')} lead={t('onboarding.language.lead')} />
              <Card>
                <div className="flex flex-col gap-4">
                  <div>
                    <p className="text-fg mb-1.5 text-base font-medium">{t('onboarding.language.language')}</p>
                    <LanguagePicker />
                  </div>
                  <div>
                    <p className="text-fg mb-1.5 text-base font-medium">{t('onboarding.language.theme')}</p>
                    <ThemePicker />
                  </div>
                </div>
              </Card>
            </>
          )}

          {step === 'privacy' && (
            <>
              <Heading title={t('onboarding.privacy.title')} lead={t('onboarding.privacy.lead')} />
              <Card>
                {settings.data ? (
                  <>
                    <Switch
                      checked={settings.data.localOnly}
                      disabled={settings.data.localOnlyByEnvironment}
                      onChange={(on) => void setLocalOnly(on)}
                      label={t('onboarding.privacy.offline')}
                      description={t('onboarding.privacy.offlineHint')}
                      data-testid="onboarding-local-only"
                    />
                    {settings.data.localOnlyByEnvironment && <p className="text-fg-muted mt-2 text-sm">{t('onboarding.privacy.env')}</p>}
                  </>
                ) : (
                  <Skeleton className="h-12 w-full" />
                )}
                <Notice className="mt-3">{t('onboarding.privacy.truth')}</Notice>
                <p className="text-fg-muted mt-3 text-sm">{t('onboarding.privacy.whenOff')}</p>
              </Card>
            </>
          )}

          {needsData && loadFailure !== undefined && <ErrorNotice error={loadFailure} onRetry={() => void recheck()} />}
          {needsData && loadFailure === undefined && (!s || !m) && <Skeleton className="h-64 w-full" />}

          {step === 'computer' && s && m && (
            <>
              <Heading title={t('onboarding.computer.title')} lead={t('onboarding.computer.lead')} />
              <Card>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-base sm:grid-cols-[11rem_1fr]">
                  <dt className="text-fg-muted">{t('onboarding.computer.system')}</dt>
                  <dd>
                    {s.hardware.osName} {s.hardware.osVersion}
                  </dd>
                  <dt className="text-fg-muted">{t('onboarding.computer.processor')}</dt>
                  <dd>
                    {s.hardware.cpu.model ? `${s.hardware.cpu.model} · ` : ''}
                    {t('onboarding.computer.threads', { count: s.hardware.cpu.logicalCores })}
                  </dd>
                  <dt className="text-fg-muted">{t('onboarding.computer.memory')}</dt>
                  <dd>{t('onboarding.computer.memoryValue', { total: fmt.bytes(s.hardware.memory.totalMb * MB), free: fmt.bytes(s.resources.availableMb * MB) })}</dd>
                  <dt className="text-fg-muted">{t('onboarding.computer.graphics')}</dt>
                  <dd>{s.hardware.gpus.length === 0 ? t('onboarding.computer.noGraphics') : s.hardware.gpus.map((g) => `${g.name}${g.dedicatedMemoryMb ? ` (${fmt.bytes(g.dedicatedMemoryMb * MB)})` : ''}`).join(', ')}</dd>
                  {s.hardware.disk && (
                    <>
                      <dt className="text-fg-muted">{t('onboarding.computer.disk')}</dt>
                      <dd>{fmt.bytes(s.hardware.disk.freeMb * MB)}</dd>
                    </>
                  )}
                  <dt className="text-fg-muted">{t('onboarding.computer.room')}</dt>
                  <dd>{t('onboarding.computer.roomValue', { budget: fmt.bytes(Math.max(0, s.resources.modelBudgetRamMb) * MB), reserve: fmt.bytes(s.limits.reserveRamMb * MB) })}</dd>
                </dl>
              </Card>
              <Card className="mt-4" data-testid="onboarding-runtime">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-fg text-base font-semibold">{t('onboarding.computer.runtime')}</h2>
                    <p className="text-fg-muted mt-0.5 text-sm">{t('onboarding.computer.runtimeBody')}</p>
                  </div>
                  {s.runtimes.ollama.reachable ? (
                    <span className="text-success flex items-center gap-1.5 text-base font-medium">
                      <CheckCircle2 size={16} aria-hidden />
                      {s.runtimes.ollama.version ? t('onboarding.computer.runtimeVersion', { version: s.runtimes.ollama.version }) : t('onboarding.computer.runtimeOk')}
                    </span>
                  ) : (
                    <span className="text-warning flex items-center gap-1.5 text-base font-medium">
                      <AlertTriangle size={16} aria-hidden />
                      {t('onboarding.computer.runtimeMissing')}
                    </span>
                  )}
                </div>
                {!s.runtimes.ollama.reachable && (
                  <div className="mt-3 text-sm">
                    <p className="text-fg">{t('onboarding.computer.runtimeHelp')}</p>
                    <pre className="border-line bg-code text-fg mt-2 overflow-x-auto rounded-md border px-3 py-2 font-mono text-xs">winget install Ollama.Ollama</pre>
                    <p className="text-fg-muted mt-2">
                      {t('onboarding.computer.runtimeNoInstall')} {t('onboarding.computer.continueWithout')}
                    </p>
                    <Button className="mt-3" busy={system.loading} icon={<RefreshCw size={14} aria-hidden />} onClick={() => void recheck()} data-testid="onboarding-recheck">
                      {t('onboarding.computer.recheck')}
                    </Button>
                  </div>
                )}
              </Card>
            </>
          )}

          {step === 'model' && s && m && (
            <>
              <Heading title={t('onboarding.model.title')} lead={t('onboarding.model.lead')} />
              {usable.length > 0 && (
                <Card data-testid="onboarding-installed">
                  <h2 className="text-fg text-base font-semibold">{t('onboarding.model.installed')}</h2>
                  <p className="text-fg-muted mt-0.5 text-sm">{t('onboarding.model.testBody')}</p>
                  <ul className="divide-line mt-2 divide-y">
                    {usable.map((row) => (
                      <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="text-fg font-mono text-sm">{row.id}</span>
                        <Button size="sm" busy={check.state === 'running' && check.model === row.id} disabled={check.state === 'running'} onClick={() => void verify(row)} data-testid="onboarding-test">
                          {t('onboarding.model.test', { model: row.id })}
                        </Button>
                      </li>
                    ))}
                  </ul>
                  {check.text && (
                    <div role="status" data-testid="onboarding-check" className="mt-2">
                      {check.state === 'running' ? (
                        <p className="text-fg-muted flex items-center gap-2 text-sm">
                          <Spinner size={14} /> {check.text}
                        </p>
                      ) : (
                        <Notice tone={check.state === 'ok' ? 'success' : 'danger'} title={check.text}>
                          {check.detail && <span lang="en">{check.detail}</span>}
                        </Notice>
                      )}
                    </div>
                  )}
                </Card>
              )}
              {unusable.length > 0 && (
                <Notice tone="warning" className="mt-4" title={t('onboarding.model.unusable')}>
                  <span lang="en">{unusable.map((x) => `${x.id}${x.unavailableReason ? ` (${x.unavailableReason})` : ''}`).join(', ')}</span>
                </Notice>
              )}
              {!s.runtimes.ollama.reachable && <Notice className="mt-4">{t('onboarding.model.needRuntime')}</Notice>}
              {s.runtimes.ollama.reachable && m.recommendations.length === 0 && usable.length === 0 && (
                <Notice tone="warning" className="mt-4">
                  {t('onboarding.model.none')}
                </Notice>
              )}
              {s.runtimes.ollama.reachable && m.recommendations.length > 0 && (
                <>
                  <h2 className="text-fg mt-5 mb-2 text-base font-semibold">{t('onboarding.model.recommended')}</h2>
                  <ul className="flex flex-col gap-3">
                    {m.recommendations.map((r, i) => {
                      const row = m.models.find((x) => x.key === r.key);
                      const memory = fmt.bytes(r.estimatedMemoryMb * MB);
                      return (
                        <li key={r.key}>
                          <Card data-testid="onboarding-recommendation">
                            <p className="text-fg flex flex-wrap items-center gap-2 text-base font-medium">
                              <span className="font-mono text-sm">{r.id}</span>
                              {i === 0 && <Badge tone="success">{t('onboarding.model.bestFit')}</Badge>}
                            </p>
                            <p className="text-fg mt-1 text-sm" lang="en">
                              {r.reason}
                            </p>
                            <p className="text-fg-muted mt-1 text-sm">{r.sizeBytes ? t('onboarding.model.figures', { size: fmt.bytes(r.sizeBytes), memory }) : t('onboarding.model.figuresNoSize', { memory })}</p>
                            {downloading === r.id ? (
                              <ModelDownload
                                model={r.id}
                                {...(row ? { row } : {})}
                                source={m.downloadSource}
                                {...(s.hardware.disk ? { freeDiskMb: s.hardware.disk.freeMb } : {})}
                                onDone={() => {
                                  setDownloading(undefined);
                                  void recheck();
                                }}
                                onCancel={() => setDownloading(undefined)}
                              />
                            ) : (
                              <Button className="mt-3" disabled={downloading !== undefined} onClick={() => setDownloading(r.id)}>
                                {t('onboarding.model.download')}
                              </Button>
                            )}
                          </Card>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}

          {step === 'done' && (
            <>
              <Heading title={t('onboarding.done.title')} />
              <Notice tone={check.state === 'ok' ? 'success' : 'warning'}>{check.state === 'ok' && check.model ? t('onboarding.done.verified', { model: check.model }) : t('onboarding.done.unverified')}</Notice>
              <p className="text-fg-muted mt-3 text-sm">{t('onboarding.done.limits')}</p>
              <Link href="/settings" className="text-accent-fg mt-2 inline-block text-base font-medium underline underline-offset-2">
                {t('onboarding.done.openSettings')}
              </Link>
            </>
          )}
        </div>

        {failure !== undefined && <ErrorNotice error={failure} className="mt-4" />}

        <div className="border-line mt-8 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <div>
            {index > 0 && (
              <Button variant="ghost" icon={<ArrowLeft size={16} aria-hidden />} onClick={() => go(-1)} data-testid="onboarding-back">
                {t('onboarding.back')}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {step !== 'done' && (
              <Button variant="ghost" busy={saving} onClick={() => void finish()} title={t('onboarding.skipHint')} data-testid="onboarding-skip">
                {t('onboarding.skip')}
              </Button>
            )}
            {step === 'done' ? (
              <Button variant="primary" busy={saving} onClick={() => void finish()} data-testid="onboarding-finish">
                {check.state === 'ok' ? t('onboarding.done.finish') : t('onboarding.done.finishUnverified')}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => go(1)} data-testid="onboarding-next">
                {step === 'welcome' ? t('onboarding.welcome.start') : t('onboarding.next')}
                <ArrowRight size={16} aria-hidden />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Heading({ title, lead }: { title: string; lead?: string }) {
  return (
    <div className="mb-4">
      <h1 className="text-fg text-xl font-semibold">{title}</h1>
      {lead && <p className="text-fg-muted mt-1 text-base">{lead}</p>}
    </div>
  );
}
