// Bounded restarts of the backend after an unexpected exit.
class RestartPolicy {
  /** At most `maxRestarts` within `windowMs`; delays grow from `baseMs` up to `maxMs`. */
  constructor({ maxRestarts = 3, windowMs = 5 * 60_000, baseMs = 1000, maxMs = 15000, now = Date.now } = {}) {
    Object.assign(this, { maxRestarts, windowMs, baseMs, maxMs, now });
    this.history = [];
  }

  /** Returns { restart: true, delayMs } or { restart: false } when the budget is spent. */
  next() {
    const t = this.now();
    this.history = this.history.filter((at) => t - at < this.windowMs);
    if (this.history.length >= this.maxRestarts) return { restart: false, attempts: this.history.length };
    const delayMs = Math.min(this.maxMs, this.baseMs * 2 ** this.history.length);
    this.history.push(t);
    return { restart: true, delayMs, attempt: this.history.length };
  }

  reset() {
    this.history = [];
  }
}

module.exports = { RestartPolicy };
