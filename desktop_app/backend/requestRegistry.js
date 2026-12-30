// A little over the time a provider gets to exit after Stop (providers.js).
const UNWIND_WAIT_MS = 8000;

class RequestRegistry {
  constructor() {
    this.requests = new Map();
    this.unwinding = new Map(); // chatId -> promise of the turn's cleanup
    this.onChange = null; // called when a run starts, gets a process or ends
  }

  start(chatId, metadata = {}) {
    if (this.requests.has(chatId)) {
      throw new Error("This chat is already running a request.");
    }
    const controller = new AbortController();
    const entry = {
      ...metadata,
      chatId,
      startedAt: metadata.startedAt || new Date().toISOString(),
      pids: [],
      controller,
    };
    this.requests.set(chatId, entry);
    this.onChange?.();
    return entry;
  }

  attachProcess(chatId, pid) {
    const entry = this.requests.get(chatId);
    const normalizedPid = Math.trunc(Number(pid));
    if (!entry || !Number.isFinite(normalizedPid) || normalizedPid <= 0) {
      return false;
    }
    if (!entry.pids.includes(normalizedPid)) {
      entry.pids.push(normalizedPid);
      this.onChange?.();
    }
    return true;
  }

  // With `run` (the entry start() returned) only that run is released: a
  // stopped turn that is still unwinding must not free a newer turn's lock.
  finish(chatId, run = null) {
    if (run && !this.owns(chatId, run)) return false;
    const deleted = this.requests.delete(chatId);
    if (deleted) this.onChange?.();
    return deleted;
  }

  // False once another turn has started in the same chat.
  owns(chatId, run) {
    const current = this.requests.get(chatId);
    return !current || current === run;
  }

  // Stop releases the lock at once, but the stopped turn still has to save its
  // partial reply. `done` settles when it has; a new turn waits for it so the
  // two never write the chat at the same time.
  trackUnwind(chatId, done) {
    this.unwinding.set(chatId, done);
    void done.finally(() => {
      if (this.unwinding.get(chatId) === done) this.unwinding.delete(chatId);
    });
  }

  async waitForUnwind(chatId, timeoutMs = UNWIND_WAIT_MS) {
    const done = this.unwinding.get(chatId);
    if (!done) return;
    let timer = null;
    await Promise.race([done, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
    clearTimeout(timer);
  }

  has(chatId) {
    return this.requests.has(chatId);
  }

  get(chatId) {
    return this.requests.get(chatId) || null;
  }

  interrupt(chatId) {
    const entry = this.requests.get(chatId);
    if (!entry) {
      return false;
    }
    entry.controller.abort();
    return true;
  }

  ids() {
    return [...this.requests.keys()].sort();
  }

  entries() {
    return [...this.requests.entries()]
      .map(([chatId, entry]) => ({
        chatId,
        repoRoot: entry.repoRoot || "",
        model: entry.model || "",
        startedAt: entry.startedAt || "",
        pids: Array.isArray(entry.pids) ? [...entry.pids] : [],
      }))
      .sort((a, b) => a.chatId.localeCompare(b.chatId));
  }
}

module.exports = {
  RequestRegistry,
};
