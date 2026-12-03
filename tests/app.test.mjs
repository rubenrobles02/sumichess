// SumiChess — APP tests: game controller + clocks, run in Node against the real engine.
//   node --test tests/app.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../js/engine.js';
import { GameController, normalizeSettings, helpFor, loadSavedAI, ONLINE_KEY } from '../js/game.js';
import { GameClock } from '../js/clock.js';

// --- fakes
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 2)); };

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

function fakeBoard() {
  return {
    calls: [], highlights: null, onSquareTap: null, interactive: null, orientation: null,
    setPosition(b, o) { this.calls.push(['setPosition', o]); },
    animateMove(m) { this.calls.push(['animateMove', m.san]); return Promise.resolve(); },
    setOrientation(c) { this.orientation = c; },
    setHighlights(h) { this.highlights = h; },
    setInteractive(v) { this.interactive = v; },
    setPaused() {}, resize() {},
    moves() { return this.calls.filter((c) => c[0] === 'animateMove').map((c) => c[1]); },
  };
}

/** Fake AI: plays scripted UCI moves (else the first legal move); `hold` keeps searches pending. */
function fakeAI(script = []) {
  const ai = {
    script: [...script], calls: [], hold: false, pending: [],
    bestMove(fen, opts) {
      ai.calls.push({ fen, opts });
      const pick = () => {
        const c = new Chess(fen);
        const u = ai.script.shift();
        const m = u ? { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] } : c.moves()[0];
        return { from: m.from, to: m.to, promotion: m.promotion, san: '?', score: 0, depth: 1 };
      };
      if (!ai.hold) return Promise.resolve(pick());
      return new Promise((resolve, reject) => ai.pending.push({ resolve: () => resolve(pick()), reject }));
    },
    hint(fen) { const m = new Chess(fen).moves()[0]; return Promise.resolve({ from: m.from, to: m.to }); },
    cancel() { const p = ai.pending; ai.pending = []; p.forEach((j) => j.reject(new Error('cancelled'))); },
    release() { const p = ai.pending; ai.pending = []; p.forEach((j) => j.resolve()); },
  };
  return ai;
}

function seeded(seed = 7) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

function setup({ ai = fakeAI(), storage = memStorage(), random = seeded() } = {}) {
  const time = { t: 1000 };
  const sounds = [];
  const ctrl = new GameController({
    Chess, getAI: () => ai, storage, random,
    now: () => time.t, wall: () => 1e12 + time.t,
    setInterval: () => 1, clearInterval: () => {},
    sound: { play: (n) => sounds.push(n) },
    minThinkMs: 0, aiDrawDelayMs: 0, resetAnimMs: 0, animTimeoutMs: 1000, awayMs: 50,
  });
  const board = fakeBoard();
  ctrl.attachBoard(board);
  const ev = [];
  for (const e of ['started', 'over', 'notice', 'draw-offer', 'draw-answer', 'draw-cancel', 'rematch-offer', 'peer', 'peer-long-away', 'peer-left', 'promote', 'resumed', 'chat']) {
    ctrl.on(e, (p) => ev.push([e, p]));
  }
  const events = (name) => ev.filter((x) => x[0] === name).map((x) => x[1]);
  return { ctrl, board, ai, storage, time, sounds, events };
}

async function play(ctrl, from, to) { ctrl.tap(from); ctrl.tap(to); await flush(); }

const S = (o = {}) => ({ level: 1, turnSec: 0, gameMin: 0, color: 'w', ...o });

// --- clocks
test('GameClock: game + turn time from timestamps, pause/resume, flag', () => {
  let t = 0;
  const c = new GameClock({ gameMs: 60000, turnMs: 30000, now: () => t });
  c.start('w');
  t = 10000;
  assert.equal(c.remaining('w'), 50000);
  assert.equal(c.turnRemaining(), 20000);
  c.pause(); t = 999999; // a sleeping tab while paused costs nothing
  assert.equal(c.remaining('w'), 50000);
  c.resume(); t += 5000;
  assert.equal(c.left('w'), 15000);
  c.switch('b'); t += 1000;
  assert.equal(c.remaining('w'), 45000);
  assert.equal(c.remaining('b'), 59000);
  assert.equal(c.turnRemaining(), 29000);
  t += 29000;
  assert.deepEqual(c.flagged(), { color: 'b', kind: 'turn' });
  const unl = new GameClock({ now: () => t });
  unl.start('w'); t += 1e9;
  assert.equal(unl.flagged(), null);
  assert.deepEqual(unl.values(), { w: null, b: null });
});

test('settings normalisation and help per level', () => {
  assert.deepEqual(normalizeSettings({ level: '2', turnSec: '30', gameMin: 7, color: 'x' }), { level: 2, turnSec: 30, gameMin: 0, color: 'w', rollback: false });
  assert.equal(helpFor(1, 'ai').undo, Infinity);
  assert.equal(helpFor(2, 'ai').undo, 3);
  assert.equal(helpFor(3, 'ai').undo, 0);
  assert.equal(helpFor(1, 'online').undo, 0);
  // the dots are shown at every level; the other aids go away step by step
  for (const mode of ['ai', 'online']) for (const lv of [1, 2, 3]) assert.equal(helpFor(lv, mode).dots, true);
  assert.deepEqual([1, 2, 3].map((lv) => helpFor(lv, 'ai').threats), [true, false, false]);
  assert.deepEqual([1, 2, 3].map((lv) => helpFor(lv, 'online').threats), [true, true, false]);
  assert.deepEqual([1, 2, 3].map((lv) => helpFor(lv, 'ai').hint), [true, false, false]);
  assert.deepEqual([1, 2, 3].map((lv) => helpFor(lv, 'online').hint), [false, false, false]);   // no hints between two people
});

// --- vs machine
test('vs AI: tap state machine, legal dots, scripted win by checkmate, autosave cleared', async () => {
  const { ctrl, board, ai, sounds, events, storage } = setup({ ai: fakeAI(['e7e5', 'b8c6', 'g8f6']) });
  ctrl.newAIGame(S());
  assert.equal(events('started').length, 1);
  assert.equal(board.orientation, 'w');
  ctrl.tap('e2');
  assert.equal(board.highlights.selected, 'e2');
  assert.deepEqual(board.highlights.legal.map((l) => l.to).sort(), ['e3', 'e4']);
  ctrl.tap('d2'); // re-select another own piece
  assert.equal(board.highlights.selected, 'd2');
  ctrl.tap('d5'); // illegal target → deselect + notice
  assert.equal(board.highlights.selected, undefined);
  assert.deepEqual(events('notice'), ['illegal']);
  ctrl.tap('e7'); // opponent piece, nothing selected → gentle notice (rate-limited)
  ctrl.tap('e2'); ctrl.tap('e2'); // tap again → deselect
  assert.equal(board.highlights.selected, undefined);

  await play(ctrl, 'e2', 'e4');
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].opts.level, 1);
  assert.equal(ai.calls[0].opts.maxTimeMs, undefined); // no clocks → AI default budget
  assert.equal(ai.calls[0].opts.history.length, 1);
  assert.ok(loadSavedAI(storage), 'game autosaved');
  await play(ctrl, 'f1', 'c4');
  await play(ctrl, 'd1', 'h5');
  assert.deepEqual(board.highlights.lastMove, ['g8', 'f6']);
  await play(ctrl, 'h5', 'f7');
  const over = events('over');
  assert.equal(over.length, 1);
  assert.equal(over[0].reason, 'checkmate');
  assert.equal(over[0].winner, 'w');
  assert.equal(over[0].outcome, 'win');
  assert.deepEqual(board.moves(), ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
  assert.ok(sounds.includes('capture') || sounds.includes('check'));
  assert.equal(sounds[sounds.length - 1], 'win');
  assert.equal(loadSavedAI(storage), null, 'save cleared at the end');
  ctrl.tap('e1'); // no input after the end
  assert.equal(board.highlights.selected, undefined);
  assert.equal(board.interactive, false);
});

test('vs AI: player is black → machine moves first; taps refused while it thinks', async () => {
  const ai = fakeAI();
  ai.hold = true;
  const { ctrl, events } = setup({ ai });
  ctrl.newAIGame(S({ color: 'b' }));
  await flush();
  assert.equal(ctrl.state().thinking, true);
  ctrl.tap('e7');
  assert.deepEqual(events('notice'), ['wait-ai']);
  ai.release();
  await flush();
  assert.equal(ctrl.moves.length, 1);
  assert.equal(ctrl.state().myTurn, true);
});

test('vs AI: undo limits per level, undo while the machine thinks, clocks restored', async () => {
  // Fácil: unlimited
  {
    const { ctrl, board } = setup();
    ctrl.newAIGame(S({ level: 1 }));
    for (let i = 0; i < 4; i++) { await play(ctrl, 'g1', 'f3'); await play(ctrl, 'f3', 'g1'); }
    assert.equal(ctrl.moves.length, 16);
    for (let i = 0; i < 5; i++) { assert.ok(ctrl.undo()); await flush(); }
    assert.equal(ctrl.moves.length, 6);
    assert.ok(board.calls.some((c) => c[0] === 'setPosition' && c[1] && c[1].animate));
  }
  // Medio: 3 per game
  {
    const { ctrl } = setup();
    ctrl.newAIGame(S({ level: 2 }));
    for (let i = 0; i < 4; i++) { await play(ctrl, 'g1', 'f3'); await play(ctrl, 'f3', 'g1'); }
    for (let i = 0; i < 3; i++) { assert.ok(ctrl.undo()); await flush(); }
    assert.equal(ctrl.state().undosLeft, 0);
    assert.equal(ctrl.canUndo(), false);
    assert.equal(ctrl.undo(), false);
    assert.equal(ctrl.moves.length, 10);
  }
  // Difícil: none
  {
    const { ctrl } = setup();
    ctrl.newAIGame(S({ level: 3 }));
    await play(ctrl, 'e2', 'e4');
    assert.equal(ctrl.canUndo(), false);
    assert.equal(ctrl.state().help.dots, true);
    ctrl.tap('g1');   // the squares the piece can go to are shown at this level too
    assert.deepEqual(ctrl.board.highlights.legal.map((l) => l.to).sort(), ['e2', 'f3', 'h3']);
    assert.equal(ctrl.board.highlights.threatened, undefined);
  }
  // While the machine is thinking only my move is taken back; the search is cancelled
  {
    const ai = fakeAI();
    const { ctrl, time } = setup({ ai });
    ctrl.newAIGame(S({ gameMin: 5 }));
    time.t += 20000;
    ai.hold = true;
    await play(ctrl, 'e2', 'e4');
    assert.equal(ctrl.state().thinking, true);
    assert.equal(ctrl.clock.remaining('w'), 280000);
    assert.ok(ctrl.undo());
    assert.equal(ai.pending.length, 0, 'search cancelled');
    await flush();
    assert.equal(ctrl.moves.length, 0);
    assert.equal(ctrl.state().myTurn, true);
    assert.equal(ctrl.clock.remaining('w'), 300000, 'clock restored to the start of my turn');
  }
});

test('vs AI: promotion picker (choose and cancel)', async () => {
  const { ctrl, board, events } = setup();
  const fen = '4k3/1P6/8/8/8/8/6K1/8 w - - 0 1';
  ctrl.newAIGame(S(), { fen, noSave: true });
  ctrl.tap('b7'); ctrl.tap('b8');
  let p = events('promote');
  assert.equal(p.length, 1);
  assert.equal(p[0].color, 'w');
  ctrl.tap('g2'); // blocked while the picker is open
  assert.equal(ctrl.moves.length, 0);
  p[0].choose(null);
  assert.equal(ctrl.moves.length, 0);
  ctrl.tap('b7'); ctrl.tap('b8');
  p = events('promote');
  p[1].choose('n');
  await flush();
  assert.equal(ctrl.moves[0].promotion, 'n');
  assert.equal(board.moves()[0], 'b8=N');
});

test('vs AI: draws — stalemate, insufficient material, fifty moves, repetition', async () => {
  const cases = [
    ['k7/8/8/2Q5/8/8/8/7K w - - 0 1', [['c5', 'b6']], 'stalemate'],
    ['k7/8/8/8/8/8/1r6/K7 w - - 0 1', [['a1', 'b2']], 'insufficient'],
    ['k7/8/8/8/8/8/8/K6R w - - 99 80', [['h1', 'h2']], 'fifty'],
  ];
  for (const [fen, moves, reason] of cases) {
    const { ctrl, events } = setup();
    ctrl.newAIGame(S(), { fen, noSave: true });
    for (const [a, b] of moves) await play(ctrl, a, b);
    const over = events('over');
    assert.equal(over.length, 1, reason);
    assert.equal(over[0].reason, reason);
    assert.equal(over[0].winner, null);
    assert.equal(over[0].outcome, 'draw');
  }
  const { ctrl, events } = setup({ ai: fakeAI(['g8f6', 'f6g8', 'g8f6', 'f6g8']) });
  ctrl.newAIGame(S());
  for (let i = 0; i < 2; i++) { await play(ctrl, 'g1', 'f3'); await play(ctrl, 'f3', 'g1'); }
  assert.equal(events('over')[0].reason, 'repetition');
});

test('vs AI: draw offer accepted when equal, declined when the machine is ahead; resign', async () => {
  {
    const { ctrl, events } = setup();
    ctrl.newAIGame(S());
    await play(ctrl, 'e2', 'e4');
    assert.ok(ctrl.offerDraw());
    await flush();
    assert.equal(events('over')[0].reason, 'agreement');
  }
  {
    const { ctrl, events } = setup();
    ctrl.newAIGame(S(), { fen: 'qk6/8/8/8/8/8/7P/K7 w - - 0 1', noSave: true });
    assert.ok(ctrl.offerDraw());
    await flush();
    assert.deepEqual(events('draw-answer'), [{ accepted: false }]);
    assert.equal(ctrl.result, null);
    assert.ok(ctrl.resign());
    const o = events('over')[0];
    assert.equal(o.reason, 'resign');
    assert.equal(o.winner, 'b');
    assert.equal(o.outcome, 'loss');
  }
});

test('clocks: flag-fall, turn timer, draw when the opponent cannot mate, low-time tick, AI budget clamp', async () => {
  {
    const { ctrl, time, events, sounds } = setup();
    ctrl.newAIGame(S({ gameMin: 5 }));
    time.t += 290500;
    ctrl.tick();
    assert.ok(sounds.includes('tick'), 'last-10-seconds warning');
    assert.equal(ctrl.clockState().low.w, true);
    time.t += 10000;
    ctrl.tick();
    const o = events('over')[0];
    assert.deepEqual([o.reason, o.winner, o.loser], ['timeout', 'b', 'w']);
  }
  {
    const { ctrl, time, events } = setup();
    ctrl.newAIGame(S({ turnSec: 30 }));
    time.t += 29000; ctrl.tick();
    assert.equal(ctrl.result, null);
    time.t += 1500; ctrl.tick();
    assert.equal(events('over')[0].reason, 'timeout');
  }
  {
    const { ctrl, time, events } = setup();
    ctrl.newAIGame(S({ gameMin: 5 }), { fen: '7k/8/8/8/8/8/8/KR2n3 w - - 0 1', noSave: true });
    time.t += 300001; ctrl.tick();
    const o = events('over')[0];
    assert.deepEqual([o.reason, o.winner, o.outcome], ['timeout-draw', null, 'draw']);
  }
  {
    const ai = fakeAI();
    const { ctrl } = setup({ ai });
    ctrl.newAIGame(S({ gameMin: 5, turnSec: 30 }));
    await play(ctrl, 'e2', 'e4');
    assert.equal(ai.calls[0].opts.maxTimeMs, 9000); // min(300000/25, 30000*0.3)
  }
});

test('vs AI: hint, pause while hidden, resume a saved game', async () => {
  const storage = memStorage();
  {
    const { ctrl, board, time } = setup({ storage });
    ctrl.newAIGame(S({ gameMin: 10 }));
    assert.ok(await ctrl.hint());
    assert.equal(board.highlights.hint.length, 2);
    await play(ctrl, 'e2', 'e4');
    assert.equal(board.highlights.hint, undefined, 'hint cleared after moving');
    ctrl.setHidden(true);
    time.t += 60000;
    ctrl.setHidden(false);
    assert.equal(ctrl.clock.remaining('w'), 600000);
    ctrl.leave();
  }
  const saved = loadSavedAI(storage);
  assert.equal(saved.moves.length, 2);
  const { ctrl, events } = setup({ storage });
  ctrl.resumeAIGame(saved);
  assert.equal(events('started')[0].resumed, true);
  assert.equal(ctrl.moves.length, 2);
  assert.equal(ctrl.state().myTurn, true);
});

test('Fácil threat warning: attacked, undefended own pieces', async () => {
  const { ctrl, board } = setup();
  ctrl.newAIGame(S(), { moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'f6d5'], noSave: true });
  assert.ok(board.highlights.threatened.includes('g5'), 'knight on g5 hangs to the queen');
  assert.ok(!board.highlights.threatened.includes('e1'));
});

// --- online
function netPair() {
  const link = { up: false };
  const ends = [];
  const mk = (role) => {
    const e = {
      role, peerPresent: false, closed: false, h: {}, sent: [],
      send(msg) {
        const data = JSON.parse(JSON.stringify(msg));
        e.sent.push(data);
        if (link.up) setTimeout(() => { const o = e.other; if (link.up && !o.closed) (o.h.message || []).forEach((f) => f(data)); }, 1);
      },
      on(ev, cb) { (e.h[ev] ||= new Set()).add(cb); return () => e.h[ev].delete(cb); },
      close() { e.closed = true; },
    };
    ends.push(e);
    return e;
  };
  const pair = { link, a: mk('host'), b: mk('guest') };
  pair.a.other = pair.b; pair.b.other = pair.a;
  const setPeer = (v) => { for (const e of [pair.a, pair.b]) { e.peerPresent = v; (e.h.peer || []).forEach((f) => f(v)); } };
  pair.connect = () => { link.up = true; setPeer(true); };
  pair.disconnect = () => { link.up = false; setPeer(false); };
  /** A page reload on the guest side: new endpoint, old one dead. */
  pair.newGuest = () => { pair.b.closed = true; const nb = mk('guest'); nb.other = pair.a; pair.a.other = nb; pair.b = nb; return nb; };
  return pair;
}

const whiteOf = (A, B) => (A.ctrl.myColor === 'w' ? [A, B] : [B, A]);

test('online: start, moves, draw offer/decline/accept, rematch swaps colours', async () => {
  const pair = netPair();
  const A = setup({ random: seeded(3) }), B = setup({ random: seeded(9) });
  A.ctrl.startOnline(pair.a, { role: 'host', name: 'Ana', settings: { level: 2, turnSec: 0, gameMin: 10 }, meta: { code: 'K7PQM' } });
  B.ctrl.startOnline(pair.b, { role: 'guest', name: 'Beto', meta: { code: 'K7PQM' } });
  pair.connect();
  await flush();
  assert.equal(A.events('started').length, 1);
  assert.equal(B.events('started').length, 1);
  assert.notEqual(A.ctrl.myColor, B.ctrl.myColor);
  assert.equal(B.ctrl.settings.level, 2);
  assert.equal(A.ctrl.state().names[B.ctrl.myColor], 'Beto');
  assert.equal(B.ctrl.state().names[A.ctrl.myColor], 'Ana');
  const [W, Bk] = whiteOf(A, B);
  Bk.ctrl.tap('e7'); // not black's turn
  assert.equal(Bk.ctrl.moves.length, 0);
  await play(W.ctrl, 'e2', 'e4');
  await flush();
  assert.equal(Bk.ctrl.moves.length, 1);
  assert.equal(Bk.board.moves()[0], 'e4');
  await play(Bk.ctrl, 'e7', 'e5');
  await flush();
  assert.equal(W.ctrl.moves.length, 2);
  // clocks: the mover's value is adopted by the receiver
  W.time.t += 4000;
  await play(W.ctrl, 'g1', 'f3');
  await flush();
  assert.equal(Bk.ctrl.clock.remaining('w'), W.ctrl.clock.remaining('w'));
  // draw offer declined, then accepted
  assert.ok(A.ctrl.offerDraw());
  await flush();
  assert.equal(B.events('draw-offer').length, 1);
  B.ctrl.answerDraw(false);
  await flush();
  assert.deepEqual(A.events('draw-answer'), [{ accepted: false }]);
  assert.ok(A.ctrl.offerDraw());
  await flush();
  B.ctrl.answerDraw(true);
  await flush();
  assert.equal(A.ctrl.result.reason, 'agreement');
  assert.equal(B.ctrl.result.reason, 'agreement');
  // rematch needs both; colours swap
  const hostColor = A.ctrl.myColor;
  assert.ok(B.ctrl.rematch());
  await flush();
  assert.equal(A.events('rematch-offer').length, 1);
  assert.equal(A.events('started').length, 1, 'not before both accept');
  assert.ok(A.ctrl.rematch());
  await flush();
  assert.equal(A.events('started').length, 2);
  assert.equal(B.events('started').length, 2);
  assert.equal(A.ctrl.myColor, hostColor === 'w' ? 'b' : 'w');
  assert.equal(A.ctrl.gameId, B.ctrl.gameId);
  assert.equal(A.ctrl.moves.length, 0);
});

test('online: the host picks their colour (white, black or random)', async () => {
  for (const [color, expect] of [['w', 'w'], ['b', 'b']]) {
    const pair = netPair();
    const A = setup(), B = setup();
    A.ctrl.startOnline(pair.a, { role: 'host', settings: { level: 1, color } });
    B.ctrl.startOnline(pair.b, { role: 'guest' });
    pair.connect();
    await flush();
    assert.equal(A.ctrl.myColor, expect);
    assert.equal(B.ctrl.myColor, expect === 'w' ? 'b' : 'w');
  }
  const seen = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const pair = netPair();
    const A = setup({ random: seeded(seed) }), B = setup();
    A.ctrl.startOnline(pair.a, { role: 'host', settings: { color: 'random' } });
    B.ctrl.startOnline(pair.b, { role: 'guest' });
    pair.connect();
    await flush();
    seen.add(A.ctrl.myColor);
  }
  assert.equal(seen.size, 2, 'random gives both colours');
});

test('online: chat lines travel both ways, are cleaned, de-duplicated and survive a rematch', async () => {
  const pair = netPair();
  const A = setup(), B = setup();
  A.ctrl.startOnline(pair.a, { role: 'host', name: 'Ana', settings: { color: 'w' } });
  B.ctrl.startOnline(pair.b, { role: 'guest', name: 'Beto' });
  pair.connect();
  await flush();
  assert.equal(A.ctrl.sendChat('   '), null);
  const e = A.ctrl.sendChat('  ¡Buena   suerte!\n ');
  assert.equal(e.text, '¡Buena suerte!');
  assert.equal(e.mine, true);
  B.ctrl.sendChat('👍');
  B.ctrl.sendChat('x'.repeat(500));
  await flush();
  assert.deepEqual(B.ctrl.chat.map((c) => [c.mine, c.text]), [[true, '👍'], [true, 'x'.repeat(140)], [false, '¡Buena suerte!']]);
  assert.deepEqual(A.ctrl.chat.map((c) => [c.mine, c.text]), [[true, '¡Buena suerte!'], [false, '👍'], [false, 'x'.repeat(140)]]);
  assert.equal(B.events('chat').length, 3);
  // the same message twice (e.g. a resend) shows once
  const dup = pair.a.sent.find((m) => m.t === 'chat');
  B.ctrl._onMsg(dup);
  assert.equal(B.ctrl.chat.length, 3);
  // vs the machine there is no chat
  const C = setup();
  C.ctrl.newAIGame({ level: 1 });
  assert.equal(C.ctrl.sendChat('hola'), null);
  // a rematch keeps the conversation
  A.ctrl.resign();
  await flush();
  B.ctrl.rematch(); A.ctrl.rematch();
  await flush();
  assert.equal(A.events('started').length, 2);
  assert.equal(A.ctrl.chat.length, 3);
  A.ctrl.leave();
  assert.equal(A.ctrl.chat.length, 0);
});

test('online: disconnect pauses clocks, lost move recovered by sync, reload rejoins, out-of-sequence move → sync', async () => {
  const pair = netPair();
  const storageB = memStorage();
  const A = setup({ random: seeded(5) }), B = setup({ random: seeded(11), storage: storageB });
  A.ctrl.startOnline(pair.a, { role: 'host', name: 'Ana', settings: { level: 1, turnSec: 0, gameMin: 5 }, meta: { code: 'ABCDE' } });
  B.ctrl.startOnline(pair.b, { role: 'guest', name: 'Beto', meta: { code: 'ABCDE' } });
  pair.connect();
  await flush();
  const [W, Bk] = whiteOf(A, B);
  await play(W.ctrl, 'd2', 'd4');
  await flush();
  // the peer vanishes: overlay state + clocks paused
  pair.disconnect();
  assert.equal(A.ctrl.state().peerPresent, false);
  assert.equal(A.ctrl.clock.running, false);
  const before = Bk.ctrl.clock.remaining('b');
  Bk.time.t += 30000;
  assert.equal(Bk.ctrl.clock.remaining('b'), before, 'clock paused while the peer is away');
  Bk.ctrl.tap('d7');
  assert.equal(Bk.board.highlights.selected, undefined, 'no moves while reconnecting');
  await flush(30);
  assert.equal(A.events('peer-long-away').length, 1);
  // reconnect: the black side moves, but the message gets lost on the way (epoch restart)
  pair.connect();
  await flush();
  pair.link.up = false; // silently lossy
  await play(Bk.ctrl, 'd7', 'd5');
  await flush();
  assert.equal(W.ctrl.moves.length, 1, 'move lost');
  pair.disconnect();
  pair.connect(); // both resync on peer → true
  await flush();
  assert.equal(W.ctrl.moves.length, 2, 'recovered from sync');
  assert.deepEqual(W.ctrl.moves.map((m) => m.san), Bk.ctrl.moves.map((m) => m.san));
  assert.equal(W.ctrl.state().myTurn, true);
  // out-of-sequence / illegal move → sync-request, no crash
  const ends = { [A.ctrl.role]: pair.a, [B.ctrl.role]: pair.b };
  const wEnd = ends[W.ctrl.role];
  const sentBefore = wEnd.sent.length;
  W.ctrl._onMsg({ t: 'move', gameId: W.ctrl.gameId, n: 7, from: 'a7', to: 'a5' });
  assert.equal(W.ctrl.moves.length, 2);
  assert.ok(wEnd.sent.slice(sentBefore).some((m) => m.t === 'sync-request'));
  // the guest reloads its page: a fresh controller restores from storage and rejoins
  const saved = JSON.parse(storageB.getItem(ONLINE_KEY));
  assert.equal(saved.moves.length, 2);
  B.ctrl.netOff.forEach((f) => f());
  const nb = pair.newGuest();
  const B2 = setup({ random: seeded(13), storage: storageB });
  B2.ctrl.startOnline(nb, { role: 'guest', name: saved.name, restore: saved, meta: { code: saved.code } });
  assert.equal(B2.events('started')[0].resumed, true);
  assert.equal(B2.ctrl.moves.length, 2);
  pair.disconnect();
  pair.connect();
  await flush();
  const [W2, Bk2] = whiteOf(A, B2);
  await play(W2.ctrl, 'c2', 'c4');
  await flush();
  assert.equal(Bk2.ctrl.moves.length, 3);
  assert.equal(A.ctrl.gameId, B2.ctrl.gameId);
});

test('online: flag-fall announced, abandonment by bye, resign, end after long absence', async () => {
  {
    const pair = netPair();
    const A = setup({ random: seeded(2) }), B = setup({ random: seeded(4) });
    A.ctrl.startOnline(pair.a, { role: 'host', settings: { level: 3, turnSec: 30, gameMin: 0 } });
    B.ctrl.startOnline(pair.b, { role: 'guest' });
    pair.connect();
    await flush();
    const [W, Bk] = whiteOf(A, B);
    assert.equal(W.ctrl.state().names[Bk.ctrl.myColor], Bk.ctrl.role === 'host' ? 'Anfitrión' : 'Invitado');
    W.time.t += 31000;
    W.ctrl.tick();
    await flush();
    assert.equal(W.ctrl.result.reason, 'timeout');
    assert.equal(Bk.ctrl.result.reason, 'timeout');
    assert.equal(Bk.ctrl.result.winner, Bk.ctrl.myColor);
    assert.equal(Bk.events('over')[0].outcome, 'win');
  }
  {
    const pair = netPair();
    const A = setup(), B = setup();
    A.ctrl.startOnline(pair.a, { role: 'host', settings: {} });
    B.ctrl.startOnline(pair.b, { role: 'guest' });
    pair.connect();
    await flush();
    B.ctrl.leave(); // sends bye
    await flush();
    assert.equal(A.ctrl.result.reason, 'abandon');
    assert.equal(A.events('over')[0].outcome, 'win');
  }
  {
    const pair = netPair();
    const A = setup(), B = setup();
    A.ctrl.startOnline(pair.a, { role: 'host', settings: {} });
    B.ctrl.startOnline(pair.b, { role: 'guest' });
    pair.connect();
    await flush();
    A.ctrl.resign();
    await flush();
    assert.equal(B.ctrl.result.reason, 'resign');
    assert.equal(B.events('over')[0].outcome, 'win');
  }
  {
    const pair = netPair();
    const A = setup(), B = setup();
    A.ctrl.startOnline(pair.a, { role: 'host', settings: {} });
    B.ctrl.startOnline(pair.b, { role: 'guest' });
    pair.connect();
    await flush();
    pair.disconnect();
    await flush(30);
    assert.equal(B.events('peer-long-away').length, 1);
    B.ctrl.endForDisconnect();
    assert.equal(B.ctrl.result.reason, 'disconnect');
    pair.connect(); // the other side comes back later and adopts the result
    await flush();
    assert.equal(A.ctrl.result && A.ctrl.result.reason, 'disconnect');
    assert.equal(A.events('over')[0].outcome, 'loss');
  }
});

test('online: takeback window (rule "Retroceder") — roll back, pass the turn, timeout confirms', async () => {
  assert.equal(normalizeSettings({}).rollback, false);
  assert.equal(normalizeSettings({ rollback: true }).rollback, true);
  assert.equal(normalizeSettings({ rollback: '0' }).rollback, false);
  const pair = netPair();
  const A = setup(), B = setup();
  for (const X of [A, B]) X.ctrl.d.takebackMs = 600;
  A.ctrl.startOnline(pair.a, { role: 'host', settings: { level: 1, color: 'w', gameMin: 5, rollback: true } });
  B.ctrl.startOnline(pair.b, { role: 'guest' });
  pair.connect();
  await flush();
  assert.equal(B.ctrl.settings.rollback, true, 'the guest adopts the rule');
  // move, then roll back: nothing is sent, the position and my clock come back
  const sent0 = pair.a.sent.filter((m) => m.t === 'move').length;
  A.time.t += 1000;
  await play(A.ctrl, 'e2', 'e4');
  assert.ok(A.ctrl.state().takeback, 'window open');
  assert.equal(A.ctrl.clock.running, false, 'my clock is frozen during the window');
  const wLeft = A.ctrl.clock.remaining('w');
  A.time.t += 2000;
  assert.equal(A.ctrl.clock.remaining('w'), wLeft, 'the window costs no time');
  assert.equal(A.ctrl.canDraw(), false);
  assert.ok(A.ctrl.rollbackMove());
  await flush();
  assert.equal(A.ctrl.moves.length, 0);
  assert.equal(A.ctrl.state().takeback, null);
  assert.equal(A.ctrl.chess.turn(), 'w');
  assert.equal(A.ctrl.clock.active, 'w');
  assert.equal(pair.a.sent.filter((m) => m.t === 'move').length, sent0, 'nothing was sent');
  assert.equal(B.ctrl.moves.length, 0);
  // move again and pass the turn at once
  await play(A.ctrl, 'd2', 'd4');
  assert.ok(A.ctrl.confirmMove());
  await flush();
  assert.equal(A.ctrl.rollbackMove(), false, 'too late');
  assert.equal(B.ctrl.moves.length, 1);
  assert.equal(B.ctrl.moves[0].san, 'd4');
  assert.equal(A.ctrl.clock.active, 'b');
  // the guest's move: the window closes by itself
  await play(B.ctrl, 'd7', 'd5');
  assert.equal(A.ctrl.moves.length, 1, 'not sent yet');
  await new Promise((r) => setTimeout(r, 700));
  await flush();
  assert.equal(A.ctrl.moves.length, 2);
  assert.equal(B.ctrl.state().takeback, null);
  // a sync (e.g. after a reconnection) never carries a move in its window
  await play(A.ctrl, 'c2', 'c4');
  assert.deepEqual(A.ctrl._syncMsg().moves, ['d2d4', 'd7d5']);
  // resigning inside the window: the move is dropped, the opponent never sees it
  A.ctrl.resign();
  await flush();
  assert.equal(A.ctrl.moves.length, 2);
  assert.equal(B.ctrl.moves.length, 2);
  assert.equal(B.ctrl.result.reason, 'resign');
});

test('online: without the rule, moves are sent at once', async () => {
  const pair = netPair();
  const A = setup(), B = setup();
  A.ctrl.startOnline(pair.a, { role: 'host', settings: { color: 'w' } });
  B.ctrl.startOnline(pair.b, { role: 'guest' });
  pair.connect();
  await flush();
  await play(A.ctrl, 'e2', 'e4');
  await flush();
  assert.equal(A.ctrl.state().takeback, null);
  assert.equal(A.ctrl.rollbackMove(), false);
  assert.equal(B.ctrl.moves.length, 1);
});
