// Drift tracks (Gamer): now and then a circuit hangs high in the sky over a tile, reached by a car
// elevator from the ground. It's laid out like a real drift course (18 m wide, about 1-2 km round,
// with hairpins, esses, chicanes and long sweepers) and sits 150 m above the highest ground under it.
// Half of them (2026-12-03) are a run instead of a lap: from the top of the elevator the deck slopes steadily
// all the way down to the ground, so you can coast and drift down without touching the gas. Up there your
// tyres never overheat; barriers keep you on, but hit one too hard and you go through it, and it's a
// long way down. Seeded by the tile (the same for everyone). Drawn as one mesh plus instanced
// pillars and the elevator, so it costs about what a sky track does.

import * as THREE from 'three';
import { rng, hashStr } from '../geo.js';

export const DRIFT = { W: 18, UP: 150, WALL: 2.2, WALLW: 0.6, LIFT_S: 7 };
const STEP = 3, CELL = 24;

/** Plan a drift track for a tile, or null (most tiles don't get one). The layout is a ring of corners
 *  (some pulled in to make esses, some pushed out to make hairpins, now and then a chicane on a long
 *  straight), each rounded off with a radius that suits how sharp it is: hairpins 15-19 m, medium
 *  corners 22-38 m, sweepers 45-95 m. Every track has at least one hairpin and at least one corner
 *  the other way. About 1-2 km round. */
export function planDrift(chunk) {
  const r = rng(hashStr(`${chunk.key}|drift`));
  if (r() > 0.3) return null;
  const lim = Math.max(0, chunk.half - 380);
  for (let attempt = 0; attempt < 40; attempt++) {
    const cx = (r() * 2 - 1) * lim, cz = (r() * 2 - 1) * lim;
    const RX = 150 + r() * 100, RZ = RX / (1.15 + r() * 0.55), rot = r() * Math.PI;
    // the corners
    const K = 7 + Math.floor(r() * 5), V = [];
    let pinched = false;
    for (let k = 0; k < K; k++) {
      const th = ((k + (r() - 0.5) * 0.5) / K) * Math.PI * 2, roll = r();
      let f = 0.78 + r() * 0.3;
      if (roll < 0.28 && !pinched) { f = 0.35 + r() * 0.25; pinched = true; } // pulled in: esses
      else { pinched = false; if (roll < 0.5) f = 1.12 + r() * 0.25; }         // pushed out: a hairpin
      const x = Math.cos(th) * RX * f, z = Math.sin(th) * RZ * f;
      V.push([cx + x * Math.cos(rot) - z * Math.sin(rot), cz + x * Math.sin(rot) + z * Math.cos(rot)]);
    }
    // now and then a chicane on a long straight
    for (let k = 0; k < V.length; k++) {
      const a = V[k], b = V[(k + 1) % V.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 170 || r() > 0.45) continue;
      const tx = (b[0] - a[0]) / L, tz = (b[1] - a[1]) / L, off = (r() < 0.5 ? -1 : 1) * (11 + r() * 5);
      const m1 = L / 2 - 30, m2 = L / 2 + 30;
      V.splice(k + 1, 0, [a[0] + tx * m1 - tz * off, a[1] + tz * m1 + tx * off], [a[0] + tx * m2 + tz * off, a[1] + tz * m2 - tx * off]);
      k += 2;
    }
    const corners = fillet(V, r);
    if (!corners || !corners.some((c) => c.hair) || !corners.some((c) => c.s !== corners[0].s)) continue;
    const raw = corners.path;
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
    if (n < 330 || n > 700 || pts.some(([x, z]) => Math.abs(x) > chunk.half - 40 || Math.abs(z) > chunk.half - 40)) continue;
    // tight enough to drift, never so tight you can't
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const a = pts[(i - 3 + n) % n], b = pts[i], c = pts[(i + 3) % n];
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (area2 > 1e-6 && (ab * bc * ca) / (2 * area2) < MIN_R) ok = false;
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
    // start/finish on the straightest stretch; the elevator beside it, outside the loop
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
    let ox = -tz, oz = tx, ex = sx + ox * (DRIFT.W / 2 + 7), ez = sz + oz * (DRIFT.W / 2 + 7);
    if (inside(P, ex, ez)) { ox = -ox; oz = -oz; ex = sx + ox * (DRIFT.W / 2 + 7); ez = sz + oz * (DRIFT.W / 2 + 7); }
    if (inside(P, ex, ez) || P.some(([x, z]) => Math.hypot(x - ex, z - ez) < DRIFT.W / 2 + 6)) continue;
    if (chunk.isWater(ex, ez) || chunk.collide(ex, ez, 5)) continue;
    const lift = { x: ex, z: ez, y: chunk.heightAt(ex, ez), a: Math.atan2(tx, -tz), ox, oz }, key = `${chunk.key}:D`;
    // half of them run downhill all the way to the ground (where the ground and what's on it allow)
    const run = r() < 0.5 ? descent(chunk, P, y) : null;
    const d = run ? { pts: run.pts, n: run.pts.length, ys: run.ys, open: true, y, cx, cz, lift, key } : { pts: P, n, y, cx, cz, lift, key };
    index(d);
    return d;
  }
  return null;
}

/** A downhill run along most of the loop (it stops short of the start, so the two ends never meet): the deck
 *  drops at a steady rate from the top to the ground at its end. Null if the ground rises into it, or if its
 *  low end would run through buildings or over water. */
function descent(chunk, P, y0) {
  const m = Math.floor(P.length * 0.9), pts = P.slice(0, m), ys = [];
  const gEnd = chunk.heightAt(pts[m - 1][0], pts[m - 1][1]);
  for (let i = 0; i < m; i++) {
    const [x, z] = pts[i], y = y0 + ((gEnd - y0) * i) / (m - 1), g = chunk.heightAt(x, z);
    if (i < m - 4 && g > y - 0.4) return null;
    if (y - g < 14 && (chunk.isWater(x, z) || chunk.collide(x, z, DRIFT.W / 2 + 1))) return null;
    ys.push(y);
  }
  return { pts, ys };
}

const MIN_R = 14;
/** Round off each corner of a closed polygon with an arc that suits how sharp it is. Returns the
 *  corners ({ s: turn side, hair }) with .path (points about 1 m apart), or null if one can't fit. */
function fillet(V, r) {
  const n = V.length, C = [];
  for (let i = 0; i < n; i++) {
    const a = V[(i - 1 + n) % n], b = V[i], c = V[(i + 1) % n];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l1 < 1 || l2 < 1) return null;
    const d1 = [(b[0] - a[0]) / l1, (b[1] - a[1]) / l1], d2 = [(c[0] - b[0]) / l2, (c[1] - b[1]) / l2];
    const cr = d1[0] * d2[1] - d1[1] * d2[0], th = Math.atan2(Math.abs(cr), d1[0] * d2[0] + d1[1] * d2[1]);
    const hair = th > 2.2, rad = hair ? 15 + r() * 4 : th > 1.2 ? 22 + r() * 16 : 45 + r() * 50;
    C.push({ b, d1, th, s: Math.sign(cr), rad, l1, l2, hair });
  }
  // each corner may use up to half of the straight on either side of it
  for (const k of C) {
    if (k.th < 0.02) continue;
    const tan = Math.tan(k.th / 2);
    k.rad = Math.min(k.rad, (0.5 * Math.min(k.l1, k.l2) - 2) / tan);
    if (k.rad < (k.hair ? 15 : MIN_R + 0.5)) return null;
    k.t = k.rad * tan;
  }
  const path = [];
  for (const k of C) {
    if (k.th < 0.02) { path.push([k.b[0], k.b[1]]); continue; }
    const T1x = k.b[0] - k.d1[0] * k.t, T1z = k.b[1] - k.d1[1] * k.t;
    const cx = T1x - k.d1[1] * k.s * k.rad, cz = T1z + k.d1[0] * k.s * k.rad;
    const a0 = Math.atan2(T1z - cz, T1x - cx), sweep = k.s * k.th, m = Math.max(2, Math.ceil(k.th * k.rad));
    for (let j = 0; j <= m; j++) { const a = a0 + (sweep * j) / m; path.push([cx + Math.cos(a) * k.rad, cz + Math.sin(a) * k.rad]); }
  }
  const out = C.filter((k) => k.th >= 0.02);
  out.path = path;
  return out;
}

/** Is a point inside a closed loop of points? */
function inside(P, x, z) {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, zi] = P[i], [xj, zj] = P[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

function index(d) {
  d.cells = new Map();
  const n = d.n;
  for (let i = 0; i < (d.open ? n - 1 : n); i++) {
    const [ax, az] = d.pts[i], [bx, bz] = d.pts[(i + 1) % n], pad = DRIFT.W / 2 + 10;
    for (let x = Math.floor((Math.min(ax, bx) - pad) / CELL); x <= Math.floor((Math.max(ax, bx) + pad) / CELL); x++) {
      for (let z = Math.floor((Math.min(az, bz) - pad) / CELL); z <= Math.floor((Math.max(az, bz) + pad) / CELL); z++) {
        const k = `${x},${z}`; let l = d.cells.get(k); if (!l) d.cells.set(k, (l = [])); l.push(i);
      }
    }
  }
}

/** Where a tile-local point is on the track: { y, lat (m from the centre line, + = left of travel... signed), i, nx, nz (out from the centre line), along } or null. */
export function driftAt(d, x, z, out = DRIFT.WALLW) { // out: how far beyond the deck edge still counts
  const l = d.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
  if (!l) return null;
  let best = null;
  for (const i of l) {
    const [ax, az] = d.pts[i], [bx, bz] = d.pts[(i + 1) % d.n];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L2));
    const px = ax + dx * t, pz = az + dz * t, dist = Math.hypot(x - px, z - pz);
    if (!best || dist < best.dist) {
      const L = Math.sqrt(L2), side = (x - px) * (-dz / L) + (z - pz) * (dx / L);
      best = { dist, i, t, L, lat: side, nx: (x - px) / (dist || 1), nz: (z - pz) / (dist || 1), tx: dx / L, tz: dz / L };
    }
  }
  if (!best || best.dist > DRIFT.W / 2 + out) return null;
  if (d.ys) { // a downhill run: the height along it, and how steeply it drops (rise per metre along tx, tz)
    const a = d.ys[best.i], b = d.ys[best.i + 1] ?? a;
    best.y = a + (b - a) * best.t; best.grade = (b - a) / (best.L || 1);
  } else { best.y = d.y; best.grade = 0; }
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
  const yAt = (i) => (d.ys ? d.ys[i % n] : y);
  const at = (i, w, h) => { const [x, z] = d.pts[i % n], [nx, nz] = norm(i % n); return [x + nx * w, yAt(i) + h, z + nz * w]; };
  if (d.open) { // a downhill run: a barrier across the back of the start, behind the line
    const a0 = at(0, -hw - DRIFT.WALLW, -1.2), a1 = at(0, hw + DRIFT.WALLW, -1.2), b0 = at(0, -hw - DRIFT.WALLW, DRIFT.WALL), b1 = at(0, hw + DRIFT.WALLW, DRIFT.WALL);
    quad(a0, a1, b0, b1, wallR);
  }
  for (let i = 0; i < (d.open ? n - 1 : n); i++) {
    const j = (i + 1) % n, kerb = Math.floor(i / 1) % 2 ? red : white, start = i < 2 || (d.open && i >= n - 3); // (a run's finish line is at the bottom)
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
  for (let i = 0; i < n; i += 15) { const [x, z] = d.pts[i], gy = chunk.heightAt(x, z), h = yAt(i) - 1.2 - gy + 1; if (h > 3) legs.push([x, gy - 1, z, h]); }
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
