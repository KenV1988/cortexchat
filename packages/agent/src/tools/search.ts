import { promises as fs } from 'node:fs';
import nodePath from 'node:path';
import { z } from 'zod';
import { ToolError, type ToolContext, type ToolSpec } from '../types.js';
import { isProtectedPath, resolveInWorkspace } from '../workspace.js';
import { MAX_TEXT_FILE_BYTES, SKIPPED_DIRS } from './fs.js';

/**
 * Search inside the workspace. A plain directory walk in Node: the same
 * behaviour on Windows, Linux and macOS, no external program, and it never
 * follows a link out of the workspace. Bounded by file count, file size and
 * time; a search that hit a bound says so.
 */

const ALL = ['win32', 'linux', 'darwin'] as const;
const MAX_FILES_SCANNED = 20_000;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|tgz|7z|rar|exe|dll|so|dylib|bin|woff2?|ttf|otf|mp[34]|mov|avi|wav|sqlite|db|lock)$/i;

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

async function* walk(ctx: ToolContext, absolute: string, relative: string, counter: { files: number; truncated: boolean }): AsyncGenerator<{ absolute: string; relative: string }> {
  let items;
  try {
    items = await fs.readdir(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (ctx.signal.aborted) throw new ToolError('cancelled', 'cancelled');
    if (counter.files >= MAX_FILES_SCANNED) {
      counter.truncated = true;
      return;
    }
    const rel = relative === '.' ? item.name : `${relative}/${item.name}`;
    // Links are not followed, so the walk cannot leave the workspace.
    if (item.isSymbolicLink()) continue;
    if (item.isDirectory()) {
      if (!SKIPPED_DIRS.has(item.name)) yield* walk(ctx, nodePath.join(absolute, item.name), rel, counter);
    } else if (item.isFile()) {
      counter.files++;
      if (!isProtectedPath(rel)) yield { absolute: nodePath.join(absolute, item.name), relative: rel };
    }
  }
}

export const searchTools: ToolSpec[] = [
  {
    id: 'search_text',
    name: 'Search in files',
    description: 'Search the text of workspace files for a string or a regular expression. Returns matching lines with file and line number. Use it to find definitions, usages and exact identifiers. Narrow with "path" (a folder) and "glob" (e.g. "**/*.ts").',
    input: z
      .object({
        query: z.string().min(1).max(300),
        regex: z.boolean().default(false),
        caseSensitive: z.boolean().default(false),
        wholeWord: z.boolean().default(false),
        path: z.string().max(1024).default('.'),
        glob: z.string().max(200).optional(),
        maxResults: z.number().int().min(1).max(200).default(50),
      })
      .strict(),
    output: z.object({ matches: z.array(z.object({ path: z.string(), line: z.number(), text: z.string() })), filesSearched: z.number(), truncated: z.boolean() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 30_000,
    network: false,
    resources: { cpu: 'high' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const args = raw as { query: string; regex: boolean; caseSensitive: boolean; wholeWord: boolean; path: string; glob?: string; maxResults: number };
      if (!ctx.workspace) throw new ToolError('no workspace is approved for this task', 'no_workspace');
      const base = await resolveInWorkspace(ctx.workspace, args.path);
      let pattern: RegExp;
      try {
        const source = args.regex ? args.query : args.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        pattern = new RegExp(args.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source, args.caseSensitive ? 'u' : 'iu');
      } catch (error) {
        throw new ToolError(`invalid regular expression: ${error instanceof Error ? error.message : String(error)}`, 'invalid_arguments');
      }
      const glob = args.glob ? globToRegExp(args.glob) : undefined;
      const counter = { files: 0, truncated: false };
      const matches: Array<{ path: string; line: number; text: string }> = [];
      let searched = 0;
      // A pathological expression cannot hold the task: the walk is checked against a deadline between files and lines are length-capped.
      const deadline = Date.now() + 25_000;
      outer: for await (const file of walk(ctx, base.absolute, base.relative, counter)) {
        if (Date.now() > deadline) {
          counter.truncated = true;
          break;
        }
        if (BINARY_EXT.test(file.relative)) continue;
        if (glob && !glob.test(file.relative) && !glob.test(nodePath.posix.basename(file.relative))) continue;
        let stat;
        try {
          stat = await fs.stat(file.absolute);
        } catch {
          continue;
        }
        if (stat.size > MAX_TEXT_FILE_BYTES) continue;
        const buffer = await fs.readFile(file.absolute).catch(() => undefined);
        if (!buffer || buffer.subarray(0, 4000).includes(0)) continue;
        searched++;
        const lines = buffer.toString('utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          if (line.length > 2000) continue;
          if (pattern.test(line)) {
            matches.push({ path: file.relative, line: i + 1, text: line.trim().slice(0, 240) });
            if (matches.length >= args.maxResults) {
              counter.truncated = true;
              break outer;
            }
          }
        }
      }
      return { matches, filesSearched: searched, truncated: counter.truncated };
    },
  },
  {
    id: 'search_files',
    name: 'Find files',
    description: 'Find workspace files by name. "pattern" is a glob such as "**/*.test.ts" or "package.json", or part of a file name.',
    input: z.object({ pattern: z.string().min(1).max(200), path: z.string().max(1024).default('.'), maxResults: z.number().int().min(1).max(500).default(100) }).strict(),
    output: z.object({ files: z.array(z.string()), truncated: z.boolean() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 30_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const args = raw as { pattern: string; path: string; maxResults: number };
      if (!ctx.workspace) throw new ToolError('no workspace is approved for this task', 'no_workspace');
      const base = await resolveInWorkspace(ctx.workspace, args.path);
      const isGlob = /[*?]/.test(args.pattern);
      const glob = isGlob ? globToRegExp(args.pattern) : undefined;
      const needle = args.pattern.toLowerCase();
      const counter = { files: 0, truncated: false };
      const files: string[] = [];
      for await (const file of walk(ctx, base.absolute, base.relative, counter)) {
        const name = nodePath.posix.basename(file.relative);
        const hit = glob ? glob.test(file.relative) || glob.test(name) : file.relative.toLowerCase().includes(needle);
        if (!hit) continue;
        files.push(file.relative);
        if (files.length >= args.maxResults) {
          counter.truncated = true;
          break;
        }
      }
      return { files, truncated: counter.truncated };
    },
  },
];
