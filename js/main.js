// SumiChess — app shell: navigation, lazy module loading, online lobby, wiring UI ↔ controller.
import * as ui from './ui.js';
import { sound } from './sound.js';

const $ = ui.$;
const params = new URLSearchParams(location.search);
const DEBUG = params.get('debug');
const LS = (() => { try { return window.localStorage; } catch { return null; } })();
const store = {
  get(k, d = null) { try { const v = LS && LS.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { if (LS) LS.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  del(k) { try { if (LS) LS.removeItem(k); } catch { /* ignore */ } },
};
const K = { setupAI: 'sumichess.setup.ai', setupOnline: 'sumichess.setup.online', name: 'sumichess.name', view: 'sumichess.view', save: 'sumichess.save', online: 'sumichess.online' };
const DEFAULTS = { level: 1, turnSec: 0, gameMin: 0, color: 'w', rollback: false };
const CODE_RE = /^[2-9A-HJKMNP-Z]{5}$/;
const normCode = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

let ctrl = null, ctrlP = null;
let board = null, boardP = null, boardModP = null, boardKind = null;
let net = null, netModP = null, netOnline = navigator.onLine !== false;
let cur = { s: 'home', d: 0 };
let setupMode = 'ai';
let lastState = null;
let overSheet = null, drawSheet = null, menuSheet = null, chatSheet = null, overTimer = 0;
let chatUnread = 0;
let room = null, joinTimer = 0;
let longAway = false, overlayKey = '';
let wakeLock = null;

// --- Lazy modules
function getCtrl() {
  if (!ctrlP) {
    ctrlP = Promise.all([import('./game.js'), import('./engine.js')]).then(([g, e]) => {
      ctrl = new g.GameController({
        Chess: e.Chess,
        sound,
        getAI: () => import('./ai.js').then((m) => new m.ChessAI()),
      });
      wireCtrl(ctrl);
      if (DEBUG) window.__sumi = { ctrl, get board() { return board; }, get view() { return currentView(); }, setView };
      return ctrl;
    });
    ctrlP.catch(() => { ctrlP = null; });
  }
  return ctrlP;
}

function preloadBoard() {
  if (!boardModP) {
    boardModP = import('./board3d.js');
    boardModP.catch(() => { boardModP = null; });
  }
  return boardModP;
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// --- Board view: 3D or 2D. A preference of this device only (each online player picks their own).
let viewOverride = params.get('board') === '2d' ? '2d' : null;   // ?board=2d forces the 2D board until changed
const viewPref = () => viewOverride || (store.get(K.view) === '2d' ? '2d' : '3d');
const currentView = () => (board ? boardKind : viewPref());

async function createBoard(el, want) {
  if (want === '3d') {
    let b = null;
    try {
      const mod = await withTimeout(preloadBoard(), 20000);
      b = new mod.Board3D(el, { orientation: 'w' });
      await withTimeout(b.ready, 12000);
      return { b, kind: '3d' };
    } catch (err) {
      console.warn('[app] 3D board unavailable, using the 2D board', err);
      try { if (b) b.dispose(); } catch { /* ignore */ }
      el.innerHTML = '';
    }
  }
  const { Board2D } = await import('./app-board2d.js');
  return { b: new Board2D(el, { orientation: 'w' }), kind: '2d' };
}

function ensureBoard() {
  if (board) return Promise.resolve(board);
  if (boardP) return boardP;
  boardP = (async () => {
    const slow = setTimeout(() => ui.boardLoader(true), 150);
    let made;
    try { made = await createBoard($('#board'), viewPref()); } finally {
      clearTimeout(slow);
      ui.boardLoader(false);
    }
    const b = made.b;
    board = b;
    boardKind = made.kind;
    // Zoom buttons (the 3D board also zooms with a pinch or the mouse wheel; the 2D one already fills the screen).
    const zoomable = typeof b.zoomBy === 'function';
    if (zoomable) {
      const zin = $('#zoom-in'), zout = $('#zoom-out');
      zout.disabled = true; zin.disabled = false;
      b.onZoomChange = (z) => { zout.disabled = z <= 1.001; zin.disabled = z >= 2.99; };
      zin.onclick = () => b.zoomBy(1.5);
      zout.onclick = () => b.zoomBy(1 / 1.5);
    }
    $('#zoom-ctl').hidden = !zoomable;
    syncViewBtn();
    board.setPaused(document.hidden || cur.s !== 'game');
    return board;
  })();
  boardP.catch(() => { boardP = null; });
  return boardP;
}

/** The 2D/3D button next to the board: it names the view a tap switches to. */
const CTL_ROOM = 62;   // button + margins
function syncViewBtn() {
  const btn = $('#view-btn'), to = boardKind === '2d' ? '3D' : '2D';
  btn.hidden = !board;
  btn.textContent = to;
  btn.setAttribute('aria-label', `Ver el tablero en ${to}`);
  fitBoard();
}
/** The 2D board fills the shorter side of its area: when that leaves no free margin for the buttons
 *  (squarish areas, e.g. a tablet), keep a strip free below the board so they never cover a square. */
function fitBoard() {
  const wrap = $('#board-wrap'), W = wrap.clientWidth, H = wrap.clientHeight, side = Math.min(W, H);
  const tight = boardKind === '2d' && W > 0 && (W - side) / 2 < CTL_ROOM && (H - side) / 2 < CTL_ROOM;
  $('#board').style.bottom = tight ? `${CTL_ROOM}px` : '';
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitBoard).observe($('#board-wrap'));
else addEventListener('resize', fitBoard);
$('#view-btn').addEventListener('click', () => setView(currentView() === '2d' ? '3d' : '2d'));

/** Remember the chosen view and, if a board is already built, swap it in place (also mid-game). */
let viewJob = Promise.resolve();
function setView(v) {
  v = v === '2d' ? '2d' : '3d';
  viewOverride = null;
  store.set(K.view, v);
  for (const b of document.querySelectorAll('.opts[data-key="view"] .opt')) b.setAttribute('aria-checked', String(b.dataset.val === v));
  viewJob = viewJob.then(async () => {
    if (!board && !boardP) return;                 // no board yet: the next game builds the right one
    try { await boardP; } catch { /* ignore */ }
    if (!board || boardKind === viewPref()) return;
    const old = board;
    board = null; boardP = null; boardKind = null;
    if (ctrl) ctrl.attachBoard(null);
    try { old.dispose(); } catch (err) { console.warn(err); }
    $('#board').innerHTML = '';
    $('#zoom-ctl').hidden = true;
    $('#view-btn').hidden = true;
    const b = await ensureBoard();
    if (ctrl) ctrl.attachBoard(b);
    if (viewPref() === '3d' && boardKind !== '3d') ui.toast('El tablero 3D no está disponible en este dispositivo.');
  }).catch((err) => console.error('[app] cannot switch the board', err));
  return viewJob;
}

function loadNet() {
  if (!netModP) {
    netModP = import('./net.js');
    netModP.catch(() => { netModP = null; });
  }
  return netModP;
}

function closeNet() {
  clearTimeout(joinTimer);
  const n = net;
  net = null;
  if (n) setTimeout(() => { try { n.close(); } catch { /* ignore */ } }, 400); // let a final 'bye' flush
}

// --- Navigation (browser Back steps back)
function enter(s) {
  ui.show(s);
  if (s === 'home') refreshHome();
  if (s !== 'game') { releaseWake(); if (board) board.setPaused(true); }
  else if (board) board.setPaused(document.hidden);
}
function go(s, { replace = false } = {}) {
  const st = { s, d: replace ? cur.d : cur.d + 1 };
  try { if (replace) history.replaceState(st, ''); else history.pushState(st, ''); } catch { /* ignore */ }
  cur = st;
  enter(s);
}
function back() {
  if (cur.d > 0) history.back();
  else { cur = { s: 'home', d: 0 }; enter('home'); }
}
function goHome() {
  if (cur.d > 0) history.go(-cur.d);
  else { cur = { s: 'home', d: 0 }; try { history.replaceState(cur, ''); } catch { /* ignore */ } enter('home'); }
}
const gameRunning = () => !!(ctrl && lastState && lastState.started && lastState.active && cur.s === 'game');

addEventListener('popstate', (e) => {
  const st = e.state && typeof e.state.s === 'string' ? e.state : { s: 'home', d: 0 };
  if (ui.closeTopSheet()) { try { history.pushState(cur, ''); } catch { /* ignore */ } return; }
  if (cur.s === 'game' && gameRunning()) {
    try { history.pushState(cur, ''); } catch { /* ignore */ }
    confirmLeave();
    return;
  }
  if (cur.s === 'game' && st.s !== 'game') leaveGame();
  if ((cur.s === 'room' || cur.s === 'join') && st.s !== 'game') { if (ctrl && ctrl.mode === 'online' && !ctrl.chess) ctrl.leave(); closeNet(); }
  cur = st;
  enter(st.s);
});

// --- Home
function savedAI() {
  const s = store.get(K.save);
  return s && s.v === 1 && Array.isArray(s.moves) && s.moves.length && s.settings ? s : null;
}
function refreshHome() {
  const s = savedAI();
  $('#btn-continue').hidden = !s;
  if (s) {
    const col = s.myColor === 'b' ? 'negras' : 'blancas';
    $('#continue-sub').textContent = `Contra la máquina, nivel ${ui.LEVEL[s.settings.level] || 'Fácil'}, con ${col}. Jugada ${Math.floor(s.moves.length / 2) + 1}.`;
  }
  ui.setSoundButtons(!sound.muted);
}

// --- Setup
function openSetup(mode) {
  setupMode = mode;
  const s = { ...DEFAULTS, ...(store.get(mode === 'ai' ? K.setupAI : K.setupOnline) || {}) };
  ui.fillSetup(mode, { ...s, view: viewPref() });
  go('setup');
}

function setupGo() {
  const s = ui.readSetup();
  if (setupMode === 'ai') { store.set(K.setupAI, s); startAI(s); }
  else { store.set(K.setupOnline, s); createRoom(s); }
}

// --- vs machine
async function startAI(settings, { saved = null, moves, fen, noSave } = {}) {
  ui.resetGame();
  ui.closeAllSheets();
  go('game', { replace: cur.s === 'setup' || cur.s === 'game' });
  try {
    const [c, b] = await Promise.all([getCtrl(), ensureBoard()]);
    if (cur.s !== 'game') return;
    c.attachBoard(b);
    if (saved) c.resumeAIGame(saved);
    else c.newAIGame(settings, { moves, fen, noSave });
  } catch (err) {
    console.error('[app] cannot start the game', err);
    ui.boardLoader(true, { text: 'No se ha podido cargar el juego. Comprueba tu conexión a internet e inténtalo otra vez.', error: true });
  }
}

// --- Controller events
function wireCtrl(c) {
  c.on('state', (st) => {
    lastState = st;
    ui.renderGame(st);
    ui.renderClocks(st.clocks, st);
    if (overSheet && st.result) overSheet.set(overContent(st));
    if (menuSheet) menuSheet.refresh(st, !sound.muted);
    updateOverlay();
  });
  c.on('tick', (cs) => ui.renderClocks(cs, lastState));
  c.on('started', onStarted);
  c.on('over', onOver);
  c.on('promote', ({ color, choose }) => { ui.pickPromotion(color).then(choose); });
  c.on('notice', (key) => ui.toast(ui.noticeText(key, c.state())));
  c.on('draw-offer', onDrawOffer);
  c.on('draw-cancel', () => { if (drawSheet) drawSheet.close('action'); drawSheet = null; });
  c.on('draw-answer', ({ accepted }) => {
    if (!accepted) ui.toast(c.mode === 'ai' ? 'La máquina prefiere seguir jugando.' : `${cap(ui.oppName(c.state()))} prefiere seguir jugando.`);
  });
  c.on('rematch-offer', () => {
    sound.play('notify');
    if (!overSheet) ui.toast(`${cap(ui.oppName(c.state()))} quiere la revancha.`);
  });
  c.on('peer', (present) => {
    if (present) longAway = false;
    if (present && cur.s === 'join' && !c.chess) ui.setStatus('#join-status', 'ok', 'Conectado. Empezando la partida…');
    if (!present && cur.s === 'join' && !c.chess) ui.setStatus('#join-status', 'wait', 'Esperando a tu amigo…');
    if (present && cur.s === 'room') ui.setStatus('#room-status', 'ok', '¡Tu amigo ha llegado!');
    updateOverlay();
  });
  c.on('peer-long-away', () => { longAway = true; updateOverlay(); });
  c.on('peer-left', () => ui.toast(`${cap(ui.oppName(c.state()))} ha salido de la sala.`));
  c.on('opponent-move', () => {
    try {
      const ua = navigator.userActivation;
      if (navigator.vibrate && (!ua || ua.hasBeenActive) && !document.hidden) navigator.vibrate(30);
    } catch { /* ignore */ }
  });
  c.on('chat', onChat);
  c.on('resumed', () => { if (overSheet) overSheet.close('action'); overSheet = null; });
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// --- Chat (online only)
function onChat(e) {
  if (chatSheet) chatSheet.add(e);
  if (cur.s === 'game') ui.chatBubble(e.mine ? 'me' : 'opp', e.text);
  if (e.mine) return;
  sound.play('chat');
  if (!chatSheet) setUnread(chatUnread + 1);
}

function setUnread(n) { chatUnread = n; ui.setChatUnread(n); }

function openChat() {
  if (!ctrl || ctrl.mode !== 'online') return;
  setUnread(0);
  chatSheet = ui.chatSheet({
    log: ctrl.chat,
    opp: cap(ui.oppName(ctrl.state())),
    onSend: (text) => !!ctrl.sendChat(text),
  });
  const close = chatSheet.close;
  chatSheet.close = (r) => { chatSheet = null; close(r); };
}

function onStarted(info) {
  clearTimeout(overTimer);
  ui.closeAllSheets();
  overSheet = drawSheet = menuSheet = chatSheet = null;
  longAway = false;
  if (!ctrl || !ctrl.chat.length) { setUnread(0); ui.hideBubbles(); }
  if (cur.s !== 'game') {
    ui.resetGame();
    go('game', { replace: ['setup', 'room', 'join'].includes(cur.s) });
  }
  ensureBoard().then((b) => { if (ctrl && ctrl.board !== b) ctrl.attachBoard(b); }).catch(() => {});
  requestWake();
  if (board && board.resetZoom) board.resetZoom({ animate: false });
  if (!info.resumed) sound.play(info.mode === 'online' ? 'notify' : 'start');
  const col = info.myColor === 'w' ? 'las blancas' : 'las negras';
  let t;
  if (info.resumed) t = `Seguimos con la partida. Juegas con ${col}.`;
  else {
    const first = info.myColor === 'w' ? 'Empiezas tú.' : info.mode === 'ai' ? 'Empieza la máquina.' : 'Empieza tu amigo.';
    t = `Juegas con ${col}. ${first}`;
    if (info.mode === 'online' && ctrl && ctrl.role === 'guest') t += ` ${ui.settingsSummary(info.settings)}`;
  }
  ui.toast(t, { ms: 4500, big: true });
}

function onOver(r) {
  if (drawSheet) drawSheet.close('action');
  drawSheet = null;
  ui.closeAllSheets();
  menuSheet = null;
  clearTimeout(overTimer);
  overTimer = setTimeout(showOverSheet, r.reason === 'checkmate' ? 1300 : 500);
}

function outcomeOf(r, st) {
  if (!r.winner) return 'draw';
  return r.winner === st.myColor ? 'win' : 'loss';
}

function overContent(st) {
  const r = st.result;
  const t = ui.resultText({ ...r, outcome: outcomeOf(r, st) }, st);
  const actions = [];
  let note = '';
  if (st.mode === 'ai') {
    actions.push({ label: 'Revancha', kind: 'primary', onClick: () => ctrl.rematch() });
    if (st.canUndo) actions.push({ label: 'Deshacer la última jugada', onClick: () => ctrl.undo() });
    actions.push({ label: 'Nueva partida', onClick: newGameFromOver });
  } else {
    const opp = ui.oppName(st), rm = st.rematch;
    if (st.peerLeft || !st.peerPresent) {
      note = `${cap(opp)} ya no está en la sala.`;
      actions.push({ label: 'Revancha', kind: 'primary', disabled: true });
    } else if (rm.them && !rm.me) {
      note = `${cap(opp)} quiere la revancha.`;
      actions.push({ label: 'Aceptar la revancha', kind: 'primary', keepOpen: true, onClick: () => ctrl.rematch() });
    } else if (rm.me) {
      note = `Esperando a que ${opp} acepte la revancha…`;
      actions.push({ label: 'Revancha pedida', kind: 'primary', disabled: true });
    } else {
      actions.push({ label: 'Pedir la revancha', kind: 'primary', keepOpen: true, onClick: () => ctrl.rematch() });
    }
  }
  actions.push({ label: 'Volver al inicio', onClick: () => { leaveGame(); goHome(); } });
  actions.push({ label: 'Ver el tablero', kind: 'quiet' });
  return { title: t.title, text: t.text, mark: t.mark, note, actions };
}

function showOverSheet() {
  if (!ctrl || !ctrl.result || cur.s !== 'game') return;
  if (overSheet) overSheet.close('reset');
  overSheet = ui.sheet({ ...overContent(ctrl.state()), cls: 'over', onClose: () => { overSheet = null; } });
}

function newGameFromOver() {
  if (ctrl) ctrl.leave();
  lastState = null;
  setupMode = 'ai';
  ui.fillSetup('ai', { ...DEFAULTS, ...(store.get(K.setupAI) || {}), view: viewPref() });
  go('setup', { replace: true });
}

function onDrawOffer() {
  sound.play('notify');
  const st = ctrl.state();
  let answered = false;
  drawSheet = ui.sheet({
    title: `${cap(ui.oppName(st))} te ofrece tablas`,
    text: 'Si aceptas, la partida termina en empate.',
    actions: [
      { label: 'Aceptar tablas', kind: 'primary', onClick: () => { answered = true; ctrl.answerDraw(true); } },
      { label: 'No, seguir jugando', onClick: () => { answered = true; ctrl.answerDraw(false); } },
    ],
    onClose: (reason) => { drawSheet = null; if (!answered && reason !== 'reset' && ctrl) ctrl.answerDraw(false); },
  });
}

// --- In-game actions
async function actDraw() {
  if (!ctrl || !ctrl.canDraw()) return;
  const ai = ctrl.mode === 'ai', opp = ui.oppName(ctrl.state());
  const ok = await ui.ask({
    title: '¿Ofrecer tablas?',
    text: `Si ${opp} acepta, la partida termina en empate.`,
    yes: 'Ofrecer tablas', no: 'Cancelar',
  });
  if (ok && ctrl.offerDraw()) ui.toast(ai ? 'La máquina lo está pensando…' : `Has ofrecido tablas. Esperando a ${opp}…`);
}

async function actResign() {
  if (!ctrl || !ctrl.chess || ctrl.result) return;
  const opp = ui.oppName(ctrl.state());
  const ok = await ui.ask({
    title: '¿Rendirte?',
    text: `La partida terminará y ganará ${opp}.`,
    yes: 'Sí, me rindo', no: 'Seguir jugando', danger: true,
  });
  if (ok) ctrl.resign();
}

function actRematch() {
  if (!ctrl || !ctrl.result) return;
  if (ctrl.mode === 'online') {
    if (ctrl.rematch()) ui.toast(`Has pedido la revancha. Esperando a ${ui.oppName(ctrl.state())}…`);
  } else ctrl.rematch();
}

function openMenu() {
  if (!ctrl || !ctrl.chess) return;
  menuSheet = ui.menu(ctrl.state(), !sound.muted, {
    onSound: () => { const on = sound.toggle(); ui.setSoundButtons(on); if (menuSheet) menuSheet.refresh(ctrl.state(), on); },
    onFlip: () => ctrl.flip(),
    view: currentView,
    onView: () => { menuSheet = null; setView(currentView() === '2d' ? '3d' : '2d'); },
    onLeave: () => { menuSheet = null; if (ctrl.result) { leaveGame(); goHome(); } else confirmLeave(); },
  });
  const close = menuSheet.close;
  menuSheet.close = (r) => { menuSheet = null; close(r); };
}

async function confirmLeave() {
  if (!ctrl) return;
  if (!ctrl.chess || ctrl.result) { leaveGame(); goHome(); return; }
  const ai = ctrl.mode === 'ai';
  const ok = await ui.ask(ai
    ? { title: '¿Salir de la partida?', text: 'La partida queda guardada: podrás continuarla desde el inicio.', yes: 'Salir', no: 'Seguir jugando' }
    : { title: '¿Salir de la partida?', text: `Si sales ahora, la partida termina y gana ${ui.oppName(ctrl.state())}.`, yes: 'Salir', no: 'Seguir jugando', danger: true });
  if (ok) { leaveGame(); goHome(); }
}

function leaveGame() {
  clearTimeout(overTimer);
  ui.closeAllSheets();
  overSheet = drawSheet = menuSheet = chatSheet = null;
  setUnread(0);
  ui.hideBubbles();
  longAway = false;
  overlayKey = '';
  ui.overlay(null);
  if (ctrl) ctrl.leave();
  closeNet();
  releaseWake();
  if (board) board.setPaused(true);
  lastState = null;
}

// --- Online: reconnect overlay
function updateOverlay() {
  const st = lastState;
  let key = '';
  if (cur.s === 'game' && st && st.mode === 'online' && st.started && !st.result && !st.peerPresent) {
    key = !netOnline ? 'offline' : longAway ? 'long' : 'away';
  }
  if (key === overlayKey) return;
  overlayKey = key;
  const leave = { label: 'Salir de la partida', kind: 'quiet', onClick: () => confirmLeave() };
  const opp = st ? ui.oppName(st) : 'tu amigo';
  if (!key) ui.overlay(null);
  else if (key === 'away') ui.overlay({ title: `Reconectando con ${opp}…`, text: 'La partida está en pausa y los relojes están parados.', actions: [leave] });
  else if (key === 'offline') ui.overlay({ title: 'Sin conexión a internet', text: 'Comprueba el wifi o los datos del teléfono. La partida sigue en pausa.', actions: [leave] });
  else {
    ui.overlay({
      title: `${cap(opp)} no responde`,
      text: 'Puede que se haya quedado sin conexión. ¿Quieres seguir esperando?',
      spin: false,
      actions: [
        { label: 'Seguir esperando', kind: 'primary', onClick: () => { longAway = false; ctrl.keepWaiting(); updateOverlay(); } },
        { label: 'Terminar la partida', onClick: () => ctrl.endForDisconnect() },
      ],
    });
  }
}

function watchNet(n) {
  // net.js reports online:false while its transports are still connecting, so "no internet"
  // is only claimed when the browser itself says it is offline.
  n.on('error', (err) => console.warn('[net]', err));
}
const syncOnline = () => { netOnline = navigator.onLine !== false; updateOverlay(); };
addEventListener('online', syncOnline);
addEventListener('offline', syncOnline);

// --- Online: create / join / resume
const myName = () => String(store.get(K.name, '') || '').trim();
function saveName() {
  const v = $('#name-input').value.replace(/\s+/g, ' ').trim().slice(0, 24);
  store.set(K.name, v);
}

async function createRoom(settings) {
  closeNet();
  if (ctrl) ctrl.leave();
  room = { code: null, settings };
  ui.setRoomCode(null);
  $('#room-rules').textContent = `Reglas: ${ui.settingsSummary(settings)} ${ui.hostColorText(settings.color)}`;
  ui.setStatus('#room-status', 'wait', 'Preparando la sala…');
  $('#room-retry').hidden = true;
  go('room', { replace: cur.s === 'setup' });
  let mod;
  try { mod = await loadNet(); } catch { roomError(); return; }
  if (cur.s !== 'room') return;
  room.code = mod.generateRoomCode();
  ui.setRoomCode(room.code);
  hostRoom(mod);
}

async function hostRoom(mod) {
  const n = net = new mod.NetSession();
  watchNet(n);
  try { await n.host(room.code); } catch (err) { console.warn(err); if (net === n) roomError(); return; }
  if (net !== n) return;
  ui.setStatus('#room-status', 'wait', 'Esperando a tu amigo…');
  const c = await getCtrl();
  if (net !== n) return;
  c.startOnline(n, { role: 'host', name: myName(), settings: room.settings, meta: { code: room.code } });
}

function roomError() {
  ui.setStatus('#room-status', 'error', 'No se ha podido crear la sala. Comprueba tu conexión a internet.');
  $('#room-retry').hidden = false;
}

async function retryRoom() {
  $('#room-retry').hidden = true;
  closeNet();
  ui.setStatus('#room-status', 'wait', 'Preparando la sala…');
  let mod;
  try { mod = await loadNet(); } catch { roomError(); return; }
  if (!room.code) { room.code = mod.generateRoomCode(); ui.setRoomCode(room.code); }
  hostRoom(mod);
}

const inviteUrl = () => new URL(`./?sala=${room.code}`, location.href).href;

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

async function shareInvite() {
  if (!room || !room.code) return;
  const url = inviteUrl();
  const text = `¡Juguemos al ajedrez! Entra en SumiChess con el código ${room.code}:`;
  if (navigator.share) {
    try { await navigator.share({ title: 'SumiChess', text, url }); return; } catch (err) { if (err && err.name === 'AbortError') return; }
  }
  copyInvite();
}

async function copyInvite() {
  if (!room || !room.code) return;
  const ok = await copyText(inviteUrl());
  ui.toast(ok ? 'Enlace copiado. Pégalo en un mensaje para tu amigo.' : `No se ha podido copiar. Dile a tu amigo el código ${room.code}.`, { ms: 4000 });
}

function joinError(text) {
  $('#join-go').disabled = false;
  ui.setStatus('#join-status', 'error', text || 'No se ha podido conectar. Comprueba tu conexión a internet e inténtalo otra vez.');
}

async function joinRoom(raw) {
  const code = normCode(raw);
  const input = $('#code-input');
  input.value = code;
  if (!CODE_RE.test(code)) {
    joinError(code.length !== 5 ? 'El código tiene 5 letras o números. Revísalo, por favor.' : 'Ese código no es correcto. Revisa las letras, por favor.');
    return;
  }
  input.blur();
  closeNet();
  if (ctrl) ctrl.leave();
  $('#join-go').disabled = true;
  ui.setStatus('#join-status', 'wait', 'Conectando…');
  let mod;
  try { mod = await loadNet(); } catch { joinError(); return; }
  if (cur.s !== 'join') return;
  const n = net = new mod.NetSession();
  watchNet(n);
  try { await n.join(code); } catch (err) { console.warn(err); if (net === n) joinError(); return; }
  if (net !== n) return;
  $('#join-go').disabled = false;
  ui.setStatus('#join-status', 'wait', 'Esperando a tu amigo…');
  joinTimer = setTimeout(() => {
    if (net === n && cur.s === 'join' && !(ctrl && ctrl.chess)) {
      ui.setStatus('#join-status', 'wait', `Tu amigo todavía no ha abierto la sala ${code}. Comprueba el código o espera un poco más.`);
    }
  }, 25000);
  const c = await getCtrl();
  if (net !== n) return;
  c.startOnline(n, { role: 'guest', name: myName(), meta: { code } });
}

function loadOnlineSave() {
  const s = store.get(K.online);
  if (!s || s.v !== 1 || !s.code || !s.gameId || s.result || !s.role) return null;
  return Date.now() - (s.t || 0) < 15 * 60 * 1000 ? s : null;
}

async function resumeOnline(saved) {
  ui.resetGame();
  go('game');
  try {
    const [c, b] = await Promise.all([getCtrl(), ensureBoard()]);
    c.attachBoard(b);
    const mod = await loadNet();
    const n = net = new mod.NetSession();
    watchNet(n);
    c.startOnline(n, { role: saved.role, name: saved.name, restore: saved, meta: { code: saved.code } });
    try { await (saved.role === 'host' ? n.host(saved.code) : n.join(saved.code)); } catch (err) {
      console.warn(err);
      if (net !== n) return;
      overlayKey = 'error';
      ui.overlay({
        title: 'No se ha podido conectar', text: 'Comprueba tu conexión a internet.', spin: false,
        actions: [
          { label: 'Intentar otra vez', kind: 'primary', onClick: () => { const s = loadOnlineSave() || saved; leaveGame(); resumeOnline(s); } },
          { label: 'Salir de la partida', onClick: () => { leaveGame(); goHome(); } },
        ],
      });
    }
  } catch (err) {
    console.error(err);
    ui.boardLoader(true, { text: 'No se ha podido cargar el juego. Comprueba tu conexión a internet.', error: true });
  }
}

// --- Wake lock
async function requestWake() {
  try {
    if (!wakeLock && navigator.wakeLock && document.visibilityState === 'visible' && cur.s === 'game') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { wakeLock = null; }
}
function releaseWake() {
  try { if (wakeLock) wakeLock.release(); } catch { /* ignore */ }
  wakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  const hidden = document.hidden;
  if (board) board.setPaused(hidden || cur.s !== 'game');
  if (ctrl) ctrl.setHidden(hidden);
  if (!hidden && cur.s === 'game') requestWake();
});

// --- Input wiring
const ACTIONS = {
  'play-ai': () => openSetup('ai'),
  'play-online': () => { $('#name-input').value = myName(); go('online'); },
  continue: () => { const s = savedAI(); if (s) startAI(null, { saved: s }); else refreshHome(); },
  sound: () => ui.setSoundButtons(sound.toggle()),
  back: () => back(),
  'setup-go': () => setupGo(),
  'create-room': () => { saveName(); openSetup('online'); },
  'join-room': () => {
    saveName();
    ui.setStatus('#join-status', '', '');
    $('#join-go').disabled = false;
    go('join');
    setTimeout(() => $('#code-input').focus(), 250);
  },
  share: () => shareInvite(),
  copy: () => copyInvite(),
  'room-retry': () => retryRoom(),
  hint: () => ctrl && ctrl.hint(),
  undo: () => ctrl && ctrl.undo(),
  takeback: () => ctrl && ctrl.rollbackMove(),
  'pass-turn': () => ctrl && ctrl.confirmMove(),
  draw: () => actDraw(),
  resign: () => actResign(),
  result: () => showOverSheet(),
  rematch: () => actRematch(),
  menu: () => openMenu(),
  chat: () => openChat(),
  home: () => { leaveGame(); goHome(); },
};

document.addEventListener('click', (e) => {
  const opt = e.target.closest('.opts .opt');
  if (opt) {
    ui.pickOpt(opt, setupMode);
    if (opt.closest('.opts').dataset.key === 'view') setView(opt.dataset.val);
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});

$('#join-form').addEventListener('submit', (e) => { e.preventDefault(); joinRoom($('#code-input').value); });
$('#code-input').addEventListener('input', (e) => {
  const v = normCode(e.target.value).slice(0, 5);
  if (e.target.value !== v) e.target.value = v;
  if ($('#join-status').dataset.state === 'error') ui.setStatus('#join-status', '', '');
});
$('#name-input').addEventListener('change', saveName);

// Sound needs a user gesture to start (iOS / Chrome autoplay rules).
for (const ev of ['pointerdown', 'pointerup', 'keydown', 'touchend', 'click']) addEventListener(ev, () => sound.unlock(), { capture: true, passive: true });
// A soft tick on every button press (the board has its own sounds).
addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button');
  if (b && !b.disabled && !b.closest('.zoom-ctl')) sound.play('tap');
}, { capture: true, passive: true });
// iOS: no pinch-zoom of the whole page while playing.
document.addEventListener('gesturestart', (e) => { if (cur.s === 'game') e.preventDefault(); });
document.addEventListener('contextmenu', (e) => { if (cur.s === 'game' && !e.target.closest('input')) e.preventDefault(); });

// --- Debug states for screenshots (?debug=…)
function stubNet(role) {
  const h = {};
  return {
    role, peerPresent: true,
    send() {}, close() {},
    on(ev, cb) { (h[ev] ||= new Set()).add(cb); return () => h[ev].delete(cb); },
    emit(ev, v) { (h[ev] || []).forEach((f) => f(v)); },
  };
}

async function runDebug(name) {
  const S = { level: 1, turnSec: 60, gameMin: 10, color: 'w' };
  const ITALIAN = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'f6d5'];
  const online = async (extra) => {
    ui.resetGame();
    go('game');
    const [c, b] = await Promise.all([getCtrl(), ensureBoard()]);
    c.attachBoard(b);
    const n = stubNet('host');
    c.startOnline(n, { role: 'host', name: 'Gabriel', settings: { level: 2, turnSec: 30, gameMin: 0 }, meta: { code: 'K7PQM', noPersist: true } });
    c._onMsg({ t: 'hello', name: 'Carmen' });
    if (extra) extra(c, n);
  };
  switch (name) {
    case 'home': break;
    case 'setup-ai': openSetup('ai'); break;
    case 'setup-online': openSetup('online'); break;
    case 'online': go('online'); break;
    case 'join':
      go('online'); go('join');
      $('#code-input').value = 'K7PQM';
      ui.setStatus('#join-status', 'wait', 'Esperando a tu amigo…');
      break;
    case 'room':
      room = { code: 'K7PQM', settings: { level: 1, turnSec: 60, gameMin: 10 } };
      go('online'); go('room');
      ui.setRoomCode('K7PQM');
      $('#room-rules').textContent = `Reglas: ${ui.settingsSummary(room.settings)} ${ui.hostColorText(room.settings.color)}`;
      ui.setStatus('#room-status', 'wait', 'Esperando a tu amigo…');
      break;
    case 'game': await startAI(S, { moves: ITALIAN, noSave: true }); break;
    case 'game-black': await startAI({ ...S, level: 2, color: 'b' }, { moves: ['e2e4'], noSave: true }); break;
    case 'game-hard': await startAI({ level: 3, turnSec: 0, gameMin: 0, color: 'w' }, { moves: ITALIAN.slice(0, 6), noSave: true }); break;
    case 'gameover': await startAI(S, { moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'], noSave: true }); break;
    case 'promotion':
      await startAI({ ...S, turnSec: 0, gameMin: 0 }, { fen: '4k3/1P6/8/8/8/8/6K1/8 w - - 0 1', noSave: true });
      ctrl.tap('b7'); ctrl.tap('b8');
      break;
    case 'menu': await startAI(S, { moves: ITALIAN, noSave: true }); openMenu(); break;
    case 'resign': await startAI(S, { moves: ITALIAN, noSave: true }); actResign(); break;
    case 'online-game': await online(); break;
    case 'takeback': await online((c) => { c.d.takebackMs = 600000; c.settings.rollback = true; c.tap('e2'); c.tap('e4'); }); break;
    case 'chat': await online((c) => { c._onMsg({ t: 'chat', id: 'd1', text: '¡Buena suerte!' }); c.sendChat('👍'); c._onMsg({ t: 'chat', id: 'd2', text: '😮' }); }); break;
    case 'chat-open': await online((c) => { c._onMsg({ t: 'chat', id: 'd1', text: '¡Hola! ¿Preparado?' }); c.sendChat('¡Buena suerte!'); }); openChat(); break;
    case 'draw': await online((c) => c._onMsg({ t: 'draw-offer', gameId: c.gameId })); break;
    case 'reconnect': await online((c, n) => { n.peerPresent = false; n.emit('peer', false); }); break;
    case 'reconnect-long': await online((c, n) => { n.peerPresent = false; n.emit('peer', false); longAway = true; updateOverlay(); }); break;
    case 'online-over': await online((c) => { c._onMsg({ t: 'resign', gameId: c.gameId }); c._onMsg({ t: 'rematch-offer', gameId: c.gameId }); }); break;
    default: return false;
  }
  return true;
}
const DEBUG_STATE = DEBUG && /^(home|setup-ai|setup-online|online|join|room|game|game-black|game-hard|gameover|promotion|menu|resign|online-game|takeback|chat|chat-open|draw|reconnect|reconnect-long|online-over)$/.test(DEBUG);

// --- Boot
function boot() {
  try { history.replaceState(cur, ''); } catch { /* ignore */ }
  refreshHome();
  const sala = normCode(params.get('sala'));
  if (params.has('sala')) {
    const u = new URL(location.href);
    u.searchParams.delete('sala');
    try { history.replaceState(cur, '', u.pathname + u.search + u.hash); } catch { /* ignore */ }
  }
  const savedOnline = loadOnlineSave();
  if (DEBUG_STATE) runDebug(DEBUG);
  else if (savedOnline && (!sala || sala === savedOnline.code)) resumeOnline(savedOnline);
  else if (sala) {
    store.del(K.online);
    ui.setStatus('#join-status', '', '');
    go('join');
    $('#code-input').value = sala;
    joinRoom(sala);
  }
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 400));
  // warm up what the next game needs (the 3D engine is not downloaded for players who chose 2D)
  idle(() => { (viewPref() === '3d' ? preloadBoard() : import('./app-board2d.js')).catch(() => {}); getCtrl().catch(() => {}); }, { timeout: 2500 });
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    try { navigator.serviceWorker.register('./sw.js').catch(() => {}); } catch { /* ignore */ }
  }
}

boot();
