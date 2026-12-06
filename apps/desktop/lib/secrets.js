// Secret storage for the desktop app.
//
// Values are encrypted by the operating system through Electron's
// safeStorage (DPAPI on Windows, Keychain on macOS, the desktop keyring on
// Linux) and kept as ciphertext in the user-data folder. They are decrypted
// only in the main process and handed to the backend as environment
// variables of that one child process. They are never sent to the window.
//
// What this protects against: another user account reading the file, and a
// copy of the file taken to another computer. What it does not: a program
// running as the same Windows user can ask the operating system to decrypt
// it, exactly as this application does.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** The only names that may be stored. Anything else is refused. */
const SECRET_NAMES = Object.freeze([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'CORTEXCHAT_ACCESS_PASSWORD',
  'SESSION_SECRET',
]);
/** Applied to the running backend at once; the others are read at start. */
const LIVE_NAMES = Object.freeze(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'BRAVE_SEARCH_API_KEY']);
const MAX_LENGTH = 4096;
/**
 * Created by the app itself, never typed by the user and never reachable through the window's
 * bridge (set/remove/status accept SECRET_NAMES only). CORTEXCHAT_REMOTE_STATIC_KEY is this
 * computer's remote-access identity (Phase 8A): a 32-byte X25519 secret, base64url.
 */
const GENERATED_NAMES = Object.freeze(['CORTEXCHAT_REMOTE_STATIC_KEY']);
const GENERATED = Object.freeze({
  CORTEXCHAT_REMOTE_STATIC_KEY: { make: () => crypto.randomBytes(32).toString('base64url'), valid: (v) => /^[A-Za-z0-9_-]{43}$/.test(v) },
});

function validate(name, value) {
  if (!SECRET_NAMES.includes(name)) throw Object.assign(new Error('unknown secret name'), { code: 'UNKNOWN_NAME' });
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LENGTH || /[\r\n\0]/.test(value)) {
    throw Object.assign(new Error('a secret must be one line of 1 to 4096 characters'), { code: 'INVALID_VALUE' });
  }
}

class SecretStore {
  /**
   * `cipher`: { available(): boolean, backend(): string, encrypt(text): Buffer, decrypt(Buffer): string }
   * — Electron's safeStorage in the app, a fake in tests.
   */
  constructor(file, cipher) {
    this.file = file;
    this.cipher = cipher;
    this.entries = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        for (const [name, data] of Object.entries(parsed.entries)) if ((SECRET_NAMES.includes(name) || GENERATED_NAMES.includes(name)) && typeof data === 'string') this.entries[name] = data;
      }
    } catch {
      this.entries = {};
    }
  }

  /** Whether the operating system offers real encryption here. On Linux without a keyring it does not. */
  available() {
    try {
      if (!this.cipher.available()) return false;
      const backend = this.cipher.backend ? this.cipher.backend() : 'os';
      return backend !== 'basic_text' && backend !== 'unknown';
    } catch {
      return false;
    }
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: this.entries }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  set(name, value) {
    validate(name, value);
    if (!this.available()) throw Object.assign(new Error('secure storage is not available on this computer'), { code: 'UNAVAILABLE' });
    this.entries[name] = this.cipher.encrypt(value).toString('base64');
    this.persist();
  }

  /**
   * Creates a generated secret once, if secure storage works here; an existing value is kept
   * (re-creating the remote key would unpair every device). Returns 'created', 'kept',
   * 'unavailable' or 'unreadable' — never the value. Without secure storage nothing is written:
   * the key is not left in plain text.
   */
  ensureGenerated(name) {
    const spec = GENERATED[name];
    if (!spec) throw Object.assign(new Error('unknown generated name'), { code: 'UNKNOWN_NAME' });
    if (!this.available()) return 'unavailable';
    if (name in this.entries) {
      try {
        return spec.valid(this.cipher.decrypt(Buffer.from(this.entries[name], 'base64'))) ? 'kept' : 'unreadable';
      } catch {
        return 'unreadable';
      }
    }
    const value = spec.make();
    this.entries[name] = this.cipher.encrypt(value).toString('base64');
    this.persist();
    return 'created';
  }

  remove(name) {
    validate(name);
    if (!(name in this.entries)) return false;
    delete this.entries[name];
    this.persist();
    return true;
  }

  /** Which names are stored. Never the values. */
  status() {
    return Object.fromEntries(SECRET_NAMES.map((n) => [n, n in this.entries]));
  }

  /** Decrypted values for the backend's environment. An entry that cannot be decrypted is skipped and reported by name. */
  environment() {
    const env = {};
    const unreadable = [];
    if (!this.available()) return { env, unreadable: Object.keys(this.entries) };
    for (const [name, data] of Object.entries(this.entries)) {
      try {
        const value = this.cipher.decrypt(Buffer.from(data, 'base64'));
        if (typeof value === 'string' && value.length > 0) env[name] = value;
        else unreadable.push(name);
      } catch {
        unreadable.push(name);
      }
    }
    return { env, unreadable };
  }

  /** The values, for redacting them from logs. */
  values() {
    return Object.values(this.environment().env);
  }
}

// ---- moving secrets out of a .env file ----

const LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/;

function unquote(raw) {
  const v = raw.trim();
  const q = v[0];
  if ((q === '"' || q === "'") && v.length >= 2 && v.endsWith(q)) return v.slice(1, -1);
  // An unquoted value ends at an inline comment.
  return v.replace(/\s+#.*$/, '').trim();
}

/** Secret names that have a non-empty value in this .env text, with the values (for the main process only). */
function findEnvSecrets(text) {
  const found = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = LINE.exec(line);
    if (!m || !SECRET_NAMES.includes(m[2])) continue;
    const value = unquote(m[4]);
    if (value) found[m[2]] = value;
  }
  return found;
}

/** The same .env text with the named secrets emptied. Comments, order and other settings are untouched. */
function blankEnvSecrets(text, names) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  return String(text)
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s*#/.test(line)) return line;
      const m = LINE.exec(line);
      return m && names.includes(m[2]) ? `${m[1]}${m[2]}=` : line;
    })
    .join(eol);
}

/**
 * Moves secrets found in `envFile` into the store and blanks them in the
 * file. Each value is stored and read back before the file is changed; if
 * anything fails the file is left exactly as it was. Returns the names
 * moved — never a value.
 */
function migrateEnvFile(envFile, store) {
  if (!store.available()) return { moved: [], reason: 'unavailable' };
  let text;
  try {
    text = fs.readFileSync(envFile, 'utf8');
  } catch {
    return { moved: [], reason: 'no-file' };
  }
  const found = findEnvSecrets(text);
  const names = Object.keys(found).filter((n) => { try { validate(n, found[n]); return true; } catch { return false; } });
  if (names.length === 0) return { moved: [], reason: 'nothing-to-move' };
  for (const name of names) store.set(name, found[name]);
  const { env } = store.environment();
  for (const name of names) if (env[name] !== found[name]) return { moved: [], reason: 'verification-failed' };
  const tmp = `${envFile}.tmp`;
  fs.writeFileSync(tmp, blankEnvSecrets(text, names), { mode: 0o600 });
  fs.renameSync(tmp, envFile);
  return { moved: names };
}

module.exports = { SECRET_NAMES, LIVE_NAMES, GENERATED_NAMES, SecretStore, findEnvSecrets, blankEnvSecrets, migrateEnvFile, validate };
