// SumiChess — flat (2D) board with the same API as Board3D: classic diagram pieces, sliding
// moves, coordinates and highlights. Chosen by players who prefer a diagram view, and also the
// fallback when the 3D board cannot start (no WebGL, failed download).
import { PIECES, VIEWBOX } from '../vendor/pieces/cburnett.js';

const FILES = 'abcdefgh';
const BORDER = 6;              // frame thickness in CSS px (keep in sync with .b2d in style.css)
const NAMES = { k: ['rey', 0], q: ['dama', 1], r: ['torre', 1], b: ['alfil', 0], n: ['caballo', 0], p: ['peón', 0] };
const isSq = (s) => typeof s === 'string' && /^[a-h][1-8]$/.test(s);
const fileOf = (sq) => sq.charCodeAt(0) - 97;
const rankOf = (sq) => +sq[1] - 1;

const reducedMotion = (() => {
  try { const mq = window.matchMedia('(prefers-reduced-motion: reduce)'); return () => mq.matches; } catch { return () => false; }
})();

// Chess.board() (8 rows, rank 8 first, cells {square,type,color}|null) or a FEN string → Map sq → {type,color}
function parseBoard(board) {
  const map = new Map();
  if (typeof board === 'string') {
    board.split(' ')[0].split('/').forEach((row, r) => {
      let f = 0;
      for (const ch of row) {
        if (ch >= '1' && ch <= '8') { f += +ch; continue; }
        if (f < 8 && r < 8) map.set(FILES[f] + (8 - r), { type: ch.toLowerCase(), color: ch === ch.toUpperCase() ? 'w' : 'b' });
        f++;
      }
    });
  } else if (Array.isArray(board)) {
    board.forEach((row, r) => {
      if (!Array.isArray(row)) return;
      row.forEach((p, f) => {
        if (p && p.type && p.color) map.set(isSq(p.square) ? p.square : FILES[f] + (8 - r), { type: p.type, color: p.color });
      });
    });
  }
  return map;
}

// Pieces and squares are painted into <canvas> elements, not CSS backgrounds: the "dark mode for
// web pages" of some phone browsers (Samsung Internet, Chrome's forced dark) recolours CSS colours
// and images, which turned the black pieces white. Canvas pixels are left alone, as in the 3D board.
const SPRITE = 160;                     // px per piece sprite (enough for 3x screens)
const sprites = {};                     // 'wK' -> HTMLImageElement once decoded
const waiting = new Set();              // canvases to paint when their image arrives
function loadSprites() {
  if (loadSprites.done) return;
  loadSprites.done = true;
  for (const [name, inner] of Object.entries(PIECES)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}" width="${SPRITE}" height="${SPRITE}">${inner}</svg>`;
    const img = new Image();
    img.onload = () => {
      sprites[name] = img;
      for (const cv of [...waiting]) if (cv.dataset.pc === name) { waiting.delete(cv); paintPiece(cv, name); }
    };
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
  }
}
function paintPiece(cv, name) {
  cv.dataset.pc = name;
  const img = sprites[name];
  if (!img) { waiting.add(cv); return; }
  waiting.delete(cv);
  const g = cv.getContext('2d');
  g.clearRect(0, 0, SPRITE, SPRITE);
  g.drawImage(img, 0, 0, SPRITE, SPRITE);
}
// 8x8 pixels, one per square, stretched without smoothing. Top-left is always a light square.
function boardCanvas() {
  const cv = document.createElement('canvas');
  cv.className = 'b2d-bg';
  cv.width = cv.height = 8;
  cv.setAttribute('aria-hidden', 'true');
  const g = cv.getContext('2d');
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    g.fillStyle = (x + y) % 2 ? '#a9764c' : '#ecd6b0';
    g.fillRect(x, y, 1, 1);
  }
  return cv;
}

export class Board2D {
  constructor(container, { orientation = 'w' } = {}) {
    this.container = container;
    this.orientation = orientation === 'b' ? 'b' : 'w';
    this.onSquareTap = null;
    this.interactive = true;
    this._paused = false;
    this._pieces = new Map();      // square -> { el, type, color, square }
    this._hl = {};
    this._sel = null;              // piece drawn slightly larger (selected)
    this._pending = [];            // running animations: { timer, fn }
    this._timers = new Set();
    loadSprites();

    const el = this.el = document.createElement('div');
    el.className = 'b2d';
    el.setAttribute('role', 'grid');
    el.setAttribute('aria-label', 'Tablero');
    el.appendChild(boardCanvas());
    this.cells = {};
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = FILES[f] + (r + 1);
        const c = document.createElement('div');
        c.className = 'sq' + ((f + r) % 2 === 0 ? ' dk' : '');
        c.dataset.sq = sq;
        c.setAttribute('role', 'gridcell');
        c.setAttribute('aria-label', sq);
        this.cells[sq] = c;
        el.appendChild(c);
      }
    }
    this.arrows = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.arrows.setAttribute('class', 'b2d-arrows');
    this.arrows.setAttribute('viewBox', '0 0 8 8');
    this.arrows.setAttribute('aria-hidden', 'true');
    el.appendChild(this.arrows);
    this.layer = document.createElement('div');
    this.layer.className = 'b2d-pieces';
    this.layer.setAttribute('aria-hidden', 'true');
    el.appendChild(this.layer);

    this._onClick = (e) => {
      const c = e.target.closest && e.target.closest('[data-sq]');
      if (!c || !this.interactive || typeof this.onSquareTap !== 'function') return;
      this.onSquareTap(c.dataset.sq);
    };
    el.addEventListener('click', this._onClick);

    container.appendChild(el);
    this._layout();
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize()) : null;
    if (this.ro) this.ro.observe(container);
    this.resize();
    this.ready = Promise.resolve();
  }

  // ---------------------------------------------------------------- geometry
  // on-screen column / row (0 = left / top) of a square for the current orientation
  _col(sq) { return this.orientation === 'w' ? fileOf(sq) : 7 - fileOf(sq); }
  _row(sq) { return this.orientation === 'w' ? 7 - rankOf(sq) : rankOf(sq); }

  _layout() {
    for (const [sq, c] of Object.entries(this.cells)) {
      const col = this._col(sq), row = this._row(sq);
      c.style.gridArea = `${row + 1} / ${col + 1}`;
      for (const old of c.querySelectorAll('.co')) old.remove();
      if (row === 7) c.insertAdjacentHTML('beforeend', `<span class="co cf" aria-hidden="true">${sq[0]}</span>`);
      if (col === 0) c.insertAdjacentHTML('beforeend', `<span class="co cr" aria-hidden="true">${sq[1]}</span>`);
    }
  }

  _place(p) {
    const s = p === this._sel ? ' scale(1.1)' : '';
    p.el.style.transform = `translate(${this._col(p.square) * 100}%, ${this._row(p.square) * 100}%)${s}`;
  }

  // run fn with transitions switched off (instant placement)
  _instant(fn) {
    this.layer.classList.add('still');
    fn();
    void this.layer.offsetWidth;   // commit the styles before transitions come back
    this.layer.classList.remove('still');
  }

  _canAnimate() { return !this._paused && !reducedMotion() && this.el.offsetParent !== null; }

  // ---------------------------------------------------------------- pieces
  _create(type, color, sq) {
    const el = document.createElement('div');
    el.className = 'pc';
    const cv = document.createElement('canvas');
    cv.width = cv.height = SPRITE;
    el.appendChild(cv);
    paintPiece(cv, `${color}${type.toUpperCase()}`);
    const p = { el, cv, type, color, square: sq };
    this._place(p);
    this.layer.appendChild(el);
    return p;
  }

  _remove(p) { waiting.delete(p.cv); p.el.remove(); if (this._sel === p) this._sel = null; }

  _fadeOut(p, delay = 0) {
    const go = () => p.el.classList.add('out');
    if (delay > 0) this._later(go, delay); else go();
    this._later(() => this._remove(p), delay + 220);
  }

  _later(fn, ms) {
    const t = setTimeout(() => { this._timers.delete(t); fn(); }, ms);
    this._timers.add(t);
    return t;
  }

  // An animation in flight: `fn` puts the board in its final state; it runs when the timer fires
  // or earlier, when another change arrives first.
  _run(ms, fn) {
    return new Promise((resolve) => {
      const job = { timer: 0, fn: () => { fn(); resolve(); } };
      job.timer = setTimeout(() => {
        const i = this._pending.indexOf(job);
        if (i >= 0) this._pending.splice(i, 1);
        job.fn();
      }, ms);
      this._pending.push(job);
    });
  }

  _finishAll() {
    const jobs = this._pending;
    this._pending = [];
    for (const j of jobs) { clearTimeout(j.timer); try { j.fn(); } catch (err) { console.error(err); } }
  }

  /**
   * Reconcile the pieces with a position.
   * @param board Chess.board() (8 rows, rank 8 first) — a FEN string is accepted too.
   */
  setPosition(board, opts = {}) {
    const want = parseBoard(board);
    this._finishAll();
    const animate = !!opts.animate && this._canAnimate();
    const old = new Map(this._pieces);
    const next = new Map();
    // 1) unchanged squares
    for (const [sq, pc] of [...want]) {
      const o = old.get(sq);
      if (o && o.type === pc.type && o.color === pc.color) { next.set(sq, o); old.delete(sq); want.delete(sq); }
    }
    // 2) match movers (nearest first)
    const pairs = [];
    for (const [sq, pc] of want) {
      for (const o of old.values()) {
        if (o.type === pc.type && o.color === pc.color) {
          pairs.push({ sq, o, d: Math.hypot(fileOf(sq) - fileOf(o.square), rankOf(sq) - rankOf(o.square)) });
        }
      }
    }
    pairs.sort((a, b) => a.d - b.d);
    const usedO = new Set(), usedSq = new Set(), moves = [];
    for (const p of pairs) {
      if (usedO.has(p.o) || usedSq.has(p.sq)) continue;
      usedO.add(p.o); usedSq.add(p.sq);
      moves.push(p);
    }
    for (const m of moves) { old.delete(m.o.square); want.delete(m.sq); }
    // 3) apply
    const apply = () => {
      for (const m of moves) {
        m.o.square = m.sq;
        next.set(m.sq, m.o);
        m.o.el.style.setProperty('--d', animate ? `${Math.round(Math.min(360, 220 + m.d * 20))}ms` : '0ms');
        this._place(m.o);
      }
      for (const o of old.values()) { if (animate) this._fadeOut(o); else this._remove(o); }
      for (const [sq, pc] of want) {
        const o = this._create(pc.type, pc.color, sq);
        next.set(sq, o);
        if (animate) { o.el.classList.add('in'); this._later(() => o.el.classList.remove('in'), 400); }
      }
    };
    if (animate) apply(); else this._instant(apply);
    this._pieces = next;
    this._applySel(!animate);
    this._aria();
  }

  /** Animate a move (same Move object as Board3D). Resolves when finished. */
  animateMove(move) {
    if (!move || !isSq(move.from) || !isSq(move.to)) return Promise.resolve();
    this._finishAll();
    const sync = () => { if (typeof move.after === 'string') this.setPosition(move.after, { animate: false }); };
    const p = this._pieces.get(move.from);
    if (!p) { sync(); return Promise.resolve(); }

    // captured piece(s)
    const capSq = isSq(move.capturedSquare) ? move.capturedSquare : (move.isCapture || move.captured ? move.to : null);
    const victims = [];
    const takeVictim = (sq) => {
      const v = this._pieces.get(sq);
      if (v && v !== p && !victims.includes(v)) { victims.push(v); this._pieces.delete(sq); }
    };
    if (capSq) takeVictim(capSq);
    // castling rook
    let rook = null;
    if (move.castle && isSq(move.rookFrom) && isSq(move.rookTo)) {
      rook = this._pieces.get(move.rookFrom) || null;
      if (rook === p) rook = null;
      if (rook) this._pieces.delete(move.rookFrom);
    }
    if (!move.castle || move.to !== move.rookFrom) takeVictim(move.to);   // safety: never stack two pieces
    this._pieces.delete(move.from);
    const promoType = typeof move.promotion === 'string' && 'qrbn'.includes(move.promotion) ? move.promotion : null;
    const dist = Math.hypot(fileOf(move.to) - fileOf(move.from), rankOf(move.to) - rankOf(move.from));
    p.square = move.to;
    this._pieces.set(move.to, p);
    if (rook) { rook.square = move.rookTo; this._pieces.set(move.rookTo, rook); }
    if (this._sel === p) this._sel = null;
    const promote = () => {
      if (!promoType || p.type === promoType) return;
      p.type = promoType;
      paintPiece(p.cv, `${p.color}${promoType.toUpperCase()}`);
    };

    if (!this._canAnimate()) {
      this._instant(() => {
        this._place(p);
        if (rook) this._place(rook);
        victims.forEach((v) => this._remove(v));
        promote();
      });
      sync();
      this._aria();
      return Promise.resolve();
    }

    const dur = Math.round(Math.min(280, 170 + dist * 16));
    p.el.style.setProperty('--d', `${dur}ms`);
    p.el.classList.add('mv');
    this._place(p);
    if (rook) { rook.el.style.setProperty('--d', `${dur}ms`); this._place(rook); }
    for (const v of victims) { v.el.style.setProperty('--fd', `${Math.round(dur * 0.6)}ms`); v.el.classList.add('out'); }
    return this._run(dur + 20, () => {
      p.el.classList.remove('mv');
      victims.forEach((v) => this._remove(v));
      if (promoType) {
        promote();
        p.el.classList.add('pop');
        this._later(() => p.el.classList.remove('pop'), 420);
      }
      sync();
      this._aria();
    });
  }

  setOrientation(color, opts = {}) {
    const o = color === 'b' ? 'b' : 'w';
    if (o === this.orientation) return;
    this._finishAll();
    this.orientation = o;
    this._layout();
    const move = () => { for (const p of this._pieces.values()) { p.el.style.setProperty('--d', '420ms'); this._place(p); } };
    if (opts.animate && this._canAnimate()) move(); else this._instant(move);
    this._drawArrow();
  }

  // ---------------------------------------------------------------- highlights
  setHighlights(h = {}) {
    const H = this._hl = h || {};
    for (const c of Object.values(this.cells)) c.classList.remove('last', 'sel', 'chk', 'hint', 'thr', 'dot', 'cap');
    const add = (sq, cls) => { if (isSq(sq)) this.cells[sq].classList.add(cls); };
    if (Array.isArray(H.lastMove)) H.lastMove.forEach((s) => add(s, 'last'));
    if (Array.isArray(H.hint)) H.hint.slice(0, 2).forEach((s) => add(s, 'hint'));
    if (Array.isArray(H.threatened)) H.threatened.forEach((s) => add(s, 'thr'));
    add(H.check, 'chk');
    add(H.selected, 'sel');
    if (Array.isArray(H.legal)) {
      for (const l of H.legal) {
        if (!l || !isSq(l.to)) continue;
        add(l.to, l.capture || this._pieces.has(l.to) ? 'cap' : 'dot');
      }
    }
    this._applySel(false);
    this._drawArrow();
  }

  _applySel(instant) {
    const want = isSq(this._hl.selected) ? this._pieces.get(this._hl.selected) || null : null;
    const prev = this._sel;
    if (prev === want) return;
    this._sel = want;
    const upd = () => {
      for (const p of [prev, want]) {
        if (!p || !p.el.isConnected) continue;
        p.el.style.setProperty('--d', '120ms');
        p.el.classList.toggle('up', p === want);
        this._place(p);
      }
    };
    if (instant) this._instant(upd); else upd();
  }

  _drawArrow() {
    const hint = this._hl.hint;
    if (!Array.isArray(hint) || !isSq(hint[0]) || !isSq(hint[1])) { this.arrows.textContent = ''; return; }
    const x0 = this._col(hint[0]) + 0.5, y0 = this._row(hint[0]) + 0.5;
    const x1 = this._col(hint[1]) + 0.5, y1 = this._row(hint[1]) + 0.5;
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const ux = (x1 - x0) / len, uy = (y1 - y0) / len, nx = -uy, ny = ux;
    const s = 0.32, e = len - 0.08, hl = 0.42, bw = 0.085, hw = 0.24;   // start, tip, head length, half widths
    const pt = (d, w) => `${(x0 + ux * d + nx * w).toFixed(3)},${(y0 + uy * d + ny * w).toFixed(3)}`;
    const pts = [pt(s, bw), pt(e - hl, bw), pt(e - hl, hw), pt(e, 0), pt(e - hl, -hw), pt(e - hl, -bw), pt(s, -bw)].join(' ');
    this.arrows.innerHTML = `<polygon points="${pts}"/>`;
  }

  _aria() {
    for (const [sq, c] of Object.entries(this.cells)) {
      const p = this._pieces.get(sq);
      let label = sq;
      if (p && NAMES[p.type]) {
        const [name, fem] = NAMES[p.type];
        label += `, ${name} ${p.color === 'w' ? (fem ? 'blanca' : 'blanco') : (fem ? 'negra' : 'negro')}`;
      }
      if (c.getAttribute('aria-label') !== label) c.setAttribute('aria-label', label);
    }
  }

  setInteractive(v) { this.interactive = !!v; }
  setPaused(v) { this._paused = !!v; if (this._paused) this._finishAll(); }

  resize() {
    const r = this.container.getBoundingClientRect();
    if (!r.width || !r.height) return;
    // whole pixels per square keep the edges crisp
    const cell = Math.max(20, Math.floor((Math.min(r.width, r.height) - 2 * BORDER - 6) / 8));
    this.el.style.width = this.el.style.height = `${cell * 8}px`;
    this.el.style.fontSize = `${cell}px`;
  }

  dispose() {
    this._finishAll();
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    if (this.ro) this.ro.disconnect();
    this.el.removeEventListener('click', this._onClick);
    this.el.remove();
    for (const p of this._pieces.values()) waiting.delete(p.cv);
    this._pieces.clear();
    this.onSquareTap = null;
  }
}
