import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutionRouter, LinuxNetworkIsolatedBackend, LocalProcessBackend, isolationRequirement, type IsolationPolicy } from '../execution.js';
import { BwrapBackend, ContainerBackend, detectWindowsMechanisms, sandboxEnvironment, toolDirectories, withRunTemp, type ExecutionSpec, type FullBackend } from '../isolation.js';
import { filterEnvironment, runProcess, type RunResult } from '../process.js';
import { ToolError } from '../types.js';

const ok: RunResult = { exitCode: 0, signal: null, stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false, timedOut: false, durationMs: 1 };
const spec = (over: Partial<ExecutionSpec> = {}): ExecutionSpec => ({ program: 'node', args: ['-e', '1'], workspaceRoot: '/work/ws', cwd: '/work/ws/sub', readOnly: false, network: false, timeoutMs: 5_000, memoryMb: 512, ...over });

/** A full backend that records what it was asked to run. */
function fakeFull(available = true): FullBackend & { specs: ExecutionSpec[] } {
  const specs: ExecutionSpec[] = [];
  return {
    id: 'bwrap',
    label: 'fake',
    boundary: 'namespace',
    controls: { filesystem: true, network: true, memory: false, processTree: true, credentials: true },
    specs,
    probe: async () => (available ? { ok: true } : { ok: false, reason: 'fake backend is missing' }),
    run: async (s) => {
      specs.push(s);
      return ok;
    },
  };
}
const noNet = () => new LinuxNetworkIsolatedBackend('win32');
function router(full: FullBackend[], policy: IsolationPolicy = 'auto'): ExecutionRouter {
  return new ExecutionRouter(new LocalProcessBackend(), noNet(), { full, policy: () => policy });
}

describe('environment and credentials', () => {
  const source = { PATH: '/usr/bin', HOME: '/home/u', LANG: 'et_EE.UTF-8', OPENAI_API_KEY: 'sk-x', GITHUB_TOKEN: 'ghp', AWS_SECRET_ACCESS_KEY: 'a', HTTPS_PROXY: 'http://user:pw@proxy', CORTEXCHAT_ACCESS_PASSWORD: 'pw', SSH_AUTH_SOCK: '/tmp/agent', NODE_OPTIONS: '--inspect' };

  it('an ordinary process inherits only allow-listed variables and nothing that names a secret', () => {
    const env = filterEnvironment(source);
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/u', LANG: 'et_EE.UTF-8' });
  });

  it('an isolated process gets no host PATH or HOME, no proxy credentials and no secret passed as an extra', () => {
    const env = sandboxEnvironment({ GIT_TERMINAL_PROMPT: '0', MY_API_KEY: 'x', HTTP_PROXY: 'http://u:p@h' }, source);
    expect(env).toEqual({ LANG: 'et_EE.UTF-8', GIT_TERMINAL_PROMPT: '0' });
  });
});

describe('bubblewrap command line', () => {
  const backend = new BwrapBackend('linux');
  const args = backend.commandLine(spec(), '/tmp/run-1');
  const joined = args.join(' ');

  it('removes the network, hides the home directory and binds only the workspace read-write', () => {
    expect(args).toContain('--unshare-net');
    expect(args).toContain('--unshare-pid');
    expect(args).toContain('--die-with-parent');
    expect(args).toContain('--clearenv');
    expect(joined).toContain('--bind /work/ws /work/ws --chdir /work/ws/sub');
    expect(joined).toContain('--bind /tmp/run-1 /tmp');
    expect(joined).toContain('--tmpfs /home');
    // Every other bind is read-only.
    const writable = args.map((a, i) => (a === '--bind' ? args[i + 1] : undefined)).filter(Boolean);
    expect(writable).toEqual(['/tmp/run-1', '/work/ws']);
    expect(joined).not.toContain(os.homedir() === '/' ? '\u0000' : `--ro-bind-try ${os.homedir()} `);
    expect(joined).not.toMatch(/--(ro-)?bind(-try)? \/ \//);
  });

  it('a read-only workspace is bound read-only; the network is kept only when the run needs it', () => {
    expect(backend.commandLine(spec({ readOnly: true }), '/t').join(' ')).toContain('--ro-bind /work/ws /work/ws');
    const online = backend.commandLine(spec({ network: true }), '/t');
    expect(online).not.toContain('--unshare-net');
    expect(online.join(' ')).toContain('/etc/resolv.conf');
    expect(joined).not.toContain('/etc/resolv.conf');
  });

  it('the program and its arguments follow "--" unchanged, as an array', () => {
    const a = backend.commandLine(spec({ args: ['-e', 'a b; rm -rf "$HOME"'] }), '/t');
    expect(a.slice(a.indexOf('--') + 1)).toEqual(['node', '-e', 'a b; rm -rf "$HOME"']);
  });

  it('refuses a working directory outside the workspace', () => {
    expect(() => backend.commandLine(spec({ cwd: '/work/other' }), '/t')).toThrow(ToolError);
  });

  it('never exposes a whole home directory to make a tool visible', () => {
    for (const dir of toolDirectories(process.execPath, '/work/ws')) {
      expect(dir).not.toBe(os.homedir());
      expect(dir).not.toBe('/');
    }
  });

  it('reports itself unavailable off Linux and when the binary is missing', async () => {
    expect(await new BwrapBackend('win32').probe()).toMatchObject({ ok: false });
    expect(await new BwrapBackend('linux', runProcess, 'cortexchat-no-such-bwrap').probe()).toMatchObject({ ok: false, reason: expect.stringContaining('not installed') });
  });
});

describe('container command line', () => {
  const backend = new ContainerBackend('img:1', ['docker'], runProcess, 'linux');
  const args = backend.commandLine(spec(), 'cortexchat-run-x');
  const joined = args.join(' ');

  it('no network, read-only root, memory and process limits, no capabilities, never pulls', () => {
    expect(joined).toContain('--network none');
    expect(joined).toContain('--read-only');
    expect(joined).toContain('--memory 512m --memory-swap 512m');
    expect(joined).toContain('--pids-limit 512');
    expect(joined).toContain('--cap-drop ALL');
    expect(joined).toContain('--security-opt no-new-privileges');
    expect(joined).toContain('--pull never');
    expect(joined).toContain('--rm');
    expect(joined).toContain('type=bind,source=/work/ws,target=/workspace --workdir /workspace/sub');
    expect(args.filter((a) => a === '--mount' || a === '-v' || a === '--volume')).toHaveLength(1);
    expect(args.slice(args.indexOf('img:1'))).toEqual(['img:1', 'node', '-e', '1']);
  });

  it('passes on no host variable that names a secret', () => {
    const envs = args.map((a, i) => (a === '--env' ? args[i + 1]! : '')).filter(Boolean);
    expect(envs.every((e) => !/(KEY|TOKEN|SECRET|PASSWORD|PROXY)/i.test(e.split('=')[0]!))).toBe(true);
    expect(envs).toContain('HOME=/tmp');
  });

  it('a missing image is reported, and nothing is pulled', async () => {
    const calls: string[][] = [];
    const runner = (async (_p: string, a: readonly string[]) => {
      calls.push([...a]);
      return a[0] === 'version' ? ok : { ...ok, exitCode: 1 };
    }) as typeof runProcess;
    const c = new ContainerBackend('img:1', ['docker'], runner, 'linux');
    expect(await c.probe()).toMatchObject({ ok: false, reason: expect.stringContaining('does not download') });
    expect(await c.imageMissing()).toBe(true);
    expect(calls.some((a) => a.includes('pull'))).toBe(false);
    await expect(c.run(spec())).rejects.toMatchObject({ code: 'isolation_unavailable' });
  });

  it('removes the container by name after the run, even when the run fails', async () => {
    const calls: string[][] = [];
    const runner = (async (_p: string, a: readonly string[]) => {
      calls.push([...a]);
      if (a[0] === 'run' && a.includes('--name')) throw new ToolError('boom', 'spawn_failed');
      return ok;
    }) as typeof runProcess;
    const c = new ContainerBackend('img:1', ['docker'], runner, 'linux');
    await expect(c.run(spec())).rejects.toThrow('boom');
    const last = calls.at(-1)!;
    expect(last.slice(0, 2)).toEqual(['rm', '--force']);
    expect(last[2]).toMatch(/^cortexchat-run-[0-9a-f]{12}$/);
  });
});

describe('policy: fail closed, never downgrade', () => {
  it('requirement comes from the task state and the user policy only', () => {
    expect(isolationRequirement({ offline: false, tainted: false }, 'auto')).toBe('none');
    expect(isolationRequirement({ offline: false, tainted: true }, 'auto')).toBe('network');
    expect(isolationRequirement({ offline: true, tainted: false }, 'approval_only')).toBe('network');
    expect(isolationRequirement({ offline: false, tainted: true }, 'approval_only')).toBe('none');
    expect(isolationRequirement({ offline: false, tainted: false }, 'always')).toBe('workspace');
  });

  it('no backend: a tainted task cannot start a program, and the refusal names what is missing', async () => {
    const r = router([fakeFull(false)]);
    await r.probe();
    const marker = path.join(os.tmpdir(), `cortexchat-must-not-exist-${process.pid}`);
    await expect(r.run(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`], { cwd: os.tmpdir(), timeoutMs: 5_000 }, { offline: false, tainted: true, needsNetwork: false, workspaceRoot: os.tmpdir() })).rejects.toMatchObject({
      code: 'isolation_unavailable',
      message: expect.stringMatching(/start a program without network access.*fake backend is missing.*not run unprotected/s),
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('"always" refuses an untainted program too when the workspace cannot be confined', async () => {
    const r = router([], 'always');
    await r.probe();
    expect(r.choose({ offline: false, tainted: false, needsNetwork: false, workspaceRoot: '/w' })).toMatchObject({ code: 'isolation_unavailable', refused: expect.stringContaining('confine a program to the workspace') });
  });

  it('an untainted task keeps running as an ordinary process, reported as not isolated', async () => {
    const r = router([]);
    const result = await r.run(process.execPath, ['-e', 'console.log(1)'], { cwd: os.tmpdir(), timeoutMs: 10_000 }, { offline: false, tainted: false, needsNetwork: false });
    expect(result).toMatchObject({ backend: 'local_process', networkIsolated: false, filesystemIsolated: false, exitCode: 0 });
  });

  it('"approval_only" is an explicit choice: tainted programs run unisolated, offline still refuses', async () => {
    const r = router([], 'approval_only');
    await r.probe();
    expect(r.choose({ offline: false, tainted: true, needsNetwork: false })).toMatchObject({ backend: { id: 'local_process' } });
    expect(r.choose({ offline: true, tainted: false, needsNetwork: false })).toMatchObject({ code: 'offline_no_isolation' });
  });

  it('with a full backend a tainted program is confined to the workspace, with the network off unless the operation needs it', async () => {
    const full = fakeFull();
    const r = router([full]);
    const a = await r.run('node', ['x'], { cwd: '/w/sub', timeoutMs: 1000 }, { offline: false, tainted: true, needsNetwork: false, workspaceRoot: '/w', readOnly: true });
    expect(a).toMatchObject({ backend: 'bwrap', networkIsolated: true, filesystemIsolated: true });
    await r.run('npm', ['install'], { cwd: '/w', timeoutMs: 1000 }, { offline: false, tainted: true, needsNetwork: true, workspaceRoot: '/w' });
    expect(full.specs.map((s) => [s.workspaceRoot, s.cwd, s.readOnly, s.network])).toEqual([['/w', '/w/sub', true, false], ['/w', '/w', false, true]]);
    // Offline never gets the network, whatever the operation.
    expect(r.choose({ offline: true, tainted: false, needsNetwork: true, workspaceRoot: '/w' })).toMatchObject({ code: 'offline' });
    await r.run('node', ['x'], { cwd: '/w', timeoutMs: 1000 }, { offline: true, tainted: false, needsNetwork: false, workspaceRoot: '/w' });
    expect(full.specs.at(-1)!.network).toBe(false);
  });

  it('a tainted operation that needs the network is refused without workspace confinement', async () => {
    const r = router([]);
    await r.probe();
    expect(r.choose({ offline: false, tainted: true, needsNetwork: true, workspaceRoot: '/w' })).toMatchObject({ code: 'isolation_unavailable' });
  });

  it('the status says only what was probed', async () => {
    const none = router([fakeFull(false)]);
    await none.probe();
    const s = none.status();
    expect(s.active).toBeNull();
    expect(s.controls.filesystem.enforced).toBe(false);
    expect(s.controls.network.enforced).toBe(false);
    expect(s.controls.memory.enforced).toBe(false);
    expect(s.controls.processTree.enforced).toBe(true);
    expect(s.summary).toContain('NOT isolated');
    expect(s.backends.find((b) => b.id === 'local_process')).toMatchObject({ boundary: 'none', isolates: { filesystem: false, network: false } });
    const some = router([fakeFull()]);
    await some.probe();
    expect(some.status()).toMatchObject({ active: 'bwrap', controls: { filesystem: { enforced: true }, network: { enforced: true }, memory: { enforced: false } } });
    expect(some.status().summary).toContain('not a virtual machine');
  });

  it('Windows mechanisms are detected but never offered as isolation', async () => {
    const found = await detectWindowsMechanisms('win32', (async () => ok) as typeof runProcess, { SystemRoot: '/nonexistent' });
    expect(found.map((b) => [b.id, b.state])).toEqual([['wsl', 'not_implemented'], ['windows_sandbox', 'not_implemented']]);
    expect(found.every((b) => Object.values(b.isolates).every((v) => v === false))).toBe(true);
    expect(await detectWindowsMechanisms('linux')).toEqual([]);
  });
});

describe('resource control on every run', () => {
  it('a time limit ends the whole process tree', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cortexchat-tree-'));
    const pidFile = path.join(dir, 'grandchild.pid');
    // A parent that starts a long-lived grandchild and then waits.
    const script = `const {spawn}=require('child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000)`;
    const result = await runProcess(process.execPath, ['-e', script], { cwd: dir, timeoutMs: 1_500 });
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 300));
    // Gone, or killed and not yet collected by the system (a zombie holds no resources and runs nothing).
    let state = 'gone';
    try {
      process.kill(pid, 0);
      state = process.platform === 'linux' ? (/^State:\s+(\S)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 'gone') : 'alive';
    } catch {
      state = 'gone';
    }
    expect(['gone', 'Z']).toContain(state);
    rmSync(dir, { recursive: true, force: true });
  });

  it('each run gets its own temporary directory, removed afterwards — also after a failure', async () => {
    const r = router([]);
    const result = await r.run(process.execPath, ['-e', "const fs=require('fs');fs.writeFileSync(process.env.TMPDIR+'/left.txt','x');console.log(process.env.TMPDIR)"], { cwd: os.tmpdir(), timeoutMs: 10_000 }, { offline: false, tainted: false, needsNetwork: false });
    const used = result.stdout.trim();
    expect(path.basename(used)).toMatch(/^cortexchat-run-/);
    expect(existsSync(used)).toBe(false);
    // The directory is removed when the run throws, too.
    let seen = '';
    await expect(withRunTemp(async (dir) => {
      seen = dir;
      writeFileSync(path.join(dir, 'x'), 'x');
      throw new Error('failed run');
    })).rejects.toThrow('failed run');
    expect(seen).not.toBe('');
    expect(existsSync(seen)).toBe(false);
  });
});

/**
 * Real isolation, run only where a backend actually works on this machine.
 * Where none does, the tests are skipped by name so the report says so.
 */
describe('real isolation on this machine', async () => {
  const backends: FullBackend[] = [new BwrapBackend(), new ContainerBackend()];
  const usable: FullBackend[] = [];
  for (const b of backends) if ((await b.probe()).ok) usable.push(b);

  let server: http.Server;
  let port = 0;
  let hits = 0;
  beforeAll(async () => {
    server = http.createServer((_q, res) => {
      hits += 1;
      res.end('reached');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());

  for (const b of backends) {
    const run = usable.includes(b) ? it : it.skip;
    run(`${b.id}: a file outside the workspace is unreachable, the workspace is writable, the network is gone`, async () => {
      const ws = mkdtempSync(path.join(os.tmpdir(), 'cortexchat-iso-ws-'));
      const outside = mkdtempSync(path.join(os.tmpdir(), 'cortexchat-iso-out-'));
      writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
      const script = `const fs=require('fs');let leaked='no';try{leaked=fs.readFileSync(${JSON.stringify(path.join(outside, 'secret.txt'))},'utf8')}catch{}fs.writeFileSync('made.txt','ok');fetch('http://127.0.0.1:${port}/').then(()=>console.log('leaked='+leaked+' net=yes'),()=>console.log('leaked='+leaked+' net=no'))`;
      const before = hits;
      const result = await b.run({ program: 'node', args: ['-e', script], workspaceRoot: ws, cwd: ws, readOnly: false, network: false, timeoutMs: 60_000, memoryMb: 512 });
      expect(result.stdout).toContain('leaked=no net=no');
      expect(hits).toBe(before);
      expect(existsSync(path.join(ws, 'made.txt'))).toBe(true);
      rmSync(ws, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    });
  }
});
