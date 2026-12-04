// Settings of the desktop shell itself (not of the assistant). Everything
// that keeps the app running in the background is off until switched on.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  language: 'system', // 'system' | 'en' | 'et'
  tray: false,
  closeToTray: false,
  closeToTrayExplained: false,
  launchAtStartup: false,
  notifications: false,
  manageOllama: true,
  dictation: false,
  envMigrationOffered: false,
});

function sanitize(raw) {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(DEFAULTS)) {
    if (key === 'language') {
      if (['system', 'en', 'et'].includes(raw.language)) out.language = raw.language;
    } else if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  // Closing to the tray needs a tray to come back from.
  if (!out.tray) out.closeToTray = false;
  return out;
}

class DesktopSettings {
  constructor(file) {
    this.file = file;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      raw = undefined;
    }
    this.values = sanitize(raw);
  }
  get() {
    return { ...this.values };
  }
  update(patch) {
    this.values = sanitize({ ...this.values, ...(patch && typeof patch === 'object' ? patch : {}) });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.values, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
    return this.get();
  }
}

module.exports = { DesktopSettings, sanitize, DEFAULTS };
