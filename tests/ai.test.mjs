// AI tests: node tests/ai.test.mjs   (exits non-zero on failure; ~1 minute)
import assert from 'node:assert/strict';
import { Worker as NodeWorker } from 'node:worker_threads';
import { Chess, START_FEN } from '../js/engine.js';
import { think, Searcher, evaluate, getBook, BOOK_ERRORS, INF, MATE } from '../js/ai-worker.js';
import { ChessAI } from '../js/ai.js';

let failed = 0;
async function test(name, fn) {
  const t = performance.now();
  try { await fn(); console.log(`ok   ${name} (${((performance.now() - t) / 1000).toFixed(1)} s)`); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
const MID = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP1B1PPP/R2QKB1R w KQ - 0 8';
const timed = fn => { const t = performance.now(), r = fn(); return [r, performance.now() - t]; };
const legalIn = (fen, r) => { const c = new Chess(fen), m = c.move({ from: r.from, to: r.to, promotion: r.promotion }); return m && m.san === r.san; };
function forcesMate(c, n) { // can the side to move force mate within n moves?
  for (const m of c.moves()) {
    c.move(m);
    const ok = c.isCheckmate() || (n > 1 && !c.isGameOver() && c.moves().every(r => { c.move(r); const v = forcesMate(c, n - 1); c.undo(); return v; }));
    c.undo();
    if (ok) return true;
  }
  return false;
}
function mirror(fen) {
  const [p, s, c, e, h, f] = fen.split(' '), sw = x => x.replace(/[a-z]/gi, ch => (ch > 'Z' ? ch.toUpperCase() : ch.toLowerCase()));
  const cs = c === '-' ? '-' : sw(c).split('').sort((a, b) => 'KQkq'.indexOf(a) - 'KQkq'.indexOf(b)).join('');
  return [sw(p.split('/').reverse().join('/')), s === 'w' ? 'b' : 'w', cs, e === '-' ? '-' : e[0] + (9 - e[1]), h, f].join(' ');
}
function play(white, black, maxPlies, startFen = START_FEN) { // returns { result: 1 | 0 | 0.5 (white's score), plies }
  const c = new Chess(startFen), hist = [];
  while (!c.isGameOver() && c.history().length < maxPlies) {
    const fen = c.fen(), r = (c.turn() === 'w' ? white : black)(fen, hist.slice());
    const m = c.move({ from: r.from, to: r.to, promotion: r.promotion });
    assert.ok(m, `illegal move ${JSON.stringify(r)} in ${fen}`);
    assert.equal(m.san, r.san);
    hist.push(fen);
  }
  let result = 0.5;
  if (c.isCheckmate()) result = c.turn() === 'w' ? 0 : 1;
  else if (!c.isGameOver()) { const e = evaluate(c) * (c.turn() === 'w' ? 1 : -1); result = e > 250 ? 1 : e < -250 ? 0 : 0.5; } // adjudicate
  return { result, plies: c.history().length };
}

await test('opening book: all lines legal, used at every level', () => {
  getBook();
  assert.deepEqual(BOOK_ERRORS, []);
  assert.ok(getBook().size > 150);
  const seen = new Set();
  for (const level of [1, 2, 3, 1, 2, 3, 1, 2, 3, 3, 3, 3]) {
    const r = think(START_FEN, { level });
    assert.equal(r.depth, 0); assert.ok(legalIn(START_FEN, r)); seen.add(r.san);
  }
  assert.ok(seen.size >= 2, 'book gives variety');
  const h = think(START_FEN, { mode: 'hint' });
  assert.ok(legalIn(START_FEN, h));
});

await test('evaluation is colour-symmetric', () => {
  for (const f of [START_FEN, MID, 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', '8/8/4k3/8/8/8/3QK3/8 b - - 0 1']) {
    assert.equal(evaluate(new Chess(f)), evaluate(new Chess(mirror(f))), f);
  }
  assert.ok(evaluate(new Chess('rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')) > 700, 'queen up');
  assert.equal(evaluate(new Chess('8/8/4k3/8/8/8/3BK3/8 w - - 0 1')), 0, 'lone minor is a draw');
});

await test('mate in 1 at every level', () => {
  const pos = [['6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', 'Rd8#'], ['r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 'Qxf7#'],
    ['7k/P7/6K1/8/8/8/8/8 w - - 0 1', null]];
  for (const [f, san] of pos) for (const level of [3, 2, 1, 1, 1, 1, 1, 1, 1, 1]) {
    const r = think(f, { level, book: false }), c = new Chess(f);
    c.move(r.san);
    assert.ok(c.isCheckmate(), `level ${level} missed mate in ${f}: ${r.san}`);
    if (san) assert.equal(r.san, san);
  }
});

await test('mate in 2 at level 3 (verified by brute force)', () => {
  for (const f of ['kbK5/pp6/1P6/8/8/8/8/R7 w - - 0 1', '6k1/pp4p1/2p5/2bp4/8/P5Pb/1P3rrP/2BRRN1K b - - 0 1',
    'r2qkb1r/pp2nppp/3p4/2pNN1B1/2BnP3/3P4/PPP2PPP/R2bK2R w KQkq - 1 1']) {
    const c = new Chess(f);
    assert.ok(!forcesMate(c, 1) && forcesMate(c, 2), 'test position is a mate in 2');
    const r = think(f, { level: 3, maxTimeMs: 1500, book: false });
    assert.ok(r.score >= MATE - 3, `score ${r.score}`);
    c.move(r.san);
    assert.ok(c.moves().every(rep => { c.move(rep); const ok = forcesMate(c, 1); c.undo(); return ok; }), `${r.san} does not force mate`);
  }
});

await test("doesn't hang the queen; takes a free queen", () => {
  const attacked = 'rnbqkbnr/pp1ppppp/8/2p5/3Q4/8/PPP1PPPP/RNB1KBNR w KQkq - 0 3'; // Qd4 attacked by ... (c5 pawn)
  const hangs = r => { const c = new Chess(attacked); c.move(r.san); const q = c.board().flat().find(p => p && p.type === 'q' && p.color === 'w'); return !q || c.attackers(q.square, 'b').length > 0; };
  for (const level of [3, 2]) for (let i = 0; i < 3; i++) assert.ok(!hangs(think(attacked, { level, book: false, maxTimeMs: 300 })), `level ${level}`);
  // level 1 is a beginner: it saves the queen more often than not, but far from always
  let bad = 0;
  for (let i = 0; i < 60; i++) bad += hangs(think(attacked, { level: 1, book: false }));
  assert.ok(bad >= 3 && bad <= 40, `level 1 hung the queen ${bad}/60`);
  const free = 'rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3'; // Nxh4 wins the queen
  let took = 0;
  for (let i = 0; i < 60; i++) took += think(free, { level: 1, book: false }).san === 'Nxh4';
  assert.ok(took >= 25 && took <= 57, `level 1 took the free queen ${took}/60`);
  for (let i = 0; i < 5; i++) assert.equal(think(free, { level: 2, book: false }).san, 'Nxh4');
  assert.equal(think(free, { level: 3, book: false, maxTimeMs: 300 }).san, 'Nxh4');
});

await test('level 2 plays plausible developing moves, with variety; level 1 wanders', () => {
  const after = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', seen = new Map(), seen1 = new Set();
  for (let i = 0; i < 40; i++) seen1.add(think(after, { level: 1, book: false }).san);
  assert.ok(seen1.size >= 8, 'level 1 is too predictable: ' + JSON.stringify([...seen1]));
  for (let i = 0; i < 40; i++) { const s = think(after, { level: 2, book: false }).san; seen.set(s, (seen.get(s) || 0) + 1); }
  const sensible = ['Nf3', 'Nc3', 'Bc4', 'Bb5', 'd4', 'd3', 'Qh5', 'Qf3', 'Be2', 'Bd3', 'c3', 'f4', 'Ne2', 'Qe2', 'Qg4', 'a3', 'h3'];
  const odd = [...seen].filter(([s]) => !sensible.includes(s)).reduce((n, [, k]) => n + k, 0);
  assert.ok(odd <= 6, `${odd}/40 odd moves: ` + JSON.stringify([...seen]));
  assert.ok(seen.size >= 3, 'no variety: ' + JSON.stringify([...seen]));
});

await test('respects time budgets', () => {
  for (const [opts, limit] of [[{ level: 3, maxTimeMs: 300 }, 300], [{ level: 3, maxTimeMs: 50 }, 50], [{ level: 3 }, 2000],
    [{ level: 2 }, 800], [{ level: 1 }, 300], [{ mode: 'hint' }, 500], [{ level: 3, maxTimeMs: 5 }, 5]]) {
    let r, ms = Infinity;
    for (let k = 0; k < 3 && ms > limit + 25; k++) { // retry: a busy machine can deschedule us once
      [r, ms] = timed(() => think(MID, { ...opts, book: false }));
      assert.ok(legalIn(MID, r));
    }
    assert.ok(ms <= limit + 25, `${JSON.stringify(opts)} took ${ms.toFixed(0)} ms`);
    if (opts.level === 3 && !opts.maxTimeMs) assert.ok(r.depth >= 6, `depth ${r.depth}`);
  }
});

await test('rejects finished games and invalid input', () => {
  for (const f of ['1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17', '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', '8/8/4k3/8/8/8/3NK3/8 w - - 0 1'])
    assert.throws(() => think(f, { level: 2 }), /game over/);
  assert.throws(() => think('garbage', { level: 2 }), /invalid FEN/);
});

await test('repetition awareness (search stack + game history)', () => {
  const P = '7k/8/8/8/8/8/2Q5/K7 w - - 10 60', Y = new Chess('7k/8/8/8/8/3Q4/8/K7 b - - 11 60');
  const qd3 = r => r.cands.find(x => new Chess(P)._san(x.m, new Chess(P)._legal(), false) === 'Qd3');
  const s = new Searcher();
  const free = qd3(s.search(new Chess(P), { maxDepth: 3, margin: INF })).s;
  const rep = qd3(s.search(new Chess(P), { maxDepth: 3, margin: INF, history: [[Y.hlo, Y.hhi]] })).s;
  assert.ok(free > 500 && rep === 0, `free ${free}, repeated ${rep}`);
  // the losing side heads for a repetition draw (a quiet king move) only when the game history allows it
  const L = '4k3/8/8/8/3Q4/8/4K3/7r b - - 20 60', Yf = '5k2/8/8/8/3Q4/8/4K3/7r w - - 21 61';
  assert.notEqual(think(L, { level: 3, maxTimeMs: 300 }).san, 'Kf8');
  assert.equal(think(L, { level: 3, maxTimeMs: 300, history: [Yf, START_FEN, Yf] }).san, 'Kf8');
});

await test('always legal: self-play games at every level', () => {
  const L = (level, maxTimeMs) => (fen, history) => think(fen, { level, maxTimeMs, history });
  let plies = 0;
  for (let g = 0; g < 3; g++) plies += play(L(1), L(1), 140).plies;
  for (let g = 0; g < 2; g++) plies += play(L(2, 30), L(2, 30), 120).plies;
  for (let g = 0; g < 2; g++) plies += play(L(3, 30), L(1), 120).plies;
  plies += play(L(1), L(1), 80, '8/3P4/8/2k5/8/8/1p3K2/8 w - - 0 1').plies; // promotion race
  assert.ok(plies > 100);
});

await test('level 1 is a beginner, but not a random mover; level 2 clearly beats it', () => {
  const L1 = (fen, history) => think(fen, { level: 1, history }), L2 = (fen, history) => think(fen, { level: 2, maxTimeMs: 60, history });
  const rand = (fen) => { const c = new Chess(fen), ms = c.moves({ verbose: true }), m = ms[Math.floor(Math.random() * ms.length)]; return { from: m.from, to: m.to, promotion: m.promotion, san: m.san }; };
  let s1 = 0, s2 = 0;
  for (let g = 0; g < 10; g++) s1 += g % 2 ? 1 - play(rand, L1, 240).result : play(L1, rand, 240).result;
  for (let g = 0; g < 6; g++) s2 += g % 2 ? 1 - play(L1, L2, 200).result : play(L2, L1, 200).result;
  console.log(`     level 1 vs random mover: ${s1}/10, level 2 vs level 1: ${s2}/6`);
  assert.ok(s1 >= 6, `level 1 scored only ${s1}/10 against random moves`);
  assert.ok(s2 >= 5, `level 2 scored only ${s2}/6`);
});

await test('level 3 clearly beats level 1', () => {
  let s3 = 0;
  const L3 = (fen, history) => think(fen, { level: 3, maxTimeMs: 60, history }), L1 = (fen, history) => think(fen, { level: 1, history });
  for (let g = 0; g < 6; g++) s3 += g % 2 ? 1 - play(L1, L3, 200).result : play(L3, L1, 200).result;
  console.log(`     level 3 vs level 1: ${s3}/6`);
  assert.ok(s3 >= 5, `level 3 scored only ${s3}/6`);
});

// ---------------------------------------------------------------- ChessAI wrapper (main-thread fallback, then a Worker shim)
await test('ChessAI main-thread fallback (no Worker available)', async () => {
  const ai = new ChessAI();
  const r = await ai.bestMove(MID, { level: 2, maxTimeMs: 100 });
  assert.ok(legalIn(MID, r) && typeof r.score === 'number' && typeof r.depth === 'number');
  const h = await ai.hint(MID);
  assert.deepEqual(Object.keys(h).sort(), ['from', 'to']);
  await assert.rejects(ai.bestMove('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', { level: 1 }), /game over/);
  const p = ai.bestMove(MID, { level: 3 });
  ai.cancel();
  await assert.rejects(p, /cancelled/);
  ai.dispose();
});

class WebWorkerShim { // minimal browser-style module Worker on top of worker_threads
  constructor(url) {
    this.onmessage = this.onerror = null;
    this._w = new NodeWorker(`
      const { parentPort } = require('node:worker_threads');
      globalThis.WorkerGlobalScope = function WorkerGlobalScope() {};
      globalThis.self = Object.create(WorkerGlobalScope.prototype);
      self.postMessage = d => parentPort.postMessage(d);
      const queue = []; let ready = false;
      parentPort.on('message', d => ready ? self.onmessage({ data: d }) : queue.push(d));
      import(${JSON.stringify(String(url))}).then(() => { ready = true; queue.forEach(d => self.onmessage({ data: d })); });`, { eval: true });
    this._w.on('message', d => this.onmessage && this.onmessage({ data: d }));
    this._w.on('error', e => this.onerror && this.onerror(e));
  }
  postMessage(d) { this._w.postMessage(d); }
  terminate() { this._w.terminate(); }
}

await test('ChessAI with a module Worker: results, budget, cancel mid-search', async () => {
  globalThis.Worker = WebWorkerShim;
  const ai = new ChessAI();
  try {
    let r = await ai.bestMove(START_FEN, { level: 1 }); // warm-up (worker start + book)
    assert.ok(legalIn(START_FEN, r));
    let t = performance.now();
    r = await ai.bestMove(MID, { level: 3, maxTimeMs: 300 });
    const ms = performance.now() - t;
    assert.ok(legalIn(MID, r) && ms < 300 + 60, `took ${ms.toFixed(0)} ms`);
    const p = ai.bestMove(MID, { level: 3 }), q = ai.hint(MID);
    await new Promise(res => setTimeout(res, 150));
    t = performance.now();
    ai.cancel();
    await assert.rejects(p, /cancelled/); await assert.rejects(q, /cancelled/);
    assert.ok(performance.now() - t < 50, 'cancel is immediate');
    r = await ai.bestMove(MID, { level: 2, maxTimeMs: 200, history: [START_FEN] }); // fresh worker after cancel
    assert.ok(legalIn(MID, r));
    await assert.rejects(ai.bestMove('8/8/4k3/8/8/8/3NK3/8 w - - 0 1', { level: 3 }), /game over/);
  } finally { ai.dispose(); delete globalThis.Worker; }
});

console.log(failed ? `\n${failed} test(s) FAILED` : '\nall AI tests passed');
process.exitCode = failed ? 1 : 0;
