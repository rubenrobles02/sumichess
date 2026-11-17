// Rules-engine tests: node tests/engine.test.mjs   (exits non-zero on failure)
import assert from 'node:assert/strict';
import { Chess, START_FEN } from '../js/engine.js';

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
const sans = c => c.moves().map(m => m.san).sort();

// ---------------------------------------------------------------- perft
const PERFT = [
  ['start', START_FEN, [20, 400, 8902, 197281, 4865609]],
  ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862, 4085603]],
  ['pos3', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238, 674624]],
  ['pos4', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467, 422333]],
  ['pos5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379, 2103487]],
  ['pos6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890, 3894594]],
];
let pNodes = 0, pTime = 0;
for (const [name, fen, exp] of PERFT) {
  test(`perft ${name} d1..d${exp.length}`, () => {
    const c = new Chess(fen);
    exp.forEach((e, i) => {
      const t = performance.now(), n = c.perft(i + 1);
      pTime += performance.now() - t; pNodes += n;
      assert.equal(n, e, `depth ${i + 1}`);
    });
    assert.equal(c.fen(), fen, 'position restored after perft');
  });
}
console.log(`     perft: ${pNodes} nodes in ${(pTime / 1000).toFixed(2)} s = ${(pNodes / pTime / 1000).toFixed(2)} M nodes/s`);

// ---------------------------------------------------------------- FEN
test('FEN round trip', () => {
  for (const f of [...PERFT.map(p => p[1]), '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'rnbqkbnr/pp1ppppp/8/8/2pPP3/8/PPP2PPP/RNBQKBNR b KQkq d3 0 3', '8/8/8/8/8/8/8/K6k b - - 37 120']) {
    const c = new Chess(f);
    assert.equal(c.fen(), f);
  }
  assert.equal(new Chess('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -').fen(), START_FEN, '4-field FEN');
});
test('FEN normalisation (impossible castling rights, e.p. without capturer)', () => {
  assert.equal(new Chess('r3k2r/8/8/8/8/8/8/R3K3 w KQkq - 0 1').fen(), 'r3k2r/8/8/8/8/8/8/R3K3 w Qkq - 0 1');
  assert.equal(new Chess('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1').fen(), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
});
test('invalid FEN rejected, state unchanged', () => {
  const bad = [
    '', null, 42, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQxq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KkQq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1',
    'rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'rnbqkbnr/pppppppp/44/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQ1BNR w kq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBKKBNR w kq - 0 1',
    'Pnbqkbnr/pppppppp/8/8/8/8/1PPPPPPP/RNBQKBNR w KQkq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e3 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e6 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - x 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 0',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNZ w KQkq - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1 extra',
    '4k3/8/8/8/8/8/8/4R1K1 w - - 0 1', // side not to move is in check
    'pppppppp/pppppppp/8/8/8/8/8/4K2k w - - 0 1',
  ];
  const c = new Chess('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1'), f = c.fen();
  for (const b of bad) {
    assert.equal(c.load(b), false, 'should reject: ' + b);
    assert.equal(c.fen(), f);
  }
  assert.throws(() => new Chess('nonsense'));
});

// ---------------------------------------------------------------- basic API
test('board(), get(), turn(), kingSquare()', () => {
  const c = new Chess(), b = c.board();
  assert.equal(b.length, 8); assert.equal(b[0].length, 8);
  assert.deepEqual(b[0][0], { type: 'r', color: 'b', square: 'a8' });
  assert.deepEqual(b[7][4], { type: 'k', color: 'w', square: 'e1' });
  assert.equal(b[4][4], null);
  assert.deepEqual(c.get('d8'), { type: 'q', color: 'b' });
  assert.equal(c.get('e4'), null); assert.equal(c.get('z9'), null);
  assert.equal(c.turn(), 'w'); assert.equal(c.kingSquare('b'), 'e8');
  c.move('e4'); assert.equal(c.turn(), 'b');
});
test('moves() / move() shapes and errors', () => {
  const c = new Chess();
  assert.equal(c.moves().length, 20);
  assert.deepEqual(c.moves({ square: 'g1' }).map(m => m.san).sort(), ['Nf3', 'Nh3']);
  assert.equal(c.moves({ square: 'e4' }).length, 0);
  assert.equal(c.move('e5'), null); assert.equal(c.move({ from: 'e2', to: 'e5' }), null); assert.equal(c.move('Nf6'), null);
  assert.equal(c.fen(), START_FEN);
  const m = c.move('e2e4');
  assert.deepEqual(m, { color: 'w', from: 'e2', to: 'e4', piece: 'p', san: 'e4', isCapture: false, isEnPassant: false, castle: null,
    isCheck: false, isCheckmate: false, before: START_FEN, after: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1' });
  assert.equal(c.move({ from: 'd7', to: 'd5' }).san, 'd5');
  const x = c.move('exd5');
  assert.equal(x.captured, 'p'); assert.equal(x.capturedSquare, 'd5'); assert.equal(x.isCapture, true);
  assert.equal(c.move('Qxd5').piece, 'q');
  assert.equal(c.history().length, 4);
  assert.equal(c.move('Nc3').san, 'Nc3');
  assert.equal(c.move('Qa5').san, 'Qa5'); assert.equal(c.history().length, 6);
});

// ---------------------------------------------------------------- SAN
test('SAN disambiguation: file, rank, both, pinned piece', () => {
  assert.deepEqual(new Chess('4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1').moves().filter(m => m.to === 'd2' && m.piece === 'n').map(m => m.san).sort(), ['Nbd2', 'Nfd2']);
  assert.deepEqual(new Chess('4k3/8/8/R7/8/8/8/R3K3 w - - 0 1').moves().filter(m => m.to === 'a3').map(m => m.san).sort(), ['R1a3', 'R5a3']);
  assert.deepEqual(new Chess('4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1').moves().filter(m => m.to === 'b2').map(m => m.san).sort(), ['Q3b2', 'Qa1b2', 'Qcb2']);
  assert.deepEqual(new Chess('4k3/8/8/b7/8/8/3N4/4K1N1 w - - 0 1').moves().filter(m => m.to === 'f3').map(m => m.san), ['Nf3']);
  const c = new Chess('4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1');
  assert.equal(c.move('Qa1b2').from, 'a1'); c.undo();
  assert.equal(c.move('Q3b2').from, 'a3'); c.undo();
  assert.equal(c.move('Qcb2').from, 'c1'); c.undo();
  assert.equal(c.move('Qb2'), null, 'ambiguous SAN rejected');
});
test('SAN: en passant, castling, promotion, mate', () => {
  let c = new Chess('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
  const ep = c.move('exd6');
  assert.ok(ep.isEnPassant && ep.isCapture); assert.equal(ep.captured, 'p'); assert.equal(ep.capturedSquare, 'd5');
  assert.equal(c.get('d5'), null); assert.equal(ep.san, 'exd6');
  c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.ok(sans(c).includes('O-O') && sans(c).includes('O-O-O'));
  const oo = c.move('O-O');
  assert.equal(oo.castle, 'k'); assert.equal(oo.rookFrom, 'h1'); assert.equal(oo.rookTo, 'f1');
  assert.deepEqual(c.get('f1'), { type: 'r', color: 'w' });
  const ooo = c.move('0-0-0');
  assert.equal(ooo.castle, 'q'); assert.equal(ooo.rookFrom, 'a8'); assert.equal(ooo.rookTo, 'd8'); assert.equal(ooo.san, 'O-O-O');
  assert.equal(new Chess('5k2/8/8/8/8/8/8/4K2R w K - 0 1').move('O-O').san, 'O-O+');
  c = new Chess('7k/P7/6K1/8/8/8/8/8 w - - 0 1');
  assert.equal(c.moves({ square: 'a7' }).length, 4, 'promotions expand to 4 moves');
  assert.deepEqual(c.moves({ square: 'a7' }).map(m => m.san).sort(), ['a8=B', 'a8=N', 'a8=Q#', 'a8=R#']);
  const pm = c.move('a8=Q#');
  assert.ok(pm.isCheckmate && pm.isCheck); assert.equal(pm.promotion, 'q');
  assert.ok(c.isCheckmate() && c.isGameOver() && !c.isDraw());
  c = new Chess('1r5k/P7/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(c.move({ from: 'a7', to: 'b8', promotion: 'n' }).san, 'axb8=N');
  c = new Chess('8/4P3/8/8/8/8/k7/4K3 w - - 0 1');
  assert.equal(c.move({ from: 'e7', to: 'e8' }).san, 'e8=Q', 'promotion defaults to queen'); c.undo();
  assert.equal(c.move('e8N').san, 'e8=N'); c.undo();
  assert.equal(c.move('e7e8r').san, 'e8=R');
});
test('en passant legality: pinned e.p. capture and check evasion', () => {
  const c = new Chess('8/8/8/8/k2Pp2Q/8/8/3K4 b - d3 0 1');
  assert.ok(!c.moves().some(m => m.isEnPassant), 'e.p. would expose king along the rank');
  const d = new Chess('8/8/8/2k5/3Pp3/8/8/4K3 b - d3 0 1');
  assert.ok(d.inCheck());
  assert.ok(d.moves().some(m => m.isEnPassant && m.san === 'exd3'), 'e.p. removes the checking pawn');
});
test('castling legality conditions and rights', () => {
  assert.ok(!sans(new Chess('4k3/4r3/8/8/8/8/8/R3K2R w KQ - 0 1')).some(s => s.startsWith('O-O')), 'not out of check');
  let s = sans(new Chess('4k3/8/8/8/8/8/5r2/R3K2R w KQ - 0 1'));
  assert.ok(!s.includes('O-O') && s.includes('O-O-O'), 'not through attacked f1');
  s = sans(new Chess('4k3/8/8/8/8/8/6r1/R3K2R w KQ - 0 1'));
  assert.ok(!s.includes('O-O') && s.includes('O-O-O'), 'not into check on g1');
  s = sans(new Chess('4k3/8/8/8/8/8/1r6/R3K2R w KQ - 0 1'));
  assert.ok(s.includes('O-O') && s.includes('O-O-O'), 'b1 attacked does not matter');
  s = sans(new Chess('4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1'));
  assert.ok(!s.some(x => x.startsWith('O-O')), 'blocked');
  let c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  c.move('Rxa8+'); assert.equal(c.fen().split(' ')[2], 'Kk', 'rook capture removes both a-file rights');
  c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  c.move('Ke2'); c.move('Kd8'); c.move('Ke1'); c.move('Ke8');
  assert.equal(c.fen().split(' ')[2], '-');
  c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  c.move('Rh2'); assert.equal(c.fen().split(' ')[2], 'Qkq');
});

// ---------------------------------------------------------------- undo / history / repetition
const OPERA = 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#'.split(' ');
test('full game from SAN ends in mate (Opera game) + PGN', () => {
  const c = new Chess();
  for (const s of OPERA) { const m = c.move(s); assert.ok(m, 'illegal ' + s); assert.equal(m.san, s); }
  assert.ok(c.isCheckmate() && c.isGameOver());
  assert.equal(c.fen(), '1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17');
  const pgn = c.pgn({ White: 'Morphy', Black: 'Duke "Karl"' });
  assert.ok(pgn.startsWith('[Event "?"]\n'));
  assert.ok(pgn.includes('[Result "1-0"]') && pgn.includes('[White "Morphy"]') && pgn.includes('[Black "Duke \\"Karl\\""]'));
  assert.ok(pgn.includes('\n\n1. e4 e5 2. Nf3 d6 3. d4 Bg4 '));
  assert.ok(pgn.endsWith('16. Qb8+ Nxb8 17. Rd8# 1-0'));
  assert.ok(!pgn.includes('[FEN'));
});
test('PGN from custom position, black first, result override', () => {
  const c = new Chess('4k3/8/8/8/8/8/4P3/4K3 b - - 0 12');
  c.move('Kd7'); c.move('e4');
  const p = c.pgn({ Result: '1/2-1/2' });
  assert.ok(p.includes('[SetUp "1"]') && p.includes('[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 12"]'));
  assert.ok(p.endsWith('12... Kd7 13. e4 1/2-1/2'));
  assert.ok(new Chess().pgn().endsWith('\n\n*'));
});
test('undo restores exact FEN at every step', () => {
  const c = new Chess(), fens = [c.fen()];
  for (const s of OPERA) { c.move(s); fens.push(c.fen()); }
  for (let i = OPERA.length - 1; i >= 0; i--) { assert.equal(c.undo().san, OPERA[i]); assert.equal(c.fen(), fens[i]); }
  assert.equal(c.undo(), null);
  const d = new Chess('r3k2r/1P6/8/3pP3/8/8/8/R3K2R w KQkq d6 0 1'), f0 = d.fen();
  for (const s of ['exd6', 'O-O', 'bxa8=N', 'Rxa8', 'O-O']) assert.ok(d.move(s), s);
  for (let i = 0; i < 5; i++) d.undo();
  assert.equal(d.fen(), f0);
  assert.equal(d.moves().length, new Chess(f0).moves().length);
});
test('threefold repetition', () => {
  const c = new Chess();
  const seq = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1'];
  for (const s of seq) c.move(s);
  assert.ok(!c.isThreefoldRepetition());
  c.move('Ng8');
  assert.ok(c.isThreefoldRepetition() && c.isDraw() && c.isGameOver());
  c.undo(); assert.ok(!c.isThreefoldRepetition());
});
test('threefold: e.p. square only counts when the e.p. capture is legal', () => {
  const c = new Chess('8/8/8/8/R2p3k/8/4P3/4K3 w - - 0 1');
  c.move('e4');
  assert.equal(c.fen().split(' ')[3], 'e3'); // pseudo-legal e.p. is shown in the FEN ...
  for (const s of ['Kh3', 'Kf1', 'Kh4', 'Ke1', 'Kh3', 'Kf1', 'Kh4']) c.move(s);
  assert.ok(!c.isThreefoldRepetition());
  c.move('Ke1'); // ... but the pinned e.p. capture is illegal, so the first occurrence counts
  assert.ok(c.isThreefoldRepetition());
  const d = new Chess('8/8/8/8/3p3k/8/4P3/R3K3 w - - 0 1'); // here e.p. IS legal â†’ first position differs
  d.move('e4');
  for (const s of ['Kh3', 'Kf1', 'Kh4', 'Ke1', 'Kh3', 'Kf1', 'Kh4', 'Ke1']) d.move(s);
  assert.ok(!d.isThreefoldRepetition());
});
test('fifty-move rule (mate on the 100th half-move wins)', () => {
  let c = new Chess('7k/8/6K1/8/8/8/8/R7 w - - 99 80');
  c.move('Ra2');
  assert.ok(c.isFiftyMoves() && c.isDraw() && c.isGameOver());
  c = new Chess('7k/8/6K1/8/8/8/8/R7 w - - 99 80');
  c.move('Ra8#');
  assert.ok(c.isCheckmate() && !c.isFiftyMoves() && !c.isDraw());
  assert.ok(!new Chess('7k/8/6K1/8/8/8/8/R7 w - - 98 80').isFiftyMoves());
});
test('stalemate', () => {
  const c = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.ok(c.isStalemate() && c.isDraw() && c.isGameOver() && !c.isCheckmate() && !c.inCheck());
  assert.equal(c.moves().length, 0);
  const d = new Chess('7k/8/6K1/8/8/8/8/5Q2 w - - 0 1');
  assert.ok(d.move('Qf7').san === 'Qf7' && d.isStalemate());
});
test('insufficient material', () => {
  const ins = f => new Chess(f).isInsufficientMaterial();
  assert.ok(ins('8/8/8/4k3/8/8/8/4K3 w - - 0 1'));
  assert.ok(ins('8/8/8/4k3/8/8/8/4KN2 w - - 0 1'));
  assert.ok(ins('8/8/8/4k3/8/8/8/4KB2 w - - 0 1'));
  assert.ok(ins('5b2/8/8/4k3/8/8/8/2B1K3 w - - 0 1'), 'KB vs KB same colour');
  assert.ok(!ins('2b5/8/8/4k3/8/8/8/2B1K3 w - - 0 1'), 'KB vs KB opposite colours');
  assert.ok(!ins('5n2/8/8/4k3/8/8/8/2N1K3 w - - 0 1'), 'KN vs KN');
  assert.ok(!ins('8/8/8/4k3/8/8/8/2NBK3 w - - 0 1'));
  assert.ok(!ins('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1'));
  assert.ok(new Chess('8/8/8/4k3/8/8/8/4KN2 w - - 0 1').isDraw());
});
test('hasMatingMaterial', () => {
  const hm = (f, c) => new Chess(f).hasMatingMaterial(c);
  assert.equal(hm('8/8/8/4k3/8/8/8/4K3 w - - 0 1', 'w'), false);
  assert.equal(hm('8/8/8/4k3/8/8/8/4KN2 w - - 0 1', 'w'), false);
  assert.equal(hm('8/8/8/4k3/8/8/8/4KB2 w - - 0 1', 'w'), false);
  assert.equal(hm('8/8/8/4k3/8/8/8/2NNK3 w - - 0 1', 'w'), true);
  assert.equal(hm('8/8/8/4k3/8/8/8/2NBK3 w - - 0 1', 'w'), true);
  assert.equal(hm('8/8/8/4k3/8/8/8/4K2R w - - 0 1', 'w'), true);
  assert.equal(hm('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1', 'w'), true);
  assert.equal(hm('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1', 'b'), false);
  assert.equal(hm(START_FEN, 'b'), true);
});
test('attackers / inCheck', () => {
  const c = new Chess();
  assert.deepEqual(c.attackers('f3', 'w').sort(), ['e2', 'g1', 'g2']);
  assert.deepEqual(c.attackers('f6', 'b').sort(), ['e7', 'g7', 'g8']);
  assert.deepEqual(c.attackers('e4', 'w'), []);
  const p = new Chess('4k3/8/8/8/1b6/8/3N4/4K3 w - - 0 1');
  assert.deepEqual(p.attackers('f3', 'w'), ['d2'], 'pinned pieces still attack');
  assert.deepEqual(p.attackers('d2', 'b'), ['b4']);
  const q = new Chess('4k3/8/8/8/8/8/8/R3K2r w - - 0 1');
  assert.ok(q.inCheck());
  assert.deepEqual(q.attackers('e1', 'b'), ['h1']);
  assert.deepEqual(q.attackers('d1', 'b'), [], 'pieces behind the king are blocked');
});

console.log(failed ? `\n${failed} test(s) FAILED` : '\nall engine tests passed');
process.exitCode = failed ? 1 : 0;
