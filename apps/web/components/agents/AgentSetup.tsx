'use client';

import { ArrowLeft, FolderPlus, Plug } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import type {
  Category,
  GrantRow,
  McpServerRow,
  ToolRow,
  WorkspaceRow,
} from '../../lib/client/agentTypes';
import type { MessageKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n/client';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  ErrorNotice,
  Field,
  Input,
  Page,
  PageHeader,
  Section,
} from '../ui';
import { commandLine, splitArguments } from './agentView';

export { splitArguments } from './agentView';

type Pending =
  { kind: 'withdraw'; workspace: WorkspaceRow } | { kind: 'mcp'; server: McpServerRow };

/** Folders agents may work in, standing permissions, MCP servers and the tool list. */
export function AgentSetup() {
  const { t } = useI18n();
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [grants, setGrants] = useState<GrantRow[]>([]);
  const [servers, setServers] = useState<McpServerRow[]>([]);
  const [tools, setTools] = useState<ToolRow[]>([]);
  const [name, setName] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [mcpName, setMcpName] = useState('');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState<Pending | undefined>();

  const load = useCallback(async () => {
    try {
      const [w, g, s, tl] = await Promise.all([
        api<{ workspaces: WorkspaceRow[] }>('/api/workspaces'),
        api<{ grants: GrantRow[] }>('/api/agent/grants'),
        api<{ servers: McpServerRow[] }>('/api/mcp/servers'),
        api<{ tools: ToolRow[] }>('/api/agent/tools'),
      ]);
      setWorkspaces(w.workspaces);
      setGrants(g.grants);
      setServers(s.servers);
      setTools(tl.tools);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>) {
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e);
    }
    void load();
  }

  const workspaceName = (id?: string) =>
    workspaces.find((w) => w.id === id)?.name ?? t('permissions.grants.removedWorkspace');
  const workspaceGrants = grants.filter((g) => g.scope === 'workspace');

  return (
    <Page width="default">
      <div data-testid="agent-setup">
        <Link
          href="/agents"
          className="text-accent-fg mb-3 inline-flex items-center gap-1 text-sm font-medium hover:underline"
        >
          <ArrowLeft size={14} aria-hidden />
          {t('agents.backToList')}
        </Link>
        <PageHeader title={t('agents.setup.title')} />
        {error !== undefined && <ErrorNotice error={error} className="mb-6" />}

        <Section
          title={t('agents.setup.workspaces')}
          description={t('agents.setup.workspacesIntro')}
        >
          <div data-testid="workspaces" className="space-y-3">
            <Card>
              <form
                className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]"
                data-testid="workspace-create"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await api('/api/workspaces', {
                      method: 'POST',
                      body: { name: name.trim(), rootPath: rootPath.trim(), readOnly },
                    });
                    setName('');
                    setRootPath('');
                    setReadOnly(false);
                  });
                }}
              >
                <Field label={t('agents.setup.name')}>
                  {(ids) => (
                    <Input
                      {...ids}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={120}
                    />
                  )}
                </Field>
                <Field label={t('agents.setup.folder')}>
                  {(ids) => (
                    <Input
                      {...ids}
                      value={rootPath}
                      onChange={(e) => setRootPath(e.target.value)}
                      placeholder={t('agents.setup.folderPlaceholder')}
                      className="font-mono"
                      maxLength={1024}
                    />
                  )}
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={readOnly}
                      onChange={(e) => setReadOnly(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="text-fg font-medium">{t('agents.setup.readOnly')}</span>
                      <span className="text-fg-muted block text-xs">
                        {t('agents.setup.readOnlyHint')}
                      </span>
                    </span>
                  </label>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={!name.trim() || !rootPath.trim()}
                    icon={<FolderPlus size={16} aria-hidden />}
                    data-testid="workspace-approve"
                  >
                    {t('agents.setup.approve')}
                  </Button>
                </div>
              </form>
            </Card>
            <ul className="space-y-2">
              {workspaces.length === 0 && (
                <li className="text-fg-muted text-sm">{t('agents.setup.noWorkspaces')}</li>
              )}
              {workspaces.map((w) => (
                <li
                  key={w.id}
                  className="border-line bg-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm"
                  data-testid="workspace-row"
                >
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-fg font-medium">{w.name}</span>
                      {w.readOnly && <Badge>{t('agents.setup.readOnly')}</Badge>}
                    </span>
                    <span className="text-fg-muted block font-mono text-xs break-all">
                      {w.rootPath}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      onClick={() =>
                        void run(() =>
                          api(`/api/workspaces/${w.id}`, {
                            method: 'PATCH',
                            body: { readOnly: !w.readOnly },
                          }),
                        )
                      }
                    >
                      {w.readOnly ? t('agents.setup.allowChanges') : t('agents.setup.makeReadOnly')}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger-ghost"
                      data-testid="workspace-remove"
                      onClick={() => setPending({ kind: 'withdraw', workspace: w })}
                    >
                      {t('agents.setup.withdraw')}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <Section title={t('agents.setup.grants')} description={t('agents.setup.grantsIntro')}>
          <ul className="space-y-2" data-testid="grants">
            {workspaceGrants.length === 0 && (
              <li className="text-fg-muted text-sm">{t('agents.setup.noGrants')}</li>
            )}
            {workspaceGrants.map((g) => (
              <li
                key={g.id}
                className="border-line bg-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm"
                data-testid="grant-row"
              >
                <span className="min-w-0">
                  <span className="font-mono text-xs">{g.toolId}</span>
                  {g.command
                    ? ` — ${t('permissions.grants.program', { command: g.command })}`
                    : ''}{' '}
                  {t('permissions.grants.inWorkspace', { workspace: workspaceName(g.workspaceId) })}
                  <span className="text-fg-muted block text-xs">
                    {t(`permissions.category.${g.category}` as MessageKey)}
                  </span>
                </span>
                <Button
                  size="sm"
                  data-testid="grant-revoke"
                  onClick={() =>
                    void run(() => api(`/api/agent/grants/${g.id}`, { method: 'DELETE' }))
                  }
                >
                  {t('permissions.grants.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        </Section>

        <Section title={t('agents.setup.mcp')} description={t('agents.setup.mcpIntro')}>
          <div data-testid="mcp-servers" className="space-y-3">
            <Card>
              <form
                className="grid gap-3 sm:grid-cols-[10rem_12rem_minmax(0,1fr)]"
                data-testid="mcp-create"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await api('/api/mcp/servers', {
                      method: 'POST',
                      body: {
                        name: mcpName.trim(),
                        command: mcpCommand.trim(),
                        args: splitArguments(mcpArgs),
                      },
                    });
                    setMcpName('');
                    setMcpCommand('');
                    setMcpArgs('');
                  });
                }}
              >
                <Field label={t('agents.setup.mcpName')}>
                  {(ids) => (
                    <Input
                      {...ids}
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      maxLength={60}
                    />
                  )}
                </Field>
                <Field label={t('agents.setup.mcpProgram')}>
                  {(ids) => (
                    <Input
                      {...ids}
                      value={mcpCommand}
                      onChange={(e) => setMcpCommand(e.target.value)}
                      placeholder={t('agents.setup.mcpProgramPlaceholder')}
                      className="font-mono"
                      maxLength={1024}
                    />
                  )}
                </Field>
                <Field label={t('agents.setup.mcpArgs')}>
                  {(ids) => (
                    <Input
                      {...ids}
                      value={mcpArgs}
                      onChange={(e) => setMcpArgs(e.target.value)}
                      placeholder={t('agents.setup.mcpArgsPlaceholder')}
                      className="font-mono"
                    />
                  )}
                </Field>
                <div className="flex justify-end sm:col-span-3">
                  <Button
                    type="submit"
                    disabled={!mcpName.trim() || !mcpCommand.trim()}
                    icon={<Plug size={16} aria-hidden />}
                  >
                    {t('agents.setup.register')}
                  </Button>
                </div>
              </form>
            </Card>
            <ul className="space-y-2">
              {servers.length === 0 && (
                <li className="text-fg-muted text-sm">{t('agents.setup.noServers')}</li>
              )}
              {servers.map((s) => (
                <li
                  key={s.id}
                  className="border-line bg-surface rounded-lg border px-4 py-3 text-sm"
                  data-testid="mcp-row"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-fg font-medium">{s.name}</span>
                        <span data-testid="mcp-status">
                          <Badge
                            tone={
                              !s.approved
                                ? 'warning'
                                : s.connected && s.enabled
                                  ? 'success'
                                  : 'neutral'
                            }
                          >
                            {!s.approved
                              ? t('agents.setup.mcpNotApproved')
                              : !s.enabled
                                ? t('agents.setup.mcpDisabled')
                                : s.connected
                                  ? t('agents.setup.mcpRunning')
                                  : t('agents.setup.mcpNotRunning')}
                          </Badge>
                        </span>
                      </span>
                      <span className="text-fg-muted block font-mono text-xs break-all">
                        {commandLine([s.command, ...s.args])}
                      </span>
                    </span>
                    <span className="flex flex-wrap gap-2">
                      {!s.approved ? (
                        <Button
                          size="sm"
                          data-testid="mcp-approve"
                          onClick={() => setPending({ kind: 'mcp', server: s })}
                        >
                          {t('agents.setup.mcpApprove')}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() =>
                            void run(() =>
                              api(`/api/mcp/servers/${s.id}`, {
                                method: 'PATCH',
                                body: { enabled: !s.enabled },
                              }),
                            )
                          }
                        >
                          {s.enabled ? t('agents.setup.mcpDisable') : t('agents.setup.mcpEnable')}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        onClick={() =>
                          void run(() => api(`/api/mcp/servers/${s.id}`, { method: 'DELETE' }))
                        }
                      >
                        {t('agents.setup.mcpRemove')}
                      </Button>
                    </span>
                  </div>
                  {s.lastError && (
                    <p className="text-danger mt-1 text-xs" lang="en">
                      {t('agents.setup.mcpError', { error: s.lastError })}
                    </p>
                  )}
                  {s.connected && s.discovered?.tools && (
                    <p className="text-fg-muted mt-1 text-xs">
                      {t('agents.setup.mcpTools', {
                        count: s.discovered.tools.length,
                        list: s.discovered.tools.map((tool) => tool.id).join(', ') || '—',
                      })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <Section title={t('agents.setup.tools')} description={t('agents.setup.toolsIntro')}>
          <Card padded={false} className="overflow-x-auto" data-testid="tools">
            <table className="w-full text-left text-sm">
              <thead className="text-fg-muted text-xs">
                <tr>
                  <th className="px-4 py-2 font-medium">{t('agents.setup.tool')}</th>
                  <th className="px-4 py-2 font-medium">{t('agents.setup.permission')}</th>
                  <th className="px-4 py-2 font-medium">{t('agents.setup.description')}</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((tool) => (
                  <tr
                    key={tool.id}
                    className="border-line border-t align-top"
                    data-testid="tool-row"
                  >
                    <td className="px-4 py-2 font-mono text-xs">
                      {tool.id}
                      {tool.origin === 'mcp' && (
                        <Badge className="ml-1 font-sans" tone="neutral">
                          MCP
                        </Badge>
                      )}
                    </td>
                    <td
                      className="px-4 py-2 text-xs"
                      title={
                        tool.category === 'per_call'
                          ? t('agents.setup.perCallHint')
                          : t(`permissions.categoryHint.${tool.category as Category}` as MessageKey)
                      }
                    >
                      {tool.category === 'per_call'
                        ? t('agents.setup.perCall')
                        : t(`permissions.category.${tool.category as Category}` as MessageKey)}
                    </td>
                    <td className="text-fg-muted px-4 py-2 text-xs" lang="en">
                      {tool.origin === 'mcp' ? `${t('agents.setup.mcpUntrusted')} ` : ''}
                      {tool.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </Section>

        <ConfirmDialog
          open={pending?.kind === 'withdraw'}
          onOpenChange={(open) => !open && setPending(undefined)}
          title={
            pending?.kind === 'withdraw'
              ? t('agents.setup.withdrawTitle', { name: pending.workspace.name })
              : ''
          }
          description={t('agents.setup.withdrawBody')}
          confirmLabel={t('agents.setup.withdraw')}
          variant="danger"
          onConfirm={() => {
            if (pending?.kind === 'withdraw') {
              const id = pending.workspace.id;
              setPending(undefined);
              void run(() => api(`/api/workspaces/${id}`, { method: 'DELETE' }));
            }
          }}
        />
        <ConfirmDialog
          open={pending?.kind === 'mcp'}
          onOpenChange={(open) => !open && setPending(undefined)}
          title={t('agents.setup.mcpApproveTitle')}
          description={t('agents.setup.mcpApproveBody')}
          confirmLabel={t('agents.setup.mcpApprove')}
          onConfirm={() => {
            if (pending?.kind === 'mcp') {
              const id = pending.server.id;
              setPending(undefined);
              void run(() =>
                api(`/api/mcp/servers/${id}`, { method: 'PATCH', body: { approved: true } }),
              );
            }
          }}
        >
          {pending?.kind === 'mcp' && (
            <pre className="border-line bg-code overflow-auto rounded-md border p-2 font-mono text-xs break-all whitespace-pre-wrap">
              {commandLine([pending.server.command, ...pending.server.args])}
            </pre>
          )}
        </ConfirmDialog>
      </div>
    </Page>
  );
}
