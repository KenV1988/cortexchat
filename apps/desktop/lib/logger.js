// Application log: a size-limited file in the user-data folder, with
// anything that looks like a secret removed before it is written.
const fs = require('node:fs');
const path = require('node:path');

const SECRET_NAME = /([A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN|CREDENTIAL)[A-Z0-9_]*)(["']?\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/gi;
const PATTERNS = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-or-[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bBSA[A-Za-z0-9_-]{16,}/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
];

/** Removes secrets and the user's home folder name from a log line. `extra` are known secret values. */
function redact(text, { extra = [], home } = {}) {
  let out = String(text);
  for (const value of extra) {
    if (typeof value === 'string' && value.length >= 6) out = out.split(value).join('[redacted]');
  }
  out = out.replace(SECRET_NAME, (_m, name, sep) => `${name}${sep}[redacted]`);
  for (const pattern of PATTERNS) out = out.replace(pattern, (m, scheme) => (typeof scheme === 'string' && /^(Bearer|Basic)$/i.test(scheme) ? `${scheme} [redacted]` : '[redacted]'));
  // URL credentials: scheme://user:password@host
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@');
  if (home && home.length > 3) out = out.split(home).join('~');
  return out;
}

class FileLogger {
  constructor(dir, { maxBytes = 2 * 1024 * 1024, keep = 3, name = 'cortexchat.log', secrets = () => [], home } = {}) {
    Object.assign(this, { dir, maxBytes, keep, name, secrets, home });
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, name);
  }

  rotateIfNeeded(incoming) {
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return;
    }
    if (size + incoming <= this.maxBytes) return;
    for (let i = this.keep - 1; i >= 1; i--) {
      const from = `${this.file}.${i}`;
      if (fs.existsSync(from)) {
        if (i + 1 > this.keep - 1) fs.rmSync(from, { force: true });
        else fs.renameSync(from, `${this.file}.${i + 1}`);
      }
    }
    if (this.keep > 1) fs.renameSync(this.file, `${this.file}.1`);
    else fs.rmSync(this.file, { force: true });
  }

  write(level, source, message) {
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${source}] ${redact(message, { extra: this.secrets(), home: this.home })}\n`;
    try {
      this.rotateIfNeeded(Buffer.byteLength(line));
      fs.appendFileSync(this.file, line);
    } catch {
      // A log that cannot be written must not stop the application.
    }
  }

  info(source, message) {
    this.write('info', source, message);
  }
  warn(source, message) {
    this.write('warn', source, message);
  }
  error(source, message) {
    this.write('error', source, message);
  }

  /** Splits a child process stream into lines and logs each. */
  attach(stream, source, level = 'info') {
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) this.write(level, source, l.slice(0, 4000));
    });
    stream.on('end', () => {
      if (rest.trim()) this.write(level, source, rest.slice(0, 4000));
    });
  }
}

module.exports = { redact, FileLogger };
