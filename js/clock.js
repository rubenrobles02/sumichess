// SumiChess — chess clocks (DOM-free).
// Per-player game clock (optional) + per-turn timer (optional). Driven purely by timestamp
// deltas, so throttled timers or a sleeping tab never make the clock drift: whoever asks
// "how much is left?" gets the exact answer for this instant.

const now0 = () => (globalThis.performance ? globalThis.performance.now() : Date.now());
const fin = (v) => (v == null ? Infinity : v);
const out = (v) => (Number.isFinite(v) ? Math.round(v) : null); // JSON-safe (Infinity → null)

export class GameClock {
  /** gameMs / turnMs: 0 (or falsy) = no limit. */
  constructor({ gameMs = 0, turnMs = 0, now = now0 } = {}) {
    this.gameMs = gameMs > 0 ? gameMs : 0;
    this.turnMs = turnMs > 0 ? turnMs : 0;
    this.now = now;
    this.rem = { w: this.gameMs || Infinity, b: this.gameMs || Infinity };
    this.active = null; // colour whose time is running (or would run when resumed)
    this.turnUsed = 0;  // ms consumed in the current turn, excluding the running span
    this.since = null;  // start of the running span; null = paused
  }

  get hasGame() { return this.gameMs > 0; }
  get hasTurn() { return this.turnMs > 0; }
  get enabled() { return this.hasGame || this.hasTurn; }
  get running() { return this.since !== null; }

  _span() { return this.since === null ? 0 : Math.max(0, this.now() - this.since); }
  _commit() {
    if (this.since === null) return;
    const t = this.now(), d = Math.max(0, t - this.since);
    if (this.active && this.hasGame) this.rem[this.active] -= d;
    this.turnUsed += d;
    this.since = t;
  }

  /** Start (or restart) `color`'s turn: fresh turn timer, game clock continues. */
  start(color) { this._commit(); this.active = color; this.turnUsed = 0; this.since = this.now(); }
  switch(color) { this.start(color); }
  pause() { this._commit(); this.since = null; }
  resume() { if (this.active && this.since === null) this.since = this.now(); }

  /** Game time left for `color` (Infinity when there is no game clock). May go negative. */
  remaining(color) {
    let r = this.rem[color];
    if (color === this.active && this.hasGame) r -= this._span();
    return r;
  }
  /** Turn time left for the active side (Infinity when there is no turn limit). */
  turnRemaining() {
    if (!this.hasTurn || !this.active) return Infinity;
    return this.turnMs - this.turnUsed - this._span();
  }
  /** Effective time left for `color` right now: min(game, turn) for the side to move. */
  left(color = this.active) {
    if (!color) return Infinity;
    const g = this.remaining(color);
    return color === this.active ? Math.min(g, this.turnRemaining()) : g;
  }
  /** {color, kind} if the side to move has run out of time, else null. */
  flagged() {
    const c = this.active;
    if (!c) return null;
    if (this.hasGame && this.remaining(c) <= 0) return { color: c, kind: 'game' };
    if (this.hasTurn && this.turnRemaining() <= 0) return { color: c, kind: 'turn' };
    return null;
  }

  /** Overwrite `color`'s game time (ms, null = unlimited). */
  set(color, ms) {
    if (!this.hasGame || ms == null) return;
    this._commit();
    this.rem[color] = ms;
  }
  values() { return { w: out(this.remaining('w')), b: out(this.remaining('b')) }; }
  snapshot() {
    return { ...this.values(), turnUsed: Math.round(this.turnUsed + this._span()), active: this.active };
  }
  /** Restore a snapshot; the clock stays paused until resume()/start(). */
  restore(s) {
    if (!s) return;
    this.since = null;
    if (this.hasGame) { this.rem.w = fin(s.w); this.rem.b = fin(s.b); }
    this.active = s.active || this.active;
    this.turnUsed = s.turnUsed || 0;
  }
}
