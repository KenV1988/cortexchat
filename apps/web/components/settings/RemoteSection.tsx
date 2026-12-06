'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { ProjectRow } from '../../lib/client/memoryTypes';
import { describeError } from '../../lib/client/errors';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { useApi } from '../system/useApi';
import { Badge, Button, Card, Checkbox, ConfirmDialog, ErrorNotice, Input, Notice, Rows, Skeleton, Switch, useToast } from '../ui';
import { SettingRow } from './shared';

type ClientKind = 'native' | 'pwa' | 'test';
type GrantKey = 'read' | 'write' | 'memory' | 'documents' | 'uploads';
type AgentKey = 'readFiles' | 'createFiles' | 'editFiles' | 'executeCommands' | 'git' | 'network';
const GRANT_KEYS: GrantKey[] = ['read', 'write', 'memory', 'documents', 'uploads'];
const AGENT_KEYS: AgentKey[] = ['readFiles', 'createFiles', 'editFiles', 'executeCommands', 'git', 'network'];

interface Grant extends Record<GrantKey, boolean> {
  projectId: string | null;
}
interface DeviceView {
  id: string;
  name: string;
  clientKind: ClientKind;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  keyFingerprint: string | null;
  agent: Record<AgentKey, boolean>;
  grants: Grant[];
}
interface RemoteStatusView {
  enabled: boolean;
  offline: boolean;
  relayUrl: string;
  keySource: 'os-keystore' | 'env-file' | 'test-file' | null;
  keyFingerprint: string | null;
  problem: 'no_key' | 'invalid_key' | null;
  testMode: boolean;
  connection: 'stopped' | 'connecting' | 'connected' | 'waiting';
  lastError: string | null;
  sessions: Array<{ deviceId: string; deviceName: string; openedAt: number; inFlight: number }>;
  pairing: { state: string; expiresAt: number } | null;
  pendingApproval: { id: string; name: string; kind: ClientKind; sas: string } | null;
  devices: DeviceView[];
  history: Array<{ at: number; actor: string; event: string; reason: string | null; allowed: boolean | null }>;
}
interface Offer {
  modules: string[];
  expiresAt: number;
}

/** The pairing code drawn from the server's QR modules; no image library in the browser, no network. */
function QrCode({ modules, label }: { modules: string[]; label: string }) {
  const size = modules.length;
  const quiet = 4;
  const view = size + quiet * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${view} ${view}`} className="h-56 w-56 rounded bg-white" shapeRendering="crispEdges" data-testid="remote-qr">
      <rect width={view} height={view} fill="#fff" />
      {modules.flatMap((row, r) => [...row].map((cell, c) => (cell === '1' ? <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#000" /> : null)))}
    </svg>
  );
}

export function RemoteSection() {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const status = useApi<RemoteStatusView>('/api/remote');
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [approvalName, setApprovalName] = useState('');
  const [relayDraft, setRelayDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<DeviceView | null>(null);
  const { reload, setData } = status;
  const data = status.data;

  useEffect(() => {
    void api<{ projects: ProjectRow[] }>('/api/projects')
      .then((r) => setProjects(r.projects))
      .catch(() => setProjects([]));
  }, []);

  // Pairing, approval and sessions change on the server side: look again while any of them is open.
  const watching = Boolean(offer || data?.pendingApproval || (data?.sessions.length ?? 0) > 0 || data?.connection === 'connecting');
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [watching, reload]);
  useEffect(() => {
    if (offer && data && !data.pairing) setOffer(null);
  }, [offer, data]);

  const run = useCallback(
    async (action: () => Promise<unknown>, success?: string) => {
      setBusy(true);
      try {
        await action();
        if (success) toast({ tone: 'success', message: success, duration: 3000 });
      } catch (error) {
        const friendly = describeError(error, t);
        toast({ tone: 'danger', message: `${friendly.title}. ${friendly.detail ?? friendly.body}` });
      } finally {
        setBusy(false);
        await reload();
      }
    },
    [reload, t, toast],
  );

  if (status.failure) return <ErrorNotice error={status.failure} onRetry={() => void reload()} />;
  if (!data) return <Skeleton className="h-56 w-full" />;

  const patch = (body: Record<string, unknown>) => run(async () => setData(await api<RemoteStatusView>('/api/remote', { method: 'PATCH', body })), t('settings.saved'));
  const patchDevice = (device: DeviceView, body: Record<string, unknown>) => run(() => api(`/api/remote/devices/${device.id}`, { method: 'PATCH', body }), t('settings.saved'));
  const grantFor = (device: DeviceView, projectId: string | null): Grant =>
    device.grants.find((g) => g.projectId === projectId) ?? { projectId, read: false, write: false, memory: false, documents: false, uploads: false };
  const active = data.devices.filter((d) => d.revokedAt == null);
  const revoked = data.devices.filter((d) => d.revokedAt != null);
  const scopes: Array<{ id: string | null; name: string; confidential: boolean }> = [
    { id: null, name: t('settings.remote.noProject'), confidential: false },
    ...projects.filter((p) => p.status !== 'archived').map((p) => ({ id: p.id, name: p.name, confidential: Boolean(p.confidential) })),
  ];

  return (
    <>
      <Card data-testid="settings-remote">
        <Rows>
          <div>
            <Switch
              checked={data.enabled && !data.offline}
              disabled={busy || data.offline || (!data.enabled && data.problem !== null)}
              onChange={(enabled) => void patch({ enabled })}
              label={t('settings.remote.enable')}
              description={t('settings.remote.enableHint')}
              data-testid="remote-enabled"
            />
            <Notice tone="info" className="mt-3">
              {t('settings.remote.localOnly')}
            </Notice>
            {data.offline && (
              <Notice tone="warning" className="mt-2">
                {t('settings.remote.offline')}
              </Notice>
            )}
            {data.problem && (
              <Notice tone="warning" className="mt-2">
                {t(`settings.remote.problems.${data.problem}` as MessageKey)}
              </Notice>
            )}
            {data.testMode && (
              <Notice tone="warning" className="mt-2">
                {t('settings.remote.testMode')}
              </Notice>
            )}
          </div>

          <SettingRow label={t('settings.remote.connection')} hint={data.lastError ? t('settings.remote.lastError', { error: data.lastError }) : undefined}>
            <Badge tone={data.connection === 'connected' ? 'success' : data.connection === 'stopped' ? 'neutral' : 'warning'}>
              {t(`settings.remote.states.${data.connection}` as MessageKey)}
            </Badge>
          </SettingRow>

          <SettingRow label={t('settings.remote.relay')} hint={t('settings.remote.relayHint')} htmlFor="remote-relay">
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (relayDraft !== null && relayDraft !== data.relayUrl) void patch({ relayUrl: relayDraft.trim() }).then(() => setRelayDraft(null));
              }}
            >
              <Input id="remote-relay" aria-describedby="remote-relay-hint" className="w-56 font-mono" value={relayDraft ?? data.relayUrl} onChange={(e) => setRelayDraft(e.target.value)} disabled={busy} spellCheck={false} />
              <Button type="submit" size="sm" variant="secondary" disabled={busy || relayDraft === null || relayDraft === data.relayUrl}>
                {t('common.save')}
              </Button>
            </form>
          </SettingRow>

          {data.keyFingerprint && (
            <SettingRow label={t('settings.remote.fingerprint')} hint={data.keySource ? t(`settings.remote.keySources.${data.keySource}` as MessageKey) : undefined}>
              <code className="text-fg text-sm" data-testid="remote-fingerprint">
                {data.keyFingerprint}
              </code>
            </SettingRow>
          )}
        </Rows>
      </Card>

      {data.enabled && !data.offline && (
        <Card className="mt-4">
          <h3 className="text-fg text-base font-semibold">{t('settings.remote.addDevice')}</h3>
          {data.pendingApproval ? (
            <div className="mt-2" data-testid="remote-approval">
              <p className="text-fg text-base font-medium">{t('settings.remote.approveTitle')}</p>
              <p className="text-fg-muted mt-1 text-sm">{t('settings.remote.approveCompare')}</p>
              <p className="text-fg my-3 font-mono text-3xl tracking-[0.3em]" data-testid="remote-sas">
                {data.pendingApproval.sas}
              </p>
              <p className="text-fg-muted mb-2 text-sm">
                {t(`settings.remote.kinds.${data.pendingApproval.kind}` as MessageKey)}
              </p>
              <label htmlFor="remote-approval-name" className="text-fg text-sm font-medium">
                {t('settings.remote.approveName')}
              </label>
              <div className="mt-1 flex flex-wrap gap-2">
                <Input id="remote-approval-name" className="w-56" maxLength={60} value={approvalName || data.pendingApproval.name} onChange={(e) => setApprovalName(e.target.value)} />
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/remote/pairing/${data.pendingApproval!.id}`, { method: 'POST', body: { decision: 'approve', name: (approvalName || data.pendingApproval!.name).trim() || undefined } });
                      setOffer(null);
                      setApprovalName('');
                    }, t('settings.remote.approved'))
                  }
                  data-testid="remote-approve"
                >
                  {t('settings.remote.approve')}
                </Button>
                <Button
                  variant="danger-ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/remote/pairing/${data.pendingApproval!.id}`, { method: 'POST', body: { decision: 'refuse' } });
                      setOffer(null);
                      setApprovalName('');
                    })
                  }
                >
                  {t('settings.remote.refuse')}
                </Button>
              </div>
            </div>
          ) : offer ? (
            <div className="mt-2 flex flex-col items-start gap-3">
              <p className="text-fg-muted text-sm">{t('settings.remote.pairingIntro', { time: fmt.date(offer.expiresAt, 'time') })}</p>
              <QrCode modules={offer.modules} label={t('settings.remote.addDevice')} />
              <p className="text-fg-muted text-sm">{t('settings.remote.pairingWaiting')}</p>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void run(async () => {
                await api('/api/remote/pairing', { method: 'DELETE' });
                setOffer(null);
              })}>
                {t('common.cancel')}
              </Button>
            </div>
          ) : (
            <Button className="mt-2" disabled={busy || data.connection !== 'connected'} onClick={() => void run(async () => setOffer(await api<Offer>('/api/remote/pairing', { method: 'POST' })))} data-testid="remote-add-device">
              {t('settings.remote.addDevice')}
            </Button>
          )}
        </Card>
      )}

      <Card className="mt-4">
        <h3 className="text-fg text-base font-semibold">{t('settings.remote.devices')}</h3>
        <p className="text-fg-muted mt-0.5 text-sm">{t('settings.remote.pwaLimits')}</p>
        {active.length === 0 ? (
          <p className="text-fg-muted mt-2 text-sm">{t('settings.remote.devicesNone')}</p>
        ) : (
          <ul className="divide-line mt-2 divide-y" data-testid="remote-devices">
            {active.map((device) => (
              <li key={device.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-fg flex flex-wrap items-center gap-2 text-base">
                    {device.name}
                    <Badge>{t(`settings.remote.kinds.${device.clientKind}` as MessageKey)}</Badge>
                    {device.keyFingerprint && <code className="text-fg-subtle text-xs">{device.keyFingerprint}</code>}
                  </span>
                  <Button size="sm" variant="danger-ghost" disabled={busy} onClick={() => setRevoking(device)}>
                    {t('settings.remote.revoke')}
                  </Button>
                </div>
                <p className="text-fg-muted text-xs">{device.lastSeenAt ? t('settings.remote.lastSeen', { time: fmt.relative(device.lastSeenAt) }) : t('settings.remote.neverSeen')}</p>
                <details className="mt-2">
                  <summary className="text-fg cursor-pointer text-sm font-medium">{t('settings.remote.permissions')}</summary>
                  <div className="mt-2 overflow-x-auto">
                    <table className="text-sm">
                      <thead>
                        <tr>
                          <th className="text-fg-muted pr-3 text-left font-medium" />
                          {GRANT_KEYS.map((key) => (
                            <th key={key} className="text-fg-muted px-2 text-left text-xs font-medium">
                              {t(`settings.remote.grantNames.${key}` as MessageKey)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {scopes.map((scope) => {
                          const grant = grantFor(device, scope.id);
                          const locked = scope.confidential && device.clientKind === 'pwa';
                          return (
                            <tr key={scope.id ?? 'none'}>
                              <td className="text-fg py-1 pr-3">
                                {scope.name}
                                {scope.confidential && (
                                  <Badge tone="warning" className="ml-2">
                                    {t('settings.remote.confidential')}
                                  </Badge>
                                )}
                              </td>
                              {GRANT_KEYS.map((key) => (
                                <td key={key} className="px-2 py-1">
                                  <Checkbox
                                    aria-label={`${scope.name}: ${t(`settings.remote.grantNames.${key}` as MessageKey)}`}
                                    checked={grant[key]}
                                    disabled={busy || (locked && !grant[key])}
                                    onChange={(e) => {
                                      const next = { ...grant, [key]: e.target.checked };
                                      // Anything beyond reading needs reading; clearing reading clears the rest.
                                      if (key !== 'read' && e.target.checked) next.read = true;
                                      if (key === 'read' && !e.target.checked) for (const k of GRANT_KEYS) next[k] = false;
                                      void patchDevice(device, { grant: next });
                                    }}
                                  />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {device.clientKind !== 'pwa' && (
                    <div className="mt-3">
                      <p className="text-fg text-sm font-medium">{t('settings.remote.agent')}</p>
                      <p className="text-fg-muted text-xs">{t('settings.remote.agentHint')}</p>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                        {AGENT_KEYS.map((key) => (
                          <label key={key} className="text-fg flex items-center gap-1.5 text-sm">
                            <Checkbox checked={device.agent[key]} disabled={busy} onChange={(e) => void patchDevice(device, { agent: { ...device.agent, [key]: e.target.checked } })} />
                            {t(`settings.remote.agentNames.${key}` as MessageKey)}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </details>
              </li>
            ))}
          </ul>
        )}
        {revoked.length > 0 && (
          <ul className="mt-2 flex flex-col gap-1">
            {revoked.map((device) => (
              <li key={device.id} className="text-fg-muted flex items-center gap-2 text-sm">
                {device.name}
                <Badge>{t('settings.remote.revokedBadge')}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="mt-4">
        <Rows>
          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.remote.sessions')}</h3>
            {data.sessions.length === 0 ? (
              <p className="text-fg-muted mt-1 text-sm">{t('settings.remote.sessionsNone')}</p>
            ) : (
              <ul className="mt-1 flex flex-col gap-1" data-testid="remote-sessions">
                {data.sessions.map((s, i) => (
                  <li key={`${s.deviceId}-${i}`} className="text-fg text-sm">
                    {s.deviceName} <span className="text-fg-muted">· {t('settings.remote.sessionSince', { time: fmt.date(s.openedAt, 'time') })}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <details>
            <summary className="text-fg cursor-pointer text-base font-semibold">{t('settings.remote.history')}</summary>
            {data.history.length === 0 ? (
              <p className="text-fg-muted mt-1 text-sm">{t('settings.remote.historyNone')}</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-0.5 font-mono text-xs" data-testid="remote-history">
                {data.history.map((e, i) => (
                  <li key={i} className={e.allowed === false ? 'text-danger' : 'text-fg-muted'}>
                    {fmt.date(e.at, 'datetime')} {e.event}
                    {e.reason ? ` (${e.reason})` : ''} {e.actor !== 'local' ? e.actor : ''}
                  </li>
                ))}
              </ul>
            )}
          </details>
        </Rows>
      </Card>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('settings.remote.revoke')}
        description={revoking ? t('settings.remote.revokeConfirm', { name: revoking.name }) : undefined}
        confirmLabel={t('settings.remote.revoke')}
        variant="danger"
        busy={busy}
        onConfirm={() => {
          const device = revoking!;
          setRevoking(null);
          void run(() => api(`/api/remote/devices/${device.id}`, { method: 'DELETE' }), t('settings.remote.revokedToast'));
        }}
      />
    </>
  );
}
