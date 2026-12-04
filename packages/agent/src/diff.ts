import { ToolError } from './types.js';

/** Line diff and patch application, small and dependency-free. Used for change previews and for the patch tool. */

const MAX_LINES_FOR_LCS = 4_000;

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

type Op = { kind: ' ' | '-' | '+'; line: string };

function diffOps(a: string[], b: string[]): Op[] {
  // Common prefix and suffix first: edits are usually small compared to the file.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops: Op[] = a.slice(0, start).map((line) => ({ kind: ' ' as const, line }));
  if (midA.length * midB.length > MAX_LINES_FOR_LCS * MAX_LINES_FOR_LCS || midA.length > MAX_LINES_FOR_LCS || midB.length > MAX_LINES_FOR_LCS) {
    for (const line of midA) ops.push({ kind: '-', line });
    for (const line of midB) ops.push({ kind: '+', line });
  } else {
    const n = midA.length;
    const m = midB.length;
    const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i]![j] = midA[i] === midB[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ kind: ' ', line: midA[i]! });
        i++;
        j++;
      } else if (table[i + 1]![j]! >= table[i]![j + 1]!) ops.push({ kind: '-', line: midA[i++]! });
      else ops.push({ kind: '+', line: midB[j++]! });
    }
    while (i < n) ops.push({ kind: '-', line: midA[i++]! });
    while (j < m) ops.push({ kind: '+', line: midB[j++]! });
  }
  for (const line of a.slice(endA)) ops.push({ kind: ' ', line });
  return ops;
}

/** A unified diff of two texts, with `context` unchanged lines around each change, cut at `maxChars`. */
export function unifiedDiff(path: string, before: string, after: string, options: { context?: number; maxChars?: number } = {}): string {
  if (before === after) return '';
  const context = options.context ?? 3;
  const ops = diffOps(splitLines(before), splitLines(after));
  const out: string[] = [`--- a/${path}`, `+++ b/${path}`];
  let i = 0;
  let lineA = 1;
  let lineB = 1;
  while (i < ops.length) {
    if (ops[i]!.kind === ' ') {
      i++;
      lineA++;
      lineB++;
      continue;
    }
    // A hunk: from `context` lines before this change to `context` lines after the last change that is close enough.
    let from = i;
    let back = 0;
    while (from > 0 && back < context && ops[from - 1]!.kind === ' ') {
      from--;
      back++;
    }
    let to = i;
    let quiet = 0;
    let end = i;
    while (to < ops.length) {
      if (ops[to]!.kind === ' ') {
        quiet++;
        if (quiet > context * 2) break;
      } else {
        quiet = 0;
        end = to;
      }
      to++;
    }
    const stop = Math.min(ops.length, end + 1 + context);
    const hunk = ops.slice(from, stop);
    const startA = lineA - back;
    const startB = lineB - back;
    const countA = hunk.filter((o) => o.kind !== '+').length;
    const countB = hunk.filter((o) => o.kind !== '-').length;
    out.push(`@@ -${countA === 0 ? startA - 1 : startA},${countA} +${countB === 0 ? startB - 1 : startB},${countB} @@`);
    for (const op of hunk) out.push(`${op.kind}${op.line}`);
    for (let k = i; k < stop; k++) {
      if (ops[k]!.kind !== '+') lineA++;
      if (ops[k]!.kind !== '-') lineB++;
    }
    i = stop;
  }
  const text = out.join('\n');
  const max = options.maxChars ?? 20_000;
  return text.length > max ? `${text.slice(0, max)}\n… [diff cut: ${text.length - max} more characters]` : text;
}

interface Hunk {
  oldStart: number;
  lines: Op[];
}

export interface FilePatch {
  oldPath: string | null;
  newPath: string | null;
  hunks: Hunk[];
}

const strip = (p: string): string | null => {
  const clean = p.trim().split('\t')[0]!.trim();
  if (clean === '/dev/null') return null;
  return clean.replace(/^[ab]\//, '');
};

/** Parses a unified diff (as `git diff` or `diff -u` write it) into per-file hunks. Throws on anything it does not understand. */
export function parsePatch(patch: string): FilePatch[] {
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  const files: FilePatch[] = [];
  let current: FilePatch | undefined;
  let hunk: Hunk | undefined;
  let remainingOld = 0;
  let remainingNew = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (hunk && (remainingOld > 0 || remainingNew > 0)) {
      if (line.startsWith('\\')) continue; // "\ No newline at end of file"
      const kind = line[0] ?? ' ';
      const body = line.slice(1);
      if (kind === ' ' || line === '') {
        hunk.lines.push({ kind: ' ', line: line === '' ? '' : body });
        remainingOld--;
        remainingNew--;
      } else if (kind === '-') {
        hunk.lines.push({ kind: '-', line: body });
        remainingOld--;
      } else if (kind === '+') {
        hunk.lines.push({ kind: '+', line: body });
        remainingNew--;
      } else throw new ToolError(`patch line ${i + 1} is not part of a hunk`, 'invalid_patch');
      if (remainingOld < 0 || remainingNew < 0) throw new ToolError(`hunk ending at patch line ${i + 1} has more lines than its header says`, 'invalid_patch');
      continue;
    }
    if (line.startsWith('--- ')) {
      const next = lines[i + 1] ?? '';
      if (!next.startsWith('+++ ')) throw new ToolError(`patch line ${i + 1}: "---" is not followed by "+++"`, 'invalid_patch');
      current = { oldPath: strip(line.slice(4)), newPath: strip(next.slice(4)), hunks: [] };
      files.push(current);
      hunk = undefined;
      i++;
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      if (!current) throw new ToolError('the patch has a hunk before any file header', 'invalid_patch');
      hunk = { oldStart: Number(header[1]), lines: [] };
      remainingOld = header[2] === undefined ? 1 : Number(header[2]);
      remainingNew = header[4] === undefined ? 1 : Number(header[4]);
      current.hunks.push(hunk);
      continue;
    }
    // "diff --git", "index …", mode lines and blank separators between files are ignored.
  }
  if (remainingOld > 0 || remainingNew > 0) throw new ToolError('the patch ends in the middle of a hunk', 'invalid_patch');
  if (files.length === 0 || files.some((f) => f.hunks.length === 0 && f.oldPath !== null && f.newPath !== null)) throw new ToolError('the patch contains no changes', 'invalid_patch');
  return files;
}

/**
 * Applies the hunks of one file to its text. Every context and removed line
 * must match exactly; a hunk may sit a few lines away from where its header
 * says, but only if it matches in exactly one place. Nothing is applied
 * unless everything applies.
 */
export function applyHunks(original: string, hunks: Hunk[]): string {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const text = original.replace(/\r\n/g, '\n');
  const endsWithNewline = text.endsWith('\n') || text === '';
  const lines = splitLines(text);
  let offset = 0;
  for (const [index, hunk] of hunks.entries()) {
    const before = hunk.lines.filter((o) => o.kind !== '+').map((o) => o.line);
    const after = hunk.lines.filter((o) => o.kind !== '-').map((o) => o.line);
    const matchesAt = (at: number) => at >= 0 && at + before.length <= lines.length && before.every((l, k) => lines[at + k] === l);
    const expected = Math.max(0, hunk.oldStart - 1) + offset;
    let at = -1;
    if (matchesAt(expected)) at = expected;
    else if (before.length > 0) {
      const candidates: number[] = [];
      for (let p = 0; p + before.length <= lines.length; p++) if (matchesAt(p)) candidates.push(p);
      if (candidates.length === 1) at = candidates[0]!;
      else if (candidates.length > 1) throw new ToolError(`hunk ${index + 1} matches in ${candidates.length} places; the patch needs more context`, 'patch_ambiguous');
    }
    if (at < 0) throw new ToolError(`hunk ${index + 1} does not match the file (the file differs from what the patch expects)`, 'patch_mismatch');
    lines.splice(at, before.length, ...after);
    offset += after.length - before.length;
  }
  const joined = lines.join('\n') + (endsWithNewline && lines.length > 0 ? '\n' : '');
  return eol === '\r\n' ? joined.replace(/\n/g, '\r\n') : joined;
}
