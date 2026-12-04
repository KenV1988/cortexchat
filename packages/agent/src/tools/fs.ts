import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import nodePath from 'node:path';
import { z } from 'zod';
import { applyHunks, parsePatch, unifiedDiff } from '../diff.js';
import { ToolError, type ToolContext, type ToolSpec, type Workspace } from '../types.js';
import { resolveInWorkspace } from '../workspace.js';

export const MAX_TEXT_FILE_BYTES = 2_000_000;
const MAX_READ_CHARS = 60_000;
const MAX_LIST_ENTRIES = 500;
export const SKIPPED_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.cache', 'coverage', '.turbo']);
const ALL = ['win32', 'linux', 'darwin'] as const;
const relPath = z.string().min(1).max(1024).describe('Path relative to the workspace root, e.g. "src/app.ts". Use "." for the root.');

function workspaceOf(ctx: ToolContext): Workspace {
  if (!ctx.workspace) throw new ToolError('no workspace is approved for this task', 'no_workspace');
  return ctx.workspace;
}

function isInsideGitDir(relative: string): boolean {
  return relative.split('/').includes('.git');
}

async function readText(absolute: string, relative: string): Promise<string> {
  let stat;
  try {
    stat = await fs.stat(absolute);
  } catch {
    throw new ToolError(`"${relative}" does not exist`, 'not_found');
  }
  if (stat.isDirectory()) throw new ToolError(`"${relative}" is a folder`, 'is_directory');
  if (stat.size > MAX_TEXT_FILE_BYTES) throw new ToolError(`"${relative}" is too large to open as text (${stat.size} bytes)`, 'too_large');
  const buffer = await fs.readFile(absolute);
  if (buffer.subarray(0, 8000).includes(0)) throw new ToolError(`"${relative}" is a binary file`, 'binary_file');
  return buffer.toString('utf8');
}

async function exists(absolute: string): Promise<boolean> {
  return fs.access(absolute).then(
    () => true,
    () => false,
  );
}

/** Writes through a temporary file in the same folder, so a crash never leaves a half-written file. */
async function writeAtomic(absolute: string, content: string): Promise<void> {
  const temp = `${absolute}.cortexchat-${process.pid}-${Date.now()}.tmp`;
  await fs.writeFile(temp, content, 'utf8');
  try {
    await fs.rename(temp, absolute);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

async function writable(ctx: ToolContext, requested: string): Promise<{ absolute: string; relative: string }> {
  const target = await resolveInWorkspace(workspaceOf(ctx), requested);
  if (target.relative === '.') throw new ToolError('the workspace root itself cannot be changed', 'invalid_arguments');
  if (isInsideGitDir(target.relative)) throw new ToolError("files inside .git are managed by git and are not changed directly", 'protected_file');
  return target;
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export const fsTools: ToolSpec[] = [
  {
    id: 'fs_list',
    name: 'List folder',
    description: 'List the files and folders in a workspace folder. Set depth (1-4) to see nested folders. Dependency and build folders (node_modules, .git, dist, …) are listed but not opened.',
    input: z.object({ path: relPath.default('.'), depth: z.number().int().min(1).max(4).default(1) }).strict(),
    output: z.object({ path: z.string(), entries: z.array(z.object({ path: z.string(), type: z.enum(['file', 'dir', 'link', 'other']), size: z.number().optional() })), truncated: z.boolean() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 15_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const args = raw as { path: string; depth: number };
      const workspace = workspaceOf(ctx);
      const base = await resolveInWorkspace(workspace, args.path);
      const entries: Array<{ path: string; type: 'file' | 'dir' | 'link' | 'other'; size?: number }> = [];
      let truncated = false;
      const walk = async (absolute: string, relative: string, depth: number): Promise<void> => {
        let items;
        try {
          items = await fs.readdir(absolute, { withFileTypes: true });
        } catch {
          throw new ToolError(`"${relative}" is not a folder or does not exist`, 'not_found');
        }
        items.sort((a, b) => a.name.localeCompare(b.name));
        for (const item of items) {
          if (ctx.signal.aborted) throw new ToolError('cancelled', 'cancelled');
          if (entries.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            return;
          }
          const rel = relative === '.' ? item.name : `${relative}/${item.name}`;
          // Links are reported, never followed: where they lead is checked only when something asks for that path.
          const type = item.isSymbolicLink() ? 'link' : item.isDirectory() ? 'dir' : item.isFile() ? 'file' : 'other';
          const size = type === 'file' ? await fs.stat(nodePath.join(absolute, item.name)).then((s) => s.size, () => undefined) : undefined;
          entries.push({ path: rel, type, ...(size !== undefined ? { size } : {}) });
          if (type === 'dir' && depth > 1 && !SKIPPED_DIRS.has(item.name)) await walk(nodePath.join(absolute, item.name), rel, depth - 1);
        }
      };
      await walk(base.absolute, base.relative, args.depth);
      return { path: base.relative, entries, truncated };
    },
  },
  {
    id: 'fs_read',
    name: 'Read file',
    description: 'Read a text file from the workspace, with line numbers. For a long file give startLine and endLine. Files that hold credentials (.env, keys) cannot be read.',
    input: z.object({ path: relPath, startLine: z.number().int().min(1).optional(), endLine: z.number().int().min(1).optional() }).strict(),
    output: z.object({ path: z.string(), totalLines: z.number(), startLine: z.number(), endLine: z.number(), content: z.string(), truncated: z.boolean(), sha256: z.string() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 15_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const args = raw as { path: string; startLine?: number; endLine?: number };
      const target = await resolveInWorkspace(workspaceOf(ctx), args.path);
      const text = await readText(target.absolute, target.relative);
      const lines = text.split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      const start = Math.min(args.startLine ?? 1, Math.max(lines.length, 1));
      let end = Math.min(args.endLine ?? lines.length, lines.length);
      if (end < start) end = start;
      const out: string[] = [];
      let chars = 0;
      let truncated = false;
      let last = start - 1;
      for (let n = start; n <= end; n++) {
        const line = `${n}\t${lines[n - 1] ?? ''}`;
        if (chars + line.length > MAX_READ_CHARS) {
          truncated = true;
          break;
        }
        out.push(line);
        chars += line.length + 1;
        last = n;
      }
      return { path: target.relative, totalLines: lines.length, startLine: start, endLine: last, content: out.join('\n'), truncated, sha256: sha256(text) };
    },
  },
  {
    id: 'fs_stat',
    name: 'File information',
    description: 'Size, type and modification time of a file or folder in the workspace.',
    input: z.object({ path: relPath }).strict(),
    output: z.object({ path: z.string(), exists: z.boolean(), type: z.enum(['file', 'dir', 'other']).optional(), size: z.number().optional(), modifiedAt: z.string().optional() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 10_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const target = await resolveInWorkspace(workspaceOf(ctx), (raw as { path: string }).path);
      try {
        const stat = await fs.stat(target.absolute);
        return { path: target.relative, exists: true, type: stat.isDirectory() ? ('dir' as const) : stat.isFile() ? ('file' as const) : ('other' as const), size: stat.size, modifiedAt: stat.mtime.toISOString() };
      } catch {
        return { path: target.relative, exists: false };
      }
    },
  },
  {
    id: 'fs_hash',
    name: 'File hash',
    description: 'SHA-256 hash of a file in the workspace. Use it to check that a file is what you expect, or that two files are identical.',
    input: z.object({ path: relPath }).strict(),
    output: z.object({ path: z.string(), sha256: z.string(), size: z.number() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 30_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const target = await resolveInWorkspace(workspaceOf(ctx), (raw as { path: string }).path);
      let stat;
      try {
        stat = await fs.stat(target.absolute);
      } catch {
        throw new ToolError(`"${target.relative}" does not exist`, 'not_found');
      }
      if (!stat.isFile()) throw new ToolError(`"${target.relative}" is not a file`, 'is_directory');
      if (stat.size > 200_000_000) throw new ToolError('the file is too large to hash here', 'too_large');
      return { path: target.relative, sha256: sha256(await fs.readFile(target.absolute)), size: stat.size };
    },
  },
  {
    id: 'fs_compare',
    name: 'Compare files',
    description: 'Compare two text files in the workspace and return their differences as a unified diff.',
    input: z.object({ a: relPath, b: relPath }).strict(),
    output: z.object({ identical: z.boolean(), diff: z.string() }),
    category: 'read',
    sideEffect: 'read',
    platforms: ALL,
    timeoutMs: 20_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    run: async (raw, ctx) => {
      const args = raw as { a: string; b: string };
      const a = await resolveInWorkspace(workspaceOf(ctx), args.a);
      const b = await resolveInWorkspace(workspaceOf(ctx), args.b);
      const [ta, tb] = [await readText(a.absolute, a.relative), await readText(b.absolute, b.relative)];
      return { identical: ta === tb, diff: unifiedDiff(`${a.relative} → ${b.relative}`, ta, tb, { maxChars: 12_000 }) };
    },
  },
  {
    id: 'fs_write',
    name: 'Create or replace file',
    description: 'Create a text file in the workspace, or replace the whole content of an existing one (set overwrite: true). To change part of a file use fs_edit instead.',
    input: z.object({ path: relPath, content: z.string().max(MAX_TEXT_FILE_BYTES), overwrite: z.boolean().default(false) }).strict(),
    output: z.object({ path: z.string(), created: z.boolean(), bytes: z.number(), sha256: z.string() }),
    category: 'workspace_write',
    sideEffect: 'write',
    platforms: ALL,
    timeoutMs: 20_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw, ctx) => {
      const args = raw as { path: string; content: string };
      const target = await writable(ctx, args.path);
      const before = (await exists(target.absolute)) ? await readText(target.absolute, target.relative).catch(() => '') : '';
      return { action: before ? 'Replace file' : 'Create file', resource: target.relative, diff: unifiedDiff(target.relative, before, args.content), sideEffects: before ? 'Replaces the content of an existing file.' : 'Creates a new file.' };
    },
    run: async (raw, ctx) => {
      const args = raw as { path: string; content: string; overwrite: boolean };
      const target = await writable(ctx, args.path);
      const existed = await exists(target.absolute);
      if (existed && !args.overwrite) throw new ToolError(`"${target.relative}" already exists; set overwrite to true to replace it, or use fs_edit`, 'already_exists');
      if (existed && (await fs.stat(target.absolute)).isDirectory()) throw new ToolError(`"${target.relative}" is a folder`, 'is_directory');
      await fs.mkdir(nodePath.dirname(target.absolute), { recursive: true });
      await writeAtomic(target.absolute, args.content);
      return { path: target.relative, created: !existed, bytes: Buffer.byteLength(args.content), sha256: sha256(args.content) };
    },
  },
  {
    id: 'fs_edit',
    name: 'Edit file',
    description: 'Replace one exact piece of text in a workspace file. oldText must appear exactly once (include enough surrounding lines to make it unique) unless replaceAll is true. Read the file first.',
    input: z.object({ path: relPath, oldText: z.string().min(1).max(200_000), newText: z.string().max(200_000), replaceAll: z.boolean().default(false) }).strict(),
    output: z.object({ path: z.string(), replacements: z.number(), sha256: z.string() }),
    category: 'workspace_write',
    sideEffect: 'write',
    platforms: ALL,
    timeoutMs: 20_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw, ctx) => {
      const args = raw as { path: string; oldText: string; newText: string; replaceAll: boolean };
      const target = await writable(ctx, args.path);
      const before = await readText(target.absolute, target.relative);
      const after = args.replaceAll ? before.split(args.oldText).join(args.newText) : before.replace(args.oldText, () => args.newText);
      return { action: 'Edit file', resource: target.relative, diff: unifiedDiff(target.relative, before, after), sideEffects: 'Changes part of an existing file.' };
    },
    run: async (raw, ctx) => {
      const args = raw as { path: string; oldText: string; newText: string; replaceAll: boolean };
      const target = await writable(ctx, args.path);
      const before = await readText(target.absolute, target.relative);
      const count = before.split(args.oldText).length - 1;
      if (count === 0) throw new ToolError(`the text to replace was not found in "${target.relative}"; read the file again and copy the text exactly`, 'no_match');
      if (count > 1 && !args.replaceAll) throw new ToolError(`the text to replace appears ${count} times in "${target.relative}"; include more surrounding lines or set replaceAll`, 'ambiguous_match');
      if (args.oldText === args.newText) throw new ToolError('oldText and newText are the same', 'invalid_arguments');
      const after = args.replaceAll ? before.split(args.oldText).join(args.newText) : before.replace(args.oldText, () => args.newText);
      await writeAtomic(target.absolute, after);
      return { path: target.relative, replacements: args.replaceAll ? count : 1, sha256: sha256(after) };
    },
  },
  {
    id: 'fs_apply_patch',
    name: 'Apply patch',
    description: 'Apply a unified diff (the format of "git diff") to files in the workspace. Every hunk must match the current files exactly; if any does not, nothing is changed.',
    input: z.object({ patch: z.string().min(1).max(400_000) }).strict(),
    output: z.object({ files: z.array(z.object({ path: z.string(), action: z.enum(['created', 'modified', 'deleted']) })) }),
    // A patch that deletes a file is a deletion.
    category: (raw) => (parsePatchSafely((raw as { patch: string }).patch).some((f) => f.newPath === null) ? 'high_impact' : 'workspace_write'),
    sideEffect: 'write',
    platforms: ALL,
    timeoutMs: 30_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw) => {
      const patch = (raw as { patch: string }).patch;
      const files = parsePatchSafely(patch);
      return { action: 'Apply patch', resource: files.map((f) => f.newPath ?? f.oldPath).join(', ') || '(unreadable patch)', diff: patch.slice(0, 20_000), sideEffects: files.some((f) => f.newPath === null) ? 'Changes files and DELETES at least one file.' : 'Changes the listed files.' };
    },
    run: async (raw, ctx) => {
      const files = parsePatch((raw as { patch: string }).patch);
      // Work everything out first; write only when every file applied.
      const planned: Array<{ absolute: string; relative: string; content: string | null; action: 'created' | 'modified' | 'deleted' }> = [];
      for (const file of files) {
        const name = file.newPath ?? file.oldPath;
        if (!name) throw new ToolError('a file in the patch has no name', 'invalid_patch');
        if (file.oldPath && file.newPath && file.oldPath !== file.newPath) throw new ToolError('renames inside a patch are not supported; use fs_move', 'invalid_patch');
        const target = await writable(ctx, name);
        if (file.oldPath === null) {
          if (await exists(target.absolute)) throw new ToolError(`the patch creates "${target.relative}", but it already exists`, 'already_exists');
          planned.push({ ...target, content: applyHunks('', file.hunks), action: 'created' });
        } else {
          const before = await readText(target.absolute, target.relative);
          const after = applyHunks(before, file.hunks);
          if (file.newPath === null) {
            if (after.trim() !== '') throw new ToolError(`the patch deletes "${target.relative}" but does not account for all of its content`, 'patch_mismatch');
            planned.push({ ...target, content: null, action: 'deleted' });
          } else planned.push({ ...target, content: after, action: 'modified' });
        }
      }
      for (const item of planned) {
        if (item.content === null) await fs.rm(item.absolute);
        else {
          await fs.mkdir(nodePath.dirname(item.absolute), { recursive: true });
          await writeAtomic(item.absolute, item.content);
        }
      }
      return { files: planned.map((p) => ({ path: p.relative, action: p.action })) };
    },
  },
  {
    id: 'fs_mkdir',
    name: 'Create folder',
    description: 'Create a folder (and missing parent folders) in the workspace.',
    input: z.object({ path: relPath }).strict(),
    output: z.object({ path: z.string(), created: z.boolean() }),
    category: 'workspace_write',
    sideEffect: 'write',
    platforms: ALL,
    timeoutMs: 10_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw, ctx) => ({ action: 'Create folder', resource: (await writable(ctx, (raw as { path: string }).path)).relative, sideEffects: 'Creates a new, empty folder.' }),
    run: async (raw, ctx) => {
      const target = await writable(ctx, (raw as { path: string }).path);
      const existed = await exists(target.absolute);
      await fs.mkdir(target.absolute, { recursive: true });
      return { path: target.relative, created: !existed };
    },
  },
  {
    id: 'fs_move',
    name: 'Move or rename',
    description: 'Move or rename a file or folder inside the workspace. Fails if the destination exists.',
    input: z.object({ from: relPath, to: relPath }).strict(),
    output: z.object({ from: z.string(), to: z.string() }),
    category: 'workspace_write',
    sideEffect: 'write',
    platforms: ALL,
    timeoutMs: 20_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw, ctx) => {
      const args = raw as { from: string; to: string };
      const [from, to] = [await writable(ctx, args.from), await writable(ctx, args.to)];
      return { action: 'Move / rename', resource: `${from.relative} → ${to.relative}`, sideEffects: 'The item is no longer at its old path.' };
    },
    run: async (raw, ctx) => {
      const args = raw as { from: string; to: string };
      const [from, to] = [await writable(ctx, args.from), await writable(ctx, args.to)];
      if (!(await exists(from.absolute))) throw new ToolError(`"${from.relative}" does not exist`, 'not_found');
      if (await exists(to.absolute)) throw new ToolError(`"${to.relative}" already exists`, 'already_exists');
      await fs.mkdir(nodePath.dirname(to.absolute), { recursive: true });
      await fs.rename(from.absolute, to.absolute);
      return { from: from.relative, to: to.relative };
    },
  },
  {
    id: 'fs_delete',
    name: 'Delete',
    description: 'Permanently delete a file, or an empty folder, in the workspace. Always needs the user to approve this exact deletion. A folder with content needs recursive: true.',
    input: z.object({ path: relPath, recursive: z.boolean().default(false) }).strict(),
    output: z.object({ path: z.string(), deleted: z.boolean() }),
    category: 'high_impact',
    sideEffect: 'destructive',
    platforms: ALL,
    timeoutMs: 30_000,
    network: false,
    resources: { cpu: 'low' },
    needsWorkspace: true,
    onError: 'report',
    preview: async (raw, ctx) => {
      const args = raw as { path: string; recursive: boolean };
      const target = await writable(ctx, args.path);
      return { action: args.recursive ? 'Delete folder and everything in it' : 'Delete', resource: target.relative, sideEffects: 'Permanent. The deleted content is not moved to the recycle bin and cannot be restored by cortexchat.' };
    },
    run: async (raw, ctx) => {
      const args = raw as { path: string; recursive: boolean };
      const target = await writable(ctx, args.path);
      let stat;
      try {
        stat = await fs.lstat(target.absolute);
      } catch {
        throw new ToolError(`"${target.relative}" does not exist`, 'not_found');
      }
      if (stat.isDirectory()) {
        if (!args.recursive && (await fs.readdir(target.absolute)).length > 0) throw new ToolError(`"${target.relative}" is not empty; deleting it needs recursive: true`, 'not_empty');
        await fs.rm(target.absolute, { recursive: args.recursive });
      } else await fs.rm(target.absolute);
      return { path: target.relative, deleted: true };
    },
  },
];

function parsePatchSafely(patch: string): ReturnType<typeof parsePatch> {
  try {
    return parsePatch(patch);
  } catch {
    return [];
  }
}
