// Self-test of the real desktop runtime, for automated verification on a
// real computer (the Windows CI runner). Started with
//   CortexChat.exe --cortexchat-selftest=<result.json> [--cortexchat-selftest-phase=write|read]
// it checks what can be checked without a person: the window, the menu,
// the tray, notification support, operating-system encryption of secrets
// (a separate test store, never the user's own), the backend's health and
// the process ids the shell owns; then it writes the results and quits.
// Dialogs, clicks and what is on the screen are left to a person (see
// docs/WINDOWS-INSTALLATION.md, "Manual checks").
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SecretStore } = require('./secrets');

function parseArgs(argv) {
  let file = null;
  let phase = 'write';
  for (const arg of argv) {
    if (arg.startsWith('--cortexchat-selftest=')) file = arg.slice('--cortexchat-selftest='.length);
    if (arg.startsWith('--cortexchat-selftest-phase=')) phase = arg.slice('--cortexchat-selftest-phase='.length) === 'read' ? 'read' : 'write';
  }
  return file ? { file: path.resolve(file), phase } : null;
}

/**
 * `--cortexchat-profile=<folder>`: run with a separate data folder (used by
 * the non-destructive installation check, installers/windows/check-cortexchat.ps1).
 * The folder must be an absolute path that already exists; anything else is
 * refused (see profileRequested: the application then does not start).
 * A separate profile also has its own single-instance lock, so a check can run
 * while the user's own CortexChat is open, without touching its data.
 */
function parseProfile(argv, { exists = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } } } = {}) {
  for (const arg of argv) {
    if (!arg.startsWith('--cortexchat-profile=')) continue;
    const dir = arg.slice('--cortexchat-profile='.length);
    if (dir && path.isAbsolute(dir) && exists(dir)) return path.resolve(dir);
  }
  return null;
}

/**
 * True when a separate profile was asked for at all. With parseProfile null,
 * the folder was unusable: the application must then stop, never fall back
 * to the user's own data folder (a test would otherwise run on real data).
 */
function profileRequested(argv) {
  return argv.some((arg) => typeof arg === 'string' && arg.startsWith('--cortexchat-profile'));
}

/** Window title for a separate profile, so its window is never mistaken for the user's own. */
function profileTitle(title, profile) {
  if (!profile) return title;
  const marker = `TEST PROFILE (${path.basename(profile)})`;
  return String(title).includes(marker) ? title : `${title} — ${marker}`;
}

const CANARY = 'cc-selftest-canary-7f3a9e1b5d2c';

/**
 * Secure storage through the real cipher, in a test file of its own.
 * Phase `write` stores a value; phase `read` (a later, separate start of
 * the application) must read it back — persistence across restarts.
 */
function checkSecrets(cipher, phase, dir = path.join(os.tmpdir(), 'cortexchat-selftest')) {
  const out = { phase };
  const file = path.join(dir, 'secrets.json');
  try {
    out.encryptionAvailable = cipher.available();
    out.backend = cipher.backend();
    if (phase === 'write') {
      fs.rmSync(dir, { recursive: true, force: true });
      const store = new SecretStore(file, cipher);
      out.storeAvailable = store.available();
      store.set('OPENAI_API_KEY', CANARY);
      const reopened = new SecretStore(file, cipher);
      out.roundTrip = reopened.environment().env.OPENAI_API_KEY === CANARY;
      out.plaintextInFile = fs.readFileSync(file, 'utf8').includes(CANARY);
      // A damaged entry must be reported by name, not crash or leak.
      const damaged = JSON.parse(fs.readFileSync(file, 'utf8'));
      damaged.entries.ANTHROPIC_API_KEY = Buffer.from('not a real ciphertext').toString('base64');
      fs.writeFileSync(file, JSON.stringify(damaged));
      const withDamage = new SecretStore(file, cipher).environment();
      out.corruptedReported = withDamage.unreadable.includes('ANTHROPIC_API_KEY') && withDamage.env.OPENAI_API_KEY === CANARY;
      const cleanup = new SecretStore(file, cipher);
      cleanup.remove('ANTHROPIC_API_KEY');
      out.status = cleanup.status();
    } else {
      const store = new SecretStore(file, cipher);
      out.persistedAcrossRestart = store.environment().env.OPENAI_API_KEY === CANARY;
      out.removed = store.remove('OPENAI_API_KEY') && !('OPENAI_API_KEY' in store.environment().env) && !fs.readFileSync(file, 'utf8').includes('OPENAI_API_KEY');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    out.error = `${error.code ?? ''} ${error.message}`.trim();
  }
  return out;
}

/** Files in the data folder that would hold a secret in plain text if anything leaked. */
function scanForCanary(dirs) {
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile()) {
        try {
          if (fs.statSync(full).size < 20 * 1024 * 1024 && fs.readFileSync(full).includes(CANARY)) hits.push(path.basename(full));
        } catch {
          /* locked file: skipped */
        }
      }
    }
  };
  for (const dir of dirs) walk(dir, 0);
  return hits;
}

module.exports = { parseArgs, parseProfile, profileRequested, profileTitle, checkSecrets, scanForCanary, CANARY };
