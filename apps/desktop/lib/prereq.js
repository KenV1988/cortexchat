// Checks made before the backend starts. Each returns a code the shell
// turns into a localized message; none of them changes anything.
const fs = require('node:fs');
const os = require('node:os');

const MIN_FREE_DISK_BYTES = 500 * 1024 * 1024;
const LOW_DISK_BYTES = 2 * 1024 * 1024 * 1024;
const LOW_RAM_BYTES = 1024 * 1024 * 1024;

function freeDiskBytes(dir, statfs = fs.statfsSync) {
  try {
    const s = statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

/**
 * { blocking: [...], warnings: [...] } — codes only.
 * Blocking: the data folder cannot be written, or the disk is nearly full
 * (a database write could fail half-way). Warnings do not stop the start.
 */
function checkPrerequisites({ dataDir, webDir, freeDisk = freeDiskBytes(dataDir), freeRam = os.freemem(), canWrite = defaultCanWrite, exists = fs.existsSync }) {
  const blocking = [];
  const warnings = [];
  if (!exists(webDir)) blocking.push({ code: 'APP_FILES_MISSING' });
  if (!canWrite(dataDir)) blocking.push({ code: 'DATA_DIR_NOT_WRITABLE' });
  if (freeDisk !== undefined) {
    if (freeDisk < MIN_FREE_DISK_BYTES) blocking.push({ code: 'DISK_FULL', freeMb: Math.floor(freeDisk / 1048576) });
    else if (freeDisk < LOW_DISK_BYTES) warnings.push({ code: 'DISK_LOW', freeMb: Math.floor(freeDisk / 1048576) });
  }
  if (freeRam < LOW_RAM_BYTES) warnings.push({ code: 'RAM_LOW', freeMb: Math.floor(freeRam / 1048576) });
  return { blocking, warnings };
}

function defaultCanWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Environment values the backend would refuse or misread; reported before start instead of as a crash. */
function checkConfiguration(env) {
  const problems = [];
  const flag = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
  if (flag(env.CORTEXCHAT_NETWORK_ACCESS) && String(env.CORTEXCHAT_ACCESS_PASSWORD ?? '').trim().length < 12) problems.push({ code: 'NETWORK_WITHOUT_PASSWORD' });
  if (env.OLLAMA_BASE_URL) {
    try {
      const u = new URL(env.OLLAMA_BASE_URL);
      if (!/^https?:$/.test(u.protocol)) problems.push({ code: 'BAD_OLLAMA_URL' });
    } catch {
      problems.push({ code: 'BAD_OLLAMA_URL' });
    }
  }
  return problems;
}

module.exports = { checkPrerequisites, checkConfiguration, freeDiskBytes, MIN_FREE_DISK_BYTES, LOW_DISK_BYTES, LOW_RAM_BYTES };
