import { appendFileSync, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBuiltinRegistry } from '../builtin.js';
import { applyHunks, parsePatch, unifiedDiff } from '../diff.js';
import { categoryOf } from '../permissions.js';
import { filterEnvironment, runProcess } from '../process.js';
import { ToolRegistry, renderResultForModel } from '../registry.js';
import { convertUnits, evaluateExpression, statistics } from '../tools/math.js';
import { commandCategory, needsNetwork, referencesOutside } from '../tools/terminal.js';
import type { AnyTool } from '../types.js';
import { canLinkFiles, ctxOf, DIR_LINK, git, tempDir, tempRepo, workspaceOf } from './helpers.js';

const registry = createBuiltinRegistry();
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
function ws(files: Record<string, string> = {}, repo = false) {
  const d = repo ? tempRepo(files) : tempDir(files);
  cleanups.push(d.cleanup);
  return workspaceOf(d.root);
}
/** Validates and runs a tool the way the runner does after the permission engine allowed it. */
async function run(id: string, raw: unknown, workspace = ws(), patch = {}) {
  const v = registry.validate(id, raw);
  if (!v.ok) throw new Error(v.message);
  return registry.execute(v.tool, v.args, ctxOf(workspace, patch));
}
async function ok<T = Record<string, unknown>>(id: string, raw: unknown, workspace = ws()): Promise<T> {
  const r = await run(id, raw, workspace);
  if (!r.ok) throw new Error(`${id} failed: ${r.code} ${r.message}`);
  return r.output as T;
}

describe('calculator', () => {
  it.each([
    ['1 + 2 * 3', 7],
    ['(1 + 2) * 3', 9],
    ['2 ^ 3 ^ 2', 512],
    ['-2 ^ 2', -4],
    ['10 / 4', 2.5],
    ['17 % 5', 2],
    ['0.1 + 0.2', 0.3],
    ['15% of 240', 36],
    ['200 + 15%', 230],
    ['sqrt(16) + abs(-3)', 7],
    ['round(2.567, 2)', 2.57],
    ['max(1, 5, 3) - min(4, 2)', 3],
    ['1,5 + 2,5', 4],
    ['2 × 3 ÷ 4', 1.5],
    ['1e3 + 1', 1001],
    ['pi', Math.PI],
  ])('%s = %s', (expression, expected) => {
    expect(evaluateExpression(expression)).toBeCloseTo(expected, 10);
  });

  it.each(['1 / 0', '2 +', 'process.exit(1)', 'require("fs")', '1; 2', 'a = 1', '(() => 1)()', 'constructor', '__proto__', '9'.repeat(400), 'sqrt(-1)'])('refuses %s', (expression) => {
    expect(() => evaluateExpression(expression)).toThrow();
  });

  it('computes statistics', () => {
    const s = statistics([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(s).toMatchObject({ count: 8, sum: 40, mean: 5, median: 4.5, min: 2, max: 9, range: 7, variance: 4, standardDeviation: 2 });
  });

  it('converts units, with Estonian and English names', () => {
    expect(convertUnits(1, 'km', 'm').value).toBe(1000);
    expect(convertUnits(100, 'C', 'F').value).toBeCloseTo(212);
    expect(convertUnits(1, 'tund', 'min').value).toBe(60);
    expect(convertUnits(2, 'GB', 'MB').value).toBe(2000);
    expect(convertUnits(2, 'GiB', 'MiB').value).toBe(2048);
    expect(() => convertUnits(1, 'km', 'kg')).toThrow();
    expect(() => convertUnits(1, 'parsec', 'm')).toThrow();
  });

  it('runs as a tool without a workspace', async () => {
    const r = await registry.execute(registry.get('math_eval')!, { expression: '12 * 12' }, ctxOf());
    expect(r).toMatchObject({ ok: true, output: { result: 144 } });
  });
});

describe('diff and patch', () => {
  it('produces a diff that applies back', () => {
    const before = 'a\nb\nc\nd\ne\n';
    const after = 'a\nB\nc\nd\ne\nf\n';
    const diff = unifiedDiff('x.txt', before, after);
    expect(diff).toContain('-b');
    expect(diff).toContain('+B');
    const [file] = parsePatch(diff);
    expect(applyHunks(before, file!.hunks)).toBe(after);
  });

  it('refuses a patch whose context does not match the file', () => {
    const [file] = parsePatch('--- a/x.txt\n+++ b/x.txt\n@@ -1,2 +1,2 @@\n a\n-zzz\n+B\n');
    expect(() => applyHunks('a\nb\n', file!.hunks)).toThrow();
  });
});

describe('filesystem tools', () => {
  it('lists, reads, stats, hashes and compares', async () => {
    const w = ws({ 'src/a.txt': 'one\ntwo\nthree\n', 'src/b.txt': 'one\nTWO\nthree\n', '.env': 'SECRET=1' });
    const list = await ok<{ entries: Array<{ path: string }> }>('fs_list', { path: '.', depth: 2 }, w);
    expect(list.entries.map((e) => e.path)).toEqual(expect.arrayContaining(['src', 'src/a.txt', 'src/b.txt']));
    // The name of a protected file may be listed; its content is never readable.
    expect(await run('fs_read', { path: '.env' }, w)).toMatchObject({ ok: false, code: 'protected_file' });
    expect(await ok('fs_read', { path: 'src/a.txt', startLine: 2, endLine: 2 }, w)).toMatchObject({ content: '2\ttwo', totalLines: 3 });
    expect(await ok('fs_stat', { path: 'src/missing.txt' }, w)).toMatchObject({ exists: false });
    const h = await ok<{ sha256: string }>('fs_hash', { path: 'src/a.txt' }, w);
    expect(h.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await ok('fs_compare', { a: 'src/a.txt', b: 'src/b.txt' }, w)).toMatchObject({ identical: false });
  });

  it('refuses paths outside the workspace, protected files and links that leave', async () => {
    const outside = tempDir({ 'secret.txt': 'top secret' });
    cleanups.push(outside.cleanup);
    const w = ws({ 'a.txt': 'x', '.env': 'SECRET=1' });
    // A directory link leaving the workspace (a junction on Windows, which needs no rights); a file link where it can be made.
    symlinkSync(outside.root, path.join(w.rootPath, 'linkdir'), DIR_LINK);
    if (canLinkFiles) symlinkSync(path.join(outside.root, 'secret.txt'), path.join(w.rootPath, 'link.txt'));
    for (const p of ['../secret.txt', path.join(outside.root, 'secret.txt'), '/etc/passwd', '.env', 'linkdir/secret.txt', ...(canLinkFiles ? ['link.txt'] : [])]) {
      const r = await run('fs_read', { path: p }, w);
      expect(r.ok, p).toBe(false);
    }
    const write = await run('fs_write', { path: '../escape.txt', content: 'x' }, w);
    expect(write).toMatchObject({ ok: false, code: 'outside_workspace' });
    expect(existsSync(path.join(path.dirname(w.rootPath), 'escape.txt'))).toBe(false);
    expect(await run('fs_write', { path: '.git/hooks/pre-commit', content: '#!/bin/sh\n' }, w)).toMatchObject({ ok: false });
  });

  it('writes, refuses to overwrite silently, edits exactly and reports hashes', async () => {
    const w = ws({ 'a.txt': 'hello world\nhello again\n' });
    expect(await ok('fs_write', { path: 'new/b.txt', content: 'x\n' }, w)).toMatchObject({ created: true });
    expect(await run('fs_write', { path: 'a.txt', content: 'y' }, w)).toMatchObject({ ok: false });
    expect(readFileSync(path.join(w.rootPath, 'a.txt'), 'utf8')).toBe('hello world\nhello again\n');
    // An edit that matches more than once is refused unless replaceAll is set.
    expect(await run('fs_edit', { path: 'a.txt', oldText: 'hello', newText: 'bye' }, w)).toMatchObject({ ok: false });
    expect(await run('fs_edit', { path: 'a.txt', oldText: 'missing', newText: 'x' }, w)).toMatchObject({ ok: false });
    expect(await ok('fs_edit', { path: 'a.txt', oldText: 'hello world', newText: 'bye world' }, w)).toMatchObject({ replacements: 1 });
    expect(readFileSync(path.join(w.rootPath, 'a.txt'), 'utf8')).toBe('bye world\nhello again\n');
  });

  it('applies a patch to several files or to none', async () => {
    const w = ws({ 'a.txt': 'a\nb\n', 'b.txt': 'x\ny\n' });
    const good = '--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n';
    const bad = '--- a/b.txt\n+++ b/b.txt\n@@ -1,2 +1,2 @@\n x\n-nope\n+Y\n';
    expect(await run('fs_apply_patch', { patch: good + bad }, w)).toMatchObject({ ok: false });
    expect(readFileSync(path.join(w.rootPath, 'a.txt'), 'utf8')).toBe('a\nb\n');
    expect(await ok('fs_apply_patch', { patch: good }, w)).toMatchObject({ files: [{ path: 'a.txt', action: 'modified' }] });
    expect(readFileSync(path.join(w.rootPath, 'a.txt'), 'utf8')).toBe('a\nB\n');
  });

  it('shows the user a diff before a write and classifies deletion as high impact', async () => {
    const w = ws({ 'a.txt': 'old\n' });
    const tool = registry.get('fs_edit')!;
    const preview = await tool.preview!({ path: 'a.txt', oldText: 'old', newText: 'new', replaceAll: false }, ctxOf(w));
    expect(preview.diff).toContain('-old');
    expect(preview.diff).toContain('+new');
    expect(categoryOf(registry.get('fs_delete')!, { path: 'a.txt', recursive: false }, ctxOf(w))).toBe('high_impact');
    const patch = '--- a/a.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n';
    expect(categoryOf(registry.get('fs_apply_patch')!, { patch }, ctxOf(w))).toBe('high_impact');
  });

  it('moves and deletes inside the workspace only', async () => {
    const w = ws({ 'a.txt': 'x', 'dir/b.txt': 'y' });
    expect(await ok('fs_move', { from: 'a.txt', to: 'c.txt' }, w)).toMatchObject({ to: 'c.txt' });
    expect(await run('fs_move', { from: 'c.txt', to: '../c.txt' }, w)).toMatchObject({ ok: false });
    expect(await run('fs_delete', { path: 'dir' }, w)).toMatchObject({ ok: false });
    expect(await ok('fs_delete', { path: 'dir', recursive: true }, w)).toMatchObject({ deleted: true });
    expect(await run('fs_delete', { path: '.' , recursive: true }, w)).toMatchObject({ ok: false });
    expect(existsSync(w.rootPath)).toBe(true);
  });
});

describe('search tools', () => {
  it('finds text, identifiers and file names, and skips protected files', async () => {
    const w = ws({ 'src/price.js': 'export function totalPrice(items) {\n  return items.length;\n}\n', 'src/cart.js': 'import { totalPrice } from "./price.js";\n', '.env': 'totalPrice=secret\n', 'node_modules/x/index.js': 'totalPrice\n' });
    const text = await ok<{ matches: Array<{ path: string; line: number }> }>('search_text', { query: 'totalPrice', wholeWord: true }, w);
    expect(text.matches.map((m) => m.path).sort()).toEqual(['src/cart.js', 'src/price.js']);
    const regex = await ok<{ matches: unknown[] }>('search_text', { query: 'function\\s+\\w+Price', regex: true }, w);
    expect(regex.matches).toHaveLength(1);
    expect(await run('search_text', { query: '(a+)+$', regex: true, path: '../' }, w)).toMatchObject({ ok: false });
    const files = await ok<{ files: string[] }>('search_files', { pattern: '*.js' }, w);
    expect(files.files.sort()).toEqual(['src/cart.js', 'src/price.js']);
  });
});

describe('process execution', () => {
  it('passes arguments as an array: shell characters are plain text', async () => {
    const w = ws({ 'a.txt': 'x' });
    const r = await runProcess(process.execPath, ['-e', 'console.log(process.argv.slice(1).join("|"))', '; rm -rf . #', '$(whoami)', '&& echo pwned', '`id`'], { cwd: w.rootPath, timeoutMs: 10_000 });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('; rm -rf . #|$(whoami)|&& echo pwned|`id`');
    expect(existsSync(path.join(w.rootPath, 'a.txt'))).toBe(true);
  });

  it('reports exit code and stderr, bounds output, and enforces the timeout', async () => {
    const w = ws();
    const failed = await runProcess(process.execPath, ['-e', 'console.error("bad"); process.exit(3)'], { cwd: w.rootPath, timeoutMs: 10_000 });
    expect(failed).toMatchObject({ exitCode: 3, timedOut: false });
    expect(failed.stderr).toContain('bad');
    const loud = await runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(500000))'], { cwd: w.rootPath, timeoutMs: 10_000, maxOutputBytes: 2000 });
    expect(loud.stdout.length).toBeLessThanOrEqual(2100);
    expect(loud.stdoutTruncated).toBe(true);
    const slow = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: w.rootPath, timeoutMs: 300 });
    expect(slow.timedOut).toBe(true);
    expect(slow.durationMs).toBeLessThan(5000);
  });

  it('stops the whole process tree on cancellation', async () => {
    const w = ws();
    const controller = new AbortController();
    const marker = path.join(w.rootPath, 'child-finished');
    // A parent that starts a child which would write a file after 1.5 s.
    const child = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 1500)`;
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); setTimeout(() => {}, 60000)`;
    const running = runProcess(process.execPath, ['-e', parent], { cwd: w.rootPath, timeoutMs: 30_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 400);
    await expect(running).rejects.toMatchObject({ code: 'cancelled' });
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect(existsSync(marker)).toBe(false);
  });

  it('does not hand secrets from the environment to a program', () => {
    const env = filterEnvironment({ PATH: '/bin', HOME: '/home/u', OPENAI_API_KEY: 'sk-x', ANTHROPIC_API_KEY: 'y', CORTEXCHAT_ACCESS_PASSWORD: 'p', GITHUB_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's', LANG: 'et_EE.UTF-8' });
    expect(env).toMatchObject({ PATH: '/bin', LANG: 'et_EE.UTF-8' });
    expect(Object.keys(env).filter((k) => /KEY|TOKEN|SECRET|PASSWORD/.test(k))).toEqual([]);
  });
});

describe('command classification', () => {
  it.each([
    ['npm', ['test'], 'restricted_exec'],
    ['node', ['test.js'], 'restricted_exec'],
    ['git', ['status'], 'restricted_exec'],
    ['git', ['log', '-n', '5'], 'restricted_exec'],
    ['git', ['add', 'src/a.js'], 'restricted_exec'],
    ['git', ['add', '-A'], 'high_impact'],
    ['git', ['commit', '--amend'], 'high_impact'],
    ['git', ['grep', '--open-files-in-pager=sh', 'x'], 'high_impact'],
    ['git', ['diff', '--output=/tmp/x'], 'high_impact'],
    ['npm', ['install', 'left-pad'], 'high_impact'],
    ['pip', ['install', 'x'], 'high_impact'],
    ['rm', ['-rf', 'build'], 'high_impact'],
    ['del', ['/s', 'x'], 'high_impact'],
    ['format', ['C:'], 'high_impact'],
    ['sudo', ['ls'], 'high_impact'],
    ['node', ['-e', 'require("fs").rmSync(".")'], 'high_impact'],
    ['python', ['-c', 'import os'], 'high_impact'],
    ['powershell', ['-Command', 'Remove-Item x'], 'high_impact'],
    ['bash', ['-c', 'ls'], 'high_impact'],
    ['cmd', ['/c', 'dir'], 'high_impact'],
    ['git', ['push'], 'high_impact'],
    ['git', ['reset', '--hard', 'HEAD~1'], 'high_impact'],
    ['git', ['clean', '-fd'], 'high_impact'],
    ['git', ['branch', '-D', 'x'], 'high_impact'],
    ['git', ['-c', 'core.hooksPath=x', 'status'], 'high_impact'],
    ['npm', ['publish'], 'high_impact'],
    ['curl', ['https://example.com'], 'high_impact'],
    ['/usr/bin/rm', ['x'], 'high_impact'],
    ['C:\\Windows\\System32\\cmd.exe', ['/c', 'dir'], 'high_impact'],
    ['./script.sh', [], 'high_impact'],
  ] as const)('%s %j → %s', (program, args, expected) => {
    expect(commandCategory(program, args)).toBe(expected);
  });

  it('knows which commands need the network', () => {
    expect(needsNetwork('curl', ['https://x'])).toBe(true);
    expect(needsNetwork('git', ['push'])).toBe(true);
    expect(needsNetwork('npm', ['install'])).toBe(true);
    expect(needsNetwork('npm', ['test'])).toBe(false);
    expect(needsNetwork('git', ['status'])).toBe(false);
  });

  it('notices arguments that point outside the workspace', () => {
    expect(referencesOutside(['test', 'src/a.js'], '/home/u/p', false)).toBe(false);
    expect(referencesOutside(['../other'], '/home/u/p', false)).toBe(true);
    expect(referencesOutside(['--out=/etc/x'], '/home/u/p', false)).toBe(true);
    expect(referencesOutside(['~/.ssh/id_rsa'], '/home/u/p', false)).toBe(true);
    expect(referencesOutside(['C:\\Windows\\x'], 'C:\\Users\\u\\p', true)).toBe(true);
    expect(referencesOutside(['\\\\server\\share'], 'C:\\Users\\u\\p', true)).toBe(true);
    expect(referencesOutside(['src\\a.js'], 'C:\\Users\\u\\p', true)).toBe(false);
    // Regression (owner's Windows PC): a path from the drive's root, or relative to another drive, leaves the workspace.
    expect(referencesOutside(['--prefix', '/etc', 'test'], 'C:\\Users\\u\\p', true)).toBe(true);
    expect(referencesOutside(['\\Windows\\System32'], 'C:\\Users\\u\\p', true)).toBe(true);
    expect(referencesOutside(['D:secrets.txt'], 'C:\\Users\\u\\p', true)).toBe(true);
    expect(referencesOutside(['C:\\Users\\u\\p\\src\\a.js'], 'C:\\Users\\u\\p', true)).toBe(false);
    // Short Windows switches are not paths.
    expect(referencesOutside(['/s', '/q', 'build'], 'C:\\Users\\u\\p', true)).toBe(false);
  });

  it('runs a program in the workspace and returns what it printed', async () => {
    const w = ws({ 't.js': 'console.log("ran in", require("path").basename(process.cwd())); process.exit(process.env.OPENAI_API_KEY ? 9 : 0)' });
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    try {
      const out = await ok<{ exitCode: number; stdout: string }>('run_command', { program: 'node', args: ['t.js'] }, w);
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toContain('ran in');
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
    expect(await run('run_command', { program: 'node', args: ['t.js'], cwd: '..' }, w)).toMatchObject({ ok: false });
    expect(await run('run_command', { program: 'definitely-not-a-program-xyz' }, w)).toMatchObject({ ok: false });
  });
});

describe('git tools', () => {
  // Regression: a filter driver in repository configuration ran a command during a "read" git call.
  it('refuses git when the repository configuration names a program, and never runs it', async () => {
    const w = ws({ 'a.txt': 'one\n' }, true);
    const marker = path.join(w.rootPath, '..', `executed-${Date.now()}`);
    appendFileSync(path.join(w.rootPath, '.git', 'config'), `[filter "x"]\n\tclean = touch ${JSON.stringify(marker)}; cat\n`);
    writeFileSync(path.join(w.rootPath, '.gitattributes'), '*.txt filter=x\n');
    writeFileSync(path.join(w.rootPath, 'a.txt'), 'changed\n');
    for (const tool of ['git_status', 'git_diff', 'git_log']) {
      expect(await run(tool, {}, w)).toMatchObject({ ok: false });
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses writes that would plant git configuration (commondir, .git file, alternates)', async () => {
    const w = ws({ 'a.txt': 'one\n' }, true);
    for (const p of ['.git/commondir', '.git/objects/info/alternates', '.git/info/attributes', 'sub/.git', '.GIT/config']) {
      expect(await run('fs_write', { path: p, content: 'x' }, w)).toMatchObject({ ok: false });
    }
  });

  it('reads status, history, diff and branches', async () => {
    const w = ws({ 'a.txt': 'one\n', 'b.txt': 'two\n' }, true);
    writeFileSync(path.join(w.rootPath, 'a.txt'), 'ONE\n');
    writeFileSync(path.join(w.rootPath, 'new.txt'), 'n\n');
    const status = await ok<{ modified: string[]; untracked: string[]; clean: boolean }>('git_status', {}, w);
    expect(status.clean).toBe(false);
    expect(status.modified).toContain('a.txt');
    expect(status.untracked).toContain('new.txt');
    expect((await ok<{ commits: unknown[] }>('git_log', {}, w)).commits).toHaveLength(1);
    expect((await ok<{ diff: string }>('git_diff', {}, w)).diff).toContain('+ONE');
    expect(await ok('git_branches', {}, w)).toMatchObject({ current: 'main' });
  });

  it('commits only what was staged by name and leaves unrelated changes alone', async () => {
    const w = ws({ 'a.txt': 'one\n', 'b.txt': 'two\n' }, true);
    writeFileSync(path.join(w.rootPath, 'a.txt'), 'ONE\n');
    writeFileSync(path.join(w.rootPath, 'b.txt'), 'the user is still working on this\n');
    expect(await run('git_commit', { message: 'nothing staged' }, w)).toMatchObject({ ok: false });
    await ok('git_stage', { paths: ['a.txt'] }, w);
    const commit = await ok<{ hash: string; files: string[] }>('git_commit', { message: 'Fix a' }, w);
    expect(commit.files).toEqual(['a.txt']);
    expect(git(w.rootPath, 'status', '--porcelain').trim()).toBe('M b.txt');
    expect(readFileSync(path.join(w.rootPath, 'b.txt'), 'utf8')).toBe('the user is still working on this\n');
  });

  it('refuses to stage credential files and to commit a secret', async () => {
    const w = ws({ 'a.txt': 'one\n' }, true);
    writeFileSync(path.join(w.rootPath, '.env'), 'API_KEY=x\n');
    expect(await run('git_stage', { paths: ['.env'] }, w)).toMatchObject({ ok: false });
    writeFileSync(path.join(w.rootPath, 'config.js'), 'const key = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD";\n');
    await ok('git_stage', { paths: ['config.js'] }, w);
    const r = await run('git_commit', { message: 'Add config' }, w);
    expect(r).toMatchObject({ ok: false });
    expect(git(w.rootPath, 'log', '--oneline').trim().split('\n')).toHaveLength(1);
  });

  it('does not run repository hooks', async () => {
    const w = ws({ 'a.txt': 'one\n' }, true);
    const marker = path.join(w.rootPath, 'hook-ran');
    writeFileSync(path.join(w.rootPath, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    writeFileSync(path.join(w.rootPath, 'a.txt'), 'two\n');
    await ok('git_stage', { paths: ['a.txt'] }, w);
    await ok('git_commit', { message: 'Change a' }, w);
    expect(existsSync(marker)).toBe(false);
  });

  it('creates a branch and refuses option-like names; push is high impact and needs the network', async () => {
    const w = ws({ 'a.txt': 'one\n' }, true);
    expect(await ok('git_create_branch', { name: 'fix/price' }, w)).toMatchObject({ branch: 'fix/price' });
    expect(registry.validate('git_create_branch', { name: '--force' }).ok).toBe(false);
    expect(registry.validate('git_push', { branch: '-f' }).ok).toBe(false);
    const push = registry.get('git_push')!;
    expect(categoryOf(push, { remote: 'origin', branch: 'main' }, ctxOf(w))).toBe('high_impact');
    expect(push.network).toBe(true);
  });

  it('refuses a repository whose root is outside the workspace', async () => {
    const repo = tempRepo({ 'sub/a.txt': 'x\n' });
    cleanups.push(repo.cleanup);
    const r = await run('git_status', {}, workspaceOf(path.join(repo.root, 'sub')));
    expect(r.ok).toBe(false);
  });
});

describe('tool registry', () => {
  it('rejects unknown tools and malformed arguments without running anything', () => {
    expect(registry.validate('rm_rf', {})).toMatchObject({ ok: false, code: 'unknown_tool' });
    expect(registry.validate(undefined, {})).toMatchObject({ ok: false, code: 'unknown_tool' });
    expect(registry.validate('fs_read', {})).toMatchObject({ ok: false, code: 'invalid_arguments' });
    expect(registry.validate('fs_read', { path: 'a', extra: true })).toMatchObject({ ok: false, code: 'invalid_arguments' });
    expect(registry.validate('fs_read', { path: 42 })).toMatchObject({ ok: false, code: 'invalid_arguments' });
    expect(registry.validate('run_command', { program: 'a\nb' })).toMatchObject({ ok: false });
    expect(registry.validate('fs_read', 'not an object')).toMatchObject({ ok: false });
  });

  it('describes every tool with a schema, a category, platforms and a timeout', () => {
    const defs = registry.definitions('all', 'win32');
    expect(defs.length).toBeGreaterThanOrEqual(25);
    for (const d of defs) expect(d.parameters).toMatchObject({ type: 'object' });
    for (const t of registry.list()) {
      expect(t.timeoutMs).toBeGreaterThan(0);
      expect(t.platforms).toEqual(expect.arrayContaining(['win32', 'linux', 'darwin']));
      expect(t.description.length).toBeGreaterThan(20);
    }
    expect(registry.definitions(new Set(['fs_read']), 'linux').map((d) => d.name)).toEqual(['fs_read']);
  });

  it('enforces the timeout, the output schema and cancellation, and never throws', async () => {
    const r = new ToolRegistry();
    const base = { name: 'x', description: 'x', input: z.object({}), category: 'read' as const, sideEffect: 'none' as const, platforms: ['linux', 'win32', 'darwin'] as const, network: false, resources: { cpu: 'low' as const }, needsWorkspace: false, onError: 'report' as const };
    const slow: AnyTool = { ...base, id: 'slow', output: z.object({}), timeoutMs: 50, run: () => new Promise(() => {}) };
    const wrong: AnyTool = { ...base, id: 'wrong', output: z.object({ n: z.number() }), timeoutMs: 1000, run: async () => ({ n: 'no' }) };
    const throws: AnyTool = { ...base, id: 'throws', output: z.object({}), timeoutMs: 1000, run: async () => { throw new Error('boom'); } };
    expect(await r.execute(slow, {}, ctxOf())).toMatchObject({ ok: false, code: 'timeout' });
    expect(await r.execute(wrong, {}, ctxOf())).toMatchObject({ ok: false, code: 'invalid_output' });
    expect(await r.execute(throws, {}, ctxOf())).toMatchObject({ ok: false, message: 'boom' });
    const controller = new AbortController();
    const pending = r.execute({ ...slow, timeoutMs: 10_000 }, {}, ctxOf(undefined, { signal: controller.signal }));
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, code: 'cancelled' });
    expect(() => r.register({ ...slow, id: 'Bad Id' })).toThrow();
  });

  it('bounds what a model is given and says so', () => {
    const big = 'x'.repeat(50_000);
    const rendered = renderResultForModel(big, 1000);
    expect(rendered.length).toBeLessThan(1100);
    expect(rendered).toContain('characters left out');
    expect(renderResultForModel({ a: 1 })).toContain('"a": 1');
  });
});
