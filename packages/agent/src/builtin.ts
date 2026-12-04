import { ToolRegistry } from './registry.js';
import { fsTools } from './tools/fs.js';
import { gitTools } from './tools/git.js';
import { mathTools } from './tools/math.js';
import { searchTools } from './tools/search.js';
import { terminalTools } from './tools/terminal.js';
import type { AnyTool } from './types.js';

const PRIVATE_OUTPUT = new Set(['fs_read', 'fs_compare', 'search_text', 'git_diff', 'git_log', 'run_command', 'run_shell']);

/** Every tool that ships with the application. */
export function builtinTools(): AnyTool[] {
  return [...mathTools, ...fsTools, ...searchTools, ...terminalTools, ...gitTools].map((t) => ({
    ...t,
    origin: 'builtin' as const,
    // What these return is the user's own material: it must not flow into a search query or a URL unnoticed.
    ...(PRIVATE_OUTPUT.has(t.id) ? { privateOutput: true } : {}),
  }));
}

export function createBuiltinRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of builtinTools()) registry.register(tool);
  return registry;
}
