import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { generateStaticKeypair, keypairFromSecret, randomBytes } from '../keys.js';
import { SESSION_LIMITS } from '../limits.js';
import { ChannelError, deriveSas, Handshake, HandshakeError, type HandshakeResult } from '../secure.js';

const require = createRequire(import.meta.url);

/** Runs a full handshake between two Handshake objects in pattern order. */
function run(initiator: Handshake, responder: Handshake): { device: HandshakeResult; pc: HandshakeResult } {
  responder.read(initiator.write());
  initiator.read(responder.write());
  if (!initiator.complete) responder.read(initiator.write());
  return { device: initiator.finish(), pc: responder.finish() };
}

const rendezvous = randomBytes(32);

describe('pairing handshake (Noise XXpsk0)', () => {
  it('both sides agree on keys and on the six-digit code, and learn each other\'s static key', () => {
    const pc = generateStaticKeypair();
    const device = generateStaticKeypair();
    const secret = randomBytes(32);
    const { device: d, pc: p } = run(Handshake.devicePairing(rendezvous, device, pc.publicKey, secret), Handshake.hostPairing(rendezvous, pc, secret));
    expect(d.sas).toMatch(/^\d{6}$/);
    expect(d.sas).toBe(p.sas);
    expect(d.remoteStatic.equals(pc.publicKey)).toBe(true);
    expect(p.remoteStatic.equals(device.publicKey)).toBe(true);
    const frame = d.channel.seal({ hello: 'pc' });
    expect(p.channel.open(frame)).toEqual({ hello: 'pc' });
  });

  it('a wrong pairing secret fails at the first message', () => {
    const pc = generateStaticKeypair();
    const host = Handshake.hostPairing(rendezvous, pc, randomBytes(32));
    const dev = Handshake.devicePairing(rendezvous, generateStaticKeypair(), pc.publicKey, randomBytes(32));
    expect(() => host.read(dev.write())).toThrow(HandshakeError);
  });

  it('identity substitution: a PC (or relay) with another static key is refused even with the right secret', () => {
    const real = generateStaticKeypair();
    const impostor = generateStaticKeypair();
    const secret = randomBytes(32);
    const dev = Handshake.devicePairing(rendezvous, generateStaticKeypair(), real.publicKey, secret);
    const fake = Handshake.hostPairing(rendezvous, impostor, secret);
    fake.read(dev.write());
    expect(() => dev.read(fake.write())).toThrow(/different key/);
  });

  it('a handshake bound to another PC address or to the session kind fails', () => {
    const pc = generateStaticKeypair();
    const secret = randomBytes(32);
    const dev = Handshake.devicePairing(rendezvous, generateStaticKeypair(), pc.publicKey, secret);
    const other = Handshake.hostPairing(randomBytes(32), pc, secret);
    expect(() => other.read(dev.write())).toThrow(HandshakeError);
  });

  it('the six-digit code is derived from the handshake hash, differs per pairing, and is not the secret', () => {
    const pc = generateStaticKeypair();
    const secret = randomBytes(32);
    const a = run(Handshake.devicePairing(rendezvous, generateStaticKeypair(), pc.publicKey, secret), Handshake.hostPairing(rendezvous, pc, secret));
    const b = run(Handshake.devicePairing(rendezvous, generateStaticKeypair(), pc.publicKey, secret), Handshake.hostPairing(rendezvous, pc, secret));
    expect(a.device.channel.handshakeHash.equals(b.device.channel.handshakeHash)).toBe(false);
    expect(deriveSas(a.device.channel.handshakeHash)).toBe(a.device.sas);
    expect(secret.toString('hex')).not.toContain(a.device.sas);
    // Spread over the whole range.
    const codes = new Set(Array.from({ length: 200 }, () => deriveSas(randomBytes(64))));
    expect(codes.size).toBeGreaterThan(190);
  });
});

describe('session handshake (Noise IK)', () => {
  it('connects to the pinned PC key; the PC learns the device key from the handshake', () => {
    const pc = generateStaticKeypair();
    const device = generateStaticKeypair();
    const host = Handshake.hostSession(rendezvous, pc);
    const dev = Handshake.deviceSession(rendezvous, device, pc.publicKey);
    host.read(dev.write());
    expect(host.remoteStatic!.equals(device.publicKey)).toBe(true);
    dev.read(host.write());
    const d = dev.finish();
    const p = host.finish();
    expect(p.channel.open(d.channel.seal({ op: 1 }))).toEqual({ op: 1 });
    expect(d.channel.open(p.channel.seal({ ok: true }))).toEqual({ ok: true });
  });

  it('a device that pinned another key cannot reach this PC (wrong-key rejection)', () => {
    const pc = generateStaticKeypair();
    const host = Handshake.hostSession(rendezvous, pc);
    const dev = Handshake.deviceSession(rendezvous, generateStaticKeypair(), generateStaticKeypair().publicKey);
    expect(() => host.read(dev.write())).toThrow(HandshakeError);
  });

  it('an impostor PC cannot answer a device (it lacks the pinned private key)', () => {
    const pc = generateStaticKeypair();
    const dev = Handshake.deviceSession(rendezvous, generateStaticKeypair(), pc.publicKey);
    const impostor = Handshake.hostSession(rendezvous, generateStaticKeypair());
    expect(() => impostor.read(dev.write())).toThrow(HandshakeError);
  });

  it('a recorded first message replayed later yields no usable session for the replayer', () => {
    const pc = generateStaticKeypair();
    const device = generateStaticKeypair();
    const dev = Handshake.deviceSession(rendezvous, device, pc.publicKey);
    const first = dev.write();
    const original = Handshake.hostSession(rendezvous, pc);
    original.read(first);
    const replayHost = Handshake.hostSession(rendezvous, pc);
    replayHost.read(first);
    const replayReply = replayHost.write();
    const pcSide = replayHost.finish();
    // The replayer has no ephemeral secret, so it cannot read what the PC sends on that session.
    const sealed = pcSide.channel.seal({ secret: 'x' });
    const attacker = Handshake.deviceSession(rendezvous, generateStaticKeypair(), pc.publicKey);
    attacker.write();
    expect(() => attacker.read(replayReply)).toThrow(HandshakeError);
    expect(sealed.toString('utf8')).not.toContain('secret');
  });

  it('a low-order public key is refused', () => {
    const pc = generateStaticKeypair();
    // An X25519 point of small order (all zeros): the shared secret would be zero.
    expect(() => {
      const dev = Handshake.deviceSession(rendezvous, generateStaticKeypair(), Buffer.alloc(32));
      dev.write();
    }).toThrow();
    expect(pc.publicKey.length).toBe(32);
  });
});

describe('transport frames', () => {
  const pair = () => {
    const pc = generateStaticKeypair();
    return run(Handshake.deviceSession(rendezvous, generateStaticKeypair(), pc.publicKey), Handshake.hostSession(rendezvous, pc));
  };

  it('a replayed frame is rejected and closes the channel', () => {
    const { device, pc } = pair();
    const frame = device.channel.seal({ n: 1 });
    pc.channel.open(frame);
    expect(() => pc.channel.open(frame)).toThrow(ChannelError);
    expect(pc.channel.closed).toBe(true);
  });

  it('a modified frame is rejected (header or ciphertext)', () => {
    for (const offset of [1, 4, 10]) {
      const { device, pc } = pair();
      const frame = Buffer.from(device.channel.seal({ n: 1 }));
      frame[offset] = frame[offset]! ^ 0x01;
      expect(() => pc.channel.open(frame)).toThrow(ChannelError);
    }
  });

  it('reordered or dropped frames are rejected', () => {
    const { device, pc } = pair();
    device.channel.seal({ n: 0 });
    const second = device.channel.seal({ n: 1 });
    expect(() => pc.channel.open(second)).toThrow(/sequence/);
  });

  it('a frame from another session is rejected', () => {
    const a = pair();
    const b = pair();
    expect(() => b.pc.channel.open(a.device.channel.seal({ n: 0 }))).toThrow(/authentication/);
  });

  it('oversized messages are refused before encryption', () => {
    const { device } = pair();
    expect(() => device.channel.seal({ big: 'x'.repeat(SESSION_LIMITS.maxPlaintextBytes) })).toThrow(/too large/);
  });

  it('asks for renewal and then refuses at the frame limit', () => {
    const pc = generateStaticKeypair();
    const limits = { ...SESSION_LIMITS, renewAfterFrames: 3, maxFrames: 5 };
    const devHs = Handshake.deviceSession(rendezvous, generateStaticKeypair(), pc.publicKey, limits);
    const hostHs = Handshake.hostSession(rendezvous, pc, limits);
    const { device, pc: host } = run(devHs, hostHs);
    for (let i = 0; i < 3; i++) host.channel.open(device.channel.seal({ i }));
    expect(device.channel.shouldRenew()).toBe(true);
    host.channel.open(device.channel.seal({ i: 3 }));
    host.channel.open(device.channel.seal({ i: 4 }));
    expect(() => device.channel.seal({ i: 5 })).toThrow(/expired/);
  });

  it('expires by age', () => {
    let t = 1_000;
    const pc = generateStaticKeypair();
    const limits = { ...SESSION_LIMITS, renewAfterMs: 100, maxAgeMs: 200 };
    const { device } = run(Handshake.deviceSession(rendezvous, generateStaticKeypair(), pc.publicKey, limits, () => t), Handshake.hostSession(rendezvous, pc, limits, () => t));
    t += 150;
    expect(device.channel.shouldRenew()).toBe(true);
    t += 100;
    expect(() => device.channel.seal({})).toThrow(/expired/);
  });

  it('keys are overwritten when a channel closes', () => {
    const { device } = pair();
    const internals = device.channel as unknown as { tx: { key: Buffer | null }; rx: { key: Buffer | null } };
    const key = internals.tx.key!;
    device.channel.destroy();
    expect(key.every((b) => b === 0)).toBe(true);
    expect(internals.tx.key).toBeNull();
    expect(internals.rx.key).toBeNull();
    expect(() => device.channel.seal({})).toThrow(/closed/);
  });

  it('a stored secret key restores the same public key', () => {
    const k = generateStaticKeypair();
    expect(keypairFromSecret(k.secretKey).publicKey.equals(k.publicKey)).toBe(true);
  });
});

describe('interoperability with an independent Noise implementation (noise-protocol)', () => {
  type NP = {
    keygen(): { publicKey: Buffer; secretKey: Buffer };
    initialize(p: string, i: boolean, prologue: Buffer, s: unknown, e: unknown, rs: Buffer | null): unknown;
    writeMessage(state: unknown, payload: Buffer, out: Buffer): { tx: Buffer; rx: Buffer } | undefined;
    readMessage(state: unknown, msg: Buffer, out: Buffer): { tx: Buffer; rx: Buffer } | undefined;
  };
  const np = require('noise-protocol') as NP & { writeMessage: { bytes: number }; readMessage: { bytes: number } };
  const cipher = require('noise-protocol/cipher')();
  const cipherState = require('noise-protocol/cipher-state')({ cipher }) as {
    encryptWithAd(state: Buffer, out: Buffer, ad: Buffer, plaintext: Buffer): void;
  };

  it('IK with this package as the device and noise-protocol as the PC: same keys, frames readable', () => {
    const pcKeys = np.keygen();
    const device = generateStaticKeypair();
    const ours = Handshake.deviceSession(rendezvous, device, Buffer.from(pcKeys.publicKey));
    const theirs = np.initialize('IK', false, Buffer.concat([Buffer.from('cortexchat/remote/v1/session/'), rendezvous]), pcKeys, null, null);
    const payload = Buffer.alloc(64);
    np.readMessage(theirs, ours.write(), payload);
    const out = Buffer.alloc(200);
    const split = np.writeMessage(theirs, Buffer.alloc(0), out)!;
    ours.read(out.subarray(0, np.writeMessage.bytes));
    const { channel } = ours.finish();
    // noise-protocol names its split keys by which side wrote the last handshake message, not by role:
    // in IK its 'rx' holds the spec's k2 for the responder and k1 for the initiator. Each side here
    // sends with the key the Noise specification assigns to it (initiator k1, responder k2).
    const header = Buffer.from([1, 0, 0, 0, 0]);
    const plaintext = Buffer.from(JSON.stringify({ from: 'noise-protocol' }));
    const ciphertext = Buffer.alloc(plaintext.length + 16);
    cipherState.encryptWithAd(split.rx, ciphertext, header, plaintext);
    expect(channel.open(Buffer.concat([header, ciphertext]))).toEqual({ from: 'noise-protocol' });
  });

  it('IK with noise-protocol as the device and this package as the PC', () => {
    const pc = generateStaticKeypair();
    const devKeys = np.keygen();
    const theirs = np.initialize('IK', true, Buffer.concat([Buffer.from('cortexchat/remote/v1/session/'), rendezvous]), devKeys, null, Buffer.from(pc.publicKey));
    const out = Buffer.alloc(200);
    np.writeMessage(theirs, Buffer.alloc(0), out);
    const host = Handshake.hostSession(rendezvous, pc);
    host.read(out.subarray(0, np.writeMessage.bytes));
    expect(host.remoteStatic!.equals(Buffer.from(devKeys.publicKey))).toBe(true);
    const reply = host.write();
    const split = np.readMessage(theirs, reply, Buffer.alloc(64))!;
    const { channel } = host.finish();
    const header = Buffer.from([1, 0, 0, 0, 0]);
    const plaintext = Buffer.from(JSON.stringify({ t: 'ping' }));
    const ciphertext = Buffer.alloc(plaintext.length + 16);
    cipherState.encryptWithAd(split.rx, ciphertext, header, plaintext);
    expect(channel.open(Buffer.concat([header, ciphertext]))).toEqual({ t: 'ping' });
  });
});
