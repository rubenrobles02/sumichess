// SumiChess — game controller (DOM-free, unit-testable in Node).
//
// Owns a Chess instance, the clocks and the game rules on top of the engine (help per level,
// undo, hints, draw offers, flag-fall, autosave). Talks to the outside world only through
// injected objects: board (Board3D API), getAI() → ChessAI, net (NetSession API), sound, storage.
// The UI listens to events:  'state' (snapshot) · 'tick' (clocks) · 'started' · 'over' (result)
//   · 'promote' ({color, choose(type|null)}) · 'notice' (key) · 'draw-offer' · 'draw-cancel'
//   · 'draw-answer' ({accepted}) · 'rematch-offer' · 'peer' (bool) · 'peer-long-away'
//   · 'peer-left' · 'opponent-move' (move) · 'resumed' (undo after the end)
//   · 'chat' ({id, mine, text, at})
//
// --- TAKEBACK WINDOW (online, room rule settings.rollback)
// After each of my moves the move is shown on my board but NOT sent for `takebackMs`: I can take it
// back (rollbackMove) or pass the turn at once (confirmMove); when the time is up it is confirmed.
// My clock is frozen during the window, so it never costs time. Nothing changes in the protocol:
// the opponent simply receives the move when it is confirmed (their flag grace covers the window).
//
// --- ONLINE PROTOCOL (v1)
// JSON objects sent with NetSession.send(); field `t` is the type. Colours are absolute ('w'|'b').
// Moves travel as {from,to,promotion}; lists of moves as UCI strings ('e2e4', 'e7e8q').
//   hello         {t, v:1, name}           sent on every peer → present; opponent's display name
//   start         {t, gameId, gameNo, settings:{level,turnSec,gameMin,color,rollback}, hostColor}
//                 host → guest: a new game begins (first game: the host's chosen colour from
//                 settings.color, 'random' = coin toss; each rematch: gameNo+1 and colours swapped).
//                 The guest always adopts it.
//   move          {t, gameId, n, from, to, promotion?, clocks:{w,b}}
//                 n = ply index (0-based). clocks = mover's game time left after moving (ms, null =
//                 no limit); the receiver adopts the mover's own value. Every move is validated with
//                 the engine; illegal / unknown game / gap / not their turn → receiver sends sync-request.
//   resign        {t, gameId}
//   draw-offer | draw-accept | draw-decline   {t, gameId}
//   rematch-offer {t, gameId}   "I want a rematch" (also used to accept). When both sides want it
//                 the host sends `start`.
//   timeout       {t, gameId, color}   `color` ran out of time. Each client flags its own clock; a
//                 client may also claim the opponent's flag after a 3 s grace while the peer is present.
//   sync-request  {t}
//   sync          {t, gameId, gameNo, settings, hostColor, moves:[uci], clocks:{w,b}, result}
//                 sent on every peer → present (net.js restarts epochs on reload, so we always resync)
//                 and in reply to sync-request. Merge: same game → the longer move list wins (the
//                 shorter must be its prefix, otherwise the host's copy wins); different game → the
//                 guest adopts the host's game. Equal length → each side adopts the other's own clock.
//                 A result is adopted if we have none.
//   chat          {t, id, text}   a chat line (free text, a quick phrase or an emote), ≤ CHAT_MAX chars.
//                 Not tied to a game: it survives rematches. Duplicates (same id) are ignored.
//   bye           {t}   the peer left on purpose: an unfinished game is won by abandonment.
// While the peer is away both clocks pause; after `awayMs` (90 s) the UI may offer to end the game.
//

import { GameClock } from './clock.js';

export const OTHER = (c) => (c === 'w' ? 'b' : 'w');
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const ATTACKER_VALUE = { ...VALUE, k: 100 };
export const uci = (m) => m.from + m.to + (m.promotion || '');
export const parseUci = (s) => ({ from: s.slice(0, 2), to: s.slice(2, 4), promotion: s[4] || undefined });
const UNDO_AFTER_END = new Set(['checkmate', 'stalemate', 'repetition', 'fifty', 'insufficient']);

export const SAVE_KEY = 'sumichess.save';
export const ONLINE_KEY = 'sumichess.online';
export const ONLINE_RESUME_MS = 15 * 60 * 1000;
export const TURN_OPTIONS = [0, 30, 60, 120, 300];       // seconds, 0 = no limit
export const GAME_OPTIONS = [0, 5, 10, 15, 30, 60];      // minutes per player, 0 = no limit
export const CHAT_MAX = 140;
export const CHAT_KEEP = 100;                            // lines kept in memory
export const cleanChat = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
export const TAKEBACK_MS = 3000;                         // takeback window after each move (rule "Retroceder")
export const LEVEL_NAMES = { 1: 'Fácil', 2: 'Medio', 3: 'Difícil' };

export function normalizeSettings(s = {}) {
  s = s || {};
  return {
    level: [1, 2, 3].includes(+s.level) ? +s.level : 1,
    turnSec: TURN_OPTIONS.includes(+s.turnSec) ? +s.turnSec : 0,
    gameMin: GAME_OPTIONS.includes(+s.gameMin) ? +s.gameMin : 0,
    color: ['w', 'b', 'random'].includes(s.color) ? s.color : 'w',
    rollback: s.rollback === true || s.rollback === 1 || s.rollback === '1',
  };
}

/** What each level allows. The dots on the squares a piece can go to are shown at every level.
 *  Online (two people) there are no hints and no undo: the level only decides the "piece in danger" warnings. */
export function helpFor(level, mode) {
  return {
    dots: true,
    threats: level === 1 || (mode !== 'ai' && level === 2),
    hint: mode === 'ai' && level === 1,   // no hints between two people
    undo: mode === 'ai' ? (level === 1 ? Infinity : level === 2 ? 3 : 0) : 0,
  };
}

export const defaultName = (role) => (role === 'host' ? 'Anfitrión' : 'Invitado');
export const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 24);

function storeGet(st, key) { try { const v = st && st.getItem(key); return v ? JSON.parse(v) : null; } catch { return null; } }
function storeSet(st, key, val) { try { st && st.setItem(key, JSON.stringify(val)); } catch { /* full / private */ } }
function storeDel(st, key) { try { st && st.removeItem(key); } catch { /* ignore */ } }

/** Saved vs-AI game (for "Continuar partida") or null. */
export function loadSavedAI(storage) {
  const s = storeGet(storage, SAVE_KEY);
  return s && s.v === 1 && Array.isArray(s.moves) && s.moves.length ? s : null;
}
/** Recently persisted unfinished online game (to rejoin after an accidental reload) or null. */
export function loadSavedOnline(storage, wallNow = Date.now()) {
  const s = storeGet(storage, ONLINE_KEY);
  if (!s || s.v !== 1 || !s.code || !s.gameId || s.result) return null;
  return wallNow - (s.t || 0) < ONLINE_RESUME_MS ? s : null;
}
export function clearSavedOnline(storage) { storeDel(storage, ONLINE_KEY); }
export function clearSavedAI(storage) { storeDel(storage, SAVE_KEY); }

const NULL_BOARD = {
  setPosition() {}, animateMove() { return Promise.resolve(); }, setOrientation() {},
  setHighlights() {}, setInteractive() {}, setPaused() {}, resize() {},
};

class Emitter {
  constructor() { this._ev = Object.create(null); }
  on(type, fn) { (this._ev[type] ||= new Set()).add(fn); return () => this._ev[type].delete(fn); }
  has(type) { return !!(this._ev[type] && this._ev[type].size); }
  emit(type, ...args) {
    for (const fn of [...(this._ev[type] || [])]) {
      try { fn(...args); } catch (e) { console.error(e); }
    }
  }
}

export class GameController extends Emitter {
  constructor(deps = {}) {
    super();
    const g = globalThis;
    let ls = null;
    try { ls = g.localStorage || null; } catch { /* sandboxed */ }
    this.d = {
      now: () => (g.performance ? g.performance.now() : Date.now()),
      wall: () => Date.now(),
      setTimeout: (f, ms) => g.setTimeout(f, ms),
      clearTimeout: (id) => g.clearTimeout(id),
      setInterval: (f, ms) => g.setInterval(f, ms),
      clearInterval: (id) => g.clearInterval(id),
      random: Math.random,
      storage: ls, sound: null, getAI: null, Chess: null,
      minThinkMs: 600, tickMs: 200, awayMs: 90000, flagGraceMs: 3000,
      animTimeoutMs: 3000, aiDrawDelayMs: 900, resetAnimMs: 400, takebackMs: TAKEBACK_MS,
      ...deps,
    };
    if (!this.d.Chess) throw new Error('GameController: deps.Chess is required');
    this.board = NULL_BOARD;
    this.mode = null;
    this.chess = null;
    this.moves = [];
    this.epoch = 0;
    this.queue = Promise.resolve();
    this.anims = 0;
    this.aiToken = 0;
    this.hintToken = 0;
    this.holds = new Set();
    this.tickId = null;
    this.net = null;
    this.netOff = [];
    this.peerPresent = false;
    this.peerLeft = false;
    this.role = null;
    this.gameId = null;
    this.gameNo = -1;
    this.meta = {};
    this.undosLeft = 0;
    this.chat = [];
    this.chatIds = new Set();
    this._resetFlags();
  }

  _resetFlags() {
    this._clearTakebackTimer();
    this.takeback = null;    // {mv, until}: my last move, still waiting in its takeback window
    this.result = null;
    this.pendingEnd = false;
    this.selected = null;
    this.hintMove = null;
    this.thinking = false;
    this.hinting = false;
    this.promoting = false;
    this.drawPending = false;
    this.drawOffered = false;
    this.drawIncoming = false;
    this.rematchMe = false;
    this.rematchThem = false;
    this.warnSec = null;
    this.nudgeAt = -1e9;
  }

  // --- wiring
  attachBoard(board) {
    this.board = board || NULL_BOARD;
    if (board) board.onSquareTap = (sq) => this.tap(sq);
    if (this.chess) {
      this.board.setOrientation(this.orientation, { animate: false });
      this.board.setPosition(this.chess.board(), { animate: false });
    }
    this._sync();
  }

  sound(name) { try { this.d.sound && this.d.sound.play(name); } catch { /* ignore */ } }

  // --- lifecycle
  newAIGame(settings, opts = {}) {
    const s = normalizeSettings(settings);
    const myColor = s.color === 'random' ? (this.d.random() < 0.5 ? 'w' : 'b') : s.color;
    this.leave();
    this.noSave = !!opts.noSave;
    this._initGame({ mode: 'ai', settings: s, myColor, names: aiNames(myColor), moves: opts.moves || [], fen: opts.fen });
    this.undosLeft = this.help.undo;
    this.emit('started', { mode: 'ai', myColor, settings: s, resumed: false });
    this._afterTurnChange();
    this._save();
    if (this.result) this._announceLoadedResult();
  }

  resumeAIGame(saved) {
    const s = normalizeSettings(saved.settings);
    const myColor = saved.myColor === 'b' ? 'b' : 'w';
    this.leave();
    this.noSave = false;
    this._initGame({ mode: 'ai', settings: s, myColor, names: aiNames(myColor), moves: saved.moves || [], clocks: saved.clocks });
    this.undosLeft = saved.undosLeft == null ? this.help.undo : saved.undosLeft;
    this.emit('started', { mode: 'ai', myColor, settings: s, resumed: true });
    this._afterTurnChange();
    if (this.result) this._announceLoadedResult();
  }

  /** Start an online session on an already hosted/joined NetSession. */
  startOnline(net, { role, name, settings, restore = null, meta = {} } = {}) {
    this.leave();
    this.mode = 'online';
    this.net = net;
    this.role = role;
    this.meta = meta || {};
    this.myName = cleanName(name) || defaultName(role);
    this.oppName = (restore && restore.oppName) || defaultName(role === 'host' ? 'guest' : 'host');
    this.pendingSettings = normalizeSettings(settings || (restore && restore.settings));
    this.peerPresent = false;
    this.peerLeft = false;
    this.gameId = null;
    this.gameNo = -1;
    this.chat = [];
    this.chatIds = new Set();
    this.holds.add('peer');
    this.netOff = [
      net.on('message', (m) => this._onMsg(m)),
      net.on('peer', (p) => this._onPeer(!!p)),
    ];
    if (restore && restore.gameId) {
      this._beginOnline(restore, restore.moves || [], restore.clocks || null, restore.result || null, true);
      if (!this.result) this._armAway();
    }
    if (net.peerPresent) this._onPeer(true);
    this._sync();
  }

  /** Stop everything (AI, clocks, net listeners). A running vs-AI game stays saved. */
  leave() {
    this._stopActivity();
    if (this.mode === 'online') {
      if (this.net) this._send({ t: 'bye' });
      for (const off of this.netOff) { try { off(); } catch { /* ignore */ } }
      this.netOff = [];
      storeDel(this.d.storage, ONLINE_KEY);
    }
    this.d.clearTimeout(this.awayTimer);
    this.awayTimer = null;
    this.net = null;
    this.mode = null;
    this.chess = null;
    this.moves = [];
    this.role = null;
    this.gameId = null;
    this.chat = [];
    this.chatIds = new Set();
    this.holds.clear();
    this.epoch++;
    this.anims = 0;
    this._resetFlags();
  }

  _stopActivity() {
    this._cancelAI();
    this._clearHint();
    this._stopTick();
    if (this.clock) this.clock.pause();
  }

  _initGame({ mode, settings, myColor, names, moves = [], clocks = null, fen = null }) {
    this._stopActivity();
    this.epoch++;
    this.anims = 0;
    this._resetFlags();
    this.mode = mode;
    this.settings = settings;
    this.help = helpFor(settings.level, mode);
    this.myColor = myColor;
    this.orientation = myColor;
    this.local = { w: myColor === 'w', b: myColor === 'b' };
    this.names = names;
    this.startFen = fen || null;
    this.chess = new this.d.Chess(fen || undefined);
    this.moves = [];
    for (const u of moves) {
      let mv = null;
      try { mv = this.chess.move(typeof u === 'string' ? parseUci(u) : u); } catch { mv = null; }
      if (!mv) break;
      this.moves.push(mv);
    }
    this.clock = new GameClock({ gameMs: settings.gameMin * 60000, turnMs: settings.turnSec * 1000, now: this.d.now });
    if (clocks) this.clock.restore({ w: clocks.w, b: clocks.b, active: this.chess.turn(), turnUsed: 0 });
    this.clock.active = this.chess.turn();
    this.turnSnaps = [];
    this.turnSnaps[this.moves.length] = this.clock.snapshot();
    this.board.setOrientation(this.orientation, { animate: false });
    this.board.setPosition(this.chess.board(), { animate: false });
    const end = this._detectEnd();
    if (end) {
      this.result = end;
    } else {
      this._runClock();
      this._startTick();
    }
  }

  _announceLoadedResult() {
    this.emit('over', { ...this.result, outcome: this._outcome(this.result) });
    this._sync();
  }

  // --- input
  canAct() {
    const c = this.chess;
    // Moving while the previous move still animates is fine: board tasks are queued in order.
    return !!(c && !this.result && !this.pendingEnd && this.local[c.turn()] &&
      !this.promoting && !(this.mode === 'online' && !this.peerPresent));
  }

  tap(sq) {
    if (!this.canAct()) { this._nudge(); return; }
    const c = this.chess, me = c.turn(), p = c.get(sq);
    if (this.selected) {
      if (sq === this.selected) { this.selected = null; this._sync(); return; }
      if (p && p.color === me) { this._select(sq); return; }
      const cands = c.moves({ square: this.selected }).filter((m) => m.to === sq);
      if (!cands.length) {
        this.selected = null;
        this.sound('illegal');
        this.emit('notice', c.inCheck() ? 'in-check' : 'illegal');
        this._sync();
        return;
      }
      if (cands.some((m) => m.promotion)) { this._askPromotion(this.selected, sq, cands); return; }
      this._localMove(cands[0]);
      return;
    }
    if (p && p.color === me) this._select(sq);
    else if (p) this._nudgeOnce('not-yours');
  }

  _select(sq) {
    this.selected = sq;
    if (!this.chess.moves({ square: sq }).length) this.emit('notice', this.chess.inCheck() ? 'in-check' : 'no-moves');
    this.sound('select');
    this._sync();
  }

  _nudgeOnce(key) {
    const t = this.d.now();
    if (t - this.nudgeAt < 2500) return;
    this.nudgeAt = t;
    this.emit('notice', key);
  }

  _nudge() {
    const c = this.chess;
    if (!c || this.result || this.pendingEnd || this.anims || this.promoting) return;
    if (this.mode === 'online' && !this.peerPresent) return;
    if (!this.local[c.turn()]) this._nudgeOnce(this.mode === 'ai' ? 'wait-ai' : 'wait-friend');
  }

  _askPromotion(from, to, cands) {
    this.promoting = true;
    const epoch = this.epoch;
    const choose = (type) => {
      if (!this.promoting || epoch !== this.epoch) return;
      this.promoting = false;
      const m = type && cands.find((x) => x.promotion === type);
      if (m && !this.result) this._localMove(m);
      else { this.selected = null; this._sync(); }
    };
    if (this.has('promote')) this.emit('promote', { color: this.chess.turn(), from, to, choose });
    else choose('q');
  }

  _localMove(m) {
    this.selected = null;
    this._clearHint();
    const hold = this._takebackOn();
    const mv = this._apply(m, { hold });
    if (!mv) { this._sync(); return; }
    if (hold) this._openTakeback(mv);
    else if (this.mode === 'online') this._sendMove(mv);
    this._play(mv);
  }

  _sendMove(mv) {
    this._send({ t: 'move', gameId: this.gameId, n: this.moves.indexOf(mv), from: mv.from, to: mv.to,
      promotion: mv.promotion, clocks: this.clock.values() });
  }

  // --- takeback window (online rule "Retroceder")
  _takebackOn() { return this.mode === 'online' && !!(this.settings && this.settings.rollback); }

  _openTakeback(mv) {
    const epoch = this.epoch, ms = Math.max(0, this.d.takebackMs);
    this.takeback = { mv, until: this.d.now() + ms };
    this._clearTakebackTimer();
    this.takebackTimer = this.d.setTimeout(() => {
      this.takebackTimer = null;
      if (epoch === this.epoch && this.takeback && this.takeback.mv === mv) this.confirmMove();
    }, ms);
  }

  _clearTakebackTimer() {
    if (this.takebackTimer != null) { this.d.clearTimeout(this.takebackTimer); this.takebackTimer = null; }
  }

  canRollback() { return !!(this.takeback && this.chess && !this.result); }

  /** "Pasar turno": the move in its takeback window is final — send it and hand over the clock. */
  confirmMove() {
    const tb = this.takeback;
    if (!tb || !this.chess || this.result) return false;
    this._clearTakebackTimer();
    this.takeback = null;
    if (this._detectEnd()) { this.pendingEnd = true; this.clock.pause(); }
    else { this.clock.start(this.chess.turn()); if (this.holds.size) this.clock.pause(); }
    this._sendMove(tb.mv);
    if (!this.anims) this._settle();
    else this._sync();
    return true;
  }

  /** "Retroceder": take back the move in its takeback window (the opponent never saw it). */
  rollbackMove() {
    if (!this.canRollback()) return false;
    this._dropTakeback();
    this.sound('undo');
    this._sync();
    return true;
  }

  /** Undo the move in its window: engine, list and board; my clock goes on where it stopped. */
  _dropTakeback() {
    const tb = this.takeback;
    if (!tb) return;
    this._clearTakebackTimer();
    this.takeback = null;
    if (this.moves[this.moves.length - 1] === tb.mv) { this.chess.undo(); this.moves.pop(); }
    this.selected = null;
    this.pendingEnd = false;
    this.warnSec = null;
    this._runClock();
    this._resetBoard();
  }

  /** Apply a move to the engine + clocks (no animation). Returns the Move or null. */
  _apply(m, { hold = false } = {}) {
    const c = this.chess;
    let mv = null;
    try { mv = c.move({ from: m.from, to: m.to, promotion: m.promotion || undefined }); } catch { mv = null; }
    if (!mv) return null;
    this.moves.push(mv);
    this.warnSec = null;
    if (hold) {                 // takeback window: my clock just stops; confirmMove() hands it over
      this.clock.pause();
      return mv;
    }
    if (this._detectEnd()) {
      this.pendingEnd = true;
      this.clock.pause();
    } else {
      this.clock.start(c.turn());
      if (this.holds.size) this.clock.pause();
    }
    this.turnSnaps.length = this.moves.length;
    this.turnSnaps[this.moves.length] = { ...this.clock.snapshot(), turnUsed: 0 };
    return mv;
  }

  /** Animate an applied move on the board, then settle (end detection / next turn). */
  _play(mv) {
    const epoch = this.epoch;
    this.anims++;
    this._moveSound(mv);
    this._sync();
    this._q(async () => {
      if (epoch !== this.epoch) return;
      try {
        await this._withTimeout(this.board.animateMove(mv), this.d.animTimeoutMs);
      } catch {
        try { this.board.setPosition(this.chess.board(), { animate: false }); } catch { /* ignore */ }
      }
    }).then(() => {
      if (epoch !== this.epoch) return;
      this.anims = Math.max(0, this.anims - 1);
      this._settle();
    });
  }

  _resetBoard() {
    const epoch = this.epoch;
    this.anims++;
    this._q(async () => {
      if (epoch !== this.epoch) return;
      try { this.board.setPosition(this.chess.board(), { animate: true }); } catch { /* ignore */ }
      await this._sleep(this.d.resetAnimMs);
    }).then(() => {
      if (epoch !== this.epoch) return;
      this.anims = Math.max(0, this.anims - 1);
      this._settle();
    });
  }

  _settle() {
    if (!this.chess) return;
    if (this.result || this.takeback) { this._sync(); return; }
    const end = this._detectEnd();
    if (end) { this._end(end); return; }
    this.pendingEnd = false;
    this._afterTurnChange();
    this._save();
  }

  _afterTurnChange() {
    const c = this.chess;
    if (c && !this.result && !this.pendingEnd && this.mode === 'ai' && !this.local[c.turn()] && !this.thinking && !this.anims) {
      this._aiTurn();
    }
    this._sync();
  }

  _detectEnd() {
    const c = this.chess;
    if (c.isCheckmate()) return { winner: OTHER(c.turn()), reason: 'checkmate', loser: c.turn() };
    if (c.isStalemate()) return { winner: null, reason: 'stalemate' };
    if (c.isInsufficientMaterial()) return { winner: null, reason: 'insufficient' };
    if (c.isThreefoldRepetition()) return { winner: null, reason: 'repetition' };
    if (c.isFiftyMoves()) return { winner: null, reason: 'fifty' };
    return null;
  }

  _end(result) {
    if (!this.chess || this.result) return;
    if (this.takeback) this._dropTakeback(); // never sent: the game ends without it
    this.result = { winner: result.winner || null, reason: result.reason, loser: result.loser || null };
    this.pendingEnd = false;
    this._stopActivity();
    this.selected = null;
    this.promoting = false;
    this.drawPending = false;
    this.drawIncoming = false;
    this.rematchMe = false;
    this.rematchThem = false;
    this.d.clearTimeout(this.awayTimer);
    this.awayTimer = null;
    const outcome = this._outcome(this.result);
    this.sound(outcome === 'win' ? 'win' : outcome === 'loss' ? 'lose' : 'draw');
    if (this.mode === 'ai') storeDel(this.d.storage, SAVE_KEY);
    else this._persistOnline();
    this.emit('over', { ...this.result, outcome });
    this._sync();
  }

  _outcome(r) {
    if (!r.winner) return 'draw';
    return this.local[r.winner] && !this.local[OTHER(r.winner)] ? 'win' : 'loss';
  }

  _moveSound(mv) {
    this.sound(mv.isCheck || mv.isCheckmate ? 'check' : mv.promotion ? 'promote' : mv.castle ? 'castle'
      : mv.isCapture ? 'capture' : this.local[mv.color] ? 'move' : 'moveOpp');
  }

  // --- machine
  async _ai() {
    if (!this.aiP) {
      if (!this.d.getAI) throw new Error('no AI');
      this.aiP = Promise.resolve().then(() => this.d.getAI()).then((ai) => (this.aiInst = ai));
      this.aiP.catch(() => { this.aiP = null; });
    }
    return this.aiP;
  }

  async _aiTurn() {
    const token = ++this.aiToken, epoch = this.epoch, c = this.chess;
    const color = c.turn(), fen = c.fen();
    this.thinking = true;
    this._sync();
    const left = this.clock.left(color);
    let maxTimeMs;
    if (Number.isFinite(left)) {
      const g = this.clock.remaining(color), t = this.clock.turnRemaining();
      maxTimeMs = Math.max(100, Math.floor(Math.min(Number.isFinite(g) ? g / 25 : Infinity, Number.isFinite(t) ? t * 0.3 : Infinity)));
    }
    const t0 = this.d.now();
    let res = null;
    try {
      const ai = await this._ai();
      if (token !== this.aiToken) return;
      res = await ai.bestMove(fen, { level: this.settings.level, maxTimeMs, history: this.moves.map((m) => m.before) });
    } catch (e) {
      if (token !== this.aiToken) return;
      console.warn('[game] AI unavailable, playing a fallback move', e);
    }
    if (token !== this.aiToken) return;
    const minVisible = Math.min(this.d.minThinkMs, Number.isFinite(left) ? left * 0.1 : Infinity);
    const wait = minVisible - (this.d.now() - t0);
    if (wait > 0) await this._sleep(wait);
    if (token !== this.aiToken || epoch !== this.epoch || this.result || c.fen() !== fen) return;
    this.thinking = false;
    let mv = res && res.from ? this._apply(res) : null;
    if (!mv) mv = this._apply(this._fallbackMove());
    if (!mv) { this._sync(); return; }
    this.emit('opponent-move', mv);
    this._play(mv);
  }

  _fallbackMove() {
    const ms = this.chess.moves();
    if (!ms.length) return { from: 'a1', to: 'a1' };
    const caps = ms.filter((m) => m.isCapture).sort((a, b) => VALUE[b.captured] - VALUE[a.captured]);
    return caps[0] || ms[Math.floor(this.d.random() * ms.length)];
  }

  _cancelAI() {
    this.aiToken++;
    this.thinking = false;
    try { this.aiInst && this.aiInst.cancel(); } catch { /* ignore */ }
  }

  // --- help
  canHint() {
    return !!(this.help && this.help.hint && this.canAct() && !this.hinting);
  }

  async hint() {
    if (!this.canHint()) return false;
    const token = ++this.hintToken, fen = this.chess.fen();
    this.hinting = true;
    this.selected = null;
    this.hintMove = null;
    this._sync();
    let r = null;
    try {
      const ai = await this._ai();
      if (token === this.hintToken) r = await ai.hint(fen, { maxTimeMs: 700 });
    } catch { r = null; }
    if (token !== this.hintToken) return false;
    this.hinting = false;
    if (r && r.from && this.chess && this.chess.fen() === fen) {
      this.hintMove = [r.from, r.to];
      this.sound('hint');
    } else {
      this.emit('notice', 'hint-failed');
    }
    this._sync();
    return !!this.hintMove;
  }

  _clearHint() {
    this.hintToken++;
    this.hinting = false;
    this.hintMove = null;
  }

  canUndo() {
    if (this.mode !== 'ai' || !this.chess || !(this.undosLeft > 0) || this.anims || this.promoting || this.pendingEnd) return false;
    if (this.result && !(UNDO_AFTER_END.has(this.result.reason) && this.result.winner !== this.myColor)) return false;
    return this._undoPlies() > 0;
  }

  _undoPlies() {
    const n = this.moves.length;
    if (!n) return 0;
    if (this.local[this.chess.turn()]) return n >= 2 ? 2 : 0; // machine's reply + my move
    return 1;                                                  // machine still thinking: my move
  }

  undo() {
    if (!this.canUndo()) return false;
    const k = this._undoPlies();
    const wasOver = !!this.result;
    this._cancelAI();
    this._clearHint();
    for (let i = 0; i < k; i++) { this.chess.undo(); this.moves.pop(); }
    this.result = null;
    this.pendingEnd = false;
    this.selected = null;
    this.drawPending = false;
    const snap = this.turnSnaps[this.moves.length];
    this.turnSnaps.length = this.moves.length + 1;
    this.clock.restore(snap || this.clock.snapshot());
    this.clock.active = this.chess.turn();
    this.clock.turnUsed = 0;
    this.turnSnaps[this.moves.length] = this.clock.snapshot();
    this._runClock();
    this._startTick();
    if (Number.isFinite(this.undosLeft)) this.undosLeft--;
    this.sound('undo');
    if (wasOver) this.emit('resumed');
    this._resetBoard();
    this._sync();
    this._save();
    return true;
  }

  flip() {
    if (!this.chess) return;
    this.orientation = OTHER(this.orientation);
    this.board.setOrientation(this.orientation, { animate: true });
    this._sync();
  }

  // --- draw / resign / rematch
  canDraw() {
    return !!(this.chess && !this.result && !this.pendingEnd && !this.drawPending && !this.takeback &&
      (this.mode === 'ai' || this.peerPresent));
  }

  offerDraw() {
    if (!this.canDraw()) return false;
    this.drawPending = true;
    this.drawOffered = true;
    if (this.mode === 'ai') {
      const epoch = this.epoch;
      this._sleep(this.d.aiDrawDelayMs).then(() => {
        if (epoch !== this.epoch || !this.drawPending || this.result) return;
        this.drawPending = false;
        // Simple heuristic: the machine accepts unless it is ahead in material.
        const ai = OTHER(this.myColor);
        if (this._material(ai) - this._material(this.myColor) <= 0) {
          this.emit('draw-answer', { accepted: true });
          this._end({ winner: null, reason: 'agreement' });
        } else {
          this.emit('draw-answer', { accepted: false });
          this._sync();
        }
      });
    } else {
      this._send({ t: 'draw-offer', gameId: this.gameId });
    }
    this._sync();
    return true;
  }

  answerDraw(accept) {
    if (!this.drawIncoming) return;
    this.drawIncoming = false;
    if (!this.chess || this.result) return;
    this._send({ t: accept ? 'draw-accept' : 'draw-decline', gameId: this.gameId });
    if (accept) this._end({ winner: null, reason: 'agreement' });
    else this._sync();
  }

  resign() {
    if (!this.chess || this.result) return false;
    if (this.mode === 'online') this._send({ t: 'resign', gameId: this.gameId });
    this._end({ winner: OTHER(this.myColor), reason: 'resign', loser: this.myColor });
    return true;
  }

  rematch() {
    if (this.mode === 'ai') { this.newAIGame(this.settings); return true; }
    if (this.mode !== 'online' || !this.result || this.peerLeft) return false;
    if (!this.rematchMe) {
      this.rematchMe = true;
      this._send({ t: 'rematch-offer', gameId: this.gameId });
    }
    this._checkRematch();
    this._sync();
    return true;
  }

  _checkRematch() {
    if (this.rematchMe && this.rematchThem && this.role === 'host') this._hostStart(OTHER(this.hostColor));
  }

  /** Keep waiting for a vanished peer (re-arms the long-away timer). */
  keepWaiting() { this._armAway(); }

  /** Give up on a vanished peer: the game is won by the player who stayed. */
  endForDisconnect() {
    if (this.mode !== 'online' || !this.chess || this.result) return;
    this._end({ winner: this.myColor, reason: 'disconnect', loser: OTHER(this.myColor) });
  }

  /** App hidden/visible. vs AI the clocks pause while hidden; online they cannot. */
  setHidden(hidden) {
    if (this.mode === 'ai') this._hold('hidden', hidden);
  }

  // --- clocks
  _hold(reason, on) {
    if (on) { this.holds.add(reason); if (this.clock) this.clock.pause(); }
    else { this.holds.delete(reason); this._runClock(); }
  }

  _runClock() {
    if (this.clock && this.chess && !this.result && !this.pendingEnd && !this.takeback && !this.holds.size) this.clock.resume();
  }

  _startTick() {
    if (this.tickId == null && this.clock && this.clock.enabled) {
      this.tickId = this.d.setInterval(() => this.tick(), this.d.tickMs);
    }
  }

  _stopTick() {
    if (this.tickId != null) { this.d.clearInterval(this.tickId); this.tickId = null; }
  }

  /** Called every tickMs (public for tests): flag-fall, low-time warning, UI tick. */
  tick() {
    if (!this.chess || this.result || this.pendingEnd || !this.clock) return;
    const c = this.clock, turn = this.chess.turn();
    if (c.running) {
      const left = c.left(turn);
      if (left <= 0) {
        if (this.mode !== 'online' || this.local[turn]) { this._flag(turn, true); return; }
        // the opponent may still be inside their takeback window (their clock is frozen there)
        const grace = this.d.flagGraceMs + (this._takebackOn() ? this.d.takebackMs : 0);
        if (this.peerPresent && left <= -grace) { this._flag(turn, true); return; }
      } else if (this.local[turn] && left <= 10000) {
        const s = Math.ceil(left / 1000);
        if (s !== this.warnSec) { this.warnSec = s; this.sound('tick'); }
      }
    }
    this.emit('tick', this.clockState());
  }

  _flag(color, announce) {
    if (!this.chess || this.result) return;
    const winner = OTHER(color);
    let mating = true;
    try { mating = this.chess.hasMatingMaterial(winner); } catch { /* assume yes */ }
    if (announce && this.mode === 'online') this._send({ t: 'timeout', gameId: this.gameId, color });
    this._end(mating ? { winner, reason: 'timeout', loser: color } : { winner: null, reason: 'timeout-draw', loser: color });
  }

  clockState() {
    const c = this.clock;
    if (!c || !this.chess) return null;
    const turn = this.result ? null : this._turnColor();
    const low = (col) => turn === col && c.enabled && c.left(col) <= 10000;
    return {
      game: c.hasGame ? { w: Math.max(0, c.remaining('w')), b: Math.max(0, c.remaining('b')), total: c.gameMs } : null,
      turn: c.hasTurn && turn ? { color: turn, ms: Math.max(0, c.turnRemaining()), total: c.turnMs } : null,
      active: turn,
      running: c.running,
      low: { w: low('w'), b: low('b') },
    };
  }

  // --- online
  _send(msg) {
    if (!this.net) return;
    try { this.net.send(msg); } catch (e) { console.warn('[game] send failed', e); }
  }

  _names() {
    const opp = OTHER(this.myColor);
    return { [this.myColor]: this.myName, [opp]: this.oppName };
  }

  _firstHostColor() {
    const c = this.pendingSettings && this.pendingSettings.color;
    return c === 'w' || c === 'b' ? c : (this.d.random() < 0.5 ? 'w' : 'b');
  }

  /** Send a chat line to the opponent (online only). Returns the entry or null. */
  sendChat(text) {
    const t = cleanChat(text);
    if (this.mode !== 'online' || !this.net || !t) return null;
    const id = randomId(this.d.random);
    this._send({ t: 'chat', id, text: t });
    return this._addChat({ id, mine: true, text: t });
  }

  _addChat({ id, mine, text }) {
    if (this.chatIds.has(id)) return null;
    this.chatIds.add(id);
    const e = { id, mine, text, at: this.d.now() };
    this.chat.push(e);
    if (this.chat.length > CHAT_KEEP) this.chat.splice(0, this.chat.length - CHAT_KEEP);
    this.emit('chat', e);
    return e;
  }

  _hostStart(hostColor) {
    const gameNo = this.gameNo + 1;
    const info = { gameId: `${randomId(this.d.random)}-${gameNo}`, gameNo, settings: this.pendingSettings, hostColor };
    this._send({ t: 'start', ...info });
    this._beginOnline(info, [], null, null, false);
  }

  _beginOnline(info, moves, clocks, result, resumed) {
    const s = normalizeSettings(info.settings);
    this.gameId = info.gameId;
    this.gameNo = +info.gameNo || 0;
    this.hostColor = info.hostColor === 'b' ? 'b' : 'w';
    this.pendingSettings = s;
    const myColor = this.role === 'host' ? this.hostColor : OTHER(this.hostColor);
    this.myColor = myColor;
    this._initGame({ mode: 'online', settings: s, myColor, names: this._names(), moves, clocks });
    this.undosLeft = 0;
    if (result && !this.result) {
      this.result = { winner: result.winner || null, reason: result.reason, loser: result.loser || null };
      this._stopActivity();
    }
    this._persistOnline();
    this.emit('started', { mode: 'online', myColor, settings: s, resumed: !!resumed, ply: this.moves.length });
    this._sync();
    if (this.result) this._announceLoadedResult();
  }

  _adopt(m) {
    this._beginOnline(m, Array.isArray(m.moves) ? m.moves : [], m.clocks || null, m.result || null, true);
  }

  /** Side whose clock is (or would be) running: during a takeback window still the mover. */
  _turnColor() { return this.takeback ? this.takeback.mv.color : this.chess.turn(); }

  /** Moves the opponent knows about (without a move still in its takeback window). */
  _sentMoves() { return (this.takeback ? this.moves.slice(0, -1) : this.moves).map(uci); }

  _syncMsg() {
    return { t: 'sync', gameId: this.gameId, gameNo: this.gameNo, settings: this.settings, hostColor: this.hostColor,
      moves: this._sentMoves(), clocks: this.clock ? this.clock.values() : null, result: this.result };
  }

  _requestSync() {
    const t = this.d.now();
    if (t - (this.syncReqAt || -1e9) < 1000) return;
    this.syncReqAt = t;
    this._send({ t: 'sync-request' });
  }

  _armAway() {
    this.d.clearTimeout(this.awayTimer);
    this.awayTimer = this.d.setTimeout(() => {
      this.awayTimer = null;
      if (this.mode === 'online' && !this.peerPresent && this.chess && !this.result) this.emit('peer-long-away');
    }, this.d.awayMs);
  }

  _onPeer(present) {
    if (this.mode !== 'online') return;
    this.peerPresent = present;
    if (present) {
      this.d.clearTimeout(this.awayTimer);
      this.awayTimer = null;
      this.peerLeft = false;
      this._send({ t: 'hello', v: 1, name: this.myName });
      if (this.gameId) this._send(this._syncMsg());
      else if (this.role === 'host') this._hostStart(this._firstHostColor());
      this._hold('peer', false);
    } else {
      this._hold('peer', true);
      if (this.chess && !this.result) this._armAway();
    }
    if (this.drawPending) this.drawPending = false;
    if (this.drawIncoming) { this.drawIncoming = false; this.emit('draw-cancel'); }
    this.emit('peer', present);
    this._sync();
  }

  _current(m) { return !!(this.chess && !this.result && m.gameId === this.gameId); }

  _onMsg(m) {
    if (!m || typeof m !== 'object' || this.mode !== 'online') return;
    if (m.t !== 'bye' && !this.peerPresent) this._onPeer(true); // a message proves presence
    // The opponent's view of the game never includes a move in its takeback window: take it back
    // before merging anything newer they send (normally impossible: it is not their turn).
    if (this.takeback) {
      const sent = this.moves.length - 1;
      if ((m.t === 'move' && m.gameId === this.gameId && m.n >= sent) ||
        (m.t === 'sync' && m.gameId && (m.gameId !== this.gameId || (Array.isArray(m.moves) && m.moves.length > sent)))) {
        this._dropTakeback();
      }
    }
    switch (m.t) {
      case 'hello': {
        const n = cleanName(m.name);
        this.oppName = n || defaultName(this.role === 'host' ? 'guest' : 'host');
        if (this.chess) this.names = this._names();
        this._persistOnline();
        this._sync();
        break;
      }
      case 'start':
        if (this.role === 'guest' && m.gameId && m.gameId !== this.gameId) this._adopt({ ...m, moves: [], clocks: null, result: null });
        break;
      case 'move': this._onRemoteMove(m); break;
      case 'resign':
        if (this._current(m)) this._end({ winner: this.myColor, reason: 'resign', loser: OTHER(this.myColor) });
        break;
      case 'draw-offer':
        if (!this._current(m)) break;
        if (this.drawPending) { // both offered at once: that is an agreement
          this._send({ t: 'draw-accept', gameId: this.gameId });
          this._end({ winner: null, reason: 'agreement' });
        } else {
          this.drawIncoming = true;
          this.emit('draw-offer');
          this._sync();
        }
        break;
      case 'draw-accept':
        if (this._current(m) && this.drawOffered) {
          this.emit('draw-answer', { accepted: true });
          this._end({ winner: null, reason: 'agreement' });
        }
        break;
      case 'draw-decline':
        if (this._current(m)) { this.drawPending = false; this.emit('draw-answer', { accepted: false }); this._sync(); }
        break;
      case 'rematch-offer':
        if (m.gameId === this.gameId && this.result && !this.rematchThem) {
          this.rematchThem = true;
          this.emit('rematch-offer');
          this._checkRematch();
          this._sync();
        }
        break;
      case 'timeout':
        if (this._current(m) && (m.color === 'w' || m.color === 'b')) this._flag(m.color, false);
        break;
      case 'sync-request':
        if (this.gameId) this._send(this._syncMsg());
        break;
      case 'sync': this._onSync(m); break;
      case 'chat': {
        const t = cleanChat(m.text);
        if (t && m.id) this._addChat({ id: 'r:' + String(m.id).slice(0, 40), mine: false, text: t });
        break;
      }
      case 'bye':
        this.peerLeft = true;
        if (this.chess && !this.result) this._end({ winner: this.myColor, reason: 'abandon', loser: OTHER(this.myColor) });
        else this.emit('peer-left');
        this._sync();
        break;
      default: break;
    }
  }

  _onRemoteMove(m) {
    if (!this.chess || m.gameId !== this.gameId) { this._requestSync(); return; }
    if (this.result) return;
    const n = this.moves.length;
    if (!(m.n >= 0) || m.n < n) return; // duplicate / already known
    if (m.n > n || this.local[this.chess.turn()]) { this._requestSync(); return; }
    const mv = this._apply(m);
    if (!mv) { this._requestSync(); return; }
    if (m.clocks && m.clocks[mv.color] != null) this.clock.set(mv.color, m.clocks[mv.color]);
    this.selected = null;
    this._clearHint();
    this.emit('opponent-move', mv);
    this._play(mv);
  }

  _onSync(m) {
    if (!m.gameId) return; // the peer has no game yet: our own start/sync covers it
    if (m.gameId !== this.gameId) {
      if (this.role === 'guest' || !this.gameId) this._adopt(m);
      return;
    }
    const mine = this.moves.map(uci);
    const theirs = Array.isArray(m.moves) ? m.moves : [];
    const n = Math.min(mine.length, theirs.length);
    for (let i = 0; i < n; i++) {
      if (mine[i] !== theirs[i]) { if (this.role === 'guest') this._adopt(m); return; }
    }
    if (theirs.length > mine.length) {
      if (this.result) { if (this.role === 'guest') this._adopt(m); return; }
      let last = null;
      for (const u of theirs.slice(mine.length)) {
        last = this._apply(parseUci(u));
        if (!last) { if (this.role === 'guest') this._adopt(m); return; }
      }
      this._adoptClocks(m.clocks, true);
      this.selected = null;
      this._clearHint();
      if (theirs.length - mine.length === 1) { this.emit('opponent-move', last); this._play(last); }
      else this._resetBoard();
    } else if (theirs.length === mine.length) {
      this._adoptClocks(m.clocks, false);
    }
    if (m.result && !this.result && theirs.length >= mine.length) this._end(m.result);
    this._persistOnline();
    this._sync();
  }

  _adoptClocks(clocks, all) {
    if (!clocks || !this.clock || !this.clock.hasGame) return;
    for (const col of ['w', 'b']) {
      if ((all || !this.local[col]) && clocks[col] != null) this.clock.set(col, clocks[col]);
    }
  }

  _persistOnline() {
    if (this.mode !== 'online' || !this.gameId || !this.chess || this.meta.noPersist) return;
    storeSet(this.d.storage, ONLINE_KEY, {
      v: 1, code: this.meta.code || null, role: this.role, name: this.myName, oppName: this.oppName,
      gameId: this.gameId, gameNo: this.gameNo, hostColor: this.hostColor, settings: this.settings,
      moves: this._sentMoves(), clocks: this.clock.values(), result: this.result, t: this.d.wall(),
    });
  }

  _save() {
    if (this.mode === 'online') { this._persistOnline(); return; }
    if (this.mode !== 'ai' || !this.chess || this.result || this.noSave || this.startFen) return;
    if (!this.moves.length) { storeDel(this.d.storage, SAVE_KEY); return; }
    storeSet(this.d.storage, SAVE_KEY, {
      v: 1, settings: this.settings, myColor: this.myColor, moves: this.moves.map(uci),
      clocks: this.clock.values(), undosLeft: Number.isFinite(this.undosLeft) ? this.undosLeft : null, t: this.d.wall(),
    });
  }

  // --- derived state
  _material(color) {
    let s = 0;
    for (const row of this.chess.board()) for (const p of row) if (p && p.color === color) s += VALUE[p.type];
    return s;
  }

  _captured() {
    const cap = { w: [], b: [] };
    for (const m of this.moves) if (m.captured) cap[m.color].push(m.captured);
    for (const k of ['w', 'b']) cap[k].sort((a, b) => VALUE[b] - VALUE[a]);
    return cap;
  }

  /** Own pieces attacked by the opponent and either undefended or attacked by something cheaper. */
  _threatened(color) {
    const c = this.chess, opp = OTHER(color), out = [];
    try {
      for (const row of c.board()) {
        for (const p of row) {
          if (!p || p.color !== color || p.type === 'k') continue;
          const att = c.attackers(p.square, opp);
          if (!att.length) continue;
          const def = c.attackers(p.square, color);
          const cheapest = Math.min(...att.map((s) => { const a = c.get(s); return a ? ATTACKER_VALUE[a.type] : 100; }));
          if (!def.length || cheapest < VALUE[p.type]) out.push(p.square);
        }
      }
    } catch { /* engine without attackers(): no warnings */ }
    return out;
  }

  _paintHighlights() {
    const c = this.chess, h = {};
    const last = this.moves[this.moves.length - 1];
    if (last) h.lastMove = [last.from, last.to];
    if (c.inCheck()) h.check = c.kingSquare(c.turn());
    if (this.selected) {
      h.selected = this.selected;
      if (this.help.dots) {
        const seen = new Map();
        for (const m of c.moves({ square: this.selected })) if (!seen.has(m.to)) seen.set(m.to, { to: m.to, capture: !!m.isCapture });
        h.legal = [...seen.values()];
      }
    }
    if (this.hintMove) h.hint = this.hintMove;
    if (this.help.threats && !this.result && !this.pendingEnd && this.local[c.turn()]) {
      const t = this._threatened(c.turn());
      if (t.length) h.threatened = t;
    }
    try { this.board.setHighlights(h); } catch (e) { console.warn(e); }
  }

  _sync() {
    if (this.chess) {
      this._paintHighlights();
      try { this.board.setInteractive(!this.result); } catch { /* ignore */ }
    }
    this.emit('state', this.state());
  }

  state() {
    const c = this.chess;
    const turn = c ? c.turn() : null;
    const active = !!(c && !this.result && !this.pendingEnd);
    return {
      mode: this.mode, role: this.role, started: !!c, active, result: this.result,
      settings: this.settings || null, level: this.settings ? this.settings.level : 1, help: this.help || null,
      myColor: this.myColor, orientation: this.orientation, turn,
      myTurn: active && !!this.local[turn],
      names: this.names || {}, ply: this.moves.length,
      sans: this.moves.map((m) => m.san),
      captured: c ? this._captured() : { w: [], b: [] },
      material: c ? this._material('w') - this._material('b') : 0,
      inCheck: !!(c && c.inCheck()),
      thinking: this.thinking, hinting: this.hinting, busy: this.anims > 0,
      takeback: this.takeback ? { ply: this.moves.length, left: Math.max(0, this.takeback.until - this.d.now()), total: this.d.takebackMs } : null,
      canUndo: this.canUndo(), undosLeft: this.undosLeft, canHint: this.canHint(), canDraw: this.canDraw(),
      drawPending: this.drawPending, drawIncoming: this.drawIncoming,
      peerPresent: this.peerPresent, peerLeft: this.peerLeft,
      rematch: { me: this.rematchMe, them: this.rematchThem },
      clocks: this.clockState(),
    };
  }

  // --- utils
  _q(fn) {
    this.queue = this.queue.catch(() => {}).then(fn);
    return this.queue.catch((e) => console.warn('[game] board task failed', e));
  }
  _sleep(ms) { return new Promise((r) => this.d.setTimeout(r, Math.max(0, ms))); }
  _withTimeout(p, ms) {
    return new Promise((resolve, reject) => {
      const id = this.d.setTimeout(() => reject(new Error('timeout')), ms);
      Promise.resolve(p).then((v) => { this.d.clearTimeout(id); resolve(v); }, (e) => { this.d.clearTimeout(id); reject(e); });
    });
  }
}

function aiNames(myColor) { return { [myColor]: 'Tú', [OTHER(myColor)]: 'La máquina' }; }

function randomId(rnd) {
  let s = '';
  for (let i = 0; i < 10; i++) s += 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(rnd() * 32)];
  return s;
}
