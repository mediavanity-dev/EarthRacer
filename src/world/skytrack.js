// Sky tracks (Gamer mode): a giant orange toy-car track, one per map tile where a road allows it.
// It leaves a real street as a ramp at the roadside, climbs high above the rooftops, dives into a
// loop-the-loop, swings through two big banked bends and comes back down onto the same street about
// half a kilometre further on. Everything is built from the map and the tile's seed, so it's in the
// same place for everyone.
//
// The track is a list of frames (position, forward, up) in tile-local metres. On it the car follows
// the track: you control the speed and keep it on the deck. Too slow at the top of the loop, or off
// an edge, and you fall.
import * as THREE from 'three';
import { rng, hashStr } from '../geo.js';

export const W = 9;            // deck width (m)
const G = 9.81, LOOP_R = 14, SHIFT = W + 3; // the loop steps sideways by more than a deck width, so it never meets itself
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// a point along a road polyline at distance d: { x, y, z }
function along(p, cum, d) {
  let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
  const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
  return { x: p[i * 3 - 3] + (p[i * 3] - p[i * 3 - 3]) * t, y: p[i * 3 - 2] + (p[i * 3 + 1] - p[i * 3 - 2]) * t, z: p[i * 3 - 1] + (p[i * 3 + 2] - p[i * 3 - 1]) * t };
}
// is the road between distances d0 and d1 close to a straight line?
function straight(p, cum, d0, d1) {
  const a = along(p, cum, d0), b = along(p, cum, d1), ex = b.x - a.x, ez = b.z - a.z, L = Math.hypot(ex, ez) || 1;
  for (let d = d0 + 8; d < d1; d += 8) { const q = along(p, cum, d); if (Math.abs(((q.x - a.x) * ez - (q.z - a.z) * ex) / L) > 1.6) return false; }
  return true;
}

/** Plan a track for a tile: frames, or null when no road suits. */
export function planSkyTrack(chunk) {
  const r = rng(hashStr(`${chunk.key}|sky`));
  if (r() > 0.8) return null; // not every tile
  const half = chunk.half - 40;
  const roads = chunk.roads.filter((rd) => rd.c >= 2 && rd.c <= 6 && !(rd.f & 10) && rd.p.length >= 12);
  for (let attempt = 0; attempt < 25 && roads.length; attempt++) {
    const rd = roads[Math.floor(r() * roads.length)], p = rd.p, n = p.length / 3;
    const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 2] - p[i * 3 - 1]));
    const total = cum[n - 1], SPAN = 470;
    if (total < SPAN + 20) continue;
    const s0 = 10 + r() * (total - SPAN - 20);
    if (!straight(p, cum, s0, s0 + 40) || !straight(p, cum, s0 + SPAN - 40, s0 + SPAN)) continue;
    const A = along(p, cum, s0), A1 = along(p, cum, s0 + 40), B1 = along(p, cum, s0 + SPAN - 40), B = along(p, cum, s0 + SPAN);
    const chord = Math.hypot(B1.x - A1.x, B1.z - A1.z);
    if (chord < 260) continue; // the road winds back on itself
    if ([A, B].some((q) => Math.abs(q.x) > half || Math.abs(q.z) > half || chunk.isWater(q.x, q.z))) continue;
    const frames = build(chunk, r, A, A1, B1, B, (d) => along(p, cum, s0 + d).y, SPAN);
    if (frames) return frames;
  }
  return null;
}

function build(chunk, r, A, A1, B1, B, roadY, SPAN) {
  const half = chunk.half - 15;
  const dA = norm2(A1.x - A.x, A1.z - A.z), dB = norm2(B.x - B1.x, B.z - B1.z);
  const L = Math.hypot(B1.x - A1.x, B1.z - A1.z);
  // the ground plan: run-in, a smooth curve (Hermite) between the two straights, run-out
  const plan = [];
  // (the flat ends sit on the road's own height, so they meet a sloping street exactly)
  for (let d = 0; d < 40; d += 2) plan.push({ x: A.x + dA[0] * d, z: A.z + dA[1] * d, y: roadY(d) });
  for (let k = 0; k <= 160; k++) {
    const t = k / 160, h00 = 2 * t ** 3 - 3 * t ** 2 + 1, h10 = t ** 3 - 2 * t ** 2 + t, h01 = -2 * t ** 3 + 3 * t ** 2, h11 = t ** 3 - t ** 2;
    plan.push({ x: h00 * A1.x + h10 * dA[0] * L + h01 * B1.x + h11 * dB[0] * L, z: h00 * A1.z + h10 * dA[1] * L + h01 * B1.z + h11 * dB[1] * L, y: A1.y + (B1.y - A1.y) * sm(0, 1, t) });
  }
  for (let d = 2; d <= 40; d += 2) plan.push({ x: B1.x + dB[0] * d, z: B1.z + dB[1] * d, y: roadY(SPAN - 40 + d) });
  let D = 0; plan[0].d = 0;
  for (let i = 1; i < plan.length; i++) { D += Math.hypot(plan[i].x - plan[i - 1].x, plan[i].z - plan[i - 1].z); plan[i].d = D; }
  // resample every 2 m, with the bends and the height profile
  const Aw = (26 + r() * 18) * (r() < 0.5 ? -1 : 1);
  let Hmax = 34 + r() * 10;
  for (let tries = 0; tries < 4; tries++, Hmax += 14) {
    const pts = [];
    let j = 1;
    for (let d = 0; d <= D; d += 2) {
      while (j < plan.length - 1 && plan[j].d < d) j++;
      const a = plan[j - 1], b = plan[j], f = (d - a.d) / ((b.d - a.d) || 1);
      const x = a.x + (b.x - a.x) * f, z = a.z + (b.z - a.z) * f, [tx, tz] = norm2(b.x - a.x, b.z - a.z);
      const q = d / D, u = Math.min(1, Math.max(0, (q - 0.12) / 0.76));
      const w = Aw * Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) ** 2; // left then right (or the other way)
      const base = a.y + (b.y - a.y) * f;
      const h = Hmax * sm(0.035, 0.22, q) * (1 - sm(0.8, 0.965, q)) - 14 * Math.exp(-(((q - 0.455) / 0.04) ** 2));
      pts.push({ x: x - tz * w, y: base + h + 0.05, z: z + tx * w, q });
    }
    // high enough above the ground all the way (hills), and inside the tile
    let ok = true;
    for (const p of pts) {
      if (Math.abs(p.x) > half || Math.abs(p.z) > half) { ok = false; break; }
      if (p.q > 0.2 && p.q < 0.8 && p.y < (chunk.heightAt(p.x, p.z) ?? 0) + 14) { ok = false; break; }
    }
    if (!ok) { if (pts.some((p) => Math.abs(p.x) > half || Math.abs(p.z) > half)) return null; continue; }
    return decorate(frame(pts), chunk, r);
  }
  return null;
}
const norm2 = (x, z) => { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; };

// forward/up frames; the loop is inserted half way (where the bends cross the middle line)
function frame(pts) {
  const n = pts.length, iL = pts.reduce((b, p, i) => (Math.abs(p.q - 0.5) < Math.abs(pts[b].q - 0.5) ? i : b), 0);
  const out = [];
  const tan = (i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)]; return v3n(b.x - a.x, b.y - a.y, b.z - a.z); };
  const TL = tan(iL), TH = v3n(TL[0], 0, TL[2]), RL = [-TH[2], 0, TH[0]]; // horizontal forward and right at the loop
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (i > iL) { // after the loop the line is a deck-width to the side, easing back over 70 m
      const k = SHIFT * (1 - sm(0, 70, (i - iL) * 2));
      p.x += RL[0] * k; p.z += RL[2] * k;
    }
    out.push({ p: [p.x, p.y, p.z], loop: false });
    if (i === iL) {
      const N = Math.ceil((2 * Math.PI * LOOP_R) / 1.5);
      for (let k = 1; k < N; k++) {
        const ph = (k / N) * 2 * Math.PI, s = (ph / (2 * Math.PI)) * SHIFT;
        const pos = [p.x + TH[0] * LOOP_R * Math.sin(ph) + RL[0] * s, p.y + LOOP_R * (1 - Math.cos(ph)), p.z + TH[2] * LOOP_R * Math.sin(ph) + RL[2] * s];
        const t = v3n(TH[0] * Math.cos(ph) + RL[0] * SHIFT / (2 * Math.PI * LOOP_R), Math.sin(ph), TH[2] * Math.cos(ph) + RL[2] * SHIFT / (2 * Math.PI * LOOP_R));
        const up = [-TH[0] * Math.sin(ph), Math.cos(ph), -TH[2] * Math.sin(ph)];
        out.push({ p: pos, loop: true, t, n: up });
      }
    }
  }
  return { frames: out, len: orient(out), loopR: LOOP_R };
}

// tangents, horizontal curvature and banking (into each bend, as a design speed of 30 m/s needs),
// and the distance along (s) of every frame; returns the length
function orient(out) {
  const m = out.length;
  for (let i = 0; i < m; i++) {
    const f = out[i];
    if (f.loop) { f.k = 0; continue; }
    const a = out[Math.max(0, i - 1)].p, b = out[Math.min(m - 1, i + 1)].p;
    f.t = v3n(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  for (let i = 0; i < m; i++) {
    const f = out[i];
    if (f.loop) continue;
    const a = out[Math.max(0, i - 3)], b = out[Math.min(m - 1, i + 3)];
    if (a.loop || b.loop) { f.k = 0; continue; }
    const ha = Math.atan2(a.t[0], -a.t[2]), hb = Math.atan2(b.t[0], -b.t[2]);
    let dh = hb - ha; dh = ((dh + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    const dist = Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]) || 1;
    f.k = dh / dist; // > 0: turning right
  }
  for (let i = 0; i < m; i++) { // smooth the bank so it rolls in and out
    const f = out[i];
    if (f.loop) continue;
    let k = 0, c = 0; for (let j = i - 6; j <= i + 6; j++) { const g = out[j]; if (g && !g.loop) { k += g.k; c++; } }
    const bank = Math.max(-0.85, Math.min(0.85, Math.atan((330 * (k / c)) / G)));
    const t = f.t, up0 = v3n(-t[0] * t[1], 1 - t[1] * t[1], -t[2] * t[1]); // up, square to the slope
    const rt = cross(t, up0);
    f.bank = bank;
    f.n = v3n(up0[0] * Math.cos(bank) + rt[0] * Math.sin(bank), up0[1] * Math.cos(bank) + rt[1] * Math.sin(bank), up0[2] * Math.cos(bank) + rt[2] * Math.sin(bank));
  }
  let s = 0;
  for (let i = 0; i < m; i++) { if (i) s += Math.hypot(out[i].p[0] - out[i - 1].p[0], out[i].p[1] - out[i - 1].p[1], out[i].p[2] - out[i - 1].p[2]); out[i].s = s; }
  return s;
}

// Extra pieces, picked by the tile's seed (a track gets some of them, never all):
//   fork  - after the loop the deck splits: the left line stays low (with a boost strip), the
//           right climbs a hump (with coins on top); they meet again further on
//   gap   - the deck stops for 15-20 m: carry your speed and land on the far side
//   lift  - a lift-bridge section that rises and falls on a 7 s cycle (the same clock for everyone)
//   cork  - a corkscrew roll
//   coins - weaving lines of coins across the deck; boost strips that add speed
export const LIFT_H = 7, LIFT_PERIOD = 7;
/** How far the lift-bridge section is raised (m) at time t (ms since 1970: the same for everyone). */
export function liftY(t) {
  const u = ((t / 1000) % LIFT_PERIOD) / LIFT_PERIOD;
  return LIFT_H * (u < 0.5 ? 0 : u < 0.6 ? sm(0.5, 0.6, u) : u < 0.85 ? 1 : u < 0.95 ? 1 - sm(0.85, 0.95, u) : 0);
}
function decorate(tr, chunk, r) {
  const F = tr.frames;
  const iL0 = F.findIndex((f) => f.loop);
  let iL1 = iL0; while (iL1 + 1 < F.length && F[iL1 + 1].loop) iL1++;
  const high = (f, m) => f.p[1] - (chunk.heightAt(f.p[0], f.p[2]) ?? 0) > m;
  const idxAt = (s) => { let i = 0; while (i < F.length - 1 && F[i].s < s) i++; return i; };
  const clear = (s0, s1, m) => {
    if (s0 < 30 || s1 > tr.len - 40) return false;
    for (let i = idxAt(s0); i < F.length && F[i].s <= s1; i++) { const f = F[i]; if (f.loop || f.gap || f.lift || f.fork || f.cork || f.boost || !high(f, m)) return false; }
    return true;
  };
  const mark = (s0, s1, k) => { for (const f of F) if (f.s >= s0 && f.s <= s1) f[k] = true; };
  const pick = { fork: r() < 0.55, gap: r() < 0.65, lift: r() < 0.45, cork: r() < 0.5 };
  if (!pick.gap && !pick.lift && !pick.fork && !pick.cork) pick.gap = true;
  tr.boosts = [];
  // the fork first: it moves the main line, so everything is measured again afterwards
  if (pick.fork && iL1 > 0) {
    const s0 = F[iL1].s + 80, s1 = s0 + 100;
    if (clear(s0 - 5, s1 + 5, 12)) {
      const i0 = idxAt(s0), i1 = idxAt(s1), alt = [];
      for (let i = i0; i <= i1; i++) {
        const f = F[i], u = (f.s - s0) / (s1 - s0), d = 7.5 * sm(0, 0.25, u) * (1 - sm(0.75, 1, u)), hump = 9 * Math.sin(Math.PI * u) ** 2;
        const rx = -f.t[2], rz = f.t[0], rl = Math.hypot(rx, rz) || 1;
        alt.push({ p: [f.p[0] + (rx / rl) * d, f.p[1] + hump + 0.03, f.p[2] + (rz / rl) * d], loop: false });
        f.p = [f.p[0] - (rx / rl) * d, f.p[1], f.p[2] - (rz / rl) * d];
        if (i > i0 && i < i1) f.fork = true;
      }
      tr.len = orient(F);
      tr.alt = { frames: alt, len: orient(alt), i0, i1, s0: F[i0].s, s1: F[i1].s };
      const sb = F[i0].s + 40;
      tr.boosts.push(sb); mark(sb - 3, sb + 3, 'boost');
    }
  }
  const sL0 = F[iL0].s;
  if (pick.gap) {
    const len = 15 + r() * 5;
    for (let s = sL0 - 45 - len; s > 90; s -= 6) if (clear(s - 20, s + len + 25, 12)) { mark(s, s + len, 'gap'); tr.gap = [s, s + len]; break; }
  }
  if (pick.lift) {
    for (let s = 60; s < sL0 - 40; s += 6) if (clear(s - 15, s + 12 + 15, 10)) { mark(s, s + 12, 'lift'); tr.lift = [s, s + 12]; break; }
  }
  if (pick.cork) {
    const L = 54, sign = r() < 0.5 ? 1 : -1;
    for (let s = tr.len - 60 - L; s > 60; s -= 6) {
      if (!clear(s - 8, s + L + 8, 14)) continue;
      for (const f of F) {
        if (f.s < s || f.s > s + L) continue;
        const ph = 2 * Math.PI * sm(0, 1, (f.s - s) / L) * sign, c = Math.cos(ph), sn = Math.sin(ph), n0 = f.n, tn = cross(f.t, n0);
        f.n = v3n(n0[0] * c + tn[0] * sn, n0[1] * c + tn[1] * sn, n0[2] * c + tn[2] * sn);
        f.p = [f.p[0] + (n0[0] - f.n[0]) * 1.6, f.p[1] + (n0[1] - f.n[1]) * 1.6, f.p[2] + (n0[2] - f.n[2]) * 1.6]; // it rolls round the rider's middle
        f.cork = true;
      }
      tr.cork = [s, s + L];
      break;
    }
  }
  // a boost strip on the way into the loop (it needs the speed), if there's room
  if (clear(sL0 - 60, sL0 - 50, 0)) { tr.boosts.push(sL0 - 55); mark(sL0 - 58, sL0 - 52, 'boost'); }
  // coins: three weaving lines of six on the main deck, and a line over the hump of the fork
  tr.coins = [];
  for (let k = 0, tries = 0; k < 3 && tries < 40; tries++) {
    const s = 40 + r() * (tr.len - 110);
    if (!clear(s - 10, s + 35, 0) || tr.coins.some((c) => Math.abs(c.s - s) < 50)) continue;
    const ph = r() * 6;
    for (let j = 0; j < 6; j++) tr.coins.push({ s: s + j * 5, w: 2.6 * Math.sin(ph + j * 1.2), alt: false });
    k++;
  }
  if (tr.alt) for (let j = 0; j < 8; j++) tr.coins.push({ s: tr.alt.len * (0.3 + j * 0.055), w: 0, alt: true });
  return tr;
}

/** A rough best time (s) for a track ridden one way, flat out from road speed: medals are measured against it. */
export function parTime(tr, dir = 1) {
  let s = dir > 0 ? 0 : tr.len, v = 14, t = 0, i = 1;
  while ((dir > 0 ? s < tr.len : s > 0) && t < 200) {
    const f = frameAt(tr, s, i); i = f.i;
    const a = 11 - 0.004 * v * v - 9.81 * f.t[1] * dir;
    v = Math.min(30, Math.max(4, v + a * 0.05));
    if (tr.boosts.some((b) => Math.abs(b - s) < v * 0.05)) v = Math.min(36, v + 7);
    s += dir * v * 0.05; t += 0.05;
  }
  return t;
}
function v3n(x, y, z) { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
export { cross, v3n };

const deckMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
const pillarMat = new THREE.MeshLambertMaterial({ color: '#3d7fd6' });
const pillarGeo = new THREE.BoxGeometry(1.4, 1, 1.4).translate(0, 0.5, 0);

/** The meshes for a planned track (tile-local): the deck with kerbs, and pillars down to the ground. */
export function skyTrackMeshes(chunk, track) {
  const F = track.frames;
  let pos = [], col = [];
  const lpos = [], lcol = [], cyan = [0.35, 0.95, 1];
  const orange = [1, 0.36, 0.04], orange2 = [0.92, 0.27, 0.02], red = [0.85, 0.08, 0.08], white = [0.95, 0.95, 0.95], under = [0.55, 0.22, 0.05];
  const lin = (c) => c.map((v) => v ** 2.2); // (vertex colours are linear)
  const at = (f, w, h) => { const rt = cross(f.t, f.n); return [f.p[0] + rt[0] * w + f.n[0] * h, f.p[1] + rt[1] * w + f.n[1] * h, f.p[2] + rt[2] * w + f.n[2] * h]; };
  const quad = (a, b, c, d, cl) => { pos.push(...a, ...b, ...c, ...b, ...d, ...c); const l = lin(cl); for (let k = 0; k < 6; k++) col.push(...l); };
  const hw = W / 2;
  const P = pos, C = col;
  for (const L of [F, track.alt?.frames].filter(Boolean)) {
    for (let i = 1; i < L.length; i++) {
      const A = L[i - 1], B = L[i], stripe = Math.floor(B.s / 6) % 2, kerb = Math.floor(B.s / 3) % 2 ? red : white;
      if (A.gap || B.gap) continue; // (the gap)
      const lift = A.lift && B.lift;
      pos = lift ? lpos : P; col = lift ? lcol : C; // the lift-bridge section is its own mesh, so it can rise
      quad(at(A, -hw, 0), at(A, hw, 0), at(B, -hw, 0), at(B, hw, 0), A.boost && B.boost ? (stripe ? cyan : white) : stripe ? orange : orange2); // deck
      quad(at(A, -hw, -0.6), at(A, hw, -0.6), at(B, -hw, -0.6), at(B, hw, -0.6), under);              // underside
      for (const sd of [-1, 1]) {
        quad(at(A, sd * hw, -0.6), at(A, sd * hw, 0.7), at(B, sd * hw, -0.6), at(B, sd * hw, 0.7), lift ? (stripe ? [1, 0.85, 0.1] : [0.12, 0.12, 0.12]) : kerb); // low walls
      }
    }
  }
  pos = P; col = C;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const deck = new THREE.Mesh(g, deckMat);
  // pillars every ~28 m under the deck (not under the loop's top, nor where it's low)
  const legs = [];
  for (const L of [F, track.alt?.frames].filter(Boolean)) {
    let next = 20;
    for (const f of L) {
      if (f.s < next || f.loop || f.gap || f.lift) continue;
      const gy = chunk.heightAt(f.p[0], f.p[2]) ?? 0, hgt = f.p[1] - 0.6 - gy;
      if (hgt > 2.5 && f.n[1] > 0.6) { legs.push([f.p[0], gy - 1, f.p[2], hgt + 1]); next = f.s + 28; }
    }
  }
  const im = new THREE.InstancedMesh(pillarGeo, pillarMat, Math.max(1, legs.length));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  legs.forEach(([x, y, z, h], i) => { m4.compose(v.set(x, y, z), q, sc.set(1, h, 1)); im.setMatrixAt(i, m4); });
  im.count = legs.length;
  if (!lpos.length) return [deck, im];
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(lpos, 3));
  lg.setAttribute('color', new THREE.Float32BufferAttribute(lcol, 3));
  lg.computeVertexNormals();
  const lift = new THREE.Mesh(lg, deckMat);
  lift.userData.lift = true;
  return [deck, im, lift];
}

/** Track frame at distance s: { p, t, n, loop, k, i } (interpolated), with a search hint. */
export function frameAt(track, s, hint = 0) {
  const F = track.frames;
  let i = Math.max(1, Math.min(F.length - 1, hint));
  while (i < F.length - 1 && F[i].s < s) i++;
  while (i > 1 && F[i - 1].s > s) i--;
  const a = F[i - 1], b = F[i], f = Math.min(1, Math.max(0, (s - a.s) / ((b.s - a.s) || 1)));
  const mix = (x, y) => [x[0] + (y[0] - x[0]) * f, x[1] + (y[1] - x[1]) * f, x[2] + (y[2] - x[2]) * f];
  const t = mix(a.t, b.t), n = mix(a.n, b.n);
  return { p: mix(a.p, b.p), t: v3n(...t), n: v3n(...n), loop: a.loop || b.loop, k: (a.k || 0) * (1 - f) + (b.k || 0) * f, i, gap: a.gap || b.gap, lift: !!(a.lift && b.lift), cork: a.cork || b.cork };
}
