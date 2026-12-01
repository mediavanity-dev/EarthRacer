// Drift tracks (Gamer): now and then a circuit hangs high in the sky over a tile, reached by a car
// elevator from the ground. It's sized like a real drift course (16 m wide, hairpins and long
// sweepers, about 600-800 m round) and sits 150 m above the highest ground under it. Up there your
// tyres never overheat; barriers keep you on, but hit one too hard and you go through it, and it's a
// long way down. Seeded by the tile (the same for everyone). Drawn as one mesh plus instanced
// pillars and the elevator, so it costs about what a sky track does.

import * as THREE from 'three';
import { rng, hashStr } from '../geo.js';

export const DRIFT = { W: 16, UP: 150, WALL: 1.1, WALLW: 0.6, LIFT_S: 7 };
const STEP = 3, CELL = 24;

/** Plan a drift track for a tile, or null (most tiles don't get one). */
export function planDrift(chunk) {
  const r = rng(hashStr(`${chunk.key}|drift`));
  if (r() > 0.3) return null;
  const lim = chunk.half - 230;
  for (let attempt = 0; attempt < 14; attempt++) {
    const cx = (r() * 2 - 1) * lim, cz = (r() * 2 - 1) * lim;
    const R0 = 70 + r() * 25, aspect = 1.25 + r() * 0.45, rot = r() * Math.PI;
    const harm = [[2, 0.12 + r() * 0.12, r() * 6], [3, 0.06 + r() * 0.1, r() * 6], [4, r() * 0.05, r() * 6]];
    const raw = [];
    for (let k = 0; k < 720; k++) {
      const th = (k / 720) * Math.PI * 2;
      let rr = R0; for (const [n, a, ph] of harm) rr += R0 * a * Math.sin(n * th + ph);
      const x = Math.cos(th) * rr * aspect, z = Math.sin(th) * rr;
      raw.push([cx + x * Math.cos(rot) - z * Math.sin(rot), cz + x * Math.sin(rot) + z * Math.cos(rot)]);
    }
    // resample every STEP m
    const pts = [raw[0]];
    let acc = 0;
    for (let k = 1; k <= raw.length; k++) {
      const a = raw[k - 1], b = raw[k % raw.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let t = STEP - acc;
      while (t <= L) { pts.push([a[0] + ((b[0] - a[0]) * t) / L, a[1] + ((b[1] - a[1]) * t) / L]); t += STEP; }
      acc = L - (t - STEP);
    }
    if (Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) < STEP * 0.5) pts.pop();
    const n = pts.length;
    if (n < 150 || pts.some(([x, z]) => Math.abs(x) > chunk.half - 40 || Math.abs(z) > chunk.half - 40)) continue;
    // tight enough to drift, never so tight you can't: radius at least 13 m everywhere
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const a = pts[(i - 3 + n) % n], b = pts[i], c = pts[(i + 3) % n];
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (area2 > 1e-6 && (ab * bc * ca) / (2 * area2) < 13) ok = false;
    }
    // never close to itself (apart from its neighbours along the loop)
    for (let i = 0; i < n && ok; i += 2) for (let j = i + 12; j < n && ok; j += 2) {
      if (n - (j - i) < 12) continue;
      if (Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) < DRIFT.W + 8) ok = false;
    }
    if (!ok) continue;
    let top = -Infinity;
    for (const [x, z] of pts) top = Math.max(top, chunk.heightAt(x, z));
    const y = top + DRIFT.UP;
    // start/finish on the straightest stretch; the elevator beside it, on the outside
    let si = 0, best = Infinity;
    for (let i = 0; i < n; i++) {
      let turn = 0;
      for (let k = -6; k < 6; k++) {
        const a = pts[(i + k + n) % n], b = pts[(i + k + 1 + n) % n], c = pts[(i + k + 2 + n) % n];
        turn += Math.abs(Math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]), (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])));
      }
      if (turn < best) { best = turn; si = i; }
    }
    const P = pts.slice(si).concat(pts.slice(0, si));
    const [sx, sz] = P[0], [nx2, nz2] = P[1], tl = Math.hypot(nx2 - sx, nz2 - sz);
    const tx = (nx2 - sx) / tl, tz = (nz2 - sz) / tl;
    let ox = -tz, oz = tx; // a side: pick the one away from the middle of the loop
    if ((sx - cx) * ox + (sz - cz) * oz < 0) { ox = -ox; oz = -oz; }
    const ex = sx + ox * (DRIFT.W / 2 + 7), ez = sz + oz * (DRIFT.W / 2 + 7);
    if (chunk.isWater(ex, ez) || chunk.collide(ex, ez, 5)) continue;
    const d = { pts: P, n, y, cx, cz, lift: { x: ex, z: ez, y: chunk.heightAt(ex, ez), a: Math.atan2(tx, -tz), ox, oz }, key: `${chunk.key}:D` };
    index(d);
    return d;
  }
  return null;
}

function index(d) {
  d.cells = new Map();
  const n = d.n;
  for (let i = 0; i < n; i++) {
    const [ax, az] = d.pts[i], [bx, bz] = d.pts[(i + 1) % n], pad = DRIFT.W / 2 + 4;
    for (let x = Math.floor((Math.min(ax, bx) - pad) / CELL); x <= Math.floor((Math.max(ax, bx) + pad) / CELL); x++) {
      for (let z = Math.floor((Math.min(az, bz) - pad) / CELL); z <= Math.floor((Math.max(az, bz) + pad) / CELL); z++) {
        const k = `${x},${z}`; let l = d.cells.get(k); if (!l) d.cells.set(k, (l = [])); l.push(i);
      }
    }
  }
}

/** Where a tile-local point is on the track: { y, lat (m from the centre line, + = left of travel... signed), i, nx, nz (out from the centre line), along } or null. */
export function driftAt(d, x, z) {
  const l = d.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
  if (!l) return null;
  let best = null;
  for (const i of l) {
    const [ax, az] = d.pts[i], [bx, bz] = d.pts[(i + 1) % d.n];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L2));
    const px = ax + dx * t, pz = az + dz * t, dist = Math.hypot(x - px, z - pz);
    if (!best || dist < best.dist) {
      const L = Math.sqrt(L2), side = (x - px) * (-dz / L) + (z - pz) * (dx / L);
      best = { dist, i, t, lat: side, nx: (x - px) / (dist || 1), nz: (z - pz) / (dist || 1), tx: dx / L, tz: dz / L };
    }
  }
  if (!best || best.dist > DRIFT.W / 2 + DRIFT.WALLW) return null;
  best.y = d.y;
  return best;
}

const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const mats = {
  deck: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  pillar: new THREE.MeshLambertMaterial({ color: '#8a929a' }),
  lift: new THREE.MeshLambertMaterial({ vertexColors: true }),
};
const pillarGeo = new THREE.CylinderGeometry(1.1, 1.4, 1, 8).translate(0, 0.5, 0);

/** Meshes: [deck + barriers, pillars, elevator frame, elevator platform (userData.platform)]. */
export function driftMeshes(chunk, d) {
  const pos = [], col = [];
  const quad = (a, b, c, e, cl) => { pos.push(...a, ...b, ...c, ...b, ...e, ...c); for (let k = 0; k < 6; k++) col.push(...cl); };
  const asphalt = lin('#3b3f45'), asphalt2 = lin('#363a40'), red = lin('#d62b2b'), white = lin('#f2f2f2'), under = lin('#55595f'), wallC = lin('#e8e6e0'), wallR = lin('#c8262b');
  const n = d.n, hw = DRIFT.W / 2, y = d.y;
  const norm = (i) => { const [ax, az] = d.pts[(i - 1 + n) % n], [bx, bz] = d.pts[(i + 1) % n], L = Math.hypot(bx - ax, bz - az) || 1; return [-(bz - az) / L, (bx - ax) / L]; };
  const at = (i, w, h) => { const [x, z] = d.pts[i % n], [nx, nz] = norm(i % n); return [x + nx * w, y + h, z + nz * w]; };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, kerb = Math.floor(i / 1) % 2 ? red : white, start = i < 2;
    const chk = (k) => (start ? ((k + i) % 2 ? white : lin('#111111')) : null);
    // the surface, in strips so the kerbs and the chequered start line show
    const lanes = [-hw, -hw + 1.2, hw - 1.2, hw];
    quad(at(i, lanes[0], 0), at(i, lanes[1], 0), at(j, lanes[0], 0), at(j, lanes[1], 0), kerb);
    if (start) for (let k = 0; k < 8; k++) { const w0 = lanes[1] + ((lanes[2] - lanes[1]) * k) / 8, w1 = lanes[1] + ((lanes[2] - lanes[1]) * (k + 1)) / 8; quad(at(i, w0, 0), at(i, w1, 0), at(j, w0, 0), at(j, w1, 0), chk(k)); }
    else quad(at(i, lanes[1], 0), at(i, lanes[2], 0), at(j, lanes[1], 0), at(j, lanes[2], 0), Math.floor(i / 4) % 2 ? asphalt : asphalt2);
    quad(at(i, lanes[2], 0), at(i, lanes[3], 0), at(j, lanes[2], 0), at(j, lanes[3], 0), kerb);
    quad(at(i, -hw - DRIFT.WALLW, -1.2), at(i, hw + DRIFT.WALLW, -1.2), at(j, -hw - DRIFT.WALLW, -1.2), at(j, hw + DRIFT.WALLW, -1.2), under);
    // barriers: both sides, red and white blocks
    const wc = Math.floor(i / 2) % 2 ? wallC : wallR;
    for (const sd of [-1, 1]) {
      const w0 = sd * hw, w1 = sd * (hw + DRIFT.WALLW);
      quad(at(i, w0, 0), at(i, w0, DRIFT.WALL), at(j, w0, 0), at(j, w0, DRIFT.WALL), wc);
      quad(at(i, w0, DRIFT.WALL), at(i, w1, DRIFT.WALL), at(j, w0, DRIFT.WALL), at(j, w1, DRIFT.WALL), wc);
      quad(at(i, w1, -1.2), at(i, w1, DRIFT.WALL), at(j, w1, -1.2), at(j, w1, DRIFT.WALL), wc);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const deck = new THREE.Mesh(g, mats.deck);
  // pillars every ~45 m
  const legs = [];
  for (let i = 0; i < n; i += 15) { const [x, z] = d.pts[i], gy = chunk.heightAt(x, z); legs.push([x, gy - 1, z, y - 1.2 - gy + 1]); }
  const im = new THREE.InstancedMesh(pillarGeo, mats.pillar, legs.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
  legs.forEach(([x, gy, z, h], k) => im.setMatrixAt(k, m4.compose(v.set(x, gy, z), q, s.set(1, h, 1))));
  // the elevator: a lattice tower of four posts, and the platform that rides it
  const L = d.lift, tp = [], tc = [];
  const boxAt = (bx, by, bz, w, h, l, cl, a = L.a) => {
    const geo = new THREE.BoxGeometry(w, h, l).toNonIndexed().rotateY(-a).translate(bx, by, bz);
    const p = geo.attributes.position;
    for (let k = 0; k < p.count; k++) { tp.push(p.getX(k), p.getY(k), p.getZ(k)); tc.push(...cl); }
  };
  const post = lin('#f2c230'), dark = lin('#2b2f35');
  const fx = Math.sin(L.a), fz = -Math.cos(L.a), rx = -fz, rz = fx, H = y - L.y + 4;
  for (const [u, w] of [[-5, -4], [-5, 4], [5, -4], [5, 4]]) boxAt(L.x + fx * u + rx * w, L.y + H / 2, L.z + fz * u + rz * w, 0.5, H, 0.5, post);
  for (let hh = 6; hh < H; hh += 12) for (const [u, w, len, rot] of [[0, -4, 10, 0], [0, 4, 10, 0], [-5, 0, 8, Math.PI / 2], [5, 0, 8, Math.PI / 2]]) boxAt(L.x + fx * u + rx * w, L.y + hh, L.z + fz * u + rz * w, 0.25, 0.25, len, dark, L.a + rot);
  boxAt(L.x, L.y + H, L.z, 9, 0.6, 11, dark); // the head frame
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
  tg.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
  tg.computeVertexNormals();
  const tower = new THREE.Mesh(tg, mats.lift);
  const pg = new THREE.BoxGeometry(7, 0.4, 9).toNonIndexed();
  const pc = []; for (let k = 0; k < pg.attributes.position.count; k++) pc.push(...lin(pg.attributes.position.getY(k) > 0 ? '#ffd400' : '#3b3f45'));
  pg.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
  const plat = new THREE.Mesh(pg, mats.lift);
  plat.rotation.y = -L.a; plat.position.set(L.x, L.y + 0.2, L.z);
  plat.userData.platform = true;
  return [deck, im, tower, plat];
}
