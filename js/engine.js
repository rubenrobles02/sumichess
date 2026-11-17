// SumiChess rules engine: 0x88 board with fast make/unmake, zero dependencies.
// Runs unchanged in the browser main thread, in module Workers and in Node (ESM).
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Piece codes: type 1..6, black pieces have bit 8 set. Squares are 0x88 indices (a1 = 0, h8 = 0x77).
export const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
// Internal move int: from | to << 7 | promoType << 14 | flags << 17
export const F_CAP = 1, F_EP = 2, F_CASTLE = 4, F_DOUBLE = 8;
const TYPES = ' pnbrqk', PCHR = ' PNBRQK  pnbrqk', FILES = 'abcdefgh';
export const SQ64 = new Int32Array(64), SQ_NAME = [];
for (let i = 0; i < 64; i++) { const s = (i >> 3) << 4 | (i & 7); SQ64[i] = s; SQ_NAME[s] = FILES[i & 7] + ((i >> 3) + 1); }
export const sqIdx = s => typeof s === 'string' && /^[a-h][1-8]$/.test(s) ? (s.charCodeAt(1) - 49) * 16 + s.charCodeAt(0) - 97 : -1;
export const N_OFF = [33, 31, 18, 14, -33, -31, -18, -14], B_OFF = [15, 17, -15, -17],
  R_OFF = [16, 1, -16, -1], K_OFF = [16, 17, 1, -15, -16, -17, -1, 15];
const CMASK = new Int8Array(128).fill(15); // castling rights kept when a move touches the square
CMASK[0] = 13; CMASK[4] = 12; CMASK[7] = 14; CMASK[0x70] = 7; CMASK[0x74] = 3; CMASK[0x77] = 11;

// Zobrist keys as two 32-bit halves (deterministic xorshift32).
let seed = 0x2545f491;
const rnd = () => (seed ^= seed << 13, seed ^= seed >>> 17, seed ^= seed << 5);
const zt = n => Int32Array.from({ length: n }, rnd);
export const ZP_L = zt(2048), ZP_H = zt(2048), ZC_L = zt(16), ZC_H = zt(16), ZE_L = zt(8), ZE_H = zt(8);
export const ZS_L = rnd(), ZS_H = rnd();

/** Is square `sq` attacked by side `by` (0 white, 1 black) on board `b`? */
export function attacked(b, sq, by) {
  const c = by << 3; let s;
  if (by) { s = sq + 15; if (!(s & 0x88) && b[s] === 9) return true; s = sq + 17; if (!(s & 0x88) && b[s] === 9) return true; }
  else { s = sq - 15; if (!(s & 0x88) && b[s] === 1) return true; s = sq - 17; if (!(s & 0x88) && b[s] === 1) return true; }
  const n = KNIGHT | c, k = KING | c, bi = BISHOP | c, r = ROOK | c, q = QUEEN | c;
  for (let i = 0; i < 8; i++) {
    s = sq + N_OFF[i]; if (!(s & 0x88) && b[s] === n) return true;
    s = sq + K_OFF[i]; if (!(s & 0x88) && b[s] === k) return true;
  }
  for (let i = 0; i < 4; i++) {
    let d = B_OFF[i];
    for (s = sq + d; !(s & 0x88); s += d) { const p = b[s]; if (p) { if (p === bi || p === q) return true; break; } }
    d = R_OFF[i];
    for (s = sq + d; !(s & 0x88); s += d) { const p = b[s]; if (p) { if (p === r || p === q) return true; break; } }
  }
  return false;
}

/** Does the piece on `f` attack square `t` (ignoring pins)? */
function attacksSq(b, f, t) {
  const p = b[f], ty = p & 7, d = t - f;
  if (ty === PAWN) return p & 8 ? d === -15 || d === -17 : d === 15 || d === 17;
  if (ty === KNIGHT) return N_OFF.includes(d);
  if (ty === KING) return K_OFF.includes(d);
  const dr = (t >> 4) - (f >> 4), df = (t & 7) - (f & 7), diag = Math.abs(dr) === Math.abs(df), line = !dr || !df;
  if (!(ty === BISHOP ? diag : ty === ROOK ? line : diag || line)) return false;
  const step = Math.sign(dr) * 16 + Math.sign(df);
  for (let s = f + step; s !== t; s += step) if (b[s]) return false;
  return true;
}

function addPromo(buf, n, base, caps) {
  buf[n++] = base | QUEEN << 14;
  if (!caps) { buf[n++] = base | KNIGHT << 14; buf[n++] = base | ROOK << 14; buf[n++] = base | BISHOP << 14; }
  return n;
}

/** Parse + validate a FEN. Returns a state object or null. */
function parseFen(fen) {
  if (typeof fen !== 'string') return null;
  const f = fen.trim().split(/\s+/);
  if (f.length < 4 || f.length > 6) return null;
  const rows = f[0].split('/');
  if (rows.length !== 8) return null;
  const b = new Int8Array(128), kings = [-1, -1], cnt = [0, 0], pawns = [0, 0];
  for (let i = 0; i < 8; i++) {
    let file = 0, digit = false;
    for (const ch of rows[i]) {
      if (ch >= '1' && ch <= '8') { if (digit) return null; file += +ch; digit = true; continue; }
      const t = TYPES.indexOf(ch.toLowerCase()), c = ch > 'Z' ? 1 : 0, sq = (7 - i) << 4 | file;
      if (t < 1 || file > 7) return null;
      if (t === PAWN) { if (i === 0 || i === 7) return null; pawns[c]++; }
      if (t === KING) { if (kings[c] >= 0) return null; kings[c] = sq; }
      cnt[c]++; b[sq] = t | c << 3; file++; digit = false;
    }
    if (file !== 8) return null;
  }
  if (kings[0] < 0 || kings[1] < 0 || cnt[0] > 16 || cnt[1] > 16 || pawns[0] > 8 || pawns[1] > 8) return null;
  if (f[1] !== 'w' && f[1] !== 'b') return null;
  const side = f[1] === 'b' ? 1 : 0;
  if (!/^(-|K?Q?k?q?)$/.test(f[2]) || !f[2]) return null;
  let castle = 0;
  for (const ch of f[2]) castle |= ch === 'K' ? 1 : ch === 'Q' ? 2 : ch === 'k' ? 4 : ch === 'q' ? 8 : 0;
  // Drop rights the placement cannot support (king/rook not on their original squares).
  if (b[4] !== KING) castle &= ~3;
  if (b[7] !== ROOK) castle &= ~1;
  if (b[0] !== ROOK) castle &= ~2;
  if (b[0x74] !== (KING | 8)) castle &= ~12;
  if (b[0x77] !== (ROOK | 8)) castle &= ~4;
  if (b[0x70] !== (ROOK | 8)) castle &= ~8;
  let ep = -1;
  if (f[3] !== '-') {
    ep = sqIdx(f[3]);
    if (ep < 0 || ep >> 4 !== (side ? 2 : 5)) return null;
    const pawnSq = ep + (side ? 16 : -16), origin = ep + (side ? -16 : 16), mine = PAWN | side << 3;
    if (b[pawnSq] !== (PAWN | (side ^ 1) << 3) || b[ep] || b[origin]) return null;
    // Keep the square only when a capture is at least pseudo-legal (normalised like make()).
    if (!(!(pawnSq + 1 & 0x88) && b[pawnSq + 1] === mine || !(pawnSq - 1 & 0x88) && b[pawnSq - 1] === mine)) ep = -1;
  }
  const half = f[4] ?? '0', full = f[5] ?? '1';
  if (!/^\d+$/.test(half) || !/^\d+$/.test(full) || +full < 1) return null;
  if (attacked(b, kings[side ^ 1], side)) return null; // side not to move cannot be in check
  return { b, side, castle, ep, half: +half, full: +full, kings };
}

const TMP = new Int32Array(1024);

export class Chess {
  constructor(fen = START_FEN) {
    this.b = new Int8Array(128); this.kings = [4, 0x74];
    this.U = new Int32Array(8 * 256); this.u = 0; // undo frames: move, captured, castle, ep, half, hashLo, hashHi
    this.side = 0; this.castle = 0; this.ep = -1; this.half = 0; this.full = 1; this.hlo = 0; this.hhi = 0;
    this._hist = []; this._keys = []; this._start = START_FEN;
    if (!this.load(fen)) throw new Error('Invalid FEN: ' + fen);
  }

  load(fen) {
    const st = parseFen(fen);
    if (!st) return false;
    this.b.set(st.b); this.kings = st.kings; this.side = st.side; this.castle = st.castle; this.ep = st.ep;
    this.half = st.half; this.full = st.full; this.u = 0;
    this._rehash();
    this._hist = []; this._start = this.fen(); this._keys = [this._key()];
    return true;
  }
  reset() { this.load(START_FEN); }

  fen() {
    let s = '';
    for (let r = 7; r >= 0; r--) {
      let e = 0;
      for (let f = 0; f < 8; f++) {
        const p = this.b[r << 4 | f];
        if (!p) e++; else { if (e) s += e; e = 0; s += PCHR[p]; }
      }
      if (e) s += e;
      if (r) s += '/';
    }
    const c = this.castle, cs = (c & 1 ? 'K' : '') + (c & 2 ? 'Q' : '') + (c & 4 ? 'k' : '') + (c & 8 ? 'q' : '') || '-';
    return `${s} ${this.side ? 'b' : 'w'} ${cs} ${this.ep >= 0 ? SQ_NAME[this.ep] : '-'} ${this.half} ${this.full}`;
  }
  turn() { return this.side ? 'b' : 'w'; }
  get(square) {
    const i = sqIdx(square), p = i < 0 ? 0 : this.b[i];
    return p ? { type: TYPES[p & 7], color: p & 8 ? 'b' : 'w' } : null;
  }
  board() {
    const rows = [];
    for (let r = 7; r >= 0; r--) {
      const row = [];
      for (let f = 0; f < 8; f++) {
        const s = r << 4 | f, p = this.b[s];
        row.push(p ? { type: TYPES[p & 7], color: p & 8 ? 'b' : 'w', square: SQ_NAME[s] } : null);
      }
      rows.push(row);
    }
    return rows;
  }

  moves(opts) {
    const legal = this._legal(), before = this.fen(), sq = opts && opts.square ? sqIdx(opts.square) : null;
    const out = [];
    for (const m of legal) if (sq === null || (m & 127) === sq) out.push(this._obj(m, legal, before));
    return out;
  }
  move(mv) {
    const legal = this._legal();
    let m = 0;
    if (typeof mv === 'string') m = this._parse(mv, legal);
    else if (mv && typeof mv === 'object') m = this._find(legal, sqIdx(mv.from), sqIdx(mv.to), mv.promotion);
    if (!m) return null;
    const o = this._obj(m, legal, this.fen());
    this._make(m); this._hist.push(o); this._keys.push(this._key());
    return o;
  }
  undo() {
    const o = this._hist.pop();
    if (!o) return null;
    this._unmake(); this._keys.pop();
    return o;
  }
  history() { return this._hist.slice(); }

  inCheck() { return attacked(this.b, this.kings[this.side], this.side ^ 1); }
  isCheckmate() { return this.inCheck() && !this._hasLegal(); }
  isStalemate() { return !this.inCheck() && !this._hasLegal(); }
  isInsufficientMaterial() {
    let n = 0, bl = 0, bd = 0;
    for (let i = 0; i < 64; i++) {
      const s = SQ64[i], t = this.b[s] & 7;
      if (t === PAWN || t === ROOK || t === QUEEN) return false;
      if (t === KNIGHT) n++; else if (t === BISHOP) ((s >> 4) + s) & 1 ? bl++ : bd++;
    }
    return n + bl + bd <= 1 || (!n && (!bl || !bd));
  }
  isThreefoldRepetition() {
    const k = this._keys, last = k[k.length - 1];
    let n = 0;
    for (const x of k) if (x === last) n++;
    return n >= 3;
  }
  isFiftyMoves() { return this.half >= 100 && !this.isCheckmate(); }
  isDraw() { return this.isStalemate() || this.isInsufficientMaterial() || this.isThreefoldRepetition() || this.isFiftyMoves(); }
  isGameOver() { return this.isCheckmate() || this.isDraw(); }
  kingSquare(color) { return SQ_NAME[this.kings[color === 'b' ? 1 : 0]]; }
  attackers(square, byColor) {
    const t = sqIdx(square), c = byColor === 'b' ? 8 : 0, out = [];
    if (t < 0) return out;
    for (let i = 0; i < 64; i++) {
      const s = SQ64[i], p = this.b[s];
      if (p && (p & 8) === c && s !== t && attacksSq(this.b, s, t)) out.push(SQ_NAME[s]);
    }
    return out;
  }
  hasMatingMaterial(color) {
    const c = color === 'b' ? 8 : 0;
    let n = 0, bl = 0, bd = 0;
    for (let i = 0; i < 64; i++) {
      const s = SQ64[i], p = this.b[s], t = p & 7;
      if (!p || (p & 8) !== c) continue;
      if (t === PAWN || t === ROOK || t === QUEEN) return true;
      if (t === KNIGHT) n++; else if (t === BISHOP) ((s >> 4) + s) & 1 ? bl++ : bd++;
    }
    return n + bl + bd >= 2 && !(!n && (!bl || !bd));
  }
  pgn(headers = {}) {
    const h = { Event: '?', Site: '?', Date: '????.??.??', Round: '?', White: '?', Black: '?', Result: this._result(), ...headers };
    if (this._start !== START_FEN && !h.FEN) { h.SetUp = '1'; h.FEN = this._start; }
    const tags = Object.entries(h).map(([k, v]) => `[${k} "${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`);
    const sf = this._start.split(' '), t = [];
    let num = +sf[5], black = sf[1] === 'b';
    this._hist.forEach((m, i) => {
      if (!black) t.push(num + '.'); else if (!i) t.push(num + '...');
      t.push(m.san);
      if (black) num++;
      black = !black;
    });
    t.push(h.Result);
    return tags.join('\n') + '\n\n' + t.join(' ');
  }
  /** Perft node count (testing / benchmarking). */
  perft(depth) { return depth < 1 ? 1 : this._perft(depth, new Int32Array(depth * 512), 0); }

  // ---------------------------------------------------------------- internals (also used by the AI)
  _result() { return this.isCheckmate() ? (this.side ? '1-0' : '0-1') : this.isDraw() ? '1/2-1/2' : '*'; }
  _rehash() {
    let lo = 0, hi = 0;
    for (let i = 0; i < 64; i++) { const s = SQ64[i], p = this.b[s]; if (p) { lo ^= ZP_L[p << 7 | s]; hi ^= ZP_H[p << 7 | s]; } }
    lo ^= ZC_L[this.castle]; hi ^= ZC_H[this.castle];
    if (this.ep >= 0) { lo ^= ZE_L[this.ep & 7]; hi ^= ZE_H[this.ep & 7]; }
    if (this.side) { lo ^= ZS_L; hi ^= ZS_H; }
    this.hlo = lo; this.hhi = hi;
  }
  /** Repetition identity: placement, side, castling, e.p. square only if an e.p. capture is legal. */
  _key() {
    const f = this.fen().split(' ');
    let ep = '-';
    if (this.ep >= 0) for (const m of this._legal()) if (m >>> 17 & F_EP) { ep = f[3]; break; }
    return f[0] + ' ' + f[1] + ' ' + f[2] + ' ' + ep;
  }
  /** Pseudo-legal moves into buf[n..]; caps=1 → captures and queen promotions only. Returns new end. */
  _gen(buf, n, caps) {
    const b = this.b, us = this.side, own = us << 3, ep = this.ep;
    for (let i = 0; i < 64; i++) {
      const from = SQ64[i], p = b[from];
      if (!p || (p & 8) !== own) continue;
      const t = p & 7;
      if (t === PAWN) {
        const dir = us ? -16 : 16, r = from >> 4, promo = r === (us ? 1 : 6);
        let to = from + dir;
        if (!b[to]) {
          if (promo) n = addPromo(buf, n, from | to << 7, caps);
          else if (!caps) {
            buf[n++] = from | to << 7;
            if (r === (us ? 6 : 1) && !b[to + dir]) buf[n++] = from | (to + dir) << 7 | F_DOUBLE << 17;
          }
        }
        for (let k = -1; k <= 1; k += 2) {
          to = from + dir + k;
          if (to & 0x88) continue;
          const q = b[to];
          if (q && (q & 8) !== own) {
            if (promo) n = addPromo(buf, n, from | to << 7 | F_CAP << 17, caps);
            else buf[n++] = from | to << 7 | F_CAP << 17;
          } else if (to === ep) buf[n++] = from | to << 7 | (F_CAP | F_EP) << 17;
        }
      } else if (t === KNIGHT || t === KING) {
        const offs = t === KNIGHT ? N_OFF : K_OFF;
        for (let k = 0; k < 8; k++) {
          const to = from + offs[k];
          if (to & 0x88) continue;
          const q = b[to];
          if (!q) { if (!caps) buf[n++] = from | to << 7; } else if ((q & 8) !== own) buf[n++] = from | to << 7 | F_CAP << 17;
        }
        if (t === KING && !caps && this.castle) n = this._castles(buf, n, from);
      } else {
        const offs = t === BISHOP ? B_OFF : t === ROOK ? R_OFF : K_OFF;
        for (let k = 0; k < offs.length; k++) {
          const d = offs[k];
          for (let to = from + d; !(to & 0x88); to += d) {
            const q = b[to];
            if (!q) { if (!caps) buf[n++] = from | to << 7; continue; }
            if ((q & 8) !== own) buf[n++] = from | to << 7 | F_CAP << 17;
            break;
          }
        }
      }
    }
    return n;
  }
  _castles(buf, n, from) {
    const b = this.b, c = this.castle;
    if (!this.side) {
      if (from !== 4) return n;
      if (c & 1 && !b[5] && !b[6] && b[7] === ROOK && !attacked(b, 4, 1) && !attacked(b, 5, 1)) buf[n++] = 4 | 6 << 7 | F_CASTLE << 17;
      if (c & 2 && !b[3] && !b[2] && !b[1] && b[0] === ROOK && !attacked(b, 4, 1) && !attacked(b, 3, 1)) buf[n++] = 4 | 2 << 7 | F_CASTLE << 17;
    } else {
      if (from !== 0x74) return n;
      if (c & 4 && !b[0x75] && !b[0x76] && b[0x77] === 12 && !attacked(b, 0x74, 0) && !attacked(b, 0x75, 0)) buf[n++] = 0x74 | 0x76 << 7 | F_CASTLE << 17;
      if (c & 8 && !b[0x73] && !b[0x72] && !b[0x71] && b[0x70] === 12 && !attacked(b, 0x74, 0) && !attacked(b, 0x73, 0)) buf[n++] = 0x74 | 0x72 << 7 | F_CASTLE << 17;
    }
    return n; // the destination square is checked by the generic legality test
  }
  _frame() {
    const i = this.u++ << 3;
    if (i >= this.U.length) { const n = new Int32Array(this.U.length * 2); n.set(this.U); this.U = n; }
    return i;
  }
  _make(m) {
    const i = this._frame(), U = this.U, b = this.b, us = this.side;
    const from = m & 127, to = m >> 7 & 127, fl = m >>> 17, pc = b[from];
    const cs = fl & F_EP ? to + (us ? 16 : -16) : to, cap = b[cs];
    U[i] = m; U[i + 1] = cap; U[i + 2] = this.castle; U[i + 3] = this.ep; U[i + 4] = this.half; U[i + 5] = this.hlo; U[i + 6] = this.hhi;
    let lo = this.hlo ^ ZS_L, hi = this.hhi ^ ZS_H, k;
    if (this.ep >= 0) { lo ^= ZE_L[this.ep & 7]; hi ^= ZE_H[this.ep & 7]; this.ep = -1; }
    if (cap) { b[cs] = 0; k = cap << 7 | cs; lo ^= ZP_L[k]; hi ^= ZP_H[k]; }
    const pr = m >> 14 & 7, np = pr ? pr | us << 3 : pc;
    b[from] = 0; b[to] = np;
    k = pc << 7 | from; lo ^= ZP_L[k]; hi ^= ZP_H[k];
    k = np << 7 | to; lo ^= ZP_L[k]; hi ^= ZP_H[k];
    if ((pc & 7) === KING) {
      this.kings[us] = to;
      if (fl & F_CASTLE) {
        const rf = to > from ? from + 3 : from - 4, rt = to > from ? from + 1 : from - 1, rk = b[rf];
        b[rf] = 0; b[rt] = rk;
        lo ^= ZP_L[rk << 7 | rf] ^ ZP_L[rk << 7 | rt]; hi ^= ZP_H[rk << 7 | rf] ^ ZP_H[rk << 7 | rt];
      }
    }
    const c = this.castle & CMASK[from] & CMASK[to];
    if (c !== this.castle) { lo ^= ZC_L[this.castle] ^ ZC_L[c]; hi ^= ZC_H[this.castle] ^ ZC_H[c]; this.castle = c; }
    if (fl & F_DOUBLE) { // e.p. square only recorded when an enemy pawn could capture
      const ep = PAWN | (us ^ 1) << 3;
      if (!(to + 1 & 0x88) && b[to + 1] === ep || !(to - 1 & 0x88) && b[to - 1] === ep) {
        const e = (from + to) >> 1; this.ep = e; lo ^= ZE_L[e & 7]; hi ^= ZE_H[e & 7];
      }
    }
    this.half = cap || (pc & 7) === PAWN ? 0 : this.half + 1;
    if (us) this.full++;
    this.side = us ^ 1; this.hlo = lo; this.hhi = hi;
  }
  _makeNull() {
    const i = this._frame(), U = this.U;
    U[i] = 0; U[i + 1] = 0; U[i + 2] = this.castle; U[i + 3] = this.ep; U[i + 4] = this.half; U[i + 5] = this.hlo; U[i + 6] = this.hhi;
    this.hlo ^= ZS_L; this.hhi ^= ZS_H;
    if (this.ep >= 0) { this.hlo ^= ZE_L[this.ep & 7]; this.hhi ^= ZE_H[this.ep & 7]; this.ep = -1; }
    this.half = 0; this.side ^= 1;
  }
  _unmake() {
    const i = --this.u << 3, U = this.U, b = this.b, m = U[i];
    this.castle = U[i + 2]; this.ep = U[i + 3]; this.half = U[i + 4]; this.hlo = U[i + 5]; this.hhi = U[i + 6];
    const us = this.side ^= 1;
    if (!m) return; // null move
    if (us) this.full--;
    const from = m & 127, to = m >> 7 & 127, fl = m >>> 17, p = m >> 14 & 7 ? PAWN | us << 3 : b[to];
    b[from] = p;
    if (fl & F_EP) { b[to] = 0; b[to + (us ? 16 : -16)] = U[i + 1]; } else b[to] = U[i + 1];
    if ((p & 7) === KING) {
      this.kings[us] = from;
      if (fl & F_CASTLE) { const rf = to > from ? from + 3 : from - 4, rt = to > from ? from + 1 : from - 1; b[rf] = b[rt]; b[rt] = 0; }
    }
  }
  _legal() {
    const n = this._gen(TMP, 0, 0), us = this.side, out = [];
    for (let i = 0; i < n; i++) {
      const m = TMP[i];
      this._make(m);
      if (!attacked(this.b, this.kings[us], us ^ 1)) out.push(m);
      this._unmake();
    }
    return out;
  }
  _hasLegal() {
    const n = this._gen(TMP, 512, 0), us = this.side;
    for (let i = 512; i < n; i++) {
      this._make(TMP[i]);
      const ok = !attacked(this.b, this.kings[us], us ^ 1);
      this._unmake();
      if (ok) return true;
    }
    return false;
  }
  _perft(d, buf, s) {
    const e = this._gen(buf, s, 0), us = this.side;
    let n = 0;
    for (let i = s; i < e; i++) {
      this._make(buf[i]);
      if (!attacked(this.b, this.kings[us], us ^ 1)) n += d > 1 ? this._perft(d - 1, buf, e) : 1;
      this._unmake();
    }
    return n;
  }
  /** SAN of internal move `m` (must be in `legal`). */
  _san(m, legal, suffix = true) {
    const from = m & 127, to = m >> 7 & 127, fl = m >>> 17, pr = m >> 14 & 7, p = this.b[from], t = p & 7;
    let s;
    if (fl & F_CASTLE) s = to > from ? 'O-O' : 'O-O-O';
    else if (t === PAWN) s = (fl & F_CAP ? FILES[from & 7] + 'x' : '') + SQ_NAME[to] + (pr ? '=' + PCHR[pr] : '');
    else {
      let amb = 0, sf = 0, sr = 0;
      for (const o of legal) {
        const f = o & 127;
        if (f !== from && (o >> 7 & 127) === to && this.b[f] === p) { amb = 1; if ((f & 7) === (from & 7)) sf = 1; if (f >> 4 === from >> 4) sr = 1; }
      }
      s = PCHR[t] + (amb ? (!sf ? FILES[from & 7] : !sr ? String((from >> 4) + 1) : SQ_NAME[from]) : '') + (fl & F_CAP ? 'x' : '') + SQ_NAME[to];
    }
    if (suffix) { this._make(m); if (this.inCheck()) s += this._hasLegal() ? '+' : '#'; this._unmake(); }
    return s;
  }
  _obj(m, legal, before) {
    const from = m & 127, to = m >> 7 & 127, fl = m >>> 17, pr = m >> 14 & 7, b = this.b, us = this.side;
    const cs = fl & F_EP ? to + (us ? 16 : -16) : to;
    const o = { color: us ? 'b' : 'w', from: SQ_NAME[from], to: SQ_NAME[to], piece: TYPES[b[from] & 7] };
    if (fl & F_CAP) o.captured = TYPES[b[cs] & 7];
    if (pr) o.promotion = TYPES[pr];
    const san = this._san(m, legal, false);
    this._make(m);
    const check = this.inCheck(), mate = check && !this._hasLegal(), after = this.fen();
    this._unmake();
    o.san = san + (mate ? '#' : check ? '+' : '');
    o.isCapture = !!(fl & F_CAP);
    o.isEnPassant = !!(fl & F_EP);
    if (fl & F_CAP) o.capturedSquare = SQ_NAME[cs];
    o.castle = fl & F_CASTLE ? (to > from ? 'k' : 'q') : null;
    if (o.castle) { o.rookFrom = SQ_NAME[to > from ? from + 3 : from - 4]; o.rookTo = SQ_NAME[to > from ? from + 1 : from - 1]; }
    o.isCheck = check; o.isCheckmate = mate; o.before = before; o.after = after;
    return o;
  }
  _find(legal, f, t, promo) {
    const want = promo ? TYPES.indexOf(String(promo).toLowerCase()) : QUEEN;
    for (const m of legal) {
      const pr = m >> 14 & 7;
      if ((m & 127) === f && (m >> 7 & 127) === t && (!pr || pr === want)) return m;
    }
    return 0;
  }
  /** SAN (strict, then forgiving) or coordinate notation ("e2e4", "e7e8q") → internal move or 0. */
  _parse(str, legal) {
    let s = str.trim().replace(/[+#!?]+$/, '').replace(/\s*e\.p\.$/i, '');
    if (/^[0O]-[0O](-[0O])?$/.test(s)) s = s.replace(/0/g, 'O');
    for (const m of legal) if (this._san(m, legal, false) === s) return m;
    let r = /^([a-h][1-8])[-x]?([a-h][1-8])=?([qrbnQRBN])?$/.exec(s);
    if (r) return this._find(legal, sqIdx(r[1]), sqIdx(r[2]), r[3]);
    r = /^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])=?([QRBNqrbn])?$/.exec(s);
    if (!r) return 0;
    const t = r[1] ? PCHR.indexOf(r[1]) : PAWN, to = sqIdx(r[4]), want = r[5] ? TYPES.indexOf(r[5].toLowerCase()) : QUEEN;
    const hits = legal.filter(m => {
      const f = m & 127, pr = m >> 14 & 7;
      return (m >> 7 & 127) === to && (this.b[f] & 7) === t && (!r[2] || FILES[f & 7] === r[2]) &&
        (!r[3] || (f >> 4) + 1 === +r[3]) && (!pr || pr === want);
    });
    return hits.length === 1 ? hits[0] : 0;
  }
}
