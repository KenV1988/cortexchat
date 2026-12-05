'use client';

import { CircleCheck, CircleSlash } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import { useApi } from '../system/useApi';
import { Badge, Button, Card, ErrorNotice, Notice, Rows, Select, Skeleton, useToast } from '../ui';
import { SettingRow, useSettings } from './shared';

type Policy = 'auto' | 'always' | 'approval_only';
interface Backend {
  id: string;
  label: string;
  state: 'available' | 'unavailable' | 'not_implemented';
  reason: string;
  boundary: 'none' | 'namespace' | 'container' | 'vm';
}
interface IsolationStatus {
  policy: Policy;
  active: string | null;
  backends: Backend[];
  controls: Record<string, { enforced: boolean; note: string }>;
  containerImageMissing: boolean;
}
interface WorkspaceRow {
  id: string;
  name: string;
  rootPath: string;
  readOnly: boolean;
  allowedCommands: string[];
}
interface GrantRow {
  id: string;
  scope: 'task' | 'workspace';
  toolId: string;
  command?: string;
  workspaceId?: string;
}
interface McpRow {
  id: string;
  name: string;
  connected: boolean;
}

export function AgentsSection() {
  const { t } = useI18n();
  const toast = useToast();
  const cfg = useSettings();
  const system = useApi<{ agents?: { isolationStatus?: IsolationStatus } }>('/api/system');
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[] | null>(null);
  const [grants, setGrants] = useState<GrantRow[]>([]);
  const [servers, setServers] = useState<McpRow[]>([]);
  const { reload: reloadSystem } = system;

  const load = useCallback(async () => {
    const [w, g, m] = await Promise.all([
      api<{ workspaces: WorkspaceRow[] }>('/api/workspaces').catch(() => ({ workspaces: [] })),
      api<{ grants: GrantRow[] }>('/api/agent/grants').catch(() => ({ grants: [] })),
      api<{ servers: McpRow[] }>('/api/mcp/servers').catch(() => ({ servers: [] })),
    ]);
    setWorkspaces(w.workspaces);
    setGrants(g.grants);
    setServers(m.servers);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (cfg.failure) return <ErrorNotice error={cfg.failure} onRetry={() => void cfg.reload()} />;
  if (!cfg.data || workspaces === null) return <Skeleton className="h-56 w-full" />;

  const policy = cfg.data.settings.agents.isolationPolicy;
  const isolation = system.data?.agents?.isolationStatus;
  const active = isolation?.backends.find((b) => b.id === isolation.active);
  const folderName = (id: string | undefined) => workspaces.find((w) => w.id === id)?.name;

  const revoke = async (grant: GrantRow) => {
    try {
      await api(`/api/agent/grants/${grant.id}`, { method: 'DELETE' });
      toast({ tone: 'success', message: t('settings.agents.revoked') });
      await load();
    } catch (error) {
      toast({ tone: 'danger', message: error instanceof Error ? error.message : t('errors.generic.title') });
    }
  };

  return (
    <>
      <Card data-testid="settings-isolation">
        <h3 className="text-fg text-base font-semibold">{t('settings.agents.isolationTitle')}</h3>
        <p className="text-fg-muted mt-1 text-sm">{t('settings.agents.isolationIntro')}</p>

        {isolation && (
          <Notice tone={active ? 'success' : 'warning'} className="mt-3">
            {active ? `${t('settings.agents.active', { backend: active.label })} (${t(`settings.agents.boundaryNames.${active.boundary}` as MessageKey)})` : t('settings.agents.activeNone')}
            {isolation.containerImageMissing && <span className="mt-1 block">{t('settings.agents.imageMissing')}</span>}
          </Notice>
        )}

        <div className="mt-4">
          <SettingRow label={t('settings.agents.policy')} hint={t(`settings.agents.policyHints.${policy}` as MessageKey)} htmlFor="set-isolation-policy">
            <Select
              id="set-isolation-policy"
              aria-describedby="set-isolation-policy-hint"
              className="w-64"
              value={policy}
              disabled={cfg.saving}
              onChange={(event) => void cfg.save({ agents: { isolationPolicy: event.target.value } }).then(() => reloadSystem())}
              data-testid="settings-isolation-policy"
            >
              {(['auto', 'always', 'approval_only'] as const).map((id) => (
                <option key={id} value={id}>
                  {t(`settings.agents.policyNames.${id}` as MessageKey)}
                </option>
              ))}
            </Select>
          </SettingRow>
        </div>

        {isolation && (
          <details className="mt-4">
            <summary className="text-fg cursor-pointer text-sm font-medium">{t('common.details')}</summary>
            <h4 className="text-fg-muted mt-3 text-xs font-semibold uppercase">{t('settings.agents.controls')}</h4>
            <ul className="divide-line mt-1 divide-y">
              {Object.entries(isolation.controls).map(([key, control]) => (
                <li key={key} className="py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-fg text-sm">{t(`settings.agents.controlNames.${key}` as MessageKey)}</span>
                    <span className={`flex items-center gap-1 text-sm ${control.enforced ? 'text-success' : 'text-fg-muted'}`}>
                      {control.enforced ? <CircleCheck size={14} aria-hidden /> : <CircleSlash size={14} aria-hidden />}
                      {control.enforced ? t('settings.agents.enforced') : t('settings.agents.notEnforced')}
                    </span>
                  </div>
                  <p className="text-fg-subtle mt-0.5 text-xs" lang="en">
                    {control.note}
                  </p>
                </li>
              ))}
            </ul>
            <h4 className="text-fg-muted mt-3 text-xs font-semibold uppercase">{t('settings.agents.backends')}</h4>
            <ul className="divide-line mt-1 divide-y">
              {isolation.backends.map((backend) => (
                <li key={backend.id} className="py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-fg text-sm">{backend.label}</span>
                    <Badge tone={backend.state === 'available' ? 'success' : 'neutral'}>{t(`settings.agents.stateNames.${backend.state}` as MessageKey)}</Badge>
                  </div>
                  <p className="text-fg-subtle mt-0.5 text-xs" lang="en">
                    {backend.reason}
                  </p>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      <Card className="mt-4">
        <Rows>
          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.agents.workspaces')}</h3>
            <p className="text-fg-muted mt-0.5 text-sm">{t('settings.agents.workspacesHint')}</p>
            {workspaces.length === 0 ? (
              <p className="text-fg-muted mt-2 text-sm">{t('settings.agents.workspacesNone')}</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2">
                {workspaces.map((w) => (
                  <li key={w.id} className="min-w-0">
                    <p className="text-fg flex flex-wrap items-center gap-2 text-base">
                      {w.name}
                      {w.readOnly && <Badge>{t('settings.agents.readOnly')}</Badge>}
                    </p>
                    <p className="text-fg-muted truncate font-mono text-xs" title={w.rootPath}>
                      {w.rootPath}
                    </p>
                    {w.allowedCommands.length > 0 && (
                      <p className="text-fg-muted text-xs">
                        {t('settings.agents.commands', { count: w.allowedCommands.length })}: <span className="font-mono">{w.allowedCommands.join(', ')}</span>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.agents.grants')}</h3>
            <p className="text-fg-muted mt-0.5 text-sm">{t('settings.agents.grantsHint')}</p>
            {grants.length === 0 ? (
              <p className="text-fg-muted mt-2 text-sm">{t('settings.agents.grantsNone')}</p>
            ) : (
              <ul className="divide-line mt-1 divide-y" data-testid="settings-grants">
                {grants.map((grant) => (
                  <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 text-sm">
                      <span className="text-fg font-mono">{grant.command ? `${grant.toolId}: ${grant.command}` : grant.toolId}</span>
                      <span className="text-fg-muted">
                        {' · '}
                        {t(`settings.agents.grantScope.${grant.scope}` as MessageKey)}
                        {grant.scope === 'workspace' && folderName(grant.workspaceId) ? ` “${folderName(grant.workspaceId)}”` : ''}
                      </span>
                    </span>
                    <Button size="sm" variant="danger-ghost" onClick={() => void revoke(grant)}>
                      {t('settings.agents.revoke')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="text-fg text-base font-semibold">{t('settings.agents.mcp')}</h3>
            <p className="text-fg-muted mt-0.5 text-sm">{t('settings.agents.mcpHint')}</p>
            {servers.length === 0 ? (
              <p className="text-fg-muted mt-2 text-sm">{t('settings.agents.mcpNone')}</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1">
                {servers.map((server) => (
                  <li key={server.id} className="flex items-center justify-between gap-2 text-base">
                    <span className="text-fg truncate">{server.name}</span>
                    <Badge tone={server.connected ? 'success' : 'neutral'}>{server.connected ? t('settings.agents.mcpConnected') : t('settings.agents.mcpStopped')}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Link href="/agents/setup" className="text-accent-fg text-base font-medium underline underline-offset-2">
            {t('settings.agents.manage')}
          </Link>
        </Rows>
      </Card>
    </>
  );
}
