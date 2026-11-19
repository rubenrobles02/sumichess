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

// Pieces are drawn by WebGL on one canvas over the board, not as CSS backgrounds or 2D canvases:
// the "dark mode for web pages" of some phone browsers (Samsung Internet, Chrome's forced dark)
// recolours CSS colours and black-and-white images, which turned the black pieces white or grey.
// WebGL output is left alone, as in the 3D board. The piece <div>s stay as invisible placeholders:
// CSS still animates them and the renderer copies their on-screen boxes every frame.
const SPRITE = 256;                     // px per piece texture (power of two for mipmaps)
const sprites = {};                     // 'wK' -> HTMLImageElement once decoded
const spriteListeners = new Set();      // renderers to redraw when an image arrives
function loadSprites() {
  if (loadSprites.done) return;
  loadSprites.done = true;
  for (const [name, inner] of Object.entries(PIECES)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}" width="${SPRITE}" height="${SPRITE}">${inner}</svg>`;
    const img = new Image();
    img.onload = () => { sprites[name] = img; for (const fn of spriteListeners) fn(); };
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
  }
}

const VS = `attribute vec2 a;uniform vec4 r;varying vec2 v;
void main(){v=a;vec2 p=r.xy+a*r.zw;gl_Position=vec4(p.x*2.0-1.0,1.0-p.y*2.0,0.0,1.0);}`;
const FS = `precision mediump float;uniform sampler2D t;uniform float o;uniform float sh;varying vec2 v;
void main(){vec4 c=texture2D(t,v);gl_FragColor=sh>0.5?vec4(0.0,0.0,0.0,c.a*0.42*o):c*o;}`;

// Draws every piece at its placeholder's box: WebGL when available, plain 2D canvas otherwise.
class PieceRenderer {
  constructor(layer) {
    this.layer = layer;
    this.raf = 0;
    this._until = 0;
    this.kick = this.kick.bind(this);
    this._mount(true);
    spriteListeners.add(this.kick);
    this.mo = new MutationObserver(this.kick);
    this.mo.observe(layer, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'data-pc'] });
  }

  // (re)create the canvas; after a lost WebGL context fall back to the 2D API
  _mount(tryGL) {
    const cv = document.createElement('canvas');
    cv.className = 'b2d-gl';
    if (this.cv) this.cv.replaceWith(cv); else this.layer.appendChild(cv);
    this.cv = cv;
    this.gl = null; this.g = null; this.tex = {};
    if (tryGL) {
      try { this._initGL(); } catch (err) { console.warn('2D board: WebGL failed, using canvas', err); this.gl = null; }
    }
    if (!this.gl) { this.g = cv.getContext('2d'); return; }
    cv.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (this.disposed) return;
      this._mount(false);
      this.kick();
    });
  }

  _initGL() {
    const gl = this.cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    this.u = { r: gl.getUniformLocation(prog, 'r'), o: gl.getUniformLocation(prog, 'o'), sh: gl.getUniformLocation(prog, 'sh') };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.gl = gl;
  }

  _texture(name) {
    if (this.tex[name]) return this.tex[name];
    const img = sprites[name];
    if (!img) return null;
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return (this.tex[name] = t);
  }

  // Redraw on the next frame and keep redrawing while the pieces' CSS transitions/animations run.
  kick() {
    if (this.disposed) return;
    this._until = Math.max(this._until, performance.now() + 450);
    if (!this.raf) this.raf = requestAnimationFrame(() => this._frame());
  }

  _frame() {
    this.raf = 0;
    if (this.disposed) return;
    try { this.draw(); } catch (err) { console.error(err); }
    let busy = performance.now() < this._until;
    if (!busy && this.layer.getAnimations) busy = this.layer.getAnimations({ subtree: true }).some((a) => a.playState === 'running');
    if (busy) this.raf = requestAnimationFrame(() => this._frame());
  }

  draw() {
    const box = this.layer.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = Math.round(box.width * dpr), H = Math.round(box.height * dpr);
    if (this.cv.width !== W || this.cv.height !== H) { this.cv.width = W; this.cv.height = H; }
    const items = [];
    for (const el of this.layer.children) {
      if (!el.dataset.pc) continue;
      const r = el.getBoundingClientRect();
      const o = Math.min(1, +getComputedStyle(el).opacity);
      if (!r.width || !(o > 0)) continue;
      items.push({ name: el.dataset.pc, x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height, o,
        top: el.classList.contains('mv') || el.classList.contains('up') ? 1 : 0 });
    }
    items.sort((a, b) => a.top - b.top);
    const shadow = (box.width / 8) * 0.025;   // drop shadow offset, as the old CSS filter
    const gl = this.gl;
    if (gl) {
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const rect = (x, y, w, h) => gl.uniform4f(this.u.r, x / box.width, y / box.height, w / box.width, h / box.height);
      for (const it of items) {
        const t = this._texture(it.name);
        if (!t) continue;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.uniform1f(this.u.o, it.o);
        gl.uniform1f(this.u.sh, 1);
        rect(it.x, it.y + shadow, it.w, it.h);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.uniform1f(this.u.sh, 0);
        rect(it.x, it.y, it.w, it.h);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    } else if (this.g) {
      const g = this.g;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, W, H);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.shadowColor = 'rgba(0, 0, 0, 0.45)';
      g.shadowOffsetY = shadow * dpr;
      g.shadowBlur = shadow * dpr;
      for (const it of items) {
        const img = sprites[it.name];
        if (!img) continue;
        g.globalAlpha = it.o;
        g.drawImage(img, it.x, it.y, it.w, it.h);
      }
      g.globalAlpha = 1;
    }
  }

  dispose() {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.mo.disconnect();
    spriteListeners.delete(this.kick);
    if (this.gl) { const ext = this.gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
    this.gl = null;
  }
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
    this.renderer = new PieceRenderer(this.layer);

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
    this.renderer.kick();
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
    el.dataset.pc = `${color}${type.toUpperCase()}`;
    const p = { el, type, color, square: sq };
    this._place(p);
    this.layer.appendChild(el);
    return p;
  }

  _remove(p) { p.el.remove(); if (this._sel === p) this._sel = null; }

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
      p.el.dataset.pc = `${p.color}${promoType.toUpperCase()}`;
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
    if (this.renderer) this.renderer.kick();
  }

  dispose() {
    this._finishAll();
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    if (this.ro) this.ro.disconnect();
    this.el.removeEventListener('click', this._onClick);
    this.el.remove();
    this.renderer.dispose();
    this._pieces.clear();
    this.onSquareTap = null;
  }
}
