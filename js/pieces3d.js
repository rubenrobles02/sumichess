// SumiChess — procedural Staunton-style chess piece geometry (Three.js).
// Units: one board square = 1. Pieces stand on y = 0, centred on the origin.
// Every geometry carries position, normal and a `color` attribute (used as baked
// ambient-occlusion / detail darkening, multiplied with the material colour).
import * as THREE from '../vendor/three/three.module.min.js';

const SEG = 40; // radial segments of turned (lathe) parts
const SCALE_XZ = 1.2, SCALE_Y = 1.1; // final size relative to the profiles below

// ---------------------------------------------------------------- profile helper
class Profile {
  constructor() { this.p = []; }
  to(r, y) { this.p.push([r, y]); return this; }
  last() { return this.p[this.p.length - 1]; }
  // quadratic bezier from the last point via (cr,cy) to (r,y)
  q(cr, cy, r, y, n = 6) {
    const [r0, y0] = this.last();
    for (let i = 1; i <= n; i++) {
      const t = i / n, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
      this.p.push([a * r0 + b * cr + c * r, a * y0 + b * cy + c * y]);
    }
    return this;
  }
  // cubic bezier
  c(c1r, c1y, c2r, c2y, r, y, n = 12) {
    const [r0, y0] = this.last();
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      this.p.push([a * r0 + b * c1r + c * c2r + d * r, a * y0 + b * c1y + c * c2y + d * y]);
    }
    return this;
  }
  // arc of a sphere centred on the axis at height cy; angles measured from +y
  arc(cy, rad, a0, a1, n = 14) {
    for (let i = 0; i <= n; i++) {
      const a = a0 + (a1 - a0) * (i / n);
      this.p.push([rad * Math.sin(a), cy + rad * Math.cos(a)]);
    }
    return this;
  }
  lathe(segments = SEG, phiStart = Math.PI) {
    const pts = this.p.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
    return new THREE.LatheGeometry(pts, segments, phiStart);
  }
}

// Classic weighted base: rounded foot, bead, then the caller continues upwards.
function base(R) {
  return new Profile()
    .to(0, 0).to(R * 0.94, 0)
    .q(R, 0, R, 0.022, 3).to(R, 0.038)
    .q(R, 0.064, R * 0.92, 0.068, 4)
    .to(R * 0.84, 0.072)
    .q(R * 0.775, 0.078, R * 0.78, 0.094, 4)
    .q(R * 0.785, 0.11, R * 0.70, 0.114, 4);
}

// ---------------------------------------------------------------- geometry utils
function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// Merge vertices by position (for extrusions) and compute smooth normals.
function smoothIndexed(geom) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  const pos = g.attributes.position;
  const map = new Map();
  const outPos = [];
  const index = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${Math.round(x * 1e4)}_${Math.round(y * 1e4)}_${Math.round(z * 1e4)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = outPos.length / 3;
      map.set(key, id);
      outPos.push(x, y, z);
    }
    index.push(id);
  }
  // drop degenerate triangles produced by merging
  const clean = [];
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    if (a !== b && b !== c && a !== c) clean.push(a, b, c);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setIndex(clean);
  if (g !== geom) g.dispose();
  geom.dispose();
  return out;
}

// Average normals across the lathe seam (first/last meridian share positions).
function fixLatheSeam(geom, nPoints, segments) {
  const n = geom.attributes.normal;
  for (let j = 0; j < nPoints; j++) {
    const a = j, b = segments * nPoints + j;
    const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b);
    const l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l);
    n.setXYZ(b, x / l, y / l, z / l);
  }
  n.needsUpdate = true;
}

// Add a per-vertex colour attribute: fn(x,y,z) -> brightness multiplier.
function shade(geom, fn) {
  const pos = geom.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const v = fn ? fn(pos.getX(i), pos.getY(i), pos.getZ(i)) : 1;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
  }
  geom.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geom;
}

// Merge geometries keeping position / normal / color only; output is indexed.
function merge(parts) {
  let vCount = 0, iCount = 0;
  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.color) shade(g, footAO);
    vCount += g.attributes.position.count;
    iCount += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const col = new Float32Array(vCount * 3);
  const idx = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let vo = 0, io = 0;
  for (const g of parts) {
    const p = g.attributes.position, n = g.attributes.normal, c = g.attributes.color;
    for (let i = 0; i < p.count; i++) {
      pos[(vo + i) * 3] = p.getX(i); pos[(vo + i) * 3 + 1] = p.getY(i); pos[(vo + i) * 3 + 2] = p.getZ(i);
      nor[(vo + i) * 3] = n.getX(i); nor[(vo + i) * 3 + 1] = n.getY(i); nor[(vo + i) * 3 + 2] = n.getZ(i);
      col[(vo + i) * 3] = c.getX(i); col[(vo + i) * 3 + 1] = c.getY(i); col[(vo + i) * 3 + 2] = c.getZ(i);
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.getX(i) + vo;
      io += g.index.count;
    } else {
      for (let i = 0; i < p.count; i++) idx[io + i] = vo + i;
      io += p.count;
    }
    vo += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

// Baked contact darkening near the foot of each piece.
const footAO = (x, y) => 0.62 + 0.38 * smoothstep(0.0, 0.07, y);

// ---------------------------------------------------------------- pieces
// Readability from the tilted top view comes first: every piece has one large,
// unmistakable feature, and the royal / clerical ones carry a gilded accent
// (king = gold cross, queen = ring of gold pearls, bishop = slashed mitre + gold tip).
// Accent vertices are flagged with a pure red vertex colour (r = brightness, g = b = 0);
// the piece shader in board3d.js paints them with the accent colour.
function gild(geom, k = 1) {
  const n = geom.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col[i * 3] = k;
  geom.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geom;
}

function pawn() {
  const P = base(0.262)
    .c(0.135, 0.115, 0.10, 0.18, 0.084, 0.262, 10)
    .to(0.09, 0.268)
    .q(0.156, 0.268, 0.16, 0.285, 4)
    .q(0.16, 0.304, 0.105, 0.308, 4)
    .to(0.078, 0.312);
  const R = 0.128, cy = 0.412;
  P.arc(cy, R, Math.PI - Math.asin(0.078 / R), 0, 16);
  return merge([shade(P.lathe(), footAO)]);
}

function rook() {
  const P = base(0.30)
    .c(0.205, 0.13, 0.19, 0.2, 0.186, 0.30, 8)
    .to(0.188, 0.395)
    .q(0.192, 0.44, 0.23, 0.458, 5)
    .q(0.266, 0.468, 0.266, 0.496, 4)
    .to(0.266, 0.556)
    .q(0.266, 0.57, 0.252, 0.57, 3)
    .to(0.176, 0.57)
    .to(0.168, 0.525)
    .to(0, 0.525);
  // the hollow of the tower is dark, so the battlements read as a ring from above
  const parts = [shade(P.lathe(), (x, y, z) => (y > 0.5 && Math.hypot(x, z) < 0.172 ? 0.3 : footAO(x, y)))];
  // crenellations: 5 chunky merlons (annular sectors) with wide gaps
  const N = 5, gap = THREE.MathUtils.degToRad(31), span = (Math.PI * 2) / N - gap;
  for (let i = 0; i < N; i++) {
    const a0 = i * (Math.PI * 2 / N) + gap / 2 + Math.PI / 2 - Math.PI / N, a1 = a0 + span;
    const ro = 0.254, ri = 0.176;
    const s = new THREE.Shape();
    s.moveTo(Math.cos(a0) * ri, Math.sin(a0) * ri);
    s.lineTo(Math.cos(a0) * ro, Math.sin(a0) * ro);
    s.absarc(0, 0, ro, a0, a1, false);
    s.lineTo(Math.cos(a1) * ri, Math.sin(a1) * ri);
    s.absarc(0, 0, ri, a1, a0, true);
    let g = new THREE.ExtrudeGeometry(s, {
      depth: 0.1, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01,
      bevelSegments: 2, curveSegments: 5,
    });
    g.deleteAttribute('uv');
    g = smoothIndexed(g);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0.552, 0);
    g.computeVertexNormals();
    parts.push(shade(g));
  }
  return merge(parts);
}

function knight() {
  const P = base(0.30)
    .q(0.17, 0.118, 0.17, 0.135, 3)
    .q(0.12, 0.152, 0, 0.152, 3);
  const parts = [shade(P.lathe(), footAO)];

  // horse-head silhouette (x = towards the nose, y = up)
  const s = new THREE.Shape();
  s.moveTo(-0.20, 0.10);
  s.lineTo(0.17, 0.10);
  s.bezierCurveTo(0.20, 0.20, 0.17, 0.30, 0.09, 0.38);       // chest → front of the neck
  s.bezierCurveTo(0.06, 0.415, 0.068, 0.455, 0.11, 0.455);   // throat notch → cheek
  s.bezierCurveTo(0.17, 0.448, 0.24, 0.43, 0.288, 0.442);    // jaw → chin
  s.bezierCurveTo(0.31, 0.448, 0.316, 0.462, 0.305, 0.47);
  s.lineTo(0.262, 0.48);                                     // mouth
  s.lineTo(0.31, 0.49);
  s.bezierCurveTo(0.335, 0.512, 0.332, 0.552, 0.298, 0.568); // muzzle / nose
  s.bezierCurveTo(0.24, 0.60, 0.17, 0.66, 0.118, 0.735);     // face
  s.bezierCurveTo(0.098, 0.765, 0.088, 0.79, 0.078, 0.80);   // forehead
  s.lineTo(0.036, 0.882);                                    // ear tip
  s.bezierCurveTo(0.012, 0.835, -0.01, 0.80, -0.042, 0.785); // back of the ear
  s.bezierCurveTo(-0.16, 0.73, -0.236, 0.60, -0.242, 0.45);  // crest
  s.bezierCurveTo(-0.247, 0.30, -0.226, 0.18, -0.20, 0.10);  // mane
  const depth = 0.13, bt = 0.055;
  let g = new THREE.ExtrudeGeometry(s, {
    depth, steps: 4, bevelEnabled: true, bevelThickness: bt, bevelSize: 0.034,
    bevelSegments: 5, curveSegments: 12,
  });
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = smoothIndexed(g);
  g.translate(0, 0, -depth / 2);
  const half = depth / 2 + bt;
  // Linear taper keeps the carved flanks planar (clean shading): broad jowls and
  // neck at the back, narrow muzzle at the front, slimmer towards the ears.
  const taper = (x, y) => 1.06 - 0.8 * x - 0.35 * y;
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    let z = pos.getZ(i) * taper(x, y);
    // split the ears: a dip along the centre line at the top
    const dy = -0.06 * smoothstep(0.78, 0.87, y) * Math.exp(-(z * z) / (0.022 * 0.022)) * smoothstep(-0.05, 0.02, x);
    pos.setXYZ(i, x, y + dy, z);
  }
  g.computeVertexNormals();
  parts.push(shade(g, (x, y, z) => {
    let v = 1;
    if (x > 0.255 && y > 0.465 && y < 0.495) v *= 0.45;                     // mouth line
    if (y > 0.80 && Math.abs(z) < 0.02) v *= 0.65;                          // between the ears
    v *= 0.78 + 0.22 * smoothstep(0.10, 0.2, y);                           // contact darkening
    return v;
  }));
  // eyes and nostrils (dark inlays)
  for (const sz of [-1, 1]) {
    const e = new THREE.SphereGeometry(0.03, 12, 8);
    e.scale(1.15, 0.85, 0.5);
    e.translate(0.135, 0.665, sz * (half * taper(0.135, 0.665) - 0.006));
    parts.push(shade(e, () => 0.1));
    const n = new THREE.SphereGeometry(0.018, 10, 6);
    n.scale(1, 0.8, 0.5);
    n.translate(0.29, 0.535, sz * (half * taper(0.29, 0.535) - 0.004));
    parts.push(shade(n, () => 0.2));
  }
  return merge(parts);
}

function bishop() {
  const P = base(0.30)
    .c(0.16, 0.13, 0.105, 0.24, 0.088, 0.40, 12)
    .to(0.094, 0.425)
    .q(0.172, 0.427, 0.178, 0.447, 4)
    .q(0.18, 0.468, 0.12, 0.472, 4)
    .to(0.084, 0.478)
    .q(0.07, 0.488, 0.074, 0.50, 3)
    .to(0, 0.50);
  const parts = [shade(P.lathe(), footAO)];

  // tall mitre, finely sampled so the slash can be carved into it
  const M = new Profile().to(0, 0.494).to(0.074, 0.497)
    .c(0.215, 0.53, 0.205, 0.69, 0.03, 0.835, 44)
    .to(0, 0.838);
  const segs = 64;
  const mitre = M.lathe(segs, -Math.PI / 2);
  const mp = mitre.attributes.position;
  // The slash is a dark groove along a plane tilted 45° that runs all the way round,
  // so it shows from the front, from the back and from above.
  const n = new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0), c = new THREE.Vector3(0, 0.70, 0), v = new THREE.Vector3();
  const w = 0.034, darken = new Float32Array(mp.count).fill(1);
  for (let i = 0; i < mp.count; i++) {
    v.fromBufferAttribute(mp, i);
    const d = n.dot(v.clone().sub(c));
    if (Math.abs(d) < w) {
      const f = 1 - (d / w) * (d / w);
      const k = 1 - 0.42 * f;
      mp.setXYZ(i, v.x * k, v.y, v.z * k);
      darken[i] = 1 - 0.9 * f;
    }
  }
  mitre.computeVertexNormals();
  fixLatheSeam(mitre, M.p.length, segs);
  shade(mitre, null);
  const mc = mitre.attributes.color;
  for (let i = 0; i < mc.count; i++) mc.setXYZ(i, darken[i], darken[i], darken[i]);
  parts.push(mitre);

  // gilded finial ball
  const F = new Profile().to(0, 0.826).to(0.024, 0.828);
  const fr = 0.054, fc = 0.876;
  F.arc(fc, fr, Math.PI - Math.asin(0.024 / fr), 0, 12);
  parts.push(gild(F.lathe(32)));
  return merge(parts);
}

function queen() {
  const P = base(0.315)
    .c(0.17, 0.14, 0.118, 0.27, 0.10, 0.47, 12)
    .to(0.106, 0.50)
    .q(0.19, 0.502, 0.195, 0.524, 4)
    .q(0.197, 0.546, 0.13, 0.552, 4)
    .to(0.098, 0.558)
    .q(0.084, 0.57, 0.09, 0.585, 3)
    .c(0.11, 0.655, 0.19, 0.715, 0.236, 0.776, 10)
    .q(0.247, 0.793, 0.225, 0.80, 3)
    .to(0.17, 0.806)
    .q(0.15, 0.85, 0.075, 0.864, 5)
    .to(0, 0.868);
  const parts = [shade(P.lathe(), footAO)];
  // gilded orb on top
  const br = 0.064, bc = 0.915;
  const B = new Profile().to(0, 0.86).to(0.04, 0.862);
  B.arc(bc, br, Math.PI - Math.asin(0.04 / br), 0, 14);
  parts.push(gild(B.lathe(32)));
  // coronet: 8 spikes, each tipped with a gilded pearl
  const N = 8, tilt = THREE.MathUtils.degToRad(26), h = 0.08, rr = 0.21, y0 = 0.782;
  for (let i = 0; i < N; i++) {
    const th = (i / N) * Math.PI * 2 + Math.PI / 8;
    const cone = new THREE.ConeGeometry(0.036, h, 10, 1, false);
    cone.translate(0, h / 2, 0);
    cone.rotateZ(-tilt);
    cone.rotateY(th);
    cone.translate(rr * Math.cos(th), y0, -rr * Math.sin(th));
    cone.deleteAttribute('uv');
    parts.push(shade(cone));
    const ball = new THREE.SphereGeometry(0.043, 12, 8);
    const tx = h * Math.sin(tilt), ty = h * Math.cos(tilt);
    ball.translate((rr + tx) * Math.cos(th), y0 + ty, -(rr + tx) * Math.sin(th));
    ball.deleteAttribute('uv');
    parts.push(gild(ball));
  }
  return merge(parts);
}

function king() {
  const P = base(0.325)
    .c(0.18, 0.14, 0.126, 0.29, 0.11, 0.52, 12)
    .to(0.116, 0.55)
    .q(0.2, 0.552, 0.205, 0.575, 4)
    .q(0.207, 0.598, 0.14, 0.604, 4)
    .to(0.106, 0.61)
    .q(0.092, 0.622, 0.098, 0.636, 3)
    .c(0.12, 0.70, 0.18, 0.76, 0.208, 0.80, 10)
    .q(0.218, 0.816, 0.196, 0.822, 3)
    .q(0.172, 0.866, 0.065, 0.876, 6)
    .to(0, 0.878);
  const parts = [shade(P.lathe(), footAO)];
  // big gilded cross: two crossed slabs so it reads as a cross from the front AND as a "+" from above
  const bw = 0.052, aw = 0.165, ay0 = 0.15, ay1 = 0.24, top = 0.325;
  const s = new THREE.Shape();
  s.moveTo(-0.08, 0); s.lineTo(0.08, 0); s.lineTo(bw, 0.04); s.lineTo(bw, ay0);
  s.lineTo(aw, ay0); s.lineTo(aw, ay1); s.lineTo(bw, ay1); s.lineTo(bw, top);
  s.lineTo(-bw, top); s.lineTo(-bw, ay1); s.lineTo(-aw, ay1); s.lineTo(-aw, ay0);
  s.lineTo(-bw, ay0); s.lineTo(-bw, 0.04); s.lineTo(-0.08, 0);
  const d = 0.064;
  for (const rot of [0, Math.PI / 2]) {
    let g = new THREE.ExtrudeGeometry(s, {
      depth: d, bevelEnabled: true, bevelThickness: 0.018, bevelSize: 0.016, bevelSegments: 2, curveSegments: 4,
    });
    g.deleteAttribute('uv');
    g = smoothIndexed(g);
    g.translate(0, 0.85, -d / 2);
    g.rotateY(rot);
    g.computeVertexNormals();
    parts.push(gild(g));
  }
  return merge(parts);
}

/**
 * Build the six shared piece geometries.
 * @returns {{ geometries: Record<string, THREE.BufferGeometry>, heights: Record<string, number>, radii: Record<string, number> }}
 */
export function createPieceGeometries() {
  const geometries = { p: pawn(), r: rook(), n: knight(), b: bishop(), q: queen(), k: king() };
  const heights = {};
  for (const t in geometries) {
    const g = geometries[t];
    g.scale(SCALE_XZ, SCALE_Y, SCALE_XZ);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    heights[t] = g.boundingBox.max.y;
  }
  const radii = { p: 0.262, r: 0.30, n: 0.30, b: 0.30, q: 0.315, k: 0.325 };
  for (const t in radii) radii[t] *= SCALE_XZ;
  return { geometries, heights, radii };
}
