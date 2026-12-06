import { afterEach, describe, expect, it } from 'vitest';
import { pairDevice, RemoteDevice, RemoteRequestError, RemoteSession } from '../client.js';
import { RemoteHost, type DispatchContext } from '../host.js';
import { generateStaticKeypair, randomBytes, type StaticKeypair } from '../keys.js';
import { SESSION_LIMITS, RELAY_LIMITS } from '../limits.js';
import { RemoteError } from '../messages.js';
import { decodeOffer, encodeOffer, PairingRegistry } from '../pairing.js';
import { startRelay, type RunningRelay } from '../relay.js';

/*
 * The whole protocol on this computer: a relay on loopback, the PC
 * connector and simulated devices. Synthetic data only; no application,
 * database or model is involved.
 */

const SECRET_TEXT = 'Synthetic-Plaintext-Marker-4417';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await wait(10);
  }
}

interface Device {
  deviceId: string;
  revoked: boolean;
}

interface Rig {
  relay: RunningRelay;
  host: RemoteHost;
  pcKeys: StaticKeypair;
  rendezvousId: Buffer;
  registry: PairingRegistry;
  devices: Map<string, Device>;
  relayLog: string[];
  hostLog: string[];
  aborted: string[];
  autoApprove: boolean;
}

const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) {
    rig.host.stop();
    await rig.relay.close();
  }
});

async function makeRig(options: { limits?: Partial<typeof SESSION_LIMITS>; ttlMs?: number; port?: number } = {}): Promise<Rig> {
  const relayLog: string[] = [];
  const relay = await startRelay({ port: options.port ?? 0, log: (e, f) => relayLog.push(JSON.stringify({ e, ...f })) });
  const pcKeys = generateStaticKeypair();
  const rendezvousId = randomBytes(32);
  const devices = new Map<string, Device>();
  const hostLog: string[] = [];
  const aborted: string[] = [];
  const rig = { relay, pcKeys, rendezvousId, devices, relayLog, hostLog, aborted, autoApprove: true } as Rig;
  rig.registry = new PairingRegistry({ ...(options.ttlMs ? { ttlMs: options.ttlMs } : {}) });
  const approve = rig.registry.requestApproval.bind(rig.registry);
  rig.registry.requestApproval = (input) => {
    const promise = approve(input);
    // Simulates the owner pressing Approve at the PC after comparing the code.
    queueMicrotask(() => {
      const pending = rig.registry.pendingApproval();
      if (!pending) return;
      if (rig.autoApprove) rig.registry.approve(pending.id, (a) => {
        const id = `dev-${devices.size + 1}`;
        devices.set(a.deviceKey.toString('hex'), { deviceId: id, revoked: false });
        return id;
      });
      else rig.registry.refuse(pending.id);
    });
    return promise;
  };
  rig.host = new RemoteHost({
    relayUrl: relay.url,
    rendezvousId,
    keys: pcKeys,
    pairing: rig.registry,
    authorize: (key) => {
      const d = devices.get(key.toString('hex'));
      return d && !d.revoked ? { deviceId: d.deviceId } : null;
    },
    dispatch: async ({ op, args, signal, emit }: DispatchContext) => {
      if (op === 'echo') return args;
      if (op === 'stream') {
        const n = (args as { n: number }).n;
        for (let i = 0; i < n; i++) {
          await emit({ i, text: `${SECRET_TEXT}-${i}` });
          await wait(1);
        }
        return { done: n };
      }
      if (op === 'big') {
        const n = (args as { n: number }).n;
        for (let i = 0; i < n; i++) await emit({ i, data: 'x'.repeat(50_000) });
        return { done: n };
      }
      if (op === 'slow') {
        await new Promise((_, reject) => signal.addEventListener('abort', () => {
          aborted.push('slow');
          reject(signal.reason);
        }));
      }
      throw new RemoteError('unknown_operation');
    },
    log: (e, f) => hostLog.push(JSON.stringify({ e, ...f })),
    reconnect: { minMs: 20, maxMs: 100 },
    ...(options.limits ? { limits: options.limits } : {}),
  });
  rig.host.start();
  await until(() => rig.host.status().state === 'connected');
  rigs.push(rig);
  return rig;
}

function offerFor(rig: Rig) {
  const { secret, expiresAt } = rig.registry.createOffer();
  return decodeOffer(encodeOffer({ relayUrl: rig.relay.url, rendezvousId: rig.rendezvousId, pcPublicKey: rig.pcKeys.publicKey, secret, expiresAt }));
}

async function paired(rig: Rig, name = 'Phone') {
  const keys = generateStaticKeypair();
  const result = await pairDevice(offerFor(rig), keys, { name, kind: 'test' });
  return { keys, ...result, sessionOptions: { relayUrl: rig.relay.url, rendezvousId: rig.rendezvousId, pcPublicKey: rig.pcKeys.publicKey, deviceKeys: keys } };
}

describe('relay', () => {
  it('refuses to bind anything but loopback', async () => {
    await expect(startRelay({ host: '0.0.0.0' })).rejects.toThrow(/loopback/);
    await expect(startRelay({ host: '192.168.1.10' })).rejects.toThrow(/loopback/);
  });

  it('refuses devices while the PC is not connected, and unknown paths', async () => {
    const relay = await startRelay();
    try {
      await expect(RemoteSession.connect({ relayUrl: relay.url, rendezvousId: randomBytes(32), pcPublicKey: generateStaticKeypair().publicKey, deviceKeys: generateStaticKeypair() })).rejects.toThrow(/503/);
      const res = await fetch(`http://127.0.0.1:${relay.port}/anything`);
      expect(res.status).toBe(404);
    } finally {
      await relay.close();
    }
  });
});

describe('pairing', () => {
  it('pairs with the owner\'s approval; both sides show the same code; the device then talks over IK', async () => {
    const rig = await makeRig();
    let pcCode = '';
    const approve = rig.registry.requestApproval.bind(rig.registry);
    rig.registry.requestApproval = (input) => {
      pcCode = input.sas;
      return approve(input);
    };
    let deviceCode = '';
    const keys = generateStaticKeypair();
    const result = await pairDevice(offerFor(rig), keys, { name: 'Phone', kind: 'test', onSas: (c) => (deviceCode = c) });
    expect(result.deviceId).toBe('dev-1');
    expect(deviceCode).toMatch(/^\d{6}$/);
    expect(deviceCode).toBe(pcCode);
    const session = await RemoteSession.connect({ relayUrl: rig.relay.url, rendezvousId: rig.rendezvousId, pcPublicKey: rig.pcKeys.publicKey, deviceKeys: keys });
    expect(await session.request('echo', { hello: 1 })).toEqual({ hello: 1 });
    session.close();
  });

  it('a refused pairing creates no device', async () => {
    const rig = await makeRig();
    rig.autoApprove = false;
    await expect(pairDevice(offerFor(rig), generateStaticKeypair(), { name: 'X', kind: 'test' })).rejects.toThrow(/did not approve/);
    expect(rig.devices.size).toBe(0);
  });

  it('a pairing code works once (replay of the same code fails)', async () => {
    const rig = await makeRig();
    const offer = offerFor(rig);
    await pairDevice(offer, generateStaticKeypair(), { name: 'A', kind: 'test' });
    await expect(pairDevice(offer, generateStaticKeypair(), { name: 'B', kind: 'test' })).rejects.toThrow();
    expect(rig.devices.size).toBe(1);
  });

  it('two devices racing for one code: at most one is paired', async () => {
    const rig = await makeRig();
    const offer = offerFor(rig);
    const results = await Promise.allSettled([
      pairDevice(offer, generateStaticKeypair(), { name: 'A', kind: 'test' }),
      pairDevice(offer, generateStaticKeypair(), { name: 'B', kind: 'test' }),
      pairDevice(offer, generateStaticKeypair(), { name: 'C', kind: 'test' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rig.devices.size).toBe(1);
  });

  it('an expired code is refused by the PC (and by the device)', async () => {
    const rig = await makeRig({ ttlMs: 50 });
    const offer = offerFor(rig);
    await wait(80);
    await expect(pairDevice({ ...offer, expiresAt: Date.now() + 60_000 }, generateStaticKeypair(), { name: 'Late', kind: 'test' })).rejects.toThrow();
    await expect(pairDevice(offer, generateStaticKeypair(), { name: 'Late', kind: 'test' })).rejects.toThrow(/expired/);
    expect(rig.devices.size).toBe(0);
  });

  it('a wrong secret does not burn the code: the real device can still pair', async () => {
    const rig = await makeRig();
    const offer = offerFor(rig);
    await expect(pairDevice({ ...offer, secret: randomBytes(32) }, generateStaticKeypair(), { name: 'Guess', kind: 'test' })).rejects.toThrow();
    await pairDevice(offer, generateStaticKeypair(), { name: 'Real', kind: 'test' });
    expect(rig.devices.size).toBe(1);
  });

  it('an impostor PC key in the code is detected by the device (relay or MITM cannot pose as the PC)', async () => {
    const rig = await makeRig();
    const offer = offerFor(rig);
    await expect(pairDevice({ ...offer, pcPublicKey: generateStaticKeypair().publicKey }, generateStaticKeypair(), { name: 'X', kind: 'test' })).rejects.toThrow(/different key/);
  });
});

describe('sessions', () => {
  it('an unpaired device (unknown key) gets no session', async () => {
    const rig = await makeRig();
    await expect(RemoteSession.connect({ relayUrl: rig.relay.url, rendezvousId: rig.rendezvousId, pcPublicKey: rig.pcKeys.publicKey, deviceKeys: generateStaticKeypair() })).rejects.toThrow();
    expect(rig.hostLog.some((l) => l.includes('session_refused'))).toBe(true);
  });

  it('a device that pinned the wrong PC key cannot connect', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    await expect(RemoteSession.connect({ ...dev.sessionOptions, pcPublicKey: generateStaticKeypair().publicKey })).rejects.toThrow();
  });

  it('streams with backpressure: the PC sends at most one window without acknowledgements', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const quiet = await RemoteSession.connect({ ...dev.sessionOptions, autoCredit: false });
    const chunks: unknown[] = [];
    void quiet.request('stream', { n: 100 }, { onChunk: (c) => chunks.push(c), timeoutMs: 5000 }).catch(() => {});
    await until(() => chunks.length >= SESSION_LIMITS.streamWindow);
    // Without acknowledgements nothing more arrives: the PC waits instead of queueing.
    await wait(400);
    expect(chunks.length).toBe(SESSION_LIMITS.streamWindow);
    quiet.close();

    const normal = await RemoteSession.connect(dev.sessionOptions);
    const got: unknown[] = [];
    expect(await normal.request('stream', { n: 100 }, { onChunk: (c) => got.push(c) })).toEqual({ done: 100 });
    expect(got).toHaveLength(100);
    normal.close();
  });

  it('large chunks are held to the byte window, which stays below the relay buffer (regression: relay cut downloads)', async () => {
    expect(SESSION_LIMITS.sessionWindowBytes + SESSION_LIMITS.maxInFlight * RELAY_LIMITS.maxMessageBytes).toBeLessThan(RELAY_LIMITS.maxBufferedBytes);
    const rig = await makeRig();
    const dev = await paired(rig);
    const quiet = await RemoteSession.connect({ ...dev.sessionOptions, autoCredit: false });
    const chunks: unknown[] = [];
    void quiet.request('big', { n: 40 }, { onChunk: (c) => chunks.push(c), timeoutMs: 5000 }).catch(() => {});
    await until(() => chunks.length > 0);
    await wait(400);
    // 50 KB chunks: the byte window allows about ten, not the 32-chunk window.
    expect(chunks.length).toBeLessThanOrEqual(Math.floor(SESSION_LIMITS.sessionWindowBytes / 50_000));
    quiet.close();

    const normal = await RemoteSession.connect(dev.sessionOptions);
    let n = 0;
    expect(await normal.request('big', { n: 60 }, { onChunk: () => n++ })).toEqual({ done: 60 });
    expect(n).toBe(60);
    expect(rig.relayLog.some((l) => l.includes('buffer_limit'))).toBe(false);
    normal.close();
  });

  it('cancellation reaches the running operation', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const session = await RemoteSession.connect(dev.sessionOptions);
    const controller = new AbortController();
    const pending = session.request('slow', undefined, { signal: controller.signal });
    await wait(50);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(rig.aborted).toContain('slow');
    session.close();
  });

  it('limits requests in flight', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const session = await RemoteSession.connect(dev.sessionOptions);
    const running = Array.from({ length: SESSION_LIMITS.maxInFlight }, () => session.request('slow').catch(() => {}));
    await expect(session.request('echo', 1)).rejects.toMatchObject({ code: 'busy' });
    session.close();
    await Promise.all(running);
  });

  it('revocation during a stream stops it at the next chunk and ends the session; reconnecting fails', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const session = await RemoteSession.connect(dev.sessionOptions);
    const chunks: unknown[] = [];
    const stream = session.request('stream', { n: 1000 }, { onChunk: (c) => chunks.push(c) });
    await until(() => chunks.length >= 5);
    rig.devices.get(dev.keys.publicKey.toString('hex'))!.revoked = true;
    await expect(stream).rejects.toBeInstanceOf(RemoteRequestError);
    expect(chunks.length).toBeLessThan(1000);
    await until(() => session.closed !== null);
    await expect(RemoteSession.connect(dev.sessionOptions)).rejects.toThrow();
  });

  it('terminateDevice ends the device\'s sessions at once (revoke button)', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const session = await RemoteSession.connect(dev.sessionOptions);
    const pending = session.request('slow');
    await wait(30);
    expect(rig.host.terminateDevice(dev.deviceId, 'revoked')).toBe(1);
    await expect(pending).rejects.toThrow();
    await until(() => session.closed === 'revoked');
    expect(rig.aborted).toContain('slow');
  });

  it('the off switch (stop) ends every session and the relay link', async () => {
    const rig = await makeRig();
    const a = await paired(rig, 'A');
    const b = await paired(rig, 'B');
    const sa = await RemoteSession.connect(a.sessionOptions);
    const sb = await RemoteSession.connect(b.sessionOptions);
    expect(rig.host.status().sessions).toHaveLength(2);
    rig.host.stop();
    await until(() => sa.closed !== null && sb.closed !== null);
    expect(rig.host.status().state).toBe('stopped');
    await expect(RemoteSession.connect(a.sessionOptions)).rejects.toThrow(/503/);
  });

  it('a replayed or modified frame sent through the relay ends the session', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const frames: Buffer[] = [];
    const session = await RemoteSession.connect({ ...dev.sessionOptions, tap: (d, b) => d === 'out' && frames.push(Buffer.from(b)) });
    await session.request('echo', 1);
    session.sendRaw(frames[frames.length - 1]!);
    await until(() => session.closed !== null);

    const second = await RemoteSession.connect(dev.sessionOptions);
    const tampered = Buffer.from(second.sealForTest({ t: 'req', id: 'x', op: 'echo', args: 2 }));
    tampered[tampered.length - 1]! ^= 0xff;
    second.sendRaw(tampered);
    await until(() => second.closed !== null);
    expect(rig.hostLog.filter((l) => l.includes('session_error')).length).toBeGreaterThanOrEqual(2);
  });

  it('a malformed request (unknown field) is refused, not repaired', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const session = await RemoteSession.connect(dev.sessionOptions);
    session.sendRaw(session.sealForTest({ t: 'req', id: 'a', op: 'echo', deviceId: 'dev-9' }));
    await until(() => session.closed !== null);
  });

  it('closes an idle session and renews keys after the frame limit', async () => {
    const rig = await makeRig({ limits: { idleMs: 150, handshakeMs: 100, renewAfterFrames: 4, maxFrames: 50 } });
    const dev = await paired(rig);
    const idle = await RemoteSession.connect({ ...dev.sessionOptions, limits: { maxFrames: 50 } });
    await until(() => idle.closed === 'idle', 2000);

    const device = new RemoteDevice({ ...dev.sessionOptions, limits: { maxFrames: 50 } });
    const first = await device.current();
    for (let i = 0; i < 3; i++) await device.request('echo', i);
    await until(() => first.renewRequested || first.closed !== null);
    expect(await device.request('echo', 'after renewal')).toBe('after renewal');
    expect(await device.current()).not.toBe(first);
    device.close();
  });
});

describe('restarts and interruptions', () => {
  it('relay restart: the PC reconnects and the device can open a new session', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const device = new RemoteDevice(dev.sessionOptions);
    expect(await device.request('echo', 'before')).toBe('before');
    const port = rig.relay.port;
    await rig.relay.close();
    await until(() => rig.host.status().state !== 'connected');
    const replacement = await startRelay({ port });
    rig.relay = replacement;
    await until(() => rig.host.status().state === 'connected', 5000);
    expect(await device.request('echo', 'after')).toBe('after');
    device.close();
  });

  it('PC restart: a new connector with the same key serves paired devices again', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const device = new RemoteDevice(dev.sessionOptions);
    expect(await device.request('echo', 1)).toBe(1);
    rig.host.stop();
    const restarted = new RemoteHost({
      relayUrl: rig.relay.url,
      rendezvousId: rig.rendezvousId,
      keys: rig.pcKeys,
      authorize: (key) => {
        const d = rig.devices.get(key.toString('hex'));
        return d && !d.revoked ? { deviceId: d.deviceId } : null;
      },
      dispatch: async ({ args }) => args,
    });
    rig.host = restarted;
    restarted.start();
    await until(() => restarted.status().state === 'connected');
    expect(await device.request('echo', 2)).toBe(2);
    device.close();
  });

  it('network interruption: sessions end with keys destroyed; requests fail rather than replay; reconnect works', async () => {
    const rig = await makeRig();
    const dev = await paired(rig);
    const device = new RemoteDevice(dev.sessionOptions);
    const session = await device.current();
    const pending = session.request('slow');
    await until(() => rig.host.status().sessions[0]?.inFlight === 1);
    // Cut the link between relay and PC.
    (rig.host as unknown as { ws: { terminate(): void } }).ws.terminate();
    await expect(pending).rejects.toThrow();
    // The PC notices the cut on its own side and cancels what the device had running.
    await until(() => rig.aborted.includes('slow'));
    expect(rig.host.status().sessions).toHaveLength(0);
    await until(() => rig.host.status().state === 'connected', 5000);
    expect(await device.request('echo', 'again')).toBe('again');
    device.close();
  });
});

describe('what the relay sees', () => {
  it('no plaintext, no keys and no pairing secret in relayed bytes or relay logs', async () => {
    const rig = await makeRig();
    const keys = generateStaticKeypair();
    const offer = offerFor(rig);
    await pairDevice(offer, keys, { name: 'Phone-Secret-Name', kind: 'test' });
    const seen: Buffer[] = [];
    const session = await RemoteSession.connect({ relayUrl: rig.relay.url, rendezvousId: rig.rendezvousId, pcPublicKey: rig.pcKeys.publicKey, deviceKeys: keys, tap: (_d, b) => seen.push(Buffer.from(b)) });
    await session.request('echo', { text: SECRET_TEXT });
    await session.request('stream', { n: 10 });
    session.close();
    const all = Buffer.concat(seen);
    const needles = [
      Buffer.from(SECRET_TEXT),
      Buffer.from('Phone-Secret-Name'),
      Buffer.from('echo'),
      Buffer.from('"t":'),
      keys.secretKey,
      rig.pcKeys.secretKey,
      offer.secret,
      // Static public keys travel encrypted inside the handshakes too.
      keys.publicKey,
    ];
    for (const needle of needles) expect(all.includes(needle)).toBe(false);
    const logs = rig.relayLog.join('\n') + rig.hostLog.join('\n');
    for (const text of [SECRET_TEXT, 'Phone-Secret-Name', rig.rendezvousId.toString('hex'), keys.publicKey.toString('hex'), rig.pcKeys.publicKey.toString('hex'), offer.secret.toString('hex'), offer.secret.toString('base64url')]) {
      expect(logs.includes(text)).toBe(false);
    }
    expect(rig.relay.stats().forwardedBytes).toBeGreaterThan(0);
  });
});
