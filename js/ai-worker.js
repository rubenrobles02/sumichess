// SumiChess AI: iterative-deepening PVS alpha-beta (TT, quiescence, null move, LMR, killers/history)
// with a tapered PeSTO evaluation. Runs as a module Worker (message {id, fen, level, mode,
// maxTimeMs, history} → {id, ok, result | error}); `think` is exported for Node tests and for the
// main-thread fallback in ai.js.
import { Chess, START_FEN, attacked, SQ64, SQ_NAME, sqIdx, F_CAP, F_EP, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  N_OFF, B_OFF, R_OFF, K_OFF } from './engine.js';

export const INF = 32000, MATE = 30000;
const MAXPLY = 100, STRIDE = 400;
const now = () => performance.now();

// ---------------------------------------------------------------- evaluation
// PeSTO piece-square tables (a8..h1 from White's view), middlegame / endgame per piece P N B R Q K.
const T = `
0 0 0 0 0 0 0 0 98 134 61 95 68 126 34 -11 -6 7 26 31 65 56 25 -20 -14 13 6 21 23 12 17 -23 -27 -2 -5 12 17 6 10 -25 -26 -4 -4 -10 3 3 33 -12 -35 -1 -20 -23 -15 24 38 -22 0 0 0 0 0 0 0 0
0 0 0 0 0 0 0 0 178 173 158 134 147 132 165 187 94 100 85 67 56 53 82 84 32 24 13 5 -2 4 17 17 13 9 -3 -7 -7 -8 3 -1 4 7 -6 1 0 -5 -1 -8 13 8 8 10 13 0 2 -7 0 0 0 0 0 0 0 0
-167 -89 -34 -49 61 -97 -15 -107 -73 -41 72 36 23 62 7 -17 -47 60 37 65 84 129 73 44 -9 17 19 53 37 69 18 22 -13 4 16 13 28 19 21 -8 -23 -9 12 10 19 17 25 -16 -29 -53 -12 -3 -1 18 -14 -19 -105 -21 -58 -33 -17 -28 -19 -23
-58 -38 -13 -28 -31 -27 -63 -99 -25 -8 -25 -2 -9 -25 -24 -52 -24 -20 10 9 -1 -9 -19 -41 -17 3 22 22 22 11 8 -18 -18 -6 16 25 16 17 4 -18 -23 -3 -1 15 10 -3 -20 -22 -42 -20 -10 -5 -2 -20 -23 -44 -29 -51 -23 -15 -22 -18 -50 -64
-29 4 -82 -37 -25 -42 7 -8 -26 16 -18 -13 30 59 18 -47 -16 37 43 40 35 50 37 -2 -4 5 19 50 37 37 7 -2 -6 13 13 26 34 12 10 4 0 15 15 15 14 27 18 10 4 15 16 0 7 21 33 1 -33 -3 -14 -21 -13 -12 -39 -21
-14 -21 -11 -8 -7 -9 -17 -24 -8 -4 7 -12 -3 -13 -4 -14 2 -8 0 -1 -2 6 0 4 -3 9 12 9 14 10 3 2 -6 3 13 19 7 10 -3 -9 -12 -3 8 10 13 3 -7 -15 -14 -18 -7 -1 4 -9 -15 -27 -23 -9 -23 -5 -9 -16 -5 -17
32 42 32 51 63 9 31 43 27 32 58 62 80 67 26 44 -5 19 26 36 17 45 61 16 -24 -11 7 26 24 35 -8 -20 -36 -26 -12 -1 9 -7 6 -23 -45 -25 -16 -17 3 0 -5 -33 -44 -16 -20 -9 -1 11 -6 -71 -19 -13 1 17 16 7 -37 -26
13 10 18 15 12 12 8 5 11 13 13 11 -3 3 8 3 7 7 7 5 4 -3 -5 -3 4 3 13 1 2 1 -1 2 3 5 8 4 -5 -6 -8 -11 -4 0 -5 -1 -7 -12 -8 -16 -6 -6 0 2 -9 -9 -11 -3 -9 2 3 -1 -5 -13 4 -20
-28 0 29 12 59 44 43 45 -24 -39 -5 1 -16 57 28 54 -13 -17 7 8 29 56 47 57 -27 -27 -16 -16 -1 17 -2 1 -9 -26 -9 -10 -2 -4 3 -3 -14 2 -11 -2 -5 2 14 5 -35 -8 11 2 8 15 -3 1 -1 -18 -9 10 -15 -25 -31 -50
-9 22 22 27 27 19 10 20 -17 20 32 41 58 25 30 0 -20 6 9 49 47 35 19 9 3 22 24 45 57 40 57 36 -18 28 19 47 31 34 39 23 -16 -27 15 6 9 17 10 5 -22 -23 -30 -16 -16 -23 -36 -32 -33 -28 -22 -43 -5 -32 -20 -41
-65 23 16 -15 -56 -34 2 13 29 -1 -20 -7 -8 -4 -38 -29 -9 24 2 -16 -20 6 22 -22 -17 -20 -12 -27 -30 -25 -14 -36 -49 -1 -27 -39 -46 -44 -33 -51 -14 -14 -22 -46 -44 -30 -15 -27 1 7 -8 -64 -43 -16 9 8 -15 36 12 -54 8 -28 24 14
-74 -35 -18 -18 -11 15 4 -17 -12 17 14 17 17 38 23 11 10 17 23 15 20 45 44 13 -8 22 24 27 26 33 26 3 -18 -4 21 24 27 23 9 -11 -19 -3 11 21 23 16 7 -9 -27 -11 4 13 14 4 -5 -17 -53 -34 -21 -11 -28 -14 -24 -43
`.trim().split('\n').map(l => l.trim().split(/\s+/).map(Number));
const VAL_MG = [0, 82, 337, 365, 477, 1025, 0], VAL_EG = [0, 94, 281, 297, 512, 936, 0], PHASE = [0, 0, 1, 1, 2, 4, 0];
const MG = new Int16Array(2048), EG = new Int16Array(2048); // [piece << 7 | sq] incl. material
for (let t = 1; t <= 6; t++) for (let i = 0; i < 64; i++) {
  const sq = SQ64[i], w = (7 - (i >> 3)) * 8 + (i & 7), bl = i;
  MG[t << 7 | sq] = VAL_MG[t] + T[2 * t - 2][w]; EG[t << 7 | sq] = VAL_EG[t] + T[2 * t - 1][w];
  MG[(t | 8) << 7 | sq] = VAL_MG[t] + T[2 * t - 2][bl]; EG[(t | 8) << 7 | sq] = VAL_EG[t] + T[2 * t - 1][bl];
}
const MOB_MG = [0, 0, 4, 5, 2, 1], MOB_EG = [0, 0, 4, 5, 4, 2], MOB_AVG = [0, 0, 4, 6, 7, 13];
const PASS_MG = [0, 0, 5, 10, 20, 35, 55, 0], PASS_EG = [0, 5, 10, 20, 35, 60, 90, 0];
const CW = new Int8Array(10), CB = new Int8Array(10), MINW = new Int8Array(10), MAXB = new Int8Array(10);
const PS = new Int32Array(16), RS = new Int32Array(24);

function shield(b, k, side) { // missing pawn shield / open files in front of a castled king (middlegame only)
  const f = k & 7, r = k >> 4;
  if ((side ? 7 - r : r) > 1 || f === 3 || f === 4) return 0;
  const dir = side ? -16 : 16, P = side ? 9 : 1, own = side ? CB : CW, opp = side ? CW : CB;
  let pen = 0;
  for (let x = f ? f - 1 : 0, e = f < 7 ? f + 1 : 7; x <= e; x++) {
    const s = (r << 4 | x) + dir;
    if (b[s] !== P && b[s + dir] !== P) pen += 12;
    if (!own[x + 1]) pen += opp[x + 1] ? 6 : 14;
  }
  return -pen;
}

/** Static evaluation in centipawns from the side to move's point of view. */
export function evaluate(pos) {
  const b = pos.b;
  let mg = 0, eg = 0, phase = 0, np = 0, nr = 0, nw = 0, nb = 0, bw = 0, bb = 0, pw = 0, pb = 0;
  CW.fill(0); CB.fill(0); MINW.fill(8); MAXB.fill(-1);
  for (let i = 0; i < 64; i++) {
    const sq = SQ64[i], p = b[sq];
    if (!p) continue;
    const t = p & 7, k = p << 7 | sq, w = p < 8;
    if (w) { mg += MG[k]; eg += EG[k]; } else { mg -= MG[k]; eg -= EG[k]; }
    if (t === PAWN) {
      const f = (sq & 7) + 1, r = sq >> 4;
      PS[np++] = sq;
      if (w) { CW[f]++; pw++; if (r < MINW[f]) MINW[f] = r; } else { CB[f]++; pb++; if (r > MAXB[f]) MAXB[f] = r; }
      continue;
    }
    if (t === KING) continue;
    phase += PHASE[t];
    if (w) nw += VAL_MG[t]; else nb += VAL_MG[t];
    if (t === BISHOP) { if (w) bw++; else bb++; } else if (t === ROOK) RS[nr++] = sq;
    const own = p & 8;
    let m = 0;
    if (t === KNIGHT) {
      for (let j = 0; j < 8; j++) { const s = sq + N_OFF[j]; if (!(s & 0x88) && (!b[s] || (b[s] & 8) !== own)) m++; }
    } else {
      const offs = t === BISHOP ? B_OFF : t === ROOK ? R_OFF : K_OFF;
      for (let j = 0; j < offs.length; j++) {
        const d = offs[j];
        for (let s = sq + d; !(s & 0x88); s += d) { const q = b[s]; if (!q) { m++; continue; } if ((q & 8) !== own) m++; break; }
      }
    }
    m -= MOB_AVG[t];
    if (w) { mg += m * MOB_MG[t]; eg += m * MOB_EG[t]; } else { mg -= m * MOB_MG[t]; eg -= m * MOB_EG[t]; }
  }
  for (let i = 0; i < np; i++) { // isolated / passed pawns
    const sq = PS[i], f = (sq & 7) + 1, r = sq >> 4;
    if (b[sq] === PAWN) {
      if (!CW[f - 1] && !CW[f + 1]) { mg -= 10; eg -= 15; }
      if (MAXB[f - 1] <= r && MAXB[f] <= r && MAXB[f + 1] <= r) { mg += PASS_MG[r]; eg += PASS_EG[r]; }
    } else {
      if (!CB[f - 1] && !CB[f + 1]) { mg += 10; eg += 15; }
      if (MINW[f - 1] >= r && MINW[f] >= r && MINW[f + 1] >= r) { mg -= PASS_MG[7 - r]; eg -= PASS_EG[7 - r]; }
    }
  }
  for (let f = 1; f <= 8; f++) { // doubled pawns
    if (CW[f] > 1) { mg -= 10 * (CW[f] - 1); eg -= 20 * (CW[f] - 1); }
    if (CB[f] > 1) { mg += 10 * (CB[f] - 1); eg += 20 * (CB[f] - 1); }
  }
  for (let i = 0; i < nr; i++) { // rooks on open / half-open files
    const sq = RS[i], f = (sq & 7) + 1, w = b[sq] < 8, own = w ? CW[f] : CB[f], opp = w ? CB[f] : CW[f];
    if (!own) { const v = opp ? 12 : 25; if (w) { mg += v; eg += v >> 1; } else { mg -= v; eg -= v >> 1; } }
  }
  if (bw > 1) { mg += 30; eg += 50; }
  if (bb > 1) { mg -= 30; eg -= 50; }
  mg += shield(b, pos.kings[0], 0) - shield(b, pos.kings[1], 1);
  const ph = phase > 24 ? 24 : phase;
  let s = (mg * ph + eg * (24 - ph)) / 24 | 0;
  if (!pw && !pb && nw <= 365 && nb <= 365) return 0; // bare minors cannot win
  const W = s > 0, sp = W ? pw : pb, sn = W ? nw : nb, wn = W ? nb : nw, wp = W ? pb : pw;
  if (!sp && sn - wn < 400) s = s / 4 | 0; // no pawns and at most a minor piece up: drawish
  else if (!wp && !wn && sn >= 477) { // lone king: drive it to the edge, bring our king closer
    const lk = pos.kings[W ? 1 : 0], ok = pos.kings[W ? 0 : 1], lf = lk & 7, lr = lk >> 4;
    const v = 10 * (Math.max(3 - lf, lf - 4) + Math.max(3 - lr, lr - 4)) + 4 * (14 - Math.abs(lf - (ok & 7)) - Math.abs(lr - (ok >> 4)));
    s += W ? v : -v;
  }
  return (pos.side ? -s : s) + 10;
}

// ---------------------------------------------------------------- search
const LMR = new Int8Array(64 * 64);
for (let d = 1; d < 64; d++) for (let m = 1; m < 64; m++) LMR[d * 64 + m] = Math.floor(0.75 + Math.log(d) * Math.log(m) / 2.25);
const ORD = [0, 1, 3, 3, 5, 9, 20], QV = [0, 100, 320, 330, 500, 900, 0];
const ABORT = new Error('abort');

export class Searcher {
  constructor(bits = 18) {
    const n = 1 << bits;
    this.mask = n - 1;
    this.tLo = new Int32Array(n); this.tHi = new Int32Array(n); this.tMove = new Int32Array(n);
    this.tScore = new Int16Array(n); this.tDepth = new Int8Array(n); this.tFlag = new Uint8Array(n); // 1 upper, 2 lower, 3 exact
    this.mv = new Int32Array(MAXPLY * STRIDE); this.sc = new Int32Array(MAXPLY * STRIDE);
    this.killers = new Int32Array(MAXPLY * 2); this.hist = new Int32Array(2048);
    this.rl = new Int32Array(MAXPLY + 260); this.rh = new Int32Array(MAXPLY + 260); this.rp = 0; // position stack for repetitions
    this.nodes = 0;
  }

  /**
   * Search `pos` (a Chess instance; left unchanged). Options: timeMs, maxDepth, margin (root moves within
   * `margin` cp of the best get exact scores; >= INF scores every root move), contempt, history ([lo, hi][]).
   * Returns { move, score, depth, cands: [{ m, s }], nodes, ms } from the last completed iteration.
   */
  search(pos, o = {}) {
    const t0 = now(), time = o.timeMs > 0 ? o.timeMs : 1000, maxDepth = Math.min(o.maxDepth || 64, MAXPLY - 8);
    this.pos = pos; this.nodes = 0; this.margin = o.margin || 0; this.contempt = o.contempt || 0;
    this.hard = t0 + time;
    const soft = t0 + time * 0.5;
    this.killers.fill(0);
    for (let i = 0; i < 2048; i++) this.hist[i] >>= 3;
    this.rp = 0;
    for (const [lo, hi] of (o.history || []).slice(-250)) { this.rl[this.rp] = lo; this.rh[this.rp++] = hi; }
    this.push();
    const base = pos.u, rp0 = this.rp, us = pos.side, end = pos._gen(this.mv, 0, 0), legal = [];
    for (let i = 0; i < end; i++) {
      const m = this.mv[i];
      pos._make(m);
      if (!attacked(pos.b, pos.kings[us], us ^ 1)) legal.push(m);
      pos._unmake();
    }
    if (!legal.length) return null;
    for (let i = 0; i < legal.length; i++) this.mv[i] = legal[i];
    this.score(0, legal.length, this.probeMove(), 0);
    const sc = this.sc, order = legal.map((m, i) => [m, sc[i]]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
    let best = { move: order[0], score: 0, depth: 0, cands: [{ m: order[0], s: 0 }] };
    if (order.length > 1) for (let d = 1; d <= maxDepth; d++) {
      let r;
      try { r = this.root(order, d); } catch (e) {
        if (e !== ABORT) throw e;
        while (pos.u > base) pos._unmake();
        this.rp = rp0;
        break;
      }
      best = r;
      order.splice(order.indexOf(r.move), 1); order.unshift(r.move);
      if (Math.abs(r.score) > MATE - MAXPLY || now() >= soft) break;
    }
    else best.score = best.cands[0].s = evaluate(pos); // forced move: no search needed
    best.nodes = this.nodes; best.ms = now() - t0;
    return best;
  }

  root(order, depth) {
    const pos = this.pos, all = this.margin >= INF, cands = [];
    let alpha = -INF, best = -INF, bm = order[0];
    for (let i = 0; i < order.length; i++) {
      const m = order[i];
      pos._make(m); this.push();
      let s;
      if (!i || all) s = -this.negamax(depth - 1, -INF, INF, 1, true);
      else {
        const a = alpha - this.margin;
        s = -this.negamax(depth - 1, -a - 1, -a, 1, true);
        if (s > a) s = -this.negamax(depth - 1, -INF, -a, 1, true);
      }
      this.rp--; pos._unmake();
      cands.push({ m, s });
      if (s > best) { best = s; bm = m; if (s > alpha) alpha = s; }
    }
    this.store(bm, best, depth, 3, 0);
    return { move: bm, score: best, depth, cands };
  }

  negamax(depth, alpha, beta, ply, canNull) {
    const pos = this.pos, us = pos.side;
    if (pos.half >= 100 || this.rep()) return this.draw(ply);
    if (alpha < -MATE + ply) alpha = -MATE + ply; // mate-distance pruning
    if (beta > MATE - ply - 1) beta = MATE - ply - 1;
    if (alpha >= beta) return alpha;
    const inCheck = attacked(pos.b, pos.kings[us], us ^ 1);
    if (inCheck) depth++; // check extension
    if (depth <= 0) return this.qsearch(alpha, beta, ply, 0);
    if ((++this.nodes & 255) === 0 && now() > this.hard) throw ABORT;
    if (ply >= MAXPLY - 8) return evaluate(pos);
    const pv = beta - alpha > 1, ti = pos.hlo & this.mask;
    let ttm = 0;
    if (this.tFlag[ti] && this.tLo[ti] === pos.hlo && this.tHi[ti] === pos.hhi) {
      ttm = this.tMove[ti];
      if (!pv && this.tDepth[ti] >= depth) {
        let s = this.tScore[ti];
        if (s > MATE - MAXPLY) s -= ply; else if (s < -MATE + MAXPLY) s += ply;
        const f = this.tFlag[ti];
        if (f === 3 || f === 2 && s >= beta || f === 1 && s <= alpha) return s;
      }
    }
    const ev = inCheck ? -INF : evaluate(pos);
    if (!pv && !inCheck) {
      if (depth <= 3 && ev - 100 * depth >= beta && ev < MATE - MAXPLY) return ev; // reverse futility
      if (canNull && depth >= 3 && ev >= beta && this.pieces(us)) { // null move
        pos._makeNull(); this.push();
        const s = -this.negamax(depth - (depth >= 7 ? 4 : 3), -beta, 1 - beta, ply + 1, false);
        this.rp--; pos._unmake();
        if (s >= beta) return s > MATE - MAXPLY ? beta : s;
      }
    }
    const st = ply * STRIDE, e = pos._gen(this.mv, st, 0);
    this.score(st, e, ttm, ply);
    const futile = !pv && !inCheck && depth <= 2 && ev + 150 * depth <= alpha;
    let best = -INF, bm = 0, n = 0, flag = 1;
    for (let i = st; i < e; i++) {
      const m = this.pick(i, e), quiet = !(m >>> 17 & F_CAP) && !(m >> 14 & 7);
      pos._make(m);
      if (attacked(pos.b, pos.kings[us], us ^ 1)) { pos._unmake(); continue; }
      n++;
      const gives = attacked(pos.b, pos.kings[us ^ 1], us);
      if (futile && quiet && !gives && n > 1) { pos._unmake(); continue; }
      this.push();
      let s;
      if (n === 1) s = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      else {
        let r = 0;
        if (depth >= 3 && quiet && !inCheck && !gives && n > 3) { // late-move reduction
          r = LMR[(depth < 63 ? depth : 63) * 64 + (n < 63 ? n : 63)] - (pv ? 1 : 0) - (this.sc[i] >= 1700000 ? 1 : 0);
          r = r < 0 ? 0 : r > depth - 2 ? depth - 2 : r;
        }
        s = -this.negamax(depth - 1 - r, -alpha - 1, -alpha, ply + 1, true);
        if (s > alpha && r) s = -this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1, true);
        if (s > alpha && s < beta) s = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      }
      this.rp--; pos._unmake();
      if (s > best) {
        best = s; bm = m;
        if (s > alpha) {
          alpha = s; flag = 3;
          if (s >= beta) {
            flag = 2;
            if (quiet) {
              const k = ply * 2;
              if (this.killers[k] !== m) { this.killers[k + 1] = this.killers[k]; this.killers[k] = m; }
              const h = pos.b[m & 127] << 7 | m >> 7 & 127;
              if ((this.hist[h] += depth * depth) > 400000) for (let j = 0; j < 2048; j++) this.hist[j] >>= 1;
            }
            break;
          }
        }
      }
    }
    if (!n) return inCheck ? -MATE + ply : this.draw(ply);
    this.store(bm, best, depth, flag, ply);
    return best;
  }

  qsearch(alpha, beta, ply, qd) {
    const pos = this.pos, us = pos.side;
    if ((++this.nodes & 255) === 0 && now() > this.hard) throw ABORT;
    if (ply >= MAXPLY - 2) return evaluate(pos);
    const inCheck = qd < 2 && attacked(pos.b, pos.kings[us], us ^ 1); // near the horizon: search evasions, detect mates
    let best = -MATE + ply, stand = 0;
    if (!inCheck) {
      stand = best = evaluate(pos);
      if (best >= beta) return best;
      if (best > alpha) alpha = best;
    }
    const st = ply * STRIDE, e = pos._gen(this.mv, st, inCheck ? 0 : 1);
    this.score(st, e, 0, ply);
    for (let i = st; i < e; i++) {
      const m = this.pick(i, e);
      if (!inCheck) {
        if (this.sc[i] < 1000000) break; // only losing captures left
        if (!(m >> 14 & 7) && stand + QV[m >>> 17 & F_EP ? PAWN : pos.b[m >> 7 & 127] & 7] + 200 <= alpha) continue; // delta pruning
      }
      pos._make(m);
      if (attacked(pos.b, pos.kings[us], us ^ 1)) { pos._unmake(); continue; }
      const s = -this.qsearch(-beta, -alpha, ply + 1, qd + 1);
      pos._unmake();
      if (s > best) { best = s; if (s > alpha) { alpha = s; if (s >= beta) break; } }
    }
    return best;
  }

  // Ordering: TT move, good captures (MVV-LVA), queen promotions, killers, bad captures, history.
  score(s, e, ttm, ply) {
    const b = this.pos.b, mv = this.mv, sc = this.sc, them = this.pos.side ^ 1, k1 = this.killers[ply * 2], k2 = this.killers[ply * 2 + 1];
    for (let i = s; i < e; i++) {
      const m = mv[i];
      if (m === ttm) { sc[i] = 1 << 30; continue; }
      const fl = m >>> 17, pr = m >> 14 & 7, from = m & 127, to = m >> 7 & 127;
      if (fl & F_CAP) {
        const v = ORD[fl & F_EP ? PAWN : b[to] & 7], a = ORD[b[from] & 7];
        sc[i] = (v >= a || !attacked(b, to, them) ? 2000000 : 500000) + v * 100 - a + (pr === QUEEN ? 5000 : 0);
      } else if (pr) sc[i] = pr === QUEEN ? 1900000 : -1;
      else sc[i] = m === k1 ? 1800000 : m === k2 ? 1700000 : this.hist[b[from] << 7 | to];
    }
  }
  pick(i, e) {
    const mv = this.mv, sc = this.sc;
    let bi = i, bs = sc[i];
    for (let j = i + 1; j < e; j++) if (sc[j] > bs) { bs = sc[j]; bi = j; }
    if (bi !== i) { const t = mv[i]; mv[i] = mv[bi]; mv[bi] = t; sc[bi] = sc[i]; sc[i] = bs; }
    return mv[i];
  }
  store(m, s, d, f, ply) {
    const pos = this.pos, i = pos.hlo & this.mask;
    if (s > MATE - MAXPLY) s += ply; else if (s < -MATE + MAXPLY) s -= ply;
    this.tLo[i] = pos.hlo; this.tHi[i] = pos.hhi; this.tMove[i] = m; this.tScore[i] = s; this.tDepth[i] = d; this.tFlag[i] = f;
  }
  probeMove() {
    const pos = this.pos, i = pos.hlo & this.mask;
    return this.tFlag[i] && this.tLo[i] === pos.hlo && this.tHi[i] === pos.hhi ? this.tMove[i] : 0;
  }
  push() { this.rl[this.rp] = this.pos.hlo; this.rh[this.rp++] = this.pos.hhi; }
  rep() { // current position seen before since the last irreversible move (path or game history)?
    const pos = this.pos, lo = pos.hlo, hi = pos.hhi, rl = this.rl, rh = this.rh, stop = Math.max(0, this.rp - 1 - pos.half);
    for (let j = this.rp - 3; j >= stop; j--) if (rl[j] === lo && rh[j] === hi) return true;
    return false;
  }
  draw(ply) { return ply & 1 ? this.contempt : -this.contempt; } // engine (even plies) slightly dislikes draws
  pieces(side) {
    const b = this.pos.b, c = side << 3;
    for (let i = 0; i < 64; i++) { const p = b[SQ64[i]]; if (p && (p & 8) === c && (p & 7) > PAWN && (p & 7) < KING) return true; }
    return false;
  }
}

// ---------------------------------------------------------------- opening book (UCI lines)
const LINES = `e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8
e2e4 e7e5 g1f3 b8c6 f1b5 g8f6 e1g1 f6e4 d2d4 e4d6 b5c6 d7c6 d4e5 d6f5
e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d3 d7d6 e1g1 e8g8
e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 d2d3 f8e7 e1g1 e8g8 f1e1 d7d6
e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f3d4 g8f6 d4c6 b7c6 e4e5 d8e7
e2e4 e7e5 g1f3 g8f6 f3e5 d7d6 e5f3 f6e4 d2d4 d6d5 f1d3
e2e4 e7e5 b1c3 g8f6 g1f3 b8c6 f1b5 f8b4 e1g1 e8g8 d2d3 d7d6
e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6 c1e3 e7e5
e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 g7g6 c1e3 f8g7 f2f3 e8g8
e2e4 c7c5 g1f3 b8c6 d2d4 c5d4 f3d4 g8f6 b1c3 e7e5 d4b5 d7d6
e2e4 c7c5 g1f3 e7e6 d2d4 c5d4 f3d4 b8c6 b1c3 d8c7
e2e4 c7c5 c2c3 g8f6 e4e5 f6d5 d2d4 c5d4 g1f3 b8c6
e2e4 c7c5 b1c3 b8c6 g2g3 g7g6 f1g2 f8g7 d2d3 d7d6
e2e4 e7e6 d2d4 d7d5 b1c3 g8f6 c1g5 f8e7 e4e5 f6d7
e2e4 e7e6 d2d4 d7d5 e4e5 c7c5 c2c3 b8c6 g1f3 d8b6
e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 c8f5 e4g3 f5g6 h2h4 h7h6
e2e4 c7c6 d2d4 d7d5 e4e5 c8f5 g1f3 e7e6 f1e2 c6c5
e2e4 d7d5 e4d5 d8d5 b1c3 d5a5 d2d4 g8f6 g1f3 c8f5
e2e4 d7d6 d2d4 g8f6 b1c3 g7g6 g1f3 f8g7 f1e2 e8g8 e1g1
d2d4 d7d5 c2c4 e7e6 b1c3 g8f6 c1g5 f8e7 e2e3 e8g8 g1f3 h7h6
d2d4 d7d5 c2c4 e7e6 b1c3 g8f6 c4d5 e6d5 c1g5 c7c6 e2e3 f8e7
d2d4 d7d5 c2c4 d5c4 g1f3 g8f6 e2e3 e7e6 f1c4 c7c5 e1g1 a7a6
d2d4 d7d5 c2c4 c7c6 g1f3 g8f6 b1c3 d5c4 a2a4 c8f5 e2e3 e7e6
d2d4 d7d5 g1f3 g8f6 c2c4 e7e6 b1c3 f8e7 c1f4 e8g8 e2e3 c7c5
d2d4 d7d5 c1f4 g8f6 e2e3 e7e6 g1f3 c7c5 c2c3 b8c6 b1d2 f8d6
d2d4 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6 g1f3 e8g8 f1e2 e7e5
d2d4 g8f6 c2c4 g7g6 b1c3 d7d5 c4d5 f6d5 e2e4 d5c3 b2c3 f8g7
d2d4 g8f6 c2c4 e7e6 b1c3 f8b4 e2e3 e8g8 f1d3 d7d5 g1f3 c7c5
d2d4 g8f6 c2c4 e7e6 g1f3 b7b6 g2g3 c8b7 f1g2 f8e7 e1g1 e8g8
d2d4 g8f6 c2c4 e7e6 g2g3 d7d5 f1g2 f8e7 g1f3 e8g8 e1g1 d5c4
d2d4 f7f5 g2g3 g8f6 f1g2 e7e6 g1f3 f8e7 e1g1 e8g8 c2c4 d7d6
c2c4 e7e5 b1c3 g8f6 g1f3 b8c6 g2g3 d7d5 c4d5 f6d5 f1g2 d5b6
c2c4 c7c5 b1c3 b8c6 g2g3 g7g6 f1g2 f8g7 g1f3 g8f6 e1g1 e8g8
c2c4 g8f6 b1c3 e7e6 e2e4 d7d5 e4e5 d5d4
g1f3 d7d5 g2g3 g8f6 f1g2 e7e6 e1g1 f8e7 d2d3 e8g8
g1f3 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6 d2d4 e8g8`;
export const BOOK_ERRORS = [];
let book = null;
export function getBook() { // Map "hashLo,hashHi" → candidate moves (repeats = weight)
  if (book) return book;
  book = new Map();
  const c = new Chess();
  for (const line of LINES.split('\n')) {
    c.load(START_FEN);
    for (const u of line.trim().split(/\s+/)) {
      const m = c._find(c._legal(), sqIdx(u.slice(0, 2)), sqIdx(u.slice(2, 4)), u[4]), k = c.hlo + ',' + c.hhi;
      if (!m) { BOOK_ERRORS.push(line + ' @ ' + u); break; }
      if (!book.has(k)) book.set(k, []);
      book.get(k).push(m);
      c._make(m);
    }
  }
  return book;
}

// ---------------------------------------------------------------- level policy
let searcher = null;
const scratch = new Chess();
const gauss = rnd => { let u = 0; while (!u) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };

function historyKeys(list, pos) {
  const out = []; // only positions since the last irreversible move can ever repeat
  if (Array.isArray(list)) for (const f of list.slice(-Math.min(250, pos.half + 2))) if (typeof f === 'string' && scratch.load(f)) out.push([scratch.hlo, scratch.hhi]);
  const l = out[out.length - 1];
  if (l && l[0] === pos.hlo && l[1] === pos.hhi) out.pop(); // caller included the current position
  return out;
}
// Level 1 — for people who have just learned the rules. It looks only one move ahead and its
// attention wanders: half of its moves are picked at random (so it overlooks pieces it could win
// and leaves its own hanging, the queen included), 30% are sloppy (up to a piece worse than the
// best) and 20% are sensible. A mate in one is always played, so games do come to an end.
// Calibrated with self-play against scripted beginners: an attentive one beats it more often
// than not, a careless one still loses most games.
const NOVICE = { wild: 0.5, sloppy: 0.3, allow: 1000, mate: 1 };
function chooseNovice(r, rnd, T = NOVICE) {
  let c = r.cands.slice().sort((a, b) => b.s - a.s);
  if (c.length === 1) return c[0];
  if (c[0].s > MATE - MAXPLY) {
    if (rnd() < T.mate) return c[0];
    const rest = c.filter(k => k.s <= MATE - MAXPLY);   // it did not see the mate
    if (!rest.length) return c[0];
    c = rest;
  }
  const top = c[0].s, x = rnd(), wild = x < T.wild, sloppy = !wild && x < T.wild + T.sloppy;
  const sigma = wild ? 1e5 : sloppy ? 150 : 50, allow = wild ? T.allow : sloppy ? 350 : 120;
  let pick = c[0], pn = -Infinity;
  for (const k of c) {
    if (top - k.s > allow) continue;
    const n = k.s + gauss(rnd) * sigma;
    if (n > pn) { pn = n; pick = k; }
  }
  return pick;
}
// Level 2 — a casual player: slightly noisy scores, often the 2nd/3rd best move when it is close,
// now and then a real mistake (a pawn or two, rarely a piece); a mate it sees is always played.
function chooseCasual(r, rnd) {
  const c = r.cands.slice().sort((a, b) => b.s - a.s), top = c[0].s;
  if (top > MATE - MAXPLY || c.length === 1) return c[0];
  const noisy = c.map(x => ({ m: x.m, s: x.s, n: x.s + gauss(rnd) * 30 })).sort((a, b) => b.n - a.n);
  const y = rnd(), allow = y < 0.04 ? 350 : y < 0.16 ? 150 : 60, x = rnd(), k = x < 0.6 ? 0 : x < 0.88 ? 1 : 2;
  for (let j = Math.min(k, noisy.length - 1); j >= 0; j--) if (top - noisy[j].s <= allow) return noisy[j];
  return c[0];
}
// Level 3: random pick among root moves within `margin` cp of the best (closer = likelier).
function chooseNear(r, margin, rnd) {
  const best = { m: r.move, s: r.score };
  if (Math.abs(r.score) > MATE - MAXPLY) return best;
  const c = r.cands.filter(x => x.s > r.score - margin);
  let tot = 0;
  const w = c.map(x => (tot += margin - (r.score - x.s)));
  const t = rnd() * tot;
  return c[w.findIndex(v => v > t)] || best;
}

/**
 * Pick a move. opts: { level: 1|2|3, mode?: 'hint', maxTimeMs?, history?: string[], rng?, book?: false, maxDepth? }
 * Returns { from, to, promotion?, san, score (cp, side to move), depth }; throws on invalid FEN / finished game.
 */
export function think(fen, opts = {}) {
  const t0 = now(), pos = new Chess();
  if (!pos.load(fen)) throw new Error('invalid FEN');
  if (pos.isGameOver()) throw new Error('game over');
  const rnd = typeof opts.rng === 'function' ? opts.rng : Math.random, hint = opts.mode === 'hint';
  const level = hint ? 3 : [1, 2, 3].includes(opts.level) ? opts.level : 2;
  const def = hint ? 500 : [0, 300, 800, 2000][level], time = opts.maxTimeMs > 0 ? Math.min(def, opts.maxTimeMs) : def;
  const legal = pos._legal();
  if (opts.book !== false) {
    const l = getBook().get(pos.hlo + ',' + pos.hhi), m = l && l[Math.floor(rnd() * l.length)];
    if (m && legal.includes(m)) return result(pos, legal, m, 0, 0);
  }
  const cfg = level === 1 ? { maxDepth: 1, margin: INF }
    : level === 2 ? { maxDepth: rnd() < 0.5 ? 1 : 2, margin: INF }
    : { maxDepth: 64, margin: !hint && pos.full <= 6 ? 10 : 0, contempt: hint ? 0 : 15 };
  if (opts.maxDepth > 0) cfg.maxDepth = opts.maxDepth;
  const r = (searcher || (searcher = new Searcher())).search(pos, { ...cfg, history: historyKeys(opts.history, pos), timeMs: Math.max(1, time - (now() - t0)) });
  const p = level === 1 ? chooseNovice(r, rnd) : level === 2 ? chooseCasual(r, rnd) : cfg.margin ? chooseNear(r, cfg.margin, rnd) : { m: r.move, s: r.score };
  return result(pos, legal, p.m, p.s, r.depth);
}
function result(pos, legal, m, score, depth) {
  const r = { from: SQ_NAME[m & 127], to: SQ_NAME[m >> 7 & 127], san: pos._san(m, legal), score, depth }, pr = m >> 14 & 7;
  if (pr) r.promotion = ' pnbrqk'[pr];
  return r;
}

// ---------------------------------------------------------------- Worker wiring (inactive in Node / main thread)
if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = e => {
    const d = e.data || {};
    try { self.postMessage({ id: d.id, ok: true, result: think(d.fen, d) }); }
    catch (err) { self.postMessage({ id: d.id, ok: false, error: String(err && err.message || err) }); }
  };
}
