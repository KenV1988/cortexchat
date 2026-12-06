const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, checkSecrets, scanForCanary, CANARY } = require('../lib/selftest');

// A stand-in cipher: proves the self-test logic, NOT operating-system encryption.
const fake = {
  available: () => true,
  backend: () => 'test',
  encrypt: (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
  decrypt: (buf) => {
    const text = Buffer.from([...buf].map((b) => b ^ 0x5a)).toString();
    if (!text.startsWith('cc-') && !text.startsWith('sk-')) throw new Error('bad ciphertext');
    return text;
  },
};

test('self-test arguments', () => {
  assert.equal(parseArgs(['x']), null);
  assert.deepEqual(parseArgs(['--cortexchat-selftest=out.json']), { file: path.resolve('out.json'), phase: 'write' });
  assert.equal(parseArgs(['--cortexchat-selftest=a', '--cortexchat-selftest-phase=read']).phase, 'read');
});

test('secret checks: write then read in a separate start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-st-'));
  const w = checkSecrets(fake, 'write', dir);
  assert.equal(w.error, undefined);
  assert.equal(w.roundTrip, true);
  assert.equal(w.plaintextInFile, false);
  assert.equal(w.corruptedReported, true);
  const r = checkSecrets(fake, 'read', dir);
  assert.equal(r.persistedAcrossRestart, true);
  assert.equal(r.removed, true);
});

test('canary scan finds a leaked value', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sc-'));
  fs.writeFileSync(path.join(dir, 'log.txt'), `x ${CANARY} y`);
  fs.writeFileSync(path.join(dir, 'clean.txt'), 'nothing');
  assert.deepEqual(scanForCanary([dir]), ['log.txt']);
});

test('parseProfile accepts only an existing absolute folder', () => {
  const { parseProfile } = require('../lib/selftest');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-profile-'));
  assert.equal(parseProfile(['x', `--cortexchat-profile=${dir}`]), path.resolve(dir));
  assert.equal(parseProfile(['--cortexchat-profile=relative/dir']), null);
  assert.equal(parseProfile([`--cortexchat-profile=${path.join(dir, 'missing')}`]), null);
  assert.equal(parseProfile(['--cortexchat-profile=']), null);
  assert.equal(parseProfile([]), null);
});

test('a requested but unusable profile is detected, so the app stops instead of opening the real data folder', () => {
  const { parseProfile, profileRequested } = require('../lib/selftest');
  const missing = path.join(os.tmpdir(), 'cc-profile-missing-' + process.pid);
  const argv = ['x', `--cortexchat-profile=${missing}`];
  assert.equal(parseProfile(argv), null);
  assert.equal(profileRequested(argv), true);
  assert.equal(profileRequested(['--cortexchat-profile=']), true);
  assert.equal(profileRequested(['x', '--other']), false);
});

test('a test profile window is marked in its title', () => {
  const { profileTitle } = require('../lib/selftest');
  assert.equal(profileTitle('CortexChat', null), 'CortexChat');
  const marked = profileTitle('CortexChat', path.join(os.tmpdir(), 'accept-profile'));
  assert.match(marked, /TEST PROFILE \(accept-profile\)/);
  assert.equal(profileTitle(marked, path.join(os.tmpdir(), 'accept-profile')), marked);
});
