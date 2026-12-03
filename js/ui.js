// SumiChess — DOM rendering helpers (screens, setup form, HUD, sheets, toasts). No game logic.

export const $ = (sel, root = document) => root.querySelector(sel);
const other = (c) => (c === 'w' ? 'b' : 'w');
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
export const glyph = (t) => GLYPHS[t] + '︎'; // FE0E: text presentation (no emoji pawn on iOS)
export const LEVEL = { 1: 'Fácil', 2: 'Medio', 3: 'Difícil' };

export function figurine(san) {
  return esc(san).replace(/[KQRBN]/g, (ch) => `<span class="fig">${glyph(ch.toLowerCase())}</span>`);
}

export function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const fmtTurn = (sec) => (sec < 60 ? `${sec} s` : `${sec / 60} min`);

export function settingsSummary(s) {
  const parts = [];
  if (s.turnSec) parts.push(`${fmtTurn(s.turnSec)} por turno`);
  if (s.gameMin) parts.push(`${s.gameMin} min por jugador`);
  const tb = s.rollback ? ' Se puede retroceder cada jugada.' : '';
  return `Nivel ${LEVEL[s.level] || 'Fácil'}, ${parts.length ? parts.join(' y ') : 'sin límite de tiempo'}.${tb}`;
}

export function hostColorText(c) {
  return c === 'w' ? 'Tú llevas las blancas.' : c === 'b' ? 'Tú llevas las negras.' : 'Los colores se sortean.';
}

// --- Screens
export function show(name) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.dataset.screen !== name;
  document.body.dataset.screen = name;
  if (name !== 'game') window.scrollTo(0, 0);
  const t = document.querySelector(`.screen[data-screen="${name}"] .title`);
  if (t) { t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); }
}

export function setSoundButtons(on) {
  for (const b of document.querySelectorAll('[data-act="sound"]')) {
    b.setAttribute('aria-pressed', String(on));
    const use = b.querySelector('use');
    if (use) use.setAttribute('href', on ? '#i-sound' : '#i-mute');
    const l = b.querySelector('.sound-label');
    if (l) l.textContent = on ? 'Sonido activado' : 'Sonido apagado';
  }
}

// --- Setup form
const LEVEL_HELP = {
  ai: {
    1: 'La máquina juega como un principiante: se despista y regala piezas. Ves adónde puede ir cada pieza, te avisa de las piezas en peligro, tienes pistas y puedes deshacer.',
    2: 'La máquina juega con cuidado, pero comete errores. Ves adónde puede ir cada pieza y puedes deshacer 3 veces.',
    3: 'La máquina juega fuerte. Ves adónde puede ir cada pieza, pero no hay pistas ni se puede deshacer.',
  },
  online: {
    1: 'Ves adónde puede ir cada pieza y las piezas en peligro.',
    2: 'Ves adónde puede ir cada pieza y las piezas en peligro.',
    3: 'Solo ves adónde puede ir cada pieza.',
  },
};

const ROLLBACK_HELP = {
  1: 'Después de cada jugada tienes 3 segundos para retrocederla o pasar el turno. Tu reloj se para mientras. Vale para los dos.',
  0: 'Las jugadas son definitivas en cuanto mueves.',
};

export function fillSetup(mode, s) {
  $('#field-rollback').hidden = mode === 'ai';
  s = { ...s, rollback: s.rollback ? '1' : '0' };
  $('#rollback-help').textContent = ROLLBACK_HELP[s.rollback];
  $('#setup-title').textContent = mode === 'ai' ? 'Contra la máquina' : 'Reglas de la sala';
  $('#setup-lead').hidden = mode === 'ai';
  $('#lbl-color').textContent = mode === 'ai' ? 'Tus piezas' : 'Tus piezas (tu amigo lleva las otras)';
  $('#setup-go').textContent = mode === 'ai' ? 'Empezar partida' : 'Crear la sala';
  for (const group of document.querySelectorAll('.setup .opts')) {
    const v = String(s[group.dataset.key]);
    for (const b of group.querySelectorAll('.opt')) b.setAttribute('aria-checked', String(b.dataset.val === v));
  }
  $('#level-help').textContent = LEVEL_HELP[mode][s.level] || '';
}

export function pickOpt(btn, mode) {
  const group = btn.closest('.opts');
  for (const b of group.querySelectorAll('.opt')) b.setAttribute('aria-checked', String(b === btn));
  if (group.dataset.key === 'level') $('#level-help').textContent = LEVEL_HELP[mode][btn.dataset.val] || '';
  if (group.dataset.key === 'rollback') $('#rollback-help').textContent = ROLLBACK_HELP[btn.dataset.val] || '';
}

export function readSetup() {
  const s = {};
  for (const group of document.querySelectorAll('.setup .opts')) {
    const b = group.querySelector('.opt[aria-checked="true"]');
    if (b) s[group.dataset.key] = b.dataset.val;
  }
  return { level: +s.level || 1, turnSec: +s.turnSec || 0, gameMin: +s.gameMin || 0, color: s.color || 'w', rollback: s.rollback === '1' };
}

// --- Online screens
export function setRoomCode(code) {
  const el = $('#room-code');
  const txt = code || '·····';
  el.classList.toggle('empty', !code);
  el.innerHTML = [...txt].map((c) => `<span>${esc(c)}</span>`).join('');
  el.setAttribute('aria-label', code ? `Código de la sala: ${[...code].join(' ')}` : 'Preparando el código');
}

export function setStatus(sel, state, text) {
  const el = $(sel);
  el.hidden = !text;
  el.dataset.state = state || '';
  el.querySelector('.status-text').textContent = text || '';
}

// --- Toasts
export function toast(text, { ms = 3200, big = false } = {}) {
  if (!text) return;
  const box = $('#toasts');
  for (const t of [...box.children]) if (t.textContent === text) t.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (big ? ' big' : '');
  el.textContent = text;
  box.appendChild(el);
  while (box.children.length > 2) box.firstElementChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}

// --- Sheets / dialogs
const sheets = [];
let sheetSeq = 0;

/**
 * Bottom sheet (centered dialog on wide screens).
 * actions: [{label, kind:'primary'|'danger'|'quiet'|'', onClick, keepOpen, disabled}]
 * Returns {el, close(reason), set(content)}; onClose(reason) runs once.
 */
export function sheet({ title = '', text = '', body = null, note = '', mark = '', actions = [], dismissible = true, onClose, cls = '' }) {
  const back = document.createElement('div');
  back.className = 'sheet-backdrop';
  const el = document.createElement('div');
  el.className = `sheet ${cls}`;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  const id = `sheet-t${++sheetSeq}`;
  el.setAttribute('aria-labelledby', id);
  back.appendChild(el);
  const h = { el, dismissible, closed: false };
  h.close = (reason = 'close') => {
    if (h.closed) return;
    h.closed = true;
    const i = sheets.indexOf(h);
    if (i >= 0) sheets.splice(i, 1);
    back.remove();
    if (onClose) onClose(reason);
  };
  h.set = (c) => {
    el.innerHTML = '';
    if (c.mark) el.insertAdjacentHTML('beforeend', c.mark);
    const t = document.createElement('h3');
    t.className = 'sheet-title'; t.id = id; t.textContent = c.title || '';
    el.appendChild(t);
    if (c.text) { const p = document.createElement('p'); p.className = 'sheet-text'; p.textContent = c.text; el.appendChild(p); }
    if (c.body) { const b = document.createElement('div'); b.className = 'sheet-body'; b.append(c.body); el.appendChild(b); }
    if (c.note) { const n = document.createElement('p'); n.className = 'sheet-note'; n.textContent = c.note; el.appendChild(n); }
    const acts = c.actions || [];
    if (acts.length) {
      const box = document.createElement('div');
      box.className = 'sheet-actions';
      for (const a of acts) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn ${a.kind ? 'btn-' + a.kind : ''}`;
        b.textContent = a.label;
        b.disabled = !!a.disabled;
        b.addEventListener('click', () => {
          if (a.onClick) a.onClick();
          if (!a.keepOpen) h.close('action');
        });
        box.appendChild(b);
      }
      el.appendChild(box);
    }
  };
  h.set({ title, text, body, note, mark, actions });
  // A sheet opened from a touch on the board (the promotion picker) appears on pointerup; the
  // browser then delivers that same tap's click to whatever is now under the finger, i.e. this
  // sheet. Swallow it, or the sheet would dismiss itself (or pick a piece) the instant it opens.
  const openedAt = performance.now();
  back.addEventListener('click', (e) => {
    if (performance.now() - openedAt < 400) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);
  back.addEventListener('click', (e) => { if (e.target === back && h.dismissible) h.close('dismiss'); });
  $('#sheets').appendChild(back);
  sheets.push(h);
  const first = el.querySelector('.sheet-body button, .sheet-actions button:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
  return h;
}

/** Close the top-most dismissible sheet. Returns true if one was closed. */
export function closeTopSheet() {
  const h = sheets[sheets.length - 1];
  if (!h || !h.dismissible) return false;
  h.close('back');
  return true;
}
export function closeAllSheets() { for (const h of [...sheets].reverse()) h.close('reset'); }
export const sheetOpen = () => sheets.length > 0;

/** Confirmation. With danger=true the safe answer comes first and is the highlighted one. */
export function ask({ title, text, yes = 'Sí', no = 'Cancelar', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    const y = { label: yes, kind: danger ? 'danger' : 'primary', onClick: () => fin(true) };
    const n = { label: no, kind: danger ? 'primary' : '', onClick: () => fin(false) };
    sheet({ title, text, actions: danger ? [n, y] : [y, n], onClose: () => fin(false) });
  });
}

export function pickPromotion(color) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    const box = document.createElement('div');
    box.className = `promo ${color}`;
    let h = null;
    for (const [t, name] of [['q', 'Dama'], ['r', 'Torre'], ['b', 'Alfil'], ['n', 'Caballo']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `<span class="pg" aria-hidden="true">${glyph(t)}</span><span>${name}</span>`;
      b.addEventListener('click', () => { fin(t); h && h.close('action'); });
      box.appendChild(b);
    }
    h = sheet({
      title: 'Tu peón se convierte en…',
      text: 'Elige la pieza nueva. La dama es la más fuerte.',
      body: box,
      actions: [{ label: 'Cancelar', kind: 'quiet', onClick: () => fin(null) }],
      onClose: () => fin(null),
    });
  });
}

/** Game menu. handlers: {onSound, onFlip, onLeave, onView, view() → '2d' | '3d'}. Returns the sheet handle with refresh(st, soundOn). */
export function menu(st, soundOn, handlers) {
  const body = document.createElement('div');
  let h = null;
  const render = (s, on) => {
    body.innerHTML = `
      <div class="menu-list">
        <button class="menu-row" data-m="sound"><svg class="ico"><use href="${on ? '#i-sound' : '#i-mute'}"/></svg>Sonido<span class="state">${on ? 'Activado' : 'Apagado'}</span></button>
        <button class="menu-row" data-m="view"><svg class="ico"><use href="#i-board"/></svg>Tablero<span class="state">${handlers.view() === '2d' ? 'En 2D' : 'En 3D'}</span></button>
        <button class="menu-row" data-m="flip"><svg class="ico"><use href="#i-flip"/></svg>Girar el tablero</button>
        <button class="menu-row danger" data-m="leave"><svg class="ico"><use href="#i-exit"/></svg>Salir de la partida</button>
      </div>
      <h4 class="menu-moves-title">Jugadas</h4>
      <div class="menu-moves">${movesHTML(s.sans)}</div>`;
    const mv = body.querySelector('.menu-moves');
    mv.scrollTop = mv.scrollHeight;
  };
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const m = b.dataset.m;
    if (m === 'sound') handlers.onSound();
    else if (m === 'view') { h.close('action'); handlers.onView(); }
    else if (m === 'flip') { h.close('action'); handlers.onFlip(); }
    else if (m === 'leave') { h.close('action'); handlers.onLeave(); }
  });
  render(st, soundOn);
  h = sheet({ title: 'Menú', body, actions: [{ label: 'Volver a la partida', kind: 'primary' }] });
  h.refresh = (s, on) => render(s, on);
  return h;
}

// --- Game HUD
function movesHTML(sans) {
  if (!sans || !sans.length) return '<p class="movelist-empty">Todavía no hay jugadas.</p>';
  let out = '<ol class="movelist">';
  for (let i = 0; i < sans.length; i += 2) {
    const last = (j) => (j === sans.length - 1 ? ' last' : '');
    out += `<li><span class="n">${i / 2 + 1}.</span><span class="m${last(i)}">${figurine(sans[i])}</span>` +
      `<span class="m${last(i + 1)}">${sans[i + 1] ? figurine(sans[i + 1]) : ''}</span></li>`;
  }
  return out + '</ol>';
}

let movesKey = '';
function renderMovesWide(sans) {
  const key = sans.length + ':' + (sans[sans.length - 1] || '');
  if (key === movesKey) return;
  movesKey = key;
  const el = $('#moves-wide');
  el.innerHTML = movesHTML(sans);
  el.scrollTop = el.scrollHeight;
}

function capsHTML(types, color, diff) {
  const cls = color === 'w' ? 'cw' : 'cb';
  let s = types.map((t) => `<span class="${cls}">${glyph(t)}</span>`).join('');
  if (diff > 0) s += `<span class="diff">+${diff}</span>`;
  return s;
}

function setText(el, txt) { if (el.textContent !== txt) el.textContent = txt; }

function renderBar(el, color, st, isMe) {
  const ai = st.mode === 'ai';
  const turnColor = st.takeback ? st.myColor : st.turn;     // takeback window: still my move
  const turnHere = st.active && turnColor === color;
  el.classList.toggle('on', turnHere || !!(st.result && st.result.winner === color));
  el.classList.toggle('check', turnHere && st.inCheck && !st.takeback);
  el.querySelector('.disc').className = `disc ${color}`;
  const name = isMe ? 'Tú' : (st.names[color] || (ai ? 'La máquina' : 'Tu amigo'));
  setText(el.querySelector('.name'), name);
  const status = el.querySelector('.pstat');
  let txt = '', dots = false;
  if (st.result) {
    if (st.result.winner === color) txt = '¡Victoria!';
    else if (!st.result.winner) txt = 'Tablas';
  } else if (turnHere) {
    if (isMe) txt = st.takeback ? '¿Retrocedes?' : st.inCheck ? '¡Jaque a tu rey!' : 'Tu turno';
    else if (ai) { txt = 'Piensa la máquina…'; dots = true; }
    else txt = st.inCheck ? `Turno de ${name}, en jaque` : `Turno de ${name}`;
  } else {
    const colName = color === 'w' ? 'Blancas' : 'Negras';
    txt = !isMe && ai ? `Nivel ${LEVEL[st.level]}` : colName;
  }
  setText(status, txt);
  status.classList.toggle('dots', dots);
  const diff = color === 'w' ? st.material : -st.material;
  const capsEl = el.querySelector('.caps');
  const html = capsHTML(st.captured[color] || [], other(color), diff);
  if (capsEl.innerHTML !== html) capsEl.innerHTML = html;
  const capCount = (st.captured[color] || []).length;
  capsEl.setAttribute('aria-label', capCount ? `Ha capturado ${capCount} ${capCount === 1 ? 'pieza' : 'piezas'}` : '');
}

function setBtn(id, { show = true, disabled = false, label = null, busy = false, badge = null } = {}) {
  const b = document.getElementById(id);
  b.hidden = !show;
  if (!show) return;
  b.disabled = disabled;
  b.classList.toggle('busy', busy);
  if (label != null) setText(b.querySelector('span:not(.half)'), label);
  const bd = b.querySelector('.badge');
  if (bd) { bd.hidden = badge == null; if (badge != null) setText(bd, String(badge)); }
}

export function renderGame(st) {
  if (!st || !st.started) return;
  const me = st.myColor, opp = other(me);
  renderBar($('#bar-me'), me, st, true);
  renderBar($('#bar-opp'), opp, st, false);
  const over = !!st.result;
  const help = st.help || {};
  setBtn('a-hint', { show: !!help.hint && !over, disabled: !st.canHint, busy: st.hinting, label: st.hinting ? 'Pensando' : 'Pista' });
  setBtn('a-undo', {
    show: st.mode === 'ai' && help.undo > 0 && (!over || st.canUndo),
    disabled: !st.canUndo,
    badge: Number.isFinite(st.undosLeft) ? st.undosLeft : null,
  });
  setBtn('a-draw', { show: !over, disabled: !st.canDraw, label: st.drawPending ? 'Ofrecidas' : 'Tablas' });
  setBtn('a-resign', { show: !over, disabled: !st.active });
  setBtn('a-result', { show: over });
  const online = st.mode === 'online';
  setBtn('a-chat', { show: online, badge: chatUnread ? (chatUnread > 9 ? '9+' : chatUnread) : null });
  setBtn('a-rematch', {
    show: over,
    disabled: online && (st.peerLeft || !st.peerPresent || st.rematch.me),
    label: online && st.rematch.me && !st.rematch.them ? 'Pedida' : 'Revancha',
  });
  renderMovesWide(st.sans);
  renderTakeback(over ? null : st.takeback);
}

/** The takeback window over the board: "Retroceder" / "Pasar turno" and a bar that empties. */
let takebackKey = '', takebackRaf = 0;
function renderTakeback(tb) {
  const el = $('#takeback');
  const key = tb ? String(tb.ply) : '';
  if (key === takebackKey) return;
  takebackKey = key;
  cancelAnimationFrame(takebackRaf);
  el.hidden = !tb;
  if (!tb) return;
  // drawn frame by frame (a CSS animation would be cut to nothing by "reduce motion")
  const bar = el.querySelector('.takeback-time i');
  const end = performance.now() + Math.max(0, tb.left), total = tb.total || 1;
  const step = () => {
    const left = Math.max(0, end - performance.now());
    bar.style.transform = `scaleX(${(left / total).toFixed(3)})`;
    if (left > 0 && takebackKey === key) takebackRaf = requestAnimationFrame(step);
  };
  step();
}

function renderClock(el, color, cs) {
  const box = el.querySelector('.clock'), tt = el.querySelector('.tt');
  if (!cs || (!cs.game && !cs.turn && !(cs.turnTotal))) { box.hidden = true; tt.hidden = true; return; }
  const turnHere = !!(cs.turn && cs.turn.color === color);
  let main = '', sub = '';
  if (cs.game) {
    main = fmtClock(cs.game[color]);
    if (turnHere) sub = `${Math.ceil(cs.turn.ms / 1000)} s`;
  } else if (turnHere) {
    main = fmtClock(cs.turn.ms);
  } else if (cs.turnTotal) {
    main = fmtClock(cs.turnTotal);
  } else { box.hidden = true; tt.hidden = true; return; }
  box.hidden = false;
  setText(box.querySelector('.clock-main'), main);
  setText(box.querySelector('.clock-turn'), sub);
  const low = !!(cs.low && cs.low[color]);
  box.classList.toggle('low', low);
  tt.hidden = !turnHere;
  if (turnHere) {
    tt.classList.toggle('low', low);
    tt.firstElementChild.style.setProperty('--p', Math.max(0, Math.min(1, cs.turn.ms / cs.turn.total)).toFixed(3));
  }
}

export function renderClocks(cs, st) {
  if (!st || !st.started) return;
  const c = cs ? { ...cs, turnTotal: st.settings && st.settings.turnSec ? st.settings.turnSec * 1000 : 0 } : null;
  renderClock($('#bar-me'), st.myColor, c);
  renderClock($('#bar-opp'), other(st.myColor), c);
}

/** Clear the HUD before a new game is shown. */
export function resetGame() {
  for (const id of ['#bar-me', '#bar-opp']) {
    const el = $(id);
    el.classList.remove('on', 'check');
    el.querySelector('.name').textContent = '';
    el.querySelector('.pstat').textContent = '';
    el.querySelector('.caps').innerHTML = '';
    el.querySelector('.clock').hidden = true;
    el.querySelector('.tt').hidden = true;
  }
  for (const id of ['a-hint', 'a-undo', 'a-draw', 'a-resign']) document.getElementById(id).disabled = true;
  movesKey = '';
  $('#moves-wide').innerHTML = '';
  renderTakeback(null);
}

export function boardLoader(on, { text = 'Preparando el tablero…', error = false } = {}) {
  const el = $('#board-loader');
  el.hidden = !on;
  if (!on) return;
  el.querySelector('.ink-spin').style.display = error ? 'none' : '';
  const p = el.querySelector('p');
  p.textContent = text;
  let b = el.querySelector('button');
  if (error && !b) {
    b = document.createElement('button');
    b.className = 'btn btn-primary btn-center';
    b.dataset.act = 'home';
    b.textContent = 'Volver al inicio';
    el.appendChild(b);
  } else if (!error && b) b.remove();
}

/** Reconnect overlay: null hides it; {title, text, spin, actions:[{label, kind, onClick}]}. */
export function overlay(o) {
  const ov = $('#reconnect');
  if (!o) { ov.hidden = true; return; }
  ov.hidden = false;
  ov.querySelector('.ink-spin').style.display = o.spin === false ? 'none' : '';
  ov.querySelector('.overlay-title').textContent = o.title || '';
  ov.querySelector('.overlay-text').textContent = o.text || '';
  const box = ov.querySelector('.overlay-actions');
  box.innerHTML = '';
  for (const a of o.actions || []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn btn-center ${a.kind ? 'btn-' + a.kind : ''}`;
    b.textContent = a.label;
    b.addEventListener('click', a.onClick);
    box.appendChild(b);
  }
}

// --- Chat
export const CHAT_EMOTES = ['👍', '👏', '😄', '😮', '😅', '🤔', '😎', '🙏', '🔥', '😢'];
export const CHAT_PHRASES = [
  '¡Hola!', '¡Buena suerte!', '¡Buena jugada!', '¡Uf, qué difícil!', 'Déjame pensar…', '¡Ups!',
  '¡Jaque!', 'No me lo esperaba', '¡Bien jugado!', '¡Buena partida!', '¡Gracias!', '¿Revancha?',
];
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\s)+$/u;
export const isEmote = (t) => EMOJI_ONLY.test(t) && [...t.replace(/\s/g, '')].length <= 8;

let chatUnread = 0;
export function setChatUnread(n) {
  chatUnread = n;
  const bd = document.querySelector('#a-chat .badge');
  if (bd) { bd.hidden = !n; bd.textContent = n > 9 ? '9+' : String(n); }
}

const bubbleTimers = {};
/** Speech bubble on the board: who = 'me' | 'opp'. */
export function chatBubble(who, text) {
  const el = $(`#bubble-${who}`);
  if (!el) return;
  clearTimeout(bubbleTimers[who]);
  el.textContent = text;
  el.classList.toggle('emote', isEmote(text));
  el.hidden = false;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  bubbleTimers[who] = setTimeout(() => { el.hidden = true; }, Math.min(7000, 3200 + text.length * 45));
}
export function hideBubbles() {
  for (const who of ['me', 'opp']) { clearTimeout(bubbleTimers[who]); const el = $(`#bubble-${who}`); if (el) el.hidden = true; }
}

function chatLineEl(e, opp) {
  const li = document.createElement('li');
  li.className = `chat-line ${e.mine ? 'mine' : 'theirs'}${isEmote(e.text) ? ' emote' : ''}`;
  const who = document.createElement('span');
  who.className = 'chat-who';
  who.textContent = e.mine ? 'Tú' : opp;
  const t = document.createElement('span');
  t.className = 'chat-text';
  t.textContent = e.text;
  li.append(who, t);
  return li;
}

/** Chat sheet. log: [{mine, text}], onSend(text) → bool. Returns the sheet handle with add(entry). */
export function chatSheet({ log, opp, onSend, maxLen = 140 }) {
  const body = document.createElement('div');
  body.className = 'chat';
  const list = document.createElement('ol');
  list.className = 'chat-log';
  const empty = document.createElement('p');
  empty.className = 'chat-empty';
  empty.textContent = `Saluda a ${opp} o elige una frase rápida.`;
  const emotes = document.createElement('div');
  emotes.className = 'chat-emotes';
  for (const em of CHAT_EMOTES) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.quick = em; b.textContent = em;
    b.setAttribute('aria-label', `Enviar ${em}`);
    emotes.appendChild(b);
  }
  const phrases = document.createElement('div');
  phrases.className = 'chat-phrases';
  for (const ph of CHAT_PHRASES) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.quick = ph; b.textContent = ph;
    phrases.appendChild(b);
  }
  const form = document.createElement('form');
  form.className = 'chat-form';
  form.autocomplete = 'off';
  form.innerHTML = `<input class="text-input chat-input" type="text" maxlength="${maxLen}" enterkeyhint="send" placeholder="Escribe un mensaje…" aria-label="Mensaje">
    <button class="chat-send" type="submit" aria-label="Enviar"><svg class="ico" aria-hidden="true"><use href="#i-send"/></svg></button>`;
  const input = form.querySelector('input');
  body.append(list, empty, emotes, phrases, form);

  const scroll = () => { list.scrollTop = list.scrollHeight; };
  const refreshEmpty = () => { empty.hidden = list.children.length > 0; list.hidden = !list.children.length; };
  for (const e of log) list.appendChild(chatLineEl(e, opp));
  refreshEmpty();

  let h = null;
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-quick]');
    if (!b) return;
    if (onSend(b.dataset.quick)) h.close('action');
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (onSend(input.value)) input.value = '';
    input.focus();
  });
  h = sheet({ title: `Chat con ${opp}`, body, cls: 'chat-sheet', actions: [{ label: 'Volver a la partida', kind: 'quiet' }] });
  h.add = (e) => { list.appendChild(chatLineEl(e, opp)); refreshEmpty(); scroll(); };
  requestAnimationFrame(scroll);
  return h;
}

// --- Words
export function oppName(st) {
  if (!st || st.mode === 'ai') return 'la máquina';
  return (st.names && st.names[other(st.myColor)]) || 'tu amigo';
}

export function resultText(r, st) {
  const ai = st.mode === 'ai';
  const opp = oppName(st), Opp = cap(opp);
  const mine = r.loser === st.myColor;
  let title, mark;
  if (r.outcome === 'win') { title = '¡Has ganado!'; mark = `<span class="result-mark" aria-hidden="true">${glyph('q')}</span>`; }
  else if (r.outcome === 'loss') { title = `Gana ${opp}`; mark = `<span class="result-mark loss" aria-hidden="true">${glyph('k')}</span>`; }
  else { title = 'Tablas'; mark = '<span class="result-mark" aria-hidden="true">½</span>'; }
  const T = {
    checkmate: r.outcome === 'win' ? 'Jaque mate. ¡Muy bien jugado!' : 'Jaque mate: tu rey no tiene escapatoria.',
    stalemate: 'Tablas por ahogado: el rey no está en jaque, pero no tiene ningún movimiento posible.',
    repetition: 'Tablas por repetición: la misma posición se ha repetido tres veces.',
    fifty: 'Tablas por la regla de los 50 movimientos: 50 jugadas seguidas sin capturas ni movimientos de peón.',
    insufficient: 'Tablas por material insuficiente: no quedan piezas para dar jaque mate.',
    agreement: ai ? 'La máquina ha aceptado las tablas.' : 'Tablas de mutuo acuerdo.',
    timeout: mine ? 'Se te ha acabado el tiempo.' : `A ${opp} se le ha acabado el tiempo.`,
    'timeout-draw': mine
      ? `Se te ha acabado el tiempo, pero ${opp} ya no tiene piezas para dar jaque mate: tablas.`
      : `A ${opp} se le ha acabado el tiempo, pero a ti no te quedan piezas para dar jaque mate: tablas.`,
    resign: mine ? 'Te has rendido.' : (ai ? 'La máquina se ha rendido.' : `${Opp} se ha rendido.`),
    abandon: `${Opp} ha salido de la partida.`,
    disconnect: `${Opp} se desconectó y la partida ha terminado.`,
  };
  return { title, text: T[r.reason] || '', mark };
}

export function noticeText(key, st) {
  const opp = oppName(st);
  return {
    'wait-ai': 'Un momento: está pensando la máquina.',
    'wait-friend': `Espera: ahora le toca a ${opp}.`,
    illegal: 'Esa pieza no puede ir ahí.',
    'in-check': 'Tu rey está en jaque: primero tienes que protegerlo.',
    'no-moves': 'Esa pieza no puede moverse ahora. Prueba con otra.',
    'not-yours': 'Esa pieza es de tu rival. Toca una de las tuyas.',
    'hint-failed': 'No se ha podido calcular una pista. Inténtalo otra vez.',
  }[key] || '';
}

