// SumiChess — 3D board renderer (Three.js, procedural, render-on-demand).
// Public API: see SPEC.md ("js/board3d.js").
import * as THREE from '../vendor/three/three.module.min.js';
import { createPieceGeometries } from './pieces3d.js';

// ------------------------------------------------------------------ constants
const PAL = {
  light: '#e3c9a0', dark: '#7a4f33', frame: '#3a2619', brass: '#d9a441',
  ivory: '#efe6d5', ebony: '#2b2521',
  gold: '#d9a441', vermilion: '#c8452e', jade: '#4fa58a',
};
const FRAME_W = 0.68;          // frame width (board squares are 1 unit)
const FRAME_TOP = 0.045;       // frame top height above the playing surface
const FRAME_BOTTOM = -0.40;
const ELEVATION = THREE.MathUtils.degToRad(54);   // camera angle above the horizon
const CAM_DIST = 21;           // fixed camera distance → constant perspective at any aspect
const MARGIN = 0.035;          // fraction of the viewport kept free around the board
const MAX_ZOOM = 3;            // pinch / wheel / button zoom limit
const RAISE = 0.15;            // selected piece lift
const MAX_PIXELS = 3.6e6;      // cap on drawing-buffer pixels (w*h*dpr^2)
const KNIGHT_YAW = { w: THREE.MathUtils.degToRad(160), b: THREE.MathUtils.degToRad(-20) };
// Fresnel edge per side: ivory gets a soft ink outline, ebony a warm rim (readability)
const RIM = { w: { color: '#3b2a1d', strength: 0.62, power: 2.2 }, b: { color: '#c09462', strength: 0.44, power: 2.4 } };

// Gilded details (king's cross, queen's pearls, bishop's tip): one glance tells the pieces apart
const ACCENT = { w: '#c08a1e', b: '#e6b54a' };

const easeInOutCubic =(t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInCubic = (t) => t * t * t;
const easeOutBack = (t) => { const c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
const lerp = (a, b, t) => a + (b - a) * t;

const isSq = (s) => typeof s === 'string' && /^[a-h][1-8]$/.test(s);
function sqXZ(sq) { return [sq.charCodeAt(0) - 97 - 3.5, 3.5 - (sq.charCodeAt(1) - 49)]; }
function xzSq(x, z) {
  const f = Math.floor(x + 4), r = Math.floor(4 - z);
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return String.fromCharCode(97 + f) + (r + 1);
}

// seeded PRNG so the wood looks identical on every load
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function hexRgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function shadeHex(hex, k) { const [r, g, b] = hexRgb(hex); const f = (v) => Math.max(0, Math.min(255, Math.round(v * k))); return `rgb(${f(r)},${f(g)},${f(b)})`; }

// Wood grain inside a rect. `along` = 'x' or 'y' (grain direction).
function woodGrain(ctx, x, y, w, h, color, along, rand, strength = 1) {
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.fillStyle = color; ctx.fillRect(x, y, w, h);
  const horiz = along === 'x';
  const L = horiz ? w : h, Wd = horiz ? h : w;
  // broad soft bands
  for (let i = 0; i < 5; i++) {
    const p = rand() * Wd, bw = Wd * (0.08 + rand() * 0.2);
    const g = horiz ? ctx.createLinearGradient(0, y + p - bw, 0, y + p + bw) : ctx.createLinearGradient(x + p - bw, 0, x + p + bw, 0);
    const a = (0.03 + rand() * 0.05) * strength, dark = rand() < 0.6;
    const c = dark ? `rgba(40,20,8,${a})` : `rgba(255,240,215,${a})`;
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.5, c); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  }
  // fine grain lines
  const lines = Math.round(Wd / 3.2);
  const f1 = (2 + rand() * 3) * Math.PI / L, ph = rand() * 6.28, amp = Wd * (0.01 + rand() * 0.025);
  for (let i = 0; i < lines; i++) {
    const p0 = (i + rand() * 0.8) * (Wd / lines);
    const dark = rand() < 0.7;
    const a = (dark ? 0.05 + rand() * 0.11 : 0.03 + rand() * 0.06) * strength;
    ctx.strokeStyle = dark ? `rgba(45,22,8,${a})` : `rgba(255,236,205,${a})`;
    ctx.lineWidth = 0.6 + rand() * 1.6;
    ctx.beginPath();
    const steps = 18, ph2 = rand() * 6.28, f2 = f1 * (2 + rand() * 2);
    for (let s = 0; s <= steps; s++) {
      const t = (s / steps) * L;
      const off = p0 + Math.sin(t * f1 + ph + p0 * 0.05) * amp + Math.sin(t * f2 + ph2) * amp * 0.25;
      if (horiz) { if (s === 0) ctx.moveTo(x + t, y + off); else ctx.lineTo(x + t, y + off); }
      else if (s === 0) ctx.moveTo(x + off, y + t); else ctx.lineTo(x + off, y + t);
    }
    ctx.stroke();
  }
  ctx.restore();
}

// ------------------------------------------------------------------ Board3D
export class Board3D {
  constructor(container, opts = {}) {
    this.container = container;
    this.onSquareTap = null;
    this._ok = false;
    this._disposed = false;
    this._paused = false;
    this._lost = false;
    this._interactive = true;
    this._tweens = [];
    this._raf = 0;
    this._dirty = true;
    this._watchdogs = new Set();
    this._pieces = new Map();        // square -> piece object
    this._overlays = [];
    this._hl = {};
    this._raised = null;
    this._orientation = opts.orientation === 'b' ? 'b' : 'w';
    this._angle = this._orientation === 'b' ? Math.PI : 0;
    this._orientTween = null;
    this._disposables = new Set();   // shared geometries / materials / textures

    try {
      this._initRenderer();
      this._initScene();
      this._initInput();
      this._ok = true;
      this.ready = Promise.resolve();
    } catch (err) {
      console.error('[Board3D] init failed', err);
      this.ready = Promise.reject(err);
      this.ready.catch(() => {});
      return;
    }
    this._setAngle(this._angle);
    this.resize();
    if ('ResizeObserver' in window) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(container);
    } else {
      this._onWinResize = () => this.resize();
      window.addEventListener('resize', this._onWinResize);
    }
  }

  // ================================================================ init
  _initRenderer() {
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer = r;
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    const c = r.domElement;
    this.canvas = c;
    Object.assign(c.style, {
      position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', display: 'block',
      touchAction: 'none', userSelect: 'none', webkitUserSelect: 'none', webkitTouchCallout: 'none',
      webkitTapHighlightColor: 'rgba(0,0,0,0)', outline: 'none',
    });
    c.setAttribute('aria-label', 'Tablero de ajedrez');
    c.setAttribute('role', 'img');
    this._onLost = (e) => { e.preventDefault(); this._lost = true; if (this._raf) cancelAnimationFrame(this._raf); this._raf = 0; };
    this._onRestored = () => {
      this._lost = false;
      try { this._buildEnvironment(); } catch (e) { console.warn('[Board3D] env rebuild failed', e); }
      this._disposables.forEach((d) => { if (d.isTexture && !d.isRenderTargetTexture) d.needsUpdate = true; });
      this._invalidate();
    };
    c.addEventListener('webglcontextlost', this._onLost, false);
    c.addEventListener('webglcontextrestored', this._onRestored, false);
    this.container.appendChild(c);
    this._mobile = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || Math.min(screen.width, screen.height) < 820;
    this._maxAniso = r.capabilities.getMaxAnisotropy();
  }

  _track(x) { this._disposables.add(x); return x; }

  _tex(cnv, srgb = true) {
    const t = new THREE.CanvasTexture(cnv);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.min(8, this._maxAniso);
    return this._track(t);
  }

  _initScene() {
    const scene = new THREE.Scene();
    this.scene = scene;
    this.camera = new THREE.PerspectiveCamera(34, 1, 1, 100);

    this._buildEnvironment();
    scene.environmentIntensity = 0.62;

    // lights
    const hemi = new THREE.HemisphereLight(0xfff3e2, 0x2a1b12, 0.3);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff0dd, 2.7);
    key.position.set(-5.5, 11, 6.5);
    key.castShadow = true;
    const sm = this._mobile ? 1024 : 2048;
    key.shadow.mapSize.set(sm, sm);
    const sc = key.shadow.camera;
    sc.left = -6.4; sc.right = 6.4; sc.top = 6.4; sc.bottom = -6.4; sc.near = 2; sc.far = 30;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = this._mobile ? 3 : 4;
    scene.add(key, key.target);
    const rim = new THREE.DirectionalLight(0xffe7cf, 0.8);
    rim.position.set(4, 7, -9);
    scene.add(rim);
    this._lights = [hemi, key, rim];

    // board root (rotates for orientation)
    this.root = new THREE.Group();
    scene.add(this.root);
    this._buildBoard();
    this._buildOverlayAssets();
    this.piecesGroup = new THREE.Group();
    this.root.add(this.piecesGroup);
    this.overlayGroup = new THREE.Group();
    this.root.add(this.overlayGroup);

    // pieces assets
    const { geometries, heights, radii } = createPieceGeometries();
    this._geo = geometries; this._heights = heights; this._radii = radii;
    Object.values(geometries).forEach((g) => this._track(g));
    this._mat = {
      w: this._track(withRim(new THREE.MeshPhysicalMaterial({
        color: PAL.ivory, roughness: 0.36, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.2,
        vertexColors: true,
      }), 'w')),
      b: this._track(withRim(new THREE.MeshPhysicalMaterial({
        color: PAL.ebony, roughness: 0.30, metalness: 0, clearcoat: 0.7, clearcoatRoughness: 0.18,
        vertexColors: true,
      }), 'b')),
    };
  }

  _buildEnvironment() {
    const r = this.renderer;
    if (this._envRT) { this._envRT.dispose(); this._envRT = null; }
    const pmrem = new THREE.PMREMGenerator(r);
    const env = new THREE.Scene();
    const box = new THREE.BoxGeometry(1, 1, 1);
    const mats = [];
    const add = (sx, sy, sz, x, y, z, color, k, side) => {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: side || THREE.FrontSide });
      mats.push(m);
      const mesh = new THREE.Mesh(box, m);
      mesh.scale.set(sx, sy, sz); mesh.position.set(x, y, z);
      env.add(mesh);
    };
    add(24, 14, 24, 0, 5, 0, 0x2a211b, 0.55, THREE.BackSide);   // warm dim room
    add(24, 0.2, 24, 0, -1.8, 0, 0x3a2a1e, 0.6);                // floor bounce
    add(9, 0.2, 7, -2, 11, 2, 0xfff3e4, 4.2);                   // overhead softbox
    add(0.2, 5, 9, -11, 5, 1, 0xffe1bd, 1.8);                   // warm side panel
    add(12, 2.6, 0.2, 1, 4.5, -11, 0xfff1e2, 2.4);              // back strip (sheen on the board)
    add(0.2, 4, 8, 11, 4, -2, 0xdfe4f0, 0.9);                   // soft cool fill
    add(10, 3, 0.2, 0, 3, 11, 0xffe9d2, 0.9);                   // front fill
    this._envRT = pmrem.fromScene(env, 0.04);
    this.scene.environment = this._envRT.texture;
    box.dispose(); mats.forEach((m) => m.dispose()); pmrem.dispose();
  }

  _buildBoard() {
    const root = this.root;
    // --- playing surface texture (squares + grain + fine seams)
    const S = 1024, q = S / 8;
    const cb = canvas(S, S), ctx = cb.getContext('2d');
    const rand = rng(7);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const rank = 7 - row, light = (col + rank) % 2 === 1;
        const tone = (light ? 0.93 : 0.98) + rand() * 0.05;
        const base = shadeHex(light ? PAL.light : PAL.dark, tone);
        woodGrain(ctx, col * q, row * q, q, q, base, light ? 'x' : 'y', rand, light ? 0.8 : 1.1);
      }
    }
    ctx.strokeStyle = 'rgba(30,15,6,0.35)'; ctx.lineWidth = 1.2;
    for (let i = 1; i < 8; i++) {
      ctx.beginPath(); ctx.moveTo(i * q, 0); ctx.lineTo(i * q, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * q); ctx.lineTo(S, i * q); ctx.stroke();
    }
    // gentle light fall-off towards the rim (focus on the centre)
    const vg = ctx.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S * 0.75);
    vg.addColorStop(0, 'rgba(20,10,4,0)'); vg.addColorStop(1, 'rgba(20,10,4,0.16)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, S, S);
    const boardTex = this._tex(cb);
    // MeshStandardMaterial (no clearcoat): the board fills most pixels, keep it cheap
    const boardMat = this._track(new THREE.MeshStandardMaterial({
      map: boardTex, color: 0xe2e2e2, roughness: 0.42, metalness: 0,
    }));
    const boardGeo = this._track(new THREE.PlaneGeometry(8, 8));
    boardGeo.rotateX(-Math.PI / 2);
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.receiveShadow = true;
    root.add(board);

    // --- frame: four mitred, bevelled walnut rails
    const cf = canvas(512, 256), fctx = cf.getContext('2d');
    woodGrain(fctx, 0, 0, 512, 256, PAL.frame, 'x', rng(11), 1.6);
    const frameTex = this._tex(cf);
    frameTex.wrapS = frameTex.wrapT = THREE.RepeatWrapping;
    frameTex.repeat.set(0.16, 0.6);
    const frameMat = this._track(new THREE.MeshStandardMaterial({
      map: frameTex, roughness: 0.36, metalness: 0,
    }));
    const bs = 0.035, inner = 4 + bs, outer = 4 + FRAME_W - bs;
    const depth = FRAME_TOP - FRAME_BOTTOM - 2 * bs;
    const shape = new THREE.Shape();
    shape.moveTo(-inner, inner); shape.lineTo(inner, inner); shape.lineTo(outer, outer); shape.lineTo(-outer, outer); shape.lineTo(-inner, inner);
    const rail = new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: true, bevelThickness: bs, bevelSize: bs, bevelSegments: 3, curveSegments: 1,
    });
    rail.rotateX(-Math.PI / 2);               // shape y → -z, extrusion → +y
    rail.translate(0, FRAME_BOTTOM + bs, 0);
    const railGeo = this._track(rail);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(railGeo, frameMat);
      m.rotation.y = (i * Math.PI) / 2;
      m.receiveShadow = true;
      root.add(m);
    }
    // under-board slab so nothing shows through
    const slab = new THREE.Mesh(this._track(new THREE.BoxGeometry(8.2, 0.3, 8.2)), frameMat);
    slab.position.y = -0.16;
    root.add(slab);

    // --- brass inlay lines
    const brassMat = this._track(new THREE.MeshStandardMaterial({
      color: PAL.brass, metalness: 1, roughness: 0.28, emissive: 0x5a3c0c, emissiveIntensity: 0.35,
    }));
    const inlay = (a, b) => {
      const s = new THREE.Shape();
      s.moveTo(-b, -b); s.lineTo(b, -b); s.lineTo(b, b); s.lineTo(-b, b); s.lineTo(-b, -b);
      const h = new THREE.Path();
      h.moveTo(-a, -a); h.lineTo(-a, a); h.lineTo(a, a); h.lineTo(a, -a); h.lineTo(-a, -a);
      s.holes.push(h);
      const g = this._track(new THREE.ShapeGeometry(s));
      g.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(g, brassMat);
      mesh.position.y = FRAME_TOP + 0.0015;
      mesh.receiveShadow = true;
      root.add(mesh);
    };
    inlay(4.075, 4.11);
    inlay(4 + FRAME_W - 0.105, 4 + FRAME_W - 0.085);

    // --- coordinates (a–h, 1–8) on all four sides, counter-rotated to stay upright
    const cl = canvas(1024, 256), lctx = cl.getContext('2d');
    lctx.textAlign = 'center'; lctx.textBaseline = 'middle';
    lctx.font = 'bold 96px "Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif';
    const glyphs = ['abcdefgh', '12345678'];
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 8; i++) {
        const cx = i * 128 + 64, cy = row * 128 + 64 + (row === 0 ? -8 : 0);
        lctx.fillStyle = 'rgba(10,5,2,0.75)';
        lctx.fillText(glyphs[row][i], cx + 2, cy + 4);
        lctx.fillStyle = '#e6c27a';
        lctx.fillText(glyphs[row][i], cx, cy);
      }
    }
    const labelTex = this._tex(cl);
    const labelMat = this._track(new THREE.MeshBasicMaterial({
      map: labelTex, transparent: true, depthWrite: false, toneMapped: false,
    }));
    this._labels = [];
    const L = 0.42, mid = 4 + FRAME_W / 2;
    const mk = (row, i, x, z) => {
      const g = this._track(new THREE.PlaneGeometry(L, L));
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (i + uv.getX(k)) / 8, (uv.getY(k) + (1 - row)) / 2);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, labelMat);
      m.position.set(x, FRAME_TOP + 0.003, z);
      m.renderOrder = 2;
      root.add(m);
      this._labels.push(m);
    };
    for (let i = 0; i < 8; i++) {
      const x = i - 3.5;
      mk(0, i, x, mid); mk(0, i, x, -mid);          // files on near & far rails
      mk(1, i, -mid, 3.5 - i); mk(1, i, mid, 3.5 - i); // ranks on left & right rails
    }

    // --- soft drop shadow under the whole board (it "floats" over the page)
    const cs = canvas(256, 256), sctx = cs.getContext('2d');
    const span = 15, fw = ((4 + FRAME_W) * 2 / span) * 256;
    sctx.shadowColor = 'rgba(0,0,0,1)'; sctx.shadowBlur = 34; sctx.shadowOffsetX = 1000;
    sctx.fillStyle = '#000';
    sctx.fillRect(128 - fw / 2 - 1000, 128 - fw / 2, fw, fw);
    const shadowTex = this._tex(cs, false);
    const dropGeo = this._track(new THREE.PlaneGeometry(span, span));
    dropGeo.rotateX(-Math.PI / 2);
    const drop = new THREE.Mesh(dropGeo, this._track(new THREE.MeshBasicMaterial({
      color: 0x000000, map: shadowTex, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false,
    })));
    drop.position.y = FRAME_BOTTOM - 0.02;
    drop.renderOrder = -1;
    root.add(drop);
    this._drop = drop;
  }

  _buildOverlayAssets() {
    const T = (size, draw) => { const c = canvas(size, size); draw(c.getContext('2d'), size); return this._tex(c); };
    const tx = {};
    tx.fill = T(128, (g, s) => {
      // soft-edged square: stronger at the rim (inner glow)
      const r = 14;
      g.fillStyle = 'rgba(255,255,255,0.75)';
      roundRect(g, 3, 3, s - 6, s - 6, r); g.fill();
      const gr = g.createRadialGradient(s / 2, s / 2, s * 0.1, s / 2, s / 2, s * 0.72);
      gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,255,0.25)');
      g.fillStyle = gr; roundRect(g, 3, 3, s - 6, s - 6, r); g.fill();
    });
    tx.edge = T(128, (g, s) => {
      g.strokeStyle = '#fff'; g.lineWidth = 7; g.shadowColor = '#fff'; g.shadowBlur = 10;
      roundRect(g, 7, 7, s - 14, s - 14, 14); g.stroke();
      g.shadowBlur = 0; roundRect(g, 7, 7, s - 14, s - 14, 14); g.stroke();
    });
    tx.dot = T(128, (g, s) => {
      g.fillStyle = 'rgba(25,14,6,0.55)'; g.beginPath(); g.arc(s / 2, s / 2, s * 0.36, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(s / 2, s / 2, s * 0.30, 0, Math.PI * 2); g.fill();
    });
    tx.ring = T(256, (g, s) => {
      const c = s / 2;
      g.lineWidth = s * 0.085; g.strokeStyle = 'rgba(25,14,6,0.55)';
      g.beginPath(); g.arc(c, c, s * 0.415, 0, Math.PI * 2); g.stroke();
      g.lineWidth = s * 0.05; g.strokeStyle = '#fff';
      g.beginPath(); g.arc(c, c, s * 0.415, 0, Math.PI * 2); g.stroke();
    });
    tx.glow = T(128, (g, s) => {
      const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,0.75)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
    });
    tx.warn = T(128, (g, s) => {
      const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, 'rgba(255,255,255,0.0)'); gr.addColorStop(0.55, 'rgba(255,255,255,0.35)');
      gr.addColorStop(0.78, 'rgba(255,255,255,0.95)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
    });
    tx.contact = T(128, (g, s) => {
      const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.45)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
    });
    const M = (map, color, opacity) => this._track(new THREE.MeshBasicMaterial({
      map, color, opacity, transparent: true, depthWrite: false, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    }));
    this._om = {
      last: M(tx.fill, '#f0c862', 0.34),
      selFill: M(tx.fill, PAL.gold, 0.5),
      selEdge: M(tx.edge, '#ffd77a', 0.95),
      hintFill: M(tx.fill, PAL.jade, 0.5),
      hintArrow: M(null, '#5fc39f', 0.85),
      dot: M(tx.dot, '#e8b84e', 0.92),
      ring: M(tx.ring, '#e8b84e', 0.95),
      check: M(tx.glow, '#e04a2f', 0.95),
      checkRing: M(tx.ring, '#ff6a4a', 0.9),
      warn: M(tx.warn, '#e0563a', 0.85),
      flash: M(tx.ring, '#ffd77a', 1),
      contact: M(tx.contact, '#000000', 1),
    };
    this._planeGeo = this._track(new THREE.PlaneGeometry(1, 1));
    this._planeGeo.rotateX(-Math.PI / 2);
  }

  // ================================================================ input
  _initInput() {
    const c = this.canvas;
    this._ray = new THREE.Raycaster();
    this._press = null;
    // Zoom is a 2D magnification of the fixed view (camera view offset): `_zoom` ≥ 1 and the
    // centre of the visible window (`_cx`, `_cy`) in 0..1 of the un-zoomed frame.
    this._zoom = 1; this._cx = 0.5; this._cy = 0.5;
    this._ptrs = new Map();   // active pointers: id → {x, y}
    this._pinch = null;       // {d, mx, my} of the two-finger gesture in progress
    this.onZoomChange = null;
    const pinchState = () => {
      const [a, b] = [...this._ptrs.values()];
      return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    };
    this._onDown = (e) => {
      if (e.button !== undefined && e.button > 0) return;
      this._ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { c.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      if (this._ptrs.size === 1) {
        this._press = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false, slop: e.pointerType === 'mouse' ? 6 : 14 };
      } else {
        this._press = null;   // a second finger turns the gesture into a pinch: never a tap
        this._pinch = this._ptrs.size === 2 ? pinchState() : null;
      }
    };
    this._onMove = (e) => {
      const pt = this._ptrs.get(e.pointerId);
      if (!pt) return;
      pt.x = e.clientX; pt.y = e.clientY;
      if (this._pinch && this._ptrs.size === 2) {
        const now = pinchState(), was = this._pinch;
        this._pinch = now;
        this._panBy(now.mx - was.mx, now.my - was.my);
        this._zoomAt(now.mx, now.my, this._zoom * (now.d / was.d));
        return;
      }
      const p = this._press;
      if (!p || e.pointerId !== p.id) return;
      if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) > p.slop) p.moved = true;
      if (p.moved && this._zoom > 1) this._panBy(e.clientX - p.lx, e.clientY - p.ly);   // drag = pan while zoomed
      p.lx = e.clientX; p.ly = e.clientY;
    };
    this._onUp = (e) => {
      this._ptrs.delete(e.pointerId);
      if (this._ptrs.size < 2) this._pinch = null;
      const p = this._press;
      if (!p || e.pointerId !== p.id) return;
      this._press = null;
      if (p.moved || !this._interactive || !this._ok) return;
      const sq = this.squareAt(e.clientX, e.clientY);
      if (sq && typeof this.onSquareTap === 'function') {
        try { this.onSquareTap(sq); } catch (err) { console.error(err); }
      }
    };
    this._onCancel = (e) => {
      if (e && e.type === 'pointerleave' && this._ptrs.size > 1) return;   // captured multi-touch: wait for up/cancel
      if (e) this._ptrs.delete(e.pointerId);
      if (this._ptrs.size < 2) this._pinch = null;
      this._press = null;
    };
    this._onWheel = (e) => {
      e.preventDefault();
      const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      this._zoomAt(e.clientX, e.clientY, this._zoom * Math.exp(-step * (e.ctrlKey ? 0.01 : 0.0018)));
    };
    this._onCtx = (e) => e.preventDefault();
    c.addEventListener('wheel', this._onWheel, { passive: false });
    c.addEventListener('pointerdown', this._onDown);
    c.addEventListener('pointermove', this._onMove);
    c.addEventListener('pointerup', this._onUp);
    c.addEventListener('pointercancel', this._onCancel);
    c.addEventListener('pointerleave', this._onCancel);
    c.addEventListener('contextmenu', this._onCtx);
  }

  // ================================================================ zoom
  /** Current magnification, 1 (whole board) … MAX_ZOOM. */
  get zoom() { return this._zoom || 1; }

  /** Multiply the zoom by `factor` around the centre of the view (used by the +/− buttons). */
  zoomBy(factor, opts = {}) {
    if (!this._ok) return;
    const from = this._zoom, to = Math.max(1, Math.min(MAX_ZOOM, from * factor));
    if (this._zoomTween) { this._cancelTween(this._zoomTween); this._zoomTween = null; }
    if (Math.abs(to - from) < 1e-3) return;
    if (opts.animate === false || this._paused) { this._setZoom(to); return; }
    this._zoomTween = this._tween({
      duration: 220, ease: easeInOutCubic,
      update: (k) => this._setZoom(lerp(from, to, k)),
      done: () => { this._zoomTween = null; this._setZoom(to); },
    });
  }

  resetZoom(opts = {}) { this.zoomBy(1 / (this._zoom || 1), opts); }

  _setZoom(z) { this._zoom = z; this._applyView(); }

  /** Zoom to `z` keeping the scene point under the client position (x, y) where it is. */
  _zoomAt(x, y, z) {
    if (!this._ok || !this._w || !this._h) return;
    const rect = this.canvas.getBoundingClientRect();
    const sx = (x - rect.left) / rect.width - 0.5, sy = (y - rect.top) / rect.height - 0.5;
    const old = this._zoom;
    z = Math.max(1, Math.min(MAX_ZOOM, z));
    this._cx += sx / old - sx / z;
    this._cy += sy / old - sy / z;
    this._zoom = z;
    this._applyView();
  }

  _panBy(dx, dy) {
    if (!this._ok || this._zoom <= 1 || !this._w || !this._h) return;
    const rect = this.canvas.getBoundingClientRect();
    this._cx -= dx / (rect.width * this._zoom);
    this._cy -= dy / (rect.height * this._zoom);
    this._applyView();
  }

  _applyView() {
    const cam = this.camera, W = this._w, H = this._h;
    if (!cam || !W || !H) return;
    let z = this._zoom;
    if (!(z > 1.001)) {
      z = this._zoom = 1; this._cx = this._cy = 0.5;
      if (cam.view && cam.view.enabled) cam.clearViewOffset();
    } else {
      const half = 0.5 / z;   // keep the window inside the un-zoomed frame
      this._cx = Math.max(half, Math.min(1 - half, this._cx));
      this._cy = Math.max(half, Math.min(1 - half, this._cy));
      cam.setViewOffset(W, H, (this._cx - half) * W, (this._cy - half) * H, W / z, H / z);
    }
    this._invalidate();
    if (z !== this._zoomTold) {
      this._zoomTold = z;
      if (typeof this.onZoomChange === 'function') { try { this.onZoomChange(z); } catch (err) { console.error(err); } }
    }
  }

  /** Square under a client (CSS pixel) position, or null. Pieces win over the squares behind them. */
  squareAt(clientX, clientY) {
    if (!this._ok) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.camera.updateMatrixWorld();
    this.root.updateMatrixWorld();
    this._ray.setFromCamera(ndc, this.camera);
    const ray = this._ray.ray.clone().applyMatrix4(new THREE.Matrix4().copy(this.root.matrixWorld).invert());
    const o = ray.origin, d = ray.direction;
    let best = Infinity, bestSq = null;
    for (const obj of this._pieces.values()) {
      if (obj.dying) continue;
      const cx = obj.group.position.x, cz = obj.group.position.z;
      const H = this._heights[obj.type] + obj.raise + 0.04;
      const t = Math.min(
        rayCyl(o, d, cx, cz, 0.44, 0, H * 0.4),
        rayCyl(o, d, cx, cz, 0.28, 0, H),
      );
      if (t < best) { best = t; bestSq = obj.square; }
    }
    if (bestSq) return bestSq;
    if (Math.abs(d.y) < 1e-6) return null;
    const t = -o.y / d.y;
    if (t <= 0) return null;
    const x = o.x + d.x * t, z = o.z + d.z * t;
    const tol = 0.12;   // small tolerance just outside the playing area
    if (Math.abs(x) > 4 + tol || Math.abs(z) > 4 + tol) return null;
    return xzSq(Math.max(-3.999, Math.min(3.999, x)), Math.max(-3.999, Math.min(3.999, z)));
  }

  // ================================================================ render loop
  _invalidate() {
    this._dirty = true;
    this._schedule();
  }

  _schedule() {
    if (this._raf || this._paused || this._lost || this._disposed || !this._ok) return;
    this._raf = requestAnimationFrame(this._frame);
  }

  _frame = () => {
    this._raf = 0;
    if (this._paused || this._lost || this._disposed) return;
    if (this._tick(performance.now())) this._dirty = true;
    if (this._dirty) { this._dirty = false; this._render(); }
    if (this._tweens.length) this._schedule();
  };

  _render() {
    if (!this._ok || this._lost || this._paused || this._disposed) return;
    if (!this._w || !this._h) return;
    this.renderer.render(this.scene, this.camera);
  }

  // ---------------------------------------------------------------- tweens
  _tween({ duration, delay = 0, update, done, ease }) {
    const tw = { start: performance.now() + delay, duration: Math.max(1, duration), update, done, ease, finished: false, started: false };
    if (this._paused || this._disposed) {
      this._finishTween(tw);
      return tw;
    }
    this._tweens.push(tw);
    const ms = delay + duration + 80;
    const id = setTimeout(() => {
      this._watchdogs.delete(id);
      // rAF may be throttled (hidden tab): advance time-based tweens anyway
      if (!this._disposed && this._tweens.length) { if (this._tick(performance.now())) this._dirty = true; this._schedule(); }
    }, ms);
    this._watchdogs.add(id);
    this._invalidate();
    return tw;
  }

  _tweenP(opts) {
    return new Promise((resolve) => {
      const done = opts.done;
      this._tween({ ...opts, done: () => { if (done) done(); resolve(); } });
    });
  }

  _finishTween(tw) {
    if (tw.finished) return;
    tw.finished = true;
    try { tw.update(1, 1); } catch (e) { console.error(e); }
    if (tw.done) try { tw.done(); } catch (e) { console.error(e); }
  }

  _cancelTween(tw) {
    if (!tw || tw.finished) return;
    tw.finished = true;
    const i = this._tweens.indexOf(tw);
    if (i >= 0) this._tweens.splice(i, 1);
  }

  _tick(now) {
    if (!this._tweens.length) return false;
    let changed = false;
    const list = this._tweens.slice();
    for (const tw of list) {
      if (tw.finished) continue;
      if (now < tw.start) continue;
      const k = Math.min(1, (now - tw.start) / tw.duration);
      changed = true;
      if (k >= 1) {
        const i = this._tweens.indexOf(tw);
        if (i >= 0) this._tweens.splice(i, 1);
        this._finishTween(tw);
      } else {
        try { tw.update(tw.ease ? tw.ease(k) : k, k); } catch (e) { console.error(e); }
      }
    }
    return changed;
  }

  /** Complete every running animation instantly (keeps state consistent). */
  _finishAll() {
    let guard = 0;
    while (this._tweens.length && guard++ < 20) {
      const list = this._tweens;
      this._tweens = [];
      for (const tw of list) this._finishTween(tw);
    }
    this._dirty = true;
  }

  // ================================================================ camera framing
  _fit() {
    if (!this._w || !this._h) return;
    const cam = this.camera;
    const aspect = this._w / this._h;
    const e = ELEVATION;
    const F = new THREE.Vector3(0, -Math.sin(e), -Math.cos(e));   // forward
    const U = new THREE.Vector3(0, Math.cos(e), -Math.sin(e));    // up
    const a = this._angle, ca = Math.cos(a), sa = Math.sin(a);
    const ext = 4 + FRAME_W, topY = Math.max(...Object.values(this._heights)) + RAISE;
    const pts = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      pts.push([sx * ext, FRAME_TOP, sz * ext], [sx * ext, FRAME_BOTTOM, sz * ext], [sx * 3.5, topY, sz * 3.5]);
    }
    const P = pts.map(([x, y, z]) => new THREE.Vector3(x * ca + z * sa, y, -x * sa + z * ca));
    const mx = MARGIN + 6 / this._w, my = MARGIN + 6 / this._h;
    const zc = P.map((p) => p.dot(F) + CAM_DIST);
    const yc = P.map((p) => p.dot(U));
    // horizontal requirement
    let t = 0;
    P.forEach((p, i) => { t = Math.max(t, Math.abs(p.x) / (zc[i] * aspect * (1 - mx))); });
    // vertical requirement (with free vertical camera shift u)
    let tv = 0;
    for (let i = 0; i < P.length; i++) for (let j = 0; j < P.length; j++) {
      tv = Math.max(tv, (yc[i] - yc[j]) / (zc[i] + zc[j]));
    }
    t = Math.max(t, tv / (1 - my));
    const t2 = t * (1 - my);
    let lo = -Infinity, hi = Infinity;
    P.forEach((p, i) => { lo = Math.max(lo, yc[i] - t2 * zc[i]); hi = Math.min(hi, yc[i] + t2 * zc[i]); });
    const u = (lo + hi) / 2;
    const pos = F.clone().multiplyScalar(-CAM_DIST).addScaledVector(U, u);
    cam.position.copy(pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(pos.clone().add(F));
    cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(t));
    cam.aspect = aspect;
    cam.near = Math.max(0.5, Math.min(...zc) - 3);
    cam.far = Math.max(...zc) + 8;
    cam.updateProjectionMatrix();
    if (this._zoom > 1) this._applyView();   // the view offset is in pixels: refresh it after a resize
  }

  // ================================================================ orientation
  _setAngle(a) {
    this._angle = a;
    if (this.root) this.root.rotation.y = a;
    if (this._labels) {
      const ca = Math.cos(a), sa = Math.sin(a);
      for (const m of this._labels) {
        m.rotation.y = -a;   // labels stay upright for the viewer
        // hide the rail farthest from the viewer (it is hidden behind the pieces anyway)
        m.visible = -m.position.x * sa + m.position.z * ca > -4;
      }
    }
    this._fit();
  }

  setOrientation(color, opts = {}) {
    if (!this._ok) return;
    const target = color === 'b' ? Math.PI : 0;
    this._orientation = color === 'b' ? 'b' : 'w';
    if (this._orientTween) { this._cancelTween(this._orientTween); this._orientTween = null; }
    const from = this._angle;
    let to = target;
    // rotate the short way (or clockwise when exactly opposite)
    let diff = ((to - from) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
    if (Math.abs(Math.abs(diff) - Math.PI) < 1e-6) diff = Math.PI;
    to = from + diff;
    if (Math.abs(diff) < 1e-6) return;
    if (!opts.animate || this._paused) {
      this._setAngle(target);
      this._invalidate();
      return;
    }
    this._orientTween = this._tween({
      duration: 950, ease: easeInOutCubic,
      update: (k) => this._setAngle(lerp(from, to, k)),
      done: () => { this._setAngle(target); this._orientTween = null; },
    });
  }

  // ================================================================ pieces
  _createPiece(type, color, sq) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(this._geo[type], this._mat[color]);
    body.castShadow = true;
    body.receiveShadow = false;   // avoids self-shadow acne; the board receives
    if (type === 'n') body.rotation.y = KNIGHT_YAW[color];
    g.add(body);
    const contact = new THREE.Mesh(this._planeGeo, this._om.contact);
    const cs = this._radii[type] * 2.45;
    contact.scale.set(cs, 1, cs);
    contact.position.y = 0.004;
    contact.renderOrder = 5;
    g.add(contact);
    const [x, z] = sqXZ(sq);
    g.position.set(x, 0, z);
    this.piecesGroup.add(g);
    return { type, color, square: sq, group: g, body, contact, raise: 0, lift: 0, raiseTween: null, fade: null, dying: false };
  }

  _applyY(obj) { obj.body.position.y = obj.raise + obj.lift; }

  _removePiece(obj) {
    this._restoreMats(obj);
    this.piecesGroup.remove(obj.group);
    if (this._raised === obj) this._raised = null;
  }

  // per-piece material clones so a single piece can fade
  _fadeable(obj) {
    if (obj.fade) return obj.fade;
    const bm = withRim(obj.body.material.clone(), obj.color); bm.transparent = true;
    const cm = obj.contact.material.clone();
    obj.body.material = bm; obj.contact.material = cm;
    obj.body.renderOrder = 10;
    obj.fade = { bm, cm, cBase: this._om.contact.opacity };
    return obj.fade;
  }
  _setOpacity(obj, a) {
    const f = this._fadeable(obj);
    f.bm.opacity = a; f.cm.opacity = f.cBase * a;
    f.bm.depthWrite = a > 0.98;
  }
  _restoreMats(obj) {
    if (!obj.fade) return;
    obj.body.material = this._mat[obj.color];
    obj.contact.material = this._om.contact;
    obj.body.renderOrder = 0;
    obj.fade.bm.dispose(); obj.fade.cm.dispose();
    obj.fade = null;
  }

  _setRaise(obj, target, ms = 170) {
    if (!obj) return;
    if (obj.raiseTween) { this._cancelTween(obj.raiseTween); obj.raiseTween = null; }
    if (Math.abs(obj.raise - target) < 1e-4) return;
    if (this._paused) { obj.raise = target; this._applyY(obj); return; }
    const from = obj.raise;
    obj.raiseTween = this._tween({
      duration: ms, ease: easeOutCubic,
      update: (k) => { obj.raise = lerp(from, target, k); this._applyY(obj); },
      done: () => { obj.raiseTween = null; },
    });
  }

  _fadeOut(obj, { delay = 0, duration = 260, sink = 0.08, rise = 0 } = {}) {
    obj.dying = true;
    const s0 = obj.group.scale.x, y0 = obj.group.position.y;
    return this._tweenP({
      delay, duration, ease: easeInCubic,
      update: (k) => {
        this._setOpacity(obj, 1 - k);
        obj.group.scale.setScalar(s0 * (1 - 0.4 * k));
        obj.group.position.y = y0 - sink * k + rise * k;
      },
      done: () => this._removePiece(obj),
    });
  }

  _fadeIn(obj, { delay = 0, duration = 300, pop = false } = {}) {
    this._setOpacity(obj, 0);
    obj.group.scale.setScalar(pop ? 0.2 : 0.75);
    return this._tweenP({
      delay, duration, ease: pop ? easeOutBack : easeOutCubic,
      update: (k, raw) => {
        this._setOpacity(obj, Math.min(1, raw * 1.8));
        obj.group.scale.setScalar(pop ? lerp(0.2, 1, k) : lerp(0.75, 1, k));
        if (pop) obj.group.rotation.y = (1 - easeOutCubic(raw)) * Math.PI;
      },
      done: () => { obj.group.scale.setScalar(1); obj.group.rotation.y = 0; this._restoreMats(obj); },
    });
  }

  _slide(obj, toSq, { duration, lift, delay = 0, ease = easeInOutCubic }) {
    const x0 = obj.group.position.x, z0 = obj.group.position.z;
    const [x1, z1] = sqXZ(toSq);
    return this._tweenP({
      delay, duration, ease,
      update: (k, raw) => {
        obj.group.position.x = lerp(x0, x1, k);
        obj.group.position.z = lerp(z0, z1, k);
        obj.lift = lift * Math.sin(Math.PI * Math.min(1, raw * 0.5 + k * 0.5));
        this._applyY(obj);
      },
      done: () => { obj.group.position.set(x1, 0, z1); obj.lift = 0; this._applyY(obj); },
    });
  }

  /**
   * Reconcile meshes with a position.
   * @param board Chess.board() (8 rows, rank 8 first) — a FEN string is accepted too.
   */
  setPosition(board, opts = {}) {
    if (!this._ok) return;
    const want = parseBoard(board);
    this._finishAll();
    const animate = !!opts.animate && !this._paused;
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
      const [x1, z1] = sqXZ(sq);
      for (const o of old.values()) {
        if (o.type === pc.type && o.color === pc.color) {
          const [x0, z0] = sqXZ(o.square);
          pairs.push({ sq, o, d: Math.hypot(x1 - x0, z1 - z0) });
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
    for (const m of moves) {
      const o = m.o;
      if (o.raiseTween) this._cancelTween(o.raiseTween);
      o.raise = 0; o.lift = 0; this._applyY(o);
      o.square = m.sq;
      next.set(m.sq, o);
      if (animate) this._slide(o, m.sq, { duration: Math.min(520, 300 + m.d * 30), lift: 0.12 });
      else { const [x, z] = sqXZ(m.sq); o.group.position.set(x, 0, z); }
    }
    for (const o of old.values()) {
      if (animate) this._fadeOut(o, { duration: 260 });
      else this._removePiece(o);
    }
    for (const [sq, pc] of want) {
      const o = this._createPiece(pc.type, pc.color, sq);
      next.set(sq, o);
      if (animate) this._fadeIn(o, { delay: 120, duration: 320 });
    }
    this._pieces = next;
    if (this._raised && !this._raised.group.parent) this._raised = null;
    this._applyRaise(true);
    this._invalidate();
  }

  /** Animate a move (see SPEC Move). Resolves when finished. */
  animateMove(move) {
    if (!this._ok || !move || !isSq(move.from) || !isSq(move.to)) return Promise.resolve();
    this._finishAll();
    const p = this._pieces.get(move.from);
    if (!p) return Promise.resolve();
    const animate = !this._paused;
    const jobs = [];
    const [fx, fz] = sqXZ(move.from), [tx, tz] = sqXZ(move.to);
    const dist = Math.hypot(tx - fx, tz - fz);
    const knight = p.type === 'n';
    const dur = knight ? 380 : Math.round(Math.min(400, 250 + dist * 28));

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

    // promotion target
    const promoType = typeof move.promotion === 'string' && 'qrbn'.includes(move.promotion) ? move.promotion : null;
    let promo = null;
    if (promoType) {
      promo = this._createPiece(promoType, p.color, move.to);
      promo.group.visible = false;
      this._pieces.set(move.to, promo);
      p.dying = true;
    } else {
      p.square = move.to;
      this._pieces.set(move.to, p);
    }
    if (rook) { rook.square = move.rookTo; this._pieces.set(move.rookTo, rook); }
    if (this._raised === p) this._raised = null;

    if (!animate) {
      const [x, z] = sqXZ(move.to);
      p.group.position.set(x, 0, z); p.raise = 0; p.lift = 0; this._applyY(p);
      victims.forEach((v) => this._removePiece(v));
      if (rook) { const [rx, rz] = sqXZ(move.rookTo); rook.group.position.set(rx, 0, rz); }
      if (promo) { this._removePiece(p); promo.group.visible = true; }
      this._applyRaise(true);
      this._invalidate();
      return Promise.resolve();
    }

    // the moving piece drops any "selected" raise while travelling
    if (p.raiseTween) { this._cancelTween(p.raiseTween); p.raiseTween = null; }
    if (p.raise > 0) {
      const r0 = p.raise;
      this._tween({ duration: dur, ease: easeInOutCubic, update: (k) => { p.raise = lerp(r0, 0, k); this._applyY(p); } });
    }
    const lift = knight ? 0.62 : Math.min(0.2, 0.08 + dist * 0.02);
    jobs.push(this._slide(p, move.to, { duration: dur, lift, ease: knight ? easeInOutCubic : easeInOutCubic }));
    for (const v of victims) jobs.push(this._fadeOut(v, { delay: dur * 0.55, duration: 260, sink: 0.12 }));
    if (rook) {
      jobs.push(this._slide(rook, move.rookTo, { duration: dur + 40, lift: 0.5, delay: 30 }));
    }
    if (promo) {
      const at = dur - 30;
      jobs.push(this._fadeOut(p, { delay: at, duration: 200, sink: 0, rise: 0.05 }));
      this._tween({ delay: at, duration: 1, update: () => { promo.group.visible = true; this._setOpacity(promo, 0); promo.group.scale.setScalar(0.2); } });
      jobs.push(this._fadeIn(promo, { delay: at, duration: 420, pop: true }));
      jobs.push(this._flash(move.to, at));
    }
    return Promise.all(jobs).then(() => { this._applyRaise(false); });
  }

  _flash(sq, delay) {
    const m = new THREE.Mesh(this._planeGeo, this._om.flash.clone());
    const [x, z] = sqXZ(sq);
    m.position.set(x, 0.012, z);
    m.renderOrder = 7;
    m.scale.setScalar(0.5);
    m.visible = false;
    this.overlayGroup.add(m);
    return this._tweenP({
      delay, duration: 520, ease: easeOutCubic,
      update: (k) => { m.visible = true; m.scale.setScalar(lerp(0.5, 1.7, k)); m.material.opacity = 1 - k; },
      done: () => { this.overlayGroup.remove(m); m.material.dispose(); },
    });
  }

  // ================================================================ highlights
  setHighlights(h = {}) {
    if (!this._ok) return;
    this._hl = h || {};
    for (const m of this._overlays) {
      this.overlayGroup.remove(m);
      if (m.userData.ownGeo) m.geometry.dispose();
    }
    this._overlays = [];
    const add = (sq, mat, { y = 0.006, scale = 1, order = 1 } = {}) => {
      if (!isSq(sq)) return null;
      const m = new THREE.Mesh(this._planeGeo, mat);
      const [x, z] = sqXZ(sq);
      m.position.set(x, y, z);
      m.scale.set(scale, 1, scale);
      m.renderOrder = order;
      this.overlayGroup.add(m);
      this._overlays.push(m);
      return m;
    };
    const H = this._hl;
    if (Array.isArray(H.lastMove)) H.lastMove.forEach((sq) => add(sq, this._om.last, { y: 0.004, order: 1 }));
    if (Array.isArray(H.hint) && isSq(H.hint[0]) && isSq(H.hint[1])) {
      add(H.hint[0], this._om.hintFill, { y: 0.005, order: 2 });
      add(H.hint[1], this._om.hintFill, { y: 0.005, order: 2 });
      const a = this._arrow(H.hint[0], H.hint[1]);
      a.renderOrder = 6;
      this.overlayGroup.add(a);
      this._overlays.push(a);
    }
    if (isSq(H.selected)) {
      add(H.selected, this._om.selFill, { y: 0.006, order: 3 });
      add(H.selected, this._om.selEdge, { y: 0.007, order: 3 });
    }
    if (Array.isArray(H.threatened)) H.threatened.forEach((sq) => add(sq, this._om.warn, { y: 0.007, scale: 1.0, order: 4 }));
    if (isSq(H.check)) {
      add(H.check, this._om.check, { y: 0.008, scale: 1.45, order: 4 });
      add(H.check, this._om.checkRing, { y: 0.009, scale: 0.98, order: 4 });
    }
    if (Array.isArray(H.legal)) {
      for (const l of H.legal) {
        if (!l || !isSq(l.to)) continue;
        const occupied = this._pieces.has(l.to);
        if (l.capture || occupied) add(l.to, this._om.ring, { y: 0.01, order: 6 });
        else add(l.to, this._om.dot, { y: 0.01, scale: 0.5, order: 6 });
      }
    }
    this._applyRaise(false);
    this._invalidate();
  }

  _applyRaise(instant) {
    const sel = this._hl && isSq(this._hl.selected) ? this._pieces.get(this._hl.selected) : null;
    const target = sel && !sel.dying ? sel : null;
    if (this._raised && this._raised !== target) {
      if (instant) { this._raised.raise = 0; this._applyY(this._raised); } else this._setRaise(this._raised, 0);
    }
    if (target) {
      if (instant) { target.raise = RAISE; this._applyY(target); } else this._setRaise(target, RAISE);
    }
    this._raised = target;
  }

  _arrow(fromSq, toSq) {
    const [x0, z0] = sqXZ(fromSq), [x1, z1] = sqXZ(toSq);
    // shape coords: (x, -z) so that rotateX(-90°) maps back to (x, 0, z)
    const ax = x0, ay = -z0, bx = x1, by = -z1;
    const L = Math.hypot(bx - ax, by - ay) || 1;
    const ux = (bx - ax) / L, uy = (by - ay) / L, vx = -uy, vy = ux;
    const sw = 0.085, hw = 0.25, hl = 0.40;
    const s0 = 0.30, tip = L + 0.05;      // start just outside the piece, tip slightly past centre
    const P = (along, side) => [ax + ux * along + vx * side, ay + uy * along + vy * side];
    const sh = new THREE.Shape();
    const pts = [P(s0, -sw), P(tip - hl, -sw), P(tip - hl, -hw), P(tip, 0), P(tip - hl, hw), P(tip - hl, sw), P(s0, sw)];
    sh.moveTo(...pts[0]);
    for (let i = 1; i < pts.length; i++) sh.lineTo(...pts[i]);
    sh.lineTo(...pts[0]);
    const g = new THREE.ShapeGeometry(sh);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, this._om.hintArrow);
    m.position.y = 0.012;
    m.userData.ownGeo = true;
    return m;
  }

  // ================================================================ misc public
  setInteractive(enabled) {
    this._interactive = !!enabled;
    if (!this._interactive) this._press = null;
    if (this.canvas) this.canvas.style.cursor = this._interactive ? 'pointer' : 'default';
  }

  resize() {
    if (!this._ok || this._disposed) return;
    const w = Math.round(this.container.clientWidth), h = Math.round(this.container.clientHeight);
    if (!w || !h) return;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / (w * h))));
    if (w === this._w && h === this._h && dpr === this._dpr) return;
    this._w = w; this._h = h; this._dpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this._fit();
    this._dirty = false;
    // render synchronously: setSize cleared the canvas and we want no blank frame
    this._render();
    if (this._tweens.length) this._schedule();
  }

  setPaused(paused) {
    if (!this._ok) return;
    paused = !!paused;
    if (paused === this._paused) return;
    if (paused) {
      this._finishAll();
      this._paused = true;
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = 0;
    } else {
      this._paused = false;
      this.resize();
      this._invalidate();
    }
  }

  dispose() {
    if (this._disposed) return;
    if (this._ok) this._finishAll();
    this._disposed = true;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._watchdogs.forEach((id) => clearTimeout(id));
    this._watchdogs.clear();
    if (this._ro) this._ro.disconnect();
    if (this._onWinResize) window.removeEventListener('resize', this._onWinResize);
    const c = this.canvas;
    if (c) {
      c.removeEventListener('wheel', this._onWheel);
      c.removeEventListener('pointerdown', this._onDown);
      c.removeEventListener('pointermove', this._onMove);
      c.removeEventListener('pointerup', this._onUp);
      c.removeEventListener('pointercancel', this._onCancel);
      c.removeEventListener('pointerleave', this._onCancel);
      c.removeEventListener('contextmenu', this._onCtx);
    }
    if (!this._ok) return;
    for (const o of this._pieces.values()) this._restoreMats(o);
    for (const m of this._overlays) if (m.userData.ownGeo) m.geometry.dispose();
    this._disposables.forEach((d) => { try { d.dispose(); } catch (e) { /* ignore */ } });
    this._disposables.clear();
    if (this._envRT) this._envRT.dispose();
    this.scene.environment = null;
    this._lights.forEach((l) => l.shadow && l.shadow.map && l.shadow.map.dispose());
    if (c) {
      c.removeEventListener('webglcontextrestored', this._onRestored);
      // keep the 'lost' listener so forceContextLoss() does not log an unhandled loss
    }
    this.renderer.dispose();
    try { this.renderer.forceContextLoss(); } catch (e) { /* ignore */ }
    if (c && c.parentNode) c.parentNode.removeChild(c);
    this._pieces.clear();
    this.piecesGroup.clear();
    this.onSquareTap = null;
    this._ok = false;   // every public method is a no-op from now on
  }
}

// ------------------------------------------------------------------ helpers
function withRim(mat, side) {
  const r = RIM[side];
  const color = new THREE.Color(r.color);
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRimColor = { value: color };
    sh.uniforms.uRim = { value: new THREE.Vector2(r.strength, r.power) };
    sh.uniforms.uAccent = { value: new THREE.Color(ACCENT[side]) };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;\nuniform vec2 uRim;\nuniform vec3 uAccent;')
      // gilded details: vertices flagged with a pure red vertex colour (see pieces3d.js)
      .replace('#include <color_fragment>',
        '#ifdef USE_COLOR\n' +
        'float sumiAcc = step(0.2, vColor.r - vColor.b);\n' +
        'diffuseColor.rgb = mix(diffuseColor.rgb * vColor.rgb, uAccent * vColor.r, sumiAcc);\n' +
        '#endif')
      .replace('#include <opaque_fragment>',
        'float rimF = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), uRim.y);\n' +
        'outgoingLight = mix(outgoingLight, uRimColor, uRim.x * rimF);\n#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => 'sumi-rim-' + side;
  return mat;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
}

// ray vs. vertical capped cylinder; returns entry distance or Infinity
function rayCyl(o, d, cx, cz, R, y0, y1) {
  const ox = o.x - cx, oz = o.z - cz;
  const a = d.x * d.x + d.z * d.z, b = 2 * (ox * d.x + oz * d.z), c = ox * ox + oz * oz - R * R;
  let t0, t1;
  if (a < 1e-12) {
    if (c > 0) return Infinity;
    t0 = -Infinity; t1 = Infinity;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return Infinity;
    const sq = Math.sqrt(disc);
    t0 = (-b - sq) / (2 * a); t1 = (-b + sq) / (2 * a);
  }
  let ty0, ty1;
  if (Math.abs(d.y) < 1e-12) {
    if (o.y < y0 || o.y > y1) return Infinity;
    ty0 = -Infinity; ty1 = Infinity;
  } else {
    ty0 = (y0 - o.y) / d.y; ty1 = (y1 - o.y) / d.y;
    if (ty0 > ty1) { const s = ty0; ty0 = ty1; ty1 = s; }
  }
  const tmin = Math.max(t0, ty0), tmax = Math.min(t1, ty1);
  if (tmin > tmax || tmax < 0) return Infinity;
  return Math.max(0, tmin);
}

const FEN_PIECES = 'pnbrqk';
function parseBoard(board) {
  const out = new Map();
  if (typeof board === 'string') {
    const rows = board.trim().split(/\s+/)[0].split('/');
    if (rows.length !== 8) return out;
    rows.forEach((row, ri) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) { f += +ch; continue; }
        const t = ch.toLowerCase();
        if (FEN_PIECES.includes(t) && f < 8) out.set(String.fromCharCode(97 + f) + (8 - ri), { type: t, color: ch === t ? 'b' : 'w' });
        f++;
      }
    });
    return out;
  }
  if (!Array.isArray(board)) return out;
  board.forEach((row, ri) => {
    if (!Array.isArray(row)) return;
    row.forEach((cell, fi) => {
      if (!cell || !FEN_PIECES.includes(cell.type) || (cell.color !== 'w' && cell.color !== 'b')) return;
      const sq = isSq(cell.square) ? cell.square : String.fromCharCode(97 + fi) + (8 - ri);
      out.set(sq, { type: cell.type, color: cell.color });
    });
  });
  return out;
}
