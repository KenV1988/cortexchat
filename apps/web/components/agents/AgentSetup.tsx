'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';
import { CATEGORY_HINT, CATEGORY_LABEL, type Category, type GrantRow, type McpServerRow, type ToolRow, type WorkspaceRow } from '../../lib/client/agentTypes';

const input = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm';
const button = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-sm hover:bg-[var(--bg-subtle)] disabled:opacity-50';

/** Splits a command line typed by a person into arguments: spaces separate, double quotes group. No shell is involved. */
export function splitArguments(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? '');
  return out;
}

/** Folders agents may work in, standing permissions, MCP servers and the tool list. */
export function AgentSetup() {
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
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      const [w, g, s, t] = await Promise.all([
        api<{ workspaces: WorkspaceRow[] }>('/api/workspaces'),
        api<{ grants: GrantRow[] }>('/api/agent/grants'),
        api<{ servers: McpServerRow[] }>('/api/mcp/servers'),
        api<{ tools: ToolRow[] }>('/api/agent/tools'),
      ]);
      setWorkspaces(w.workspaces);
      setGrants(g.grants);
      setServers(s.servers);
      setTools(t.tools);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load.');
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
      setError(e instanceof Error ? e.message : 'That did not work.');
    }
    void load();
  }

  const workspaceName = (id?: string) => workspaces.find((w) => w.id === id)?.name ?? 'a removed workspace';
  const workspaceGrants = grants.filter((g) => g.scope === 'workspace');

  return (
    <div className="mx-auto w-full max-w-3xl overflow-y-auto p-4 md:p-6" data-testid="agent-setup">
      <Link href="/agents" className="text-sm text-[var(--accent)] hover:underline">
        ← Agent tasks
      </Link>
      <h1 className="mt-2 text-xl font-semibold">Workspaces, permissions and tools</h1>
      {error && (
        <p className="mt-2 text-sm text-red-500" role="alert">
          {error}
        </p>
      )}

      <section className="mt-4" data-testid="workspaces">
        <h2 className="font-semibold">Workspaces</h2>
        <p className="text-sm text-[var(--text-muted)]">
          A workspace is one folder you approve. An agent task can reach files only inside it — not above it, not through links leading out of it, and never password, key or <span className="font-mono">.env</span> files. Adding
          a folder here is your approval.
        </p>
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          data-testid="workspace-create"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api('/api/workspaces', { method: 'POST', body: { name: name.trim(), rootPath: rootPath.trim(), readOnly } });
              setName('');
              setRootPath('');
              setReadOnly(false);
            });
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Workspace name" className={`${input} w-40`} maxLength={120} />
          <input value={rootPath} onChange={(e) => setRootPath(e.target.value)} placeholder="Full folder path, e.g. C:\Users\you\projects\shop" aria-label="Workspace folder" className={`${input} min-w-56 flex-1 font-mono`} maxLength={1024} />
          <label className="flex items-center gap-1 text-sm" title="Tasks may read here but never change files or run programs.">
            <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> Read-only
          </label>
          <button type="submit" disabled={!name.trim() || !rootPath.trim()} className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm text-white disabled:opacity-50" data-testid="workspace-approve">
            Approve folder
          </button>
        </form>
        <ul className="mt-2 space-y-1">
          {workspaces.length === 0 && <li className="text-sm text-[var(--text-muted)]">No folder is approved.</li>}
          {workspaces.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] px-3 py-2 text-sm" data-testid="workspace-row">
              <span className="min-w-0">
                <span className="font-medium">{w.name}</span>
                {w.readOnly && <span className="ml-1 text-xs text-[var(--text-muted)]">read-only</span>}
                <span className="block break-all font-mono text-xs text-[var(--text-muted)]">{w.rootPath}</span>
              </span>
              <span className="flex gap-2">
                <button className={button} onClick={() => void run(() => api(`/api/workspaces/${w.id}`, { method: 'PATCH', body: { readOnly: !w.readOnly } }))}>
                  {w.readOnly ? 'Allow changes' : 'Make read-only'}
                </button>
                <button
                  className={`${button} text-red-500`}
                  data-testid="workspace-remove"
                  onClick={() => {
                    if (confirm(`Withdraw approval for "${w.name}"? The folder and its files are not touched.`)) void run(() => api(`/api/workspaces/${w.id}`, { method: 'DELETE' }));
                  }}
                >
                  Withdraw approval
                </button>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-6" data-testid="grants">
        <h2 className="font-semibold">Standing permissions</h2>
        <p className="text-sm text-[var(--text-muted)]">
          What you allowed &ldquo;in this workspace&rdquo; when a task asked. High-impact operations can never be allowed in advance. Revoking takes effect at the next operation.
        </p>
        <ul className="mt-2 space-y-1">
          {workspaceGrants.length === 0 && <li className="text-sm text-[var(--text-muted)]">None.</li>}
          {workspaceGrants.map((g) => (
            <li key={g.id} className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] px-3 py-2 text-sm" data-testid="grant-row">
              <span>
                <span className="font-mono text-xs">{g.toolId}</span>
                {g.command ? ` — program ${g.command}` : ''} in {workspaceName(g.workspaceId)} <span className="text-xs text-[var(--text-muted)]">({CATEGORY_LABEL[g.category]})</span>
              </span>
              <button className={button} data-testid="grant-revoke" onClick={() => void run(() => api(`/api/agent/grants/${g.id}`, { method: 'DELETE' }))}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-6" data-testid="mcp-servers">
        <h2 className="font-semibold">MCP servers</h2>
        <p className="text-sm text-[var(--text-muted)]">
          A Model Context Protocol server is a program on this computer that offers extra tools. Only local servers started as a program (stdio) are supported; remote servers are not. cortexchat never downloads or installs
          a server: install it yourself, then register the program here. A server runs under your account and is not sandboxed. What it says about its tools is treated as untrusted text, and every use of its tools asks for
          your permission.
        </p>
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          data-testid="mcp-create"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api('/api/mcp/servers', { method: 'POST', body: { name: mcpName.trim(), command: mcpCommand.trim(), args: splitArguments(mcpArgs) } });
              setMcpName('');
              setMcpCommand('');
              setMcpArgs('');
            });
          }}
        >
          <input value={mcpName} onChange={(e) => setMcpName(e.target.value)} placeholder="Name" aria-label="MCP server name" className={`${input} w-32`} maxLength={60} />
          <input value={mcpCommand} onChange={(e) => setMcpCommand(e.target.value)} placeholder="Program, e.g. node" aria-label="MCP server program" className={`${input} w-40 font-mono`} maxLength={1024} />
          <input value={mcpArgs} onChange={(e) => setMcpArgs(e.target.value)} placeholder='Arguments, e.g. "C:\tools\server.js"' aria-label="MCP server arguments" className={`${input} min-w-48 flex-1 font-mono`} />
          <button type="submit" disabled={!mcpName.trim() || !mcpCommand.trim()} className={button}>
            Register
          </button>
        </form>
        <ul className="mt-2 space-y-1">
          {servers.length === 0 && <li className="text-sm text-[var(--text-muted)]">No server is registered.</li>}
          {servers.map((s) => (
            <li key={s.id} className="rounded-md border border-[var(--border)] px-3 py-2 text-sm" data-testid="mcp-row">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="font-medium">{s.name}</span>{' '}
                  <span className="text-xs text-[var(--text-muted)]" data-testid="mcp-status">
                    {!s.approved ? 'not approved — not started' : !s.enabled ? 'disabled' : s.connected ? 'running' : 'not running'}
                  </span>
                  <span className="block break-all font-mono text-xs text-[var(--text-muted)]">
                    {s.command} {s.args.join(' ')}
                  </span>
                </span>
                <span className="flex gap-2">
                  {!s.approved ? (
                    <button
                      className={button}
                      data-testid="mcp-approve"
                      onClick={() => {
                        if (confirm(`Start "${s.command} ${s.args.join(' ')}" on this computer under your account?`)) void run(() => api(`/api/mcp/servers/${s.id}`, { method: 'PATCH', body: { approved: true } }));
                      }}
                    >
                      Approve and start
                    </button>
                  ) : (
                    <button className={button} onClick={() => void run(() => api(`/api/mcp/servers/${s.id}`, { method: 'PATCH', body: { enabled: !s.enabled } }))}>
                      {s.enabled ? 'Disable' : 'Enable'}
                    </button>
                  )}
                  <button className={`${button} text-red-500`} onClick={() => void run(() => api(`/api/mcp/servers/${s.id}`, { method: 'DELETE' }))}>
                    Remove
                  </button>
                </span>
              </div>
              {s.lastError && <p className="mt-1 text-xs text-red-500">Could not start: {s.lastError}</p>}
              {s.connected && s.discovered?.tools && (
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Offers {s.discovered.tools.length} tool{s.discovered.tools.length === 1 ? '' : 's'}: {s.discovered.tools.map((t) => t.id).join(', ') || 'none'}
                </p>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-6" data-testid="tools">
        <h2 className="font-semibold">Tools</h2>
        <p className="text-sm text-[var(--text-muted)]">
          Everything an agent task can ask for. A request for anything else, or with arguments that do not match, is rejected before it runs. Programs are started directly with a list of arguments, not through a shell, as
          ordinary processes under your account — this is not a security sandbox; the permission checks are what limits them.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-[var(--text-muted)]">
              <tr>
                <th className="py-1 pr-2 font-normal">Tool</th>
                <th className="py-1 pr-2 font-normal">Permission</th>
                <th className="py-1 font-normal">What it does</th>
              </tr>
            </thead>
            <tbody>
              {tools.map((t) => (
                <tr key={t.id} className="border-t border-[var(--border)] align-top" data-testid="tool-row">
                  <td className="py-1 pr-2 font-mono text-xs">
                    {t.id}
                    {t.origin === 'mcp' && <span className="ml-1 rounded border border-[var(--border)] px-1 font-sans">MCP</span>}
                  </td>
                  <td className="py-1 pr-2 text-xs" title={t.category === 'per_call' ? 'Decided for each call from its arguments: a harmless command and a risky one are not treated the same.' : CATEGORY_HINT[t.category as Category]}>
                    {t.category === 'per_call' ? 'Decided per call' : CATEGORY_LABEL[t.category as Category]}
                  </td>
                  <td className="py-1 text-xs text-[var(--text-muted)]">
                    {t.origin === 'mcp' ? '(description supplied by the server, untrusted) ' : ''}
                    {t.description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
