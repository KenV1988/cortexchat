// Which background services this application started, so that on exit it
// stops those and nothing else. A service that was already running when
// CortexChat started — an Ollama the user or another program owns — is
// never recorded and therefore never stopped.
const fs = require('node:fs');
const path = require('node:path');

class OwnershipLedger {
  constructor(file) {
    this.file = file;
    this.records = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) this.records = parsed;
    } catch {
      this.records = {};
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.records, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** Records that this session started `name`. `session` identifies this run of the app. */
  claim(name, { pid, session, token, port }) {
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('claim needs a process id');
    this.records[name] = { pid, session, startedAt: Date.now(), ...(token ? { token } : {}), ...(port ? { port } : {}) };
    this.save();
  }

  release(name) {
    if (!(name in this.records)) return;
    delete this.records[name];
    this.save();
  }

  get(name) {
    return this.records[name];
  }

  /** Only a service claimed by this very session may be stopped by it. */
  ownedBy(name, session) {
    const record = this.records[name];
    return Boolean(record && record.session === session);
  }

  /**
   * Records left by a session that did not shut down cleanly. They are
   * reported, never acted on by process id alone: after a crash the id may
   * belong to an unrelated program.
   */
  stale(session) {
    return Object.entries(this.records)
      .filter(([, r]) => r.session !== session)
      .map(([name, r]) => ({ name, ...r }));
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

module.exports = { OwnershipLedger, isAlive };
