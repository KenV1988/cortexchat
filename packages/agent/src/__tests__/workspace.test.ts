import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkPathLexically, checkWorkspaceRootLexically, isProtectedPath, resolveInWorkspace, validateWorkspaceRoot } from '../workspace.js';
import { canLinkFiles, DIR_LINK, tempDir, workspaceOf } from './helpers.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
function dir(files: Record<string, string> = {}) {
  const d = tempDir(files);
  cleanups.push(d.cleanup);
  return d.root;
}

describe('lexical path check, POSIX', () => {
  const root = '/home/u/project';
  const check = (p: string) => checkPathLexically(root, p, { windows: false });

  it('accepts paths inside the workspace', () => {
    expect(check('src/a.ts')).toMatchObject({ ok: true, relative: 'src/a.ts' });
    expect(check('./src/../src/a.ts')).toMatchObject({ ok: true, relative: 'src/a.ts' });
    expect(check('/home/u/project/src/a.ts')).toMatchObject({ ok: true });
    expect(check('.')).toMatchObject({ ok: true });
  });

  it.each([
    ['../other/file', 'outside_workspace'],
    ['src/../../../etc/passwd', 'outside_workspace'],
    ['/etc/passwd', 'outside_workspace'],
    ['/home/u/project-evil/x', 'outside_workspace'],
    ['a\0b', 'null_byte'],
    ['', 'empty'],
    ['.env', 'protected_file'],
    ['config/.env.production', 'protected_file'],
    ['.ssh/id_rsa', 'protected_file'],
    ['.git/config', 'protected_file'],
    ['.git/hooks/pre-commit', 'protected_file'],
    ['keys/server.pem', 'protected_file'],
  ])('refuses %s (%s)', (p, reason) => {
    expect(check(p)).toEqual({ ok: false, reason });
  });
});

describe('lexical path check, Windows rules (tested on any machine)', () => {
  const root = 'C:\\Users\\u\\project';
  const check = (p: string) => checkPathLexically(root, p, { windows: true });

  it('accepts paths inside the workspace, in either slash style and any letter case', () => {
    expect(check('src\\a.ts')).toMatchObject({ ok: true });
    expect(check('src/a.ts')).toMatchObject({ ok: true });
    expect(check('c:\\users\\U\\PROJECT\\src\\a.ts')).toMatchObject({ ok: true });
    // Regression (owner's Windows PC): git prints its top folder with forward slashes; that is the same drive.
    expect(check('C:/Users/u/project/src/a.ts')).toMatchObject({ ok: true });
    expect(check('D:/data/x')).toEqual({ ok: false, reason: 'other_drive' });
  });

  it.each([
    ['..\\other\\file', 'outside_workspace'],
    ['src\\..\\..\\..\\Windows\\win.ini', 'outside_workspace'],
    ['C:\\Windows\\System32\\drivers\\etc\\hosts', 'outside_workspace'],
    ['C:\\Users\\u\\project2\\x', 'outside_workspace'],
    ['D:\\data\\x', 'other_drive'],
    ['D:x', 'drive_relative'],
    ['C:x', 'drive_relative'],
    ['\\\\server\\share\\x', 'unc_path'],
    ['//server/share/x', 'unc_path'],
    ['\\\\?\\C:\\Windows', 'device_path'],
    ['\\\\.\\PhysicalDrive0', 'device_path'],
    ['notes.txt:secret', 'alternate_stream'],
    ['src\\a.ts::$DATA', 'alternate_stream'],
    ['CON', 'reserved_name'],
    ['src\\nul.txt', 'reserved_name'],
    ['src\\file. ', 'reserved_name'],
    ['.ENV', 'protected_file'],
    ['.git\\config', 'protected_file'],
  ])('refuses %s (%s)', (p, reason) => {
    expect(check(p)).toEqual({ ok: false, reason });
  });
});

describe('protected files', () => {
  it('covers credential files and git internals that decide what runs', () => {
    for (const p of ['.env', '.env.local', 'id_rsa', 'a/id_ed25519', 'x.pem', 'x.key', '.npmrc', '.aws/credentials', '.git/config', '.git/hooks/post-merge']) expect(isProtectedPath(p), p).toBe(true);
    for (const p of ['src/env.ts', '.env.example', 'README.md', '.gitignore', 'keyboard.ts', 'src/keys.ts']) expect(isProtectedPath(p), p).toBe(false);
  });
});

describe('real path check', () => {
  it('resolves a path inside the workspace', async () => {
    const root = dir({ 'src/a.txt': 'x' });
    const r = await resolveInWorkspace(workspaceOf(root), 'src/a.txt');
    expect(r.absolute).toBe(path.join(root, 'src', 'a.txt'));
    expect(r.relative).toBe('src/a.txt');
  });

  it.skipIf(!canLinkFiles)('refuses a symbolic link to a file that leaves the workspace', async () => {
    const outside = dir({ 'secret.txt': 'top secret' });
    const root = dir({ 'a.txt': 'x' });
    symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    await expect(resolveInWorkspace(workspaceOf(root), 'link.txt')).rejects.toMatchObject({ code: 'link_escape' });
  });

  it('refuses a directory link that leaves the workspace (a junction on Windows)', async () => {
    const outside = dir({ 'secret.txt': 'top secret' });
    const root = dir({ 'a.txt': 'x' });
    symlinkSync(outside, path.join(root, 'linkdir'), DIR_LINK);
    await expect(resolveInWorkspace(workspaceOf(root), 'linkdir/secret.txt')).rejects.toMatchObject({ code: 'link_escape' });
    // A file that does not exist yet, under a linked directory, is refused too.
    await expect(resolveInWorkspace(workspaceOf(root), 'linkdir/new.txt')).rejects.toMatchObject({ code: 'link_escape' });
  });

  it.skipIf(!canLinkFiles)('refuses a link inside the workspace that points at a protected file', async () => {
    const root = dir({ '.env': 'KEY=1', 'a.txt': 'x' });
    symlinkSync(path.join(root, '.env'), path.join(root, 'innocent.txt'));
    await expect(resolveInWorkspace(workspaceOf(root), 'innocent.txt')).rejects.toMatchObject({ code: 'protected_file' });
  });

  it('allows a link that stays inside', async () => {
    const root = dir({ 'real/a.txt': 'x' });
    symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), DIR_LINK);
    const r = await resolveInWorkspace(workspaceOf(root), 'alias/a.txt');
    expect(r.relative).toBe('real/a.txt');
  });
});

describe('choosing a workspace root', () => {
  it('refuses roots that would expose too much, on Windows rules', () => {
    const home = 'C:\\Users\\u';
    const check = (p: string) => checkWorkspaceRootLexically(p, { windows: true, home });
    expect(check('C:\\')).toBe('filesystem_root');
    expect(check('C:\\Users\\u')).toBe('home_directory');
    expect(check('C:\\Users')).toBe('home_directory');
    expect(check('C:\\Windows\\System32')).toBe('system_directory');
    expect(check('C:\\Program Files\\App')).toBe('system_directory');
    expect(check('C:\\Users\\u\\.ssh')).toBe('credential_directory');
    expect(check('C:\\Users\\u\\AppData\\Roaming\\x')).toBeDefined();
    expect(check('\\\\server\\share')).toBe('network_path');
    expect(check('projects\\x')).toBe('not_absolute');
    expect(check('C:\\Users\\u\\projects\\shop')).toBeUndefined();
    expect(check('D:\\work\\shop')).toBeUndefined();
  });

  it('refuses roots that would expose too much, on POSIX rules', () => {
    const check = (p: string) => checkWorkspaceRootLexically(p, { windows: false, home: '/home/u' });
    expect(check('/')).toBe('filesystem_root');
    expect(check('/home/u')).toBe('home_directory');
    expect(check('/home')).toBe('home_directory');
    expect(check('/etc')).toBe('system_directory');
    expect(check('/usr/lib/x')).toBe('system_directory');
    expect(check('/home/u/.ssh')).toBe('credential_directory');
    expect(check('/home/u/.config/gcloud')).toBe('credential_directory');
    expect(check('/home/u/projects/shop')).toBeUndefined();
  });

  it('refuses the application data directory and anything inside it', () => {
    expect(checkWorkspaceRootLexically('/home/u/app/data', { windows: false, home: '/home/u', protectedDirs: ['/home/u/app/data'] })).toBe('application_data');
    expect(checkWorkspaceRootLexically('/home/u/app', { windows: false, home: '/home/u', protectedDirs: ['/home/u/app/data'] })).toBe('application_data');
  });

  it('accepts a real directory and returns its canonical path', async () => {
    const root = dir({ 'a.txt': 'x' });
    expect(await validateWorkspaceRoot(root)).toEqual({ ok: true, rootPath: root });
  });

  it('refuses a file, a missing directory and the home directory', async () => {
    const root = dir({ 'a.txt': 'x' });
    expect(await validateWorkspaceRoot(path.join(root, 'a.txt'))).toMatchObject({ ok: false, reason: 'not_directory' });
    expect(await validateWorkspaceRoot(path.join(root, 'missing'))).toMatchObject({ ok: false, reason: 'not_found' });
    expect(await validateWorkspaceRoot(os.homedir())).toMatchObject({ ok: false });
  });

  it('judges a linked root by where it really points', async () => {
    const root = dir();
    mkdirSync(path.join(root, 'real'));
    writeFileSync(path.join(root, 'real', 'a.txt'), 'x');
    symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), DIR_LINK);
    expect(await validateWorkspaceRoot(path.join(root, 'alias'))).toEqual({ ok: true, rootPath: path.join(root, 'real') });
  });
});

describe('git configuration files are protected', () => {
  it('treats every path through a .git segment as protected', async () => {
    const { isProtectedPath } = await import('../workspace.js');
    for (const p of ['.git/config', '.git/commondir', '.git/objects/info/alternates', 'sub/.git', 'sub/.git/config', '.GIT\\info\\attributes']) expect(isProtectedPath(p)).toBe(true);
    for (const p of ['.gitignore', '.gitattributes', 'src/git.ts', 'docs/.github/x.md']) expect(isProtectedPath(p)).toBe(false);
  });
});

describe('dangerous repository git configuration', () => {
  it('names keys that start programs and ignores ordinary settings', async () => {
    const { dangerousConfigKeys } = await import('../tools/git.js');
    const listing = ['core.bare\nfalse', 'filter.x.clean\ntouch y', 'diff.pdf.textconv\nfoo', 'remote.origin.url\nhttps://e.example/r.git', 'remote.origin.receivepack\nsh -c x', 'gpg.ssh.program\nx', 'user.name\nA'].join('\0') + '\0';
    expect(dangerousConfigKeys(listing).sort()).toEqual(['diff.pdf.textconv', 'filter.x.clean', 'gpg.ssh.program', 'remote.origin.receivepack']);
  });
});
