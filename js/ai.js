// SumiChess computer opponent (main thread). Searches run in a lazily created module Worker
// (./ai-worker.js); if module workers are unavailable or the worker dies, the same search runs on
// the main thread with a small time budget so the game never gets stuck.
const BUDGET = { 1: 300, 2: 800, 3: 2000 }, HINT_MS = 500, LOCAL_MAX_MS = 400;
const clamp = (def, max) => (max > 0 ? Math.min(def, max) : def);

export class ChessAI {
  constructor() {
    this._w = null; this._broken = typeof Worker === 'undefined'; this._jobs = new Map(); this._seq = 0; this._mod = null; this._dead = false;
  }

  /** → Promise<{ from, to, promotion?, san, score, depth }>; rejects for invalid FEN / finished games. */
  bestMove(fen, opts = {}) {
    const level = [1, 2, 3].includes(+opts.level) ? +opts.level : 2;
    return this._run({ fen, level, maxTimeMs: clamp(BUDGET[level], opts.maxTimeMs), history: hist(opts.history) });
  }
  /** Strong, fast suggestion → Promise<{ from, to, promotion? }>. */
  hint(fen, opts = {}) {
    return this._run({ fen, mode: 'hint', maxTimeMs: clamp(HINT_MS, opts.maxTimeMs), history: hist(opts.history) })
      .then(({ from, to, promotion }) => (promotion ? { from, to, promotion } : { from, to }));
  }
  /** Abort pending searches (their promises reject with Error('cancelled')). */
  cancel() {
    if (this._jobs.size && this._w) { this._w.terminate(); this._w = null; } // a busy worker cannot be interrupted otherwise
    const jobs = [...this._jobs.values()];
    this._jobs.clear();
    for (const j of jobs) { clearTimeout(j.timer); j.reject(new Error('cancelled')); }
  }
  dispose() {
    this.cancel();
    if (this._w) this._w.terminate();
    this._w = null; this._dead = true;
  }

  _run(req) {
    if (this._dead) return Promise.reject(new Error('cancelled'));
    return new Promise((resolve, reject) => {
      const id = ++this._seq, job = { id, req, resolve, reject, timer: 0 };
      this._jobs.set(id, job);
      const w = this._worker();
      if (!w) return this._local(job);
      job.timer = setTimeout(() => this._crash(), req.maxTimeMs + 10000); // watchdog (first load included)
      w.postMessage({ id, ...req });
    });
  }
  _worker() {
    if (!this._w && !this._broken) {
      try {
        const w = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
        w.onmessage = e => this._done(e.data);
        w.onerror = e => { if (e && e.preventDefault) e.preventDefault(); this._crash(); };
        this._w = w;
      } catch (e) { this._broken = true; }
    }
    return this._w;
  }
  _done(d) {
    const j = d && this._jobs.get(d.id);
    if (!j) return;
    this._jobs.delete(d.id); clearTimeout(j.timer);
    if (d.ok) j.resolve(d.result); else j.reject(new Error(d.error));
  }
  _crash() { // worker failed to load (no module-worker support) or died: finish on the main thread from now on
    if (this._w) this._w.terminate();
    this._w = null; this._broken = true;
    for (const j of this._jobs.values()) { clearTimeout(j.timer); this._local(j); }
  }
  async _local(j) {
    try {
      const mod = await (this._mod || (this._mod = import('./ai-worker.js')));
      await new Promise(r => setTimeout(r, 30)); // let the UI paint before blocking briefly
      if (this._jobs.get(j.id) !== j) return; // cancelled meanwhile
      const res = mod.think(j.req.fen, { ...j.req, maxTimeMs: Math.min(j.req.maxTimeMs, LOCAL_MAX_MS) });
      if (this._jobs.get(j.id) !== j) return;
      this._jobs.delete(j.id); j.resolve(res);
    } catch (e) {
      if (this._jobs.get(j.id) !== j) return;
      this._jobs.delete(j.id); j.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }
}

function hist(h) { return Array.isArray(h) ? h.filter(f => typeof f === 'string').slice(-150) : []; }
