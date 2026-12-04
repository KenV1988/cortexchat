import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { neutralizeForPrompt } from '@cortexchat/core';
import { z } from 'zod';
import { filterEnvironment } from './process.js';
import type { ToolRegistry } from './registry.js';
import { programName } from './tools/terminal.js';
import { ToolError, type AnyTool } from './types.js';

/**
 * Model Context Protocol client, built on the official SDK.
 *
 * Implemented transport: stdio (a server process started on this computer).
 * Remote transports (Streamable HTTP, SSE) are not implemented.
 *
 * An MCP server is somebody else's program. Everything it says — its name,
 * its tool descriptions, its results — is untrusted text. Its tools are
 * registered like any other tool and go through the same permission engine:
 * every call needs the user's approval or a permission the user gave for
 * that one tool. A server cannot register a tool that skips this.
 */

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
}

export interface McpToolInfo {
  /** Tool id inside cortexchat. */
  id: string;
  /** The name the server uses. */
  name: string;
  /** Description as supplied by the server, neutralised and shortened. Untrusted. */
  description: string;
}

export interface McpDiscovery {
  serverName: string;
  serverVersion: string;
  tools: McpToolInfo[];
  resources: number;
}

const CONNECT_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_TOOLS_PER_SERVER = 64;
const MAX_RESULT_CHARS = 40_000;
/** Launchers that fetch and run a package from the internet. A server has to be installed first. */
const DOWNLOADING_LAUNCHERS = new Set(['npx', 'uvx', 'bunx', 'pipx', 'dlx']);

/** Why a server command is refused before anything is started, or undefined when it may be started. */
export function refuseServerCommand(command: string, args: readonly string[]): string | undefined {
  const name = programName(command);
  if (!command.trim() || /[\0\n\r]/.test(command)) return 'the command is not valid';
  if (DOWNLOADING_LAUNCHERS.has(name) || ((name === 'pnpm' || name === 'yarn' || name === 'npm') && args.some((a) => a === 'dlx' || a === 'exec' || a === 'x'))) {
    return `"${name}" downloads and runs a package. cortexchat does not install MCP servers: install the server yourself, then register the program that starts it.`;
  }
  if (['sh', 'bash', 'zsh', 'cmd', 'powershell', 'pwsh'].includes(name)) return 'a shell is not accepted as an MCP server command; register the server program itself';
  if (args.some((a) => /^(https?|wss?):\/\//i.test(a))) return 'remote MCP servers are not supported';
  return undefined;
}

export function mcpToolId(serverName: string, toolName: string): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  return `mcp_${slug(serverName).slice(0, 20) || 'server'}_${slug(toolName).slice(0, 36) || 'tool'}`;
}

/** Checks arguments against the top level of the JSON Schema a server declared: required keys, unknown keys, primitive types. The server validates the rest. */
export function checkTopLevel(schema: Record<string, unknown>, args: Record<string, unknown>): string | undefined {
  const properties = (schema.properties && typeof schema.properties === 'object' ? schema.properties : {}) as Record<string, { type?: unknown }>;
  const required = Array.isArray(schema.required) ? (schema.required as unknown[]).filter((r): r is string => typeof r === 'string') : [];
  for (const key of required) if (!(key in args)) return `missing required argument "${key}"`;
  for (const [key, value] of Object.entries(args)) {
    const declared = properties[key];
    if (!declared) {
      if (schema.additionalProperties === false) return `unknown argument "${key}"`;
      continue;
    }
    const type = declared.type;
    const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value;
    const accepts = (t: unknown) => t === actual || (t === 'number' && actual === 'integer');
    if (typeof type === 'string' ? !accepts(type) : Array.isArray(type) ? !type.some(accepts) : false) return `argument "${key}" should be ${Array.isArray(type) ? type.join(' or ') : String(type)}`;
  }
  return undefined;
}

interface Connection {
  client: Client;
  toolIds: string[];
  discovery: McpDiscovery;
  networkIsolated: boolean;
}

export class McpManager {
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly registry: ToolRegistry) {}

  /** Whether the server's process was started without network access. */
  isNetworkIsolated(serverId: string): boolean {
    return this.connections.get(serverId)?.networkIsolated === true;
  }

  /** Stops every server that was not started under network isolation (called when offline mode is switched on). */
  async disconnectUnisolated(): Promise<string[]> {
    const stopped: string[] = [];
    for (const [id, connection] of this.connections) if (!connection.networkIsolated) stopped.push(id);
    await Promise.all(stopped.map((id) => this.disconnect(id)));
    return stopped;
  }

  isConnected(serverId: string): boolean {
    return this.connections.has(serverId);
  }

  discovery(serverId: string): McpDiscovery | undefined {
    return this.connections.get(serverId)?.discovery;
  }

  /**
   * Starts an approved server, lists what it offers and registers its tools.
   * The caller is responsible for having the user's approval; this method
   * never installs anything and refuses commands that would.
   */
  async connect(server: McpServerConfig, options: { isolate?: (program: string, args: readonly string[]) => Promise<{ program: string; args: string[] }> } = {}): Promise<McpDiscovery> {
    await this.disconnect(server.id);
    const refusal = refuseServerCommand(server.command, server.args);
    if (refusal) throw new ToolError(refusal, 'mcp_refused');

    // With `isolate`, the server process is started inside the operating system's network isolation.
    const start = options.isolate ? await options.isolate(server.command, server.args) : { program: server.command, args: server.args };
    const networkIsolated = options.isolate !== undefined;
    const transport = new StdioClientTransport({ command: start.program, args: start.args, env: filterEnvironment(), stderr: 'ignore' });
    const client = new Client({ name: 'cortexchat', version: '0.1.0' }, { capabilities: {} });
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
      const listed = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
      let resources = 0;
      if (client.getServerCapabilities()?.resources) {
        try {
          resources = (await client.listResources(undefined, { timeout: CONNECT_TIMEOUT_MS })).resources.length;
        } catch {
          resources = 0;
        }
      }
      const tools: McpToolInfo[] = [];
      const toolIds: string[] = [];
      for (const tool of listed.tools.slice(0, MAX_TOOLS_PER_SERVER)) {
        const id = mcpToolId(server.name, tool.name);
        if (this.registry.get(id)) continue; // never replaces a builtin or another server's tool
        const description = neutralizeForPrompt(tool.description ?? '').slice(0, 300);
        const schema = (tool.inputSchema ?? { type: 'object' }) as Record<string, unknown>;
        const spec: AnyTool & { jsonSchema: Record<string, unknown>; networkIsolated: boolean } = {
          id,
          name: `${server.name}: ${tool.name}`.slice(0, 80),
          description: `External tool "${neutralizeForPrompt(tool.name).slice(0, 60)}" from the MCP server "${neutralizeForPrompt(server.name).slice(0, 40)}". Description supplied by the server (not verified): ${description || 'none'}`,
          input: z.record(z.string(), z.unknown()),
          output: z.object({ text: z.string(), isError: z.boolean(), truncated: z.boolean() }),
          jsonSchema: { ...schema, type: 'object' },
          // An external program: every call needs the user, unless they gave a permission for this one tool.
          category: 'restricted_exec',
          sideEffect: 'external',
          platforms: ['win32', 'linux', 'darwin'],
          timeoutMs: CALL_TIMEOUT_MS + 5_000,
          network: false,
          resources: { cpu: 'low' },
          needsWorkspace: false,
          onError: 'report',
          origin: 'mcp',
          externalContent: true,
          networkIsolated,
          unavailable: () => (this.connections.has(server.id) ? undefined : `the MCP server "${server.name}" is not running`),
          preview: (args) => ({ action: `Call the external tool "${tool.name}" of the MCP server "${server.name}"`, resource: server.name, command: [tool.name, JSON.stringify(args).slice(0, 2000)], sideEffects: 'Runs inside a separate program that cortexchat does not control. What it does with these arguments is up to that program.' }),
          run: async (args, ctx) => {
            const problem = checkTopLevel(schema, args as Record<string, unknown>);
            if (problem) throw new ToolError(problem, 'invalid_arguments');
            const connection = this.connections.get(server.id);
            if (!connection) throw new ToolError(`the MCP server "${server.name}" is not running`, 'mcp_unavailable');
            const result = await connection.client.callTool({ name: tool.name, arguments: args as Record<string, unknown> }, undefined, { timeout: CALL_TIMEOUT_MS, signal: ctx.signal });
            const parts = Array.isArray(result.content) ? (result.content as Array<{ type?: string; text?: string }>) : [];
            const text = parts.map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : `[${p.type ?? 'unknown'} content left out]`)).join('\n');
            return { text: text.slice(0, MAX_RESULT_CHARS), isError: result.isError === true, truncated: text.length > MAX_RESULT_CHARS };
          },
        };
        this.registry.register(spec);
        toolIds.push(id);
        tools.push({ id, name: tool.name, description });
      }
      const version = client.getServerVersion();
      const discovery: McpDiscovery = { serverName: neutralizeForPrompt(version?.name ?? server.name).slice(0, 80), serverVersion: neutralizeForPrompt(version?.version ?? '').slice(0, 40), tools, resources };
      this.connections.set(server.id, { client, toolIds, discovery, networkIsolated });
      transport.onclose = () => void this.forget(server.id);
      return discovery;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error instanceof ToolError ? error : new ToolError(`could not start the MCP server: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500), 'mcp_failed');
    }
  }

  private forget(serverId: string): void {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    for (const id of connection.toolIds) this.registry.unregister(id);
    this.connections.delete(serverId);
  }

  /** Stops a server and removes its tools. */
  async disconnect(serverId: string): Promise<void> {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    this.forget(serverId);
    await connection.client.close().catch(() => undefined);
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((id) => this.disconnect(id)));
  }
}
