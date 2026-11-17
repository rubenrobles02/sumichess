// SumiChess — flat fallback board with the Board3D API. Used only when the 3D board cannot
// load or start (no WebGL, failed download), so the game always stays playable.

const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const FILES = 'abcdefgh';

function fenBoard(fen) {
  const map = {};
  const rows = fen.split(' ')[0].split('/');
  rows.forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { f += +ch; continue; }
      const color = ch === ch.toUpperCase() ? 'w' : 'b';
      map[FILES[f] + (8 - r)] = { type: ch.toLowerCase(), color };
      f++;
    }
  });
  return map;
}

export class Board2D {
  constructor(container, { orientation = 'w' } = {}) {
    this.container = container;
    this.orientation = orientation;
    this.onSquareTap = null;
    this.interactive = true;
    this.el = document.createElement('div');
    this.el.className = 'b2d';
    this.el.setAttribute('role', 'grid');
    this.el.setAttribute('aria-label', 'Tablero');
    this.cells = {};
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = FILES[f] + (r + 1);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sq' + ((f + r) % 2 === 0 ? ' dk' : '');
        b.dataset.sq = sq;
        b.setAttribute('aria-label', sq);
        this.cells[sq] = b;
      }
    }
    this.el.addEventListener('click', (e) => {
      const c = e.target.closest('[data-sq]');
      if (c && this.interactive && this.onSquareTap) this.onSquareTap(c.dataset.sq);
    });
    container.appendChild(this.el);
    this._order();
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize()) : null;
    if (this.ro) this.ro.observe(container);
    this.resize();
    this.ready = Promise.resolve();
  }

  _order() {
    const ranks = this.orientation === 'w' ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
    const files = this.orientation === 'w' ? [...FILES] : [...FILES].reverse();
    const frag = document.createDocumentFragment();
    for (const r of ranks) for (const f of files) frag.appendChild(this.cells[f + r]);
    this.el.appendChild(frag);
  }

  _draw(map) {
    for (const [sq, cell] of Object.entries(this.cells)) {
      const p = map[sq];
      const html = p ? `<span class="pc ${p.color}">${GLYPHS[p.type]}︎</span>` : '';
      if (cell.innerHTML !== html) cell.innerHTML = html;
      cell.setAttribute('aria-label', sq + (p ? ` ${p.color === 'w' ? 'blanca' : 'negra'}` : ''));
    }
  }

  setPosition(board) {
    const map = {};
    for (const row of board) for (const p of row) if (p) map[p.square] = p;
    this._draw(map);
  }

  animateMove(move) {
    if (move && move.after) this._draw(fenBoard(move.after));
    return new Promise((r) => setTimeout(r, 120));
  }

  setOrientation(color) { this.orientation = color; this._order(); }

  setHighlights(h = {}) {
    for (const c of Object.values(this.cells)) c.classList.remove('last', 'sel', 'chk', 'hint', 'thr', 'dot', 'cap');
    const add = (sq, cls) => { if (sq && this.cells[sq]) this.cells[sq].classList.add(cls); };
    if (h.lastMove) h.lastMove.forEach((s) => add(s, 'last'));
    if (h.hint) h.hint.forEach((s) => add(s, 'hint'));
    (h.threatened || []).forEach((s) => add(s, 'thr'));
    add(h.check, 'chk');
    add(h.selected, 'sel');
    (h.legal || []).forEach((m) => add(m.to, m.capture ? 'cap' : 'dot'));
  }

  setInteractive(v) { this.interactive = !!v; }
  setPaused() {}

  resize() {
    const r = this.container.getBoundingClientRect();
    const size = Math.max(160, Math.floor(Math.min(r.width, r.height) - 8));
    this.el.style.width = this.el.style.height = size + 'px';
    this.el.style.fontSize = Math.floor(size / 8) + 'px';
  }

  dispose() { if (this.ro) this.ro.disconnect(); this.el.remove(); }
}
