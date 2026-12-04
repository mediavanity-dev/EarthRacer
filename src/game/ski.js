// Skiing at real ski areas (2026-12-03, the user's design).
//
// Where: ski areas mapped in OpenStreetMap (landuse=winter_sports), with their real downhill runs
// (piste:type=downhill, coloured by piste:difficulty) and lifts (aerialway=*). Within 10 miles of one
// that has runs and lifts, when there is snow up top or it is the area's season, the game offers a run
// (like the travel-hub buttons). Snow: in season for the hemisphere, OR the climate snowline
// (sky.js snowLineFor) is below the top lift station, OR live weather (Open-Meteo, at the summit's
// height) reports snow on the ground or falling there.
//
// The skier starts at the top of the highest lift and skis down the real terrain. The real runs are the
// course (piste poles, kickers, slalom gates and obstacles along them), but you can carve anywhere
// downhill. Carving is unlimited drifting; the speed goes up to 200 mph. Back up: ride the real lift
// along its mapped line (hold the gas to speed the ride up), or, stranded far from a lift, a snowmobile
// takes you to the nearest one.

import * as THREE from 'three';
import { cacheGet, cachePut } from '../data/cache.js';
import { overpassQuery } from '../data/osm.js';
import { ensureTerrain, heightAt } from '../data/terrain.js';
import { fetchWeather } from '../data/weather.js';
import { snowLineFor } from '../world/sky.js';
import { haversine, rng, hashStr } from '../geo.js';

export const SKI_TOP = 89.4;   // m/s: 200 mph
export const OFFER_M = 16093;  // 10 miles
const G = 9.81;
const MONTH = 30 * 24 * 3600 * 1000;
const LIFTS = 'chair_lift|gondola|cable_car|mixed_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet';
const DRAG = /^(drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet)$/;
const LIFT_NAME = { chair_lift: 'chairlift', gondola: 'gondola', cable_car: 'cable car', mixed_lift: 'chairlift', drag_lift: 'drag lift', 't-bar': 'T-bar', 'j-bar': 'J-bar', platter: 'platter lift', rope_tow: 'rope tow', magic_carpet: 'magic carpet' };
// piste colours: green/blue/red/black where the area is in Europe, green/blue/black/double black in North America
export const DIFF = {
  novice: { c: '#2fa84f', name: 'green' }, easy: { c: '#2f7fd8', name: 'blue' }, intermediate: { c: '#d8322f', name: 'red' },
  advanced: { c: '#1c1c1c', name: 'black' }, expert: { c: '#1c1c1c', name: 'expert' }, freeride: { c: '#f08a1c', name: 'freeride' }, extreme: { c: '#f08a1c', name: 'extreme' },
};
const diffOf = (t) => (DIFF[t] ? t : 'intermediate');
/** A run's colour as skiers there know it: North America has no red runs (blue is intermediate). */
export function colourFor(diff, lon) {
  if (lon < -30) return diff === 'novice' || diff === 'easy' ? DIFF.novice : diff === 'intermediate' ? DIFF.easy : DIFF[diff] || DIFF.advanced;
  return DIFF[diff] || DIFF.intermediate;
}

// ---------- finding ski areas ----------
const CELL = 0.25;
const mem = new Map();
/** Ski areas whose centre is near (lat, lon), nearest first: [{ id, name, lat, lon, b: {s,w,n,e}, d }]. */
export async function areasNear(lat, lon) {
  const ci = Math.floor(lat / CELL), cj = Math.floor(lon / CELL), key = `ski:areas:v3:${ci}:${cj}`;
  let list = mem.get(key) || (await cacheGet(key, MONTH));
  if (!list) {
    const pl = 0.16, po = 0.16 / Math.max(0.3, Math.cos((lat * Math.PI) / 180));
    const s = ci * CELL - pl, n = (ci + 1) * CELL + pl, w = cj * CELL - po, e = (cj + 1) * CELL + po;
    const raw = await overpassQuery(`[out:json][timeout:40][bbox:${s},${w},${n},${e}];
(way["landuse"="winter_sports"];relation["landuse"="winter_sports"];);
out tags bb;
way["aerialway"~"^(${LIFTS})$"];
out bb;`);
    list = [];
    // only downhill areas: those with lifts in them (not cross-country ski centres)
    const lifts = (raw.elements || []).filter((el) => el.tags?.aerialway || !el.tags?.landuse).map((el) => el.bounds).filter(Boolean)
      .map((b) => [(b.minlat + b.maxlat) / 2, (b.minlon + b.maxlon) / 2]);
    for (const el of raw.elements || []) {
      const b = el.bounds;
      if (!b || el.tags?.landuse !== 'winter_sports') continue;
      const pad = 0.004, n = lifts.filter(([la, lo]) => la > b.minlat - pad && la < b.maxlat + pad && lo > b.minlon - pad && lo < b.maxlon + pad).length;
      if (!n) continue;
      list.push({ id: `${el.type[0]}${el.id}`, name: el.tags?.name || null, lat: (b.minlat + b.maxlat) / 2, lon: (b.minlon + b.maxlon) / 2, b: { s: b.minlat, w: b.minlon, n: b.maxlat, e: b.maxlon } });
    }
    cachePut(key, list);
  }
  mem.set(key, list);
  return list.map((a) => ({ ...a, d: haversine(lat, lon, a.lat, a.lon) })).sort((a, b) => a.d - b.d);
}

/** The area's runs and lifts: { pistes: [{ id, name, diff, w, pts: [[lat, lon]...] }], lifts: [{ id, name, kind, pts }] }. */
export async function areaDetail(a) {
  const key = `ski:detail:v1:${a.id}`;
  const hit = mem.get(key) || (await cacheGet(key, MONTH));
  if (hit) { mem.set(key, hit); return hit; }
  const p = 0.012, b = a.b;
  const raw = await overpassQuery(`[out:json][timeout:50][bbox:${b.s - p},${b.w - p},${b.n + p},${b.e + p}];
(way["piste:type"="downhill"];way["aerialway"~"^(${LIFTS})$"];);
out tags geom;`);
  const pistes = [], lifts = [];
  for (const el of raw.elements || []) {
    const t = el.tags || {}, g = el.geometry;
    if (!g || g.length < 2) continue;
    const pts = g.map((q) => [+q.lat.toFixed(6), +q.lon.toFixed(6)]);
    const closed = pts.length > 3 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1];
    if (t.aerialway) lifts.push({ id: el.id, name: t.name || null, kind: t.aerialway, pts });
    else if (!closed || t.area === 'no') pistes.push({ id: el.id, name: t['piste:name'] || t.name || null, diff: diffOf(t['piste:difficulty']), w: Math.min(45, Math.max(16, parseFloat(t['piste:width'] || t.width) || 26)), pts });
  }
  const out = { pistes, lifts };
  mem.set(key, out); cachePut(key, out);
  return out;
}

/** Is there snow up there? { ok, summit, base, why, inSeason, snowTop, liveSnow }. */
export async function snowStatus(a, det, now = new Date()) {
  const ends = det.lifts.flatMap((l) => [l.pts[0], l.pts.at(-1)]);
  if (!ends.length) return { ok: false, why: 'no lifts mapped' };
  let s = 90, n = -90, w = 180, e = -180;
  for (const [la, lo] of ends) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
  await ensureTerrain({ s, w, n, e }).catch(() => {});
  let summit = -1e9, base = 1e9, top = ends[0];
  for (const p of ends) { const h = heightAt(p[0], p[1]); if (h == null) continue; if (h > summit) { summit = h; top = p; } base = Math.min(base, h); }
  if (summit < -1e8) return { ok: false, why: 'no terrain' };
  const lat = a.lat, m = now.getUTCMonth(), d = now.getUTCDate(), doy = m * 30.5 + d; // (day of the year, roughly)
  const sh = lat < 0, dd = sh ? (doy + 183) % 366 : doy; // southern hemisphere: shift by half a year
  const high = summit > 2500;
  // northern season: 1 Dec - 15 Apr (high: 15 Nov - 15 May); the same half a year later in the south
  const inSeason = Math.abs(lat) > 20 && (dd >= (high ? 320 : 336) || dd <= (high ? 137 : 106));
  let wx = null;
  try { wx = await fetchWeather(top[0], top[1], summit); } catch { /* offline: season and climate decide */ }
  const line = snowLineFor(lat, now, wx);
  const snowTop = line < summit, liveSnow = !!wx && ((wx.snowDepth || 0) > 0.05 || wx.kind === 'snow');
  const ok = inSeason || snowTop || liveSnow;
  const why = liveSnow ? `${wx.snowDepth > 0.05 ? `${Math.round(wx.snowDepth * 100)} cm of snow up top right now` : 'snowing up top right now'}`
    : snowTop ? 'snow lies up top at this time of year' : inSeason ? "it's ski season here" : 'no snow up top';
  return { ok, summit: Math.round(summit), base: Math.round(base), why, inSeason, snowTop, liveSnow, top };
}

// ---------- the course on the mountain ----------
const lam = (c, o = {}) => new THREE.MeshLambertMaterial({ color: c, ...o });
const MATS = {
  kick: lam('#f4f8ff'), rock: lam('#6f7377', { flatShading: true }), snowman: lam('#ffffff'), carrot: lam('#ff7a1a'),
  pole: lam('#e8e8e8'), red: lam('#e0312b'), blue: lam('#2f6fd8'), station: lam('#8a5a3a'), roof: lam('#3d4247'), pylon: lam('#9aa3ab'), chair: lam('#2a2e33'), cabin: lam('#d8322f'),
};
const GEO = {
  rock: new THREE.DodecahedronGeometry(1.2, 0).scale(1, 0.7, 1),
  ball: new THREE.SphereGeometry(1, 12, 9),
  pole: new THREE.CylinderGeometry(0.04, 0.04, 1.8, 6).translate(0, 0.9, 0),
  flag: new THREE.PlaneGeometry(0.6, 0.5).translate(0.3, 1.5, 0),
  pylon: new THREE.CylinderGeometry(0.35, 0.5, 1, 8).translate(0, 0.5, 0),
  chair: new THREE.BoxGeometry(1.6, 0.12, 0.6).translate(0, -2.2, 0),
  hanger: new THREE.BoxGeometry(0.06, 2.2, 0.06).translate(0, -1.1, 0),
  cabin: new THREE.BoxGeometry(1.8, 2, 1.8).translate(0, -2.6, 0),
};
const GRID = 60;

export class SkiArea {
  /** world: the World; area/det/status from the functions above. */
  constructor(scene, world, area, det, status) {
    Object.assign(this, { scene, world, area, det, status });
    this.group = new THREE.Group(); scene.add(this.group);
    this.built = new Map();   // piste/lift id -> { meshes }
    this.kicks = []; this.gates = []; this.obst = []; this.grid = new Map();
    this.liftsBuilt = [];     // { lift, path, L, chairs }
    this.ride = null;
    this.t = 0; this.buildT = 0;
    this.stats = { gates: 0, jumps: 0, top: 0, runs: 0 };
    this.onPoints = null;
    this.gateCool = new Map();
  }
  get name() { return this.area.name || 'the ski area'; }

  /** Where to start: the top of the highest lift, and the lift itself. */
  startAt() {
    let best = null, bh = -1e9;
    for (const l of this.det.lifts) {
      [l.pts[0], l.pts.at(-1)].forEach((p, end) => { const h = heightAt(p[0], p[1]); if (h != null && h > bh) { bh = h; best = { lat: p[0], lon: p[1], lift: l, end }; } });
    }
    return best || { lat: this.area.lat, lon: this.area.lon, lift: null };
  }

  // ---- building meshes near the skier (lazily, as the ground there loads) ----
  local(p) { return this.world.toLocal(p[0], p[1]); }
  ground(x, z) { return this.world.groundAt(x, z); }
  resample(pts, step) {
    const P = pts.map((p) => this.local(p)), out = [];
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(L / step));
      for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
    }
    out.push(P.at(-1));
    return out;
  }
  near(pts, x, z, r) { for (const p of pts) { const q = this.local(p); if (Math.abs(q.x - x) < r && Math.abs(q.z - z) < r) return true; } return false; }
  addGrid(o) {
    const k = `${Math.floor(o.x / GRID)},${Math.floor(o.z / GRID)}`;
    let l = this.grid.get(k); if (!l) this.grid.set(k, (l = [])); l.push(o);
  }
  around(x, z) {
    const out = [], cx = Math.floor(x / GRID), cz = Math.floor(z / GRID);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = this.grid.get(`${cx + a},${cz + b}`); if (l) out.push(...l); }
    return out;
  }
  update(dt, v) {
    this.t += dt;
    if ((this.buildT -= dt) <= 0) {
      this.buildT = 0.5;
      let n = 0;
      for (const p of this.det.pistes) if (!this.built.has(`p${p.id}`) && n < 3 && this.near(p.pts, v.x, v.z, 2200)) { if (this.buildPiste(p)) n++; }
      for (const l of this.det.lifts) if (!this.built.has(`l${l.id}`) && n < 4 && this.near(l.pts, v.x, v.z, 2600)) { if (this.buildLift(l)) n++; }
    }
    // the chairs go round
    for (const L of this.liftsBuilt) {
      if (!L.chairs) continue;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      const n = L.chairs.count, gap = L.L / (n / 2);
      for (let i = 0; i < n; i++) {
        const up = i % 2 === 0, s0 = ((this.t * L.speed + (i >> 1) * gap) % L.L + L.L) % L.L, s = up ? s0 : L.L - s0;
        const f = this.pathAt(L.path, s), side = up ? -1.3 : 1.3;
        pos.set(f.x - f.tz * side, f.y, f.z + f.tx * side);
        m4.compose(pos, q.setFromEuler(e.set(0, -Math.atan2(f.tx, -f.tz), 0)), one);
        L.chairs.setMatrixAt(i, m4);
      }
      L.chairs.instanceMatrix.needsUpdate = true;
    }
  }
  /** Ground heights along a resampled line, or null if any part isn't loaded yet. */
  heights(P) { const ys = []; for (const p of P) { const g = this.ground(p.x, p.z); if (g == null) return null; ys.push(g); } return ys; }

  buildPiste(p) {
    let P = this.resample(p.pts, 6);
    let ys = this.heights(P);
    if (!ys || P.length < 3) return false;
    if (ys[0] < ys.at(-1)) { P.reverse(); ys.reverse(); } // runs go downhill
    const col = new THREE.Color(colourFor(p.diff, this.area.lon).c), hw = p.w / 2;
    const pos = [], idx = [], tilt = [];
    // a faint tint over the groomed snow, draped on the ground (three samples across)
    for (let i = 0; i < P.length; i++) {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L;
      for (const s of [-1, 0, 1]) {
        const x = P[i].x + nx * hw * s, z = P[i].z + nz * hw * s, g = this.ground(x, z) ?? ys[i];
        pos.push(x, g + 0.35, z);
      }
      tilt.push({ nx, nz });
      if (i) { const o = (i - 1) * 3; idx.push(o, o + 3, o + 1, o + 1, o + 3, o + 4, o + 1, o + 4, o + 2, o + 2, o + 4, o + 5); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const tint = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.16, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    const meshes = [tint];
    // piste poles down both edges, in the run's colour (every 36 m)
    const polesAt = [];
    for (let i = 0; i < P.length; i += 6) for (const s of [-1, 1]) { const x = P[i].x + tilt[i].nx * (hw + 1) * s, z = P[i].z + tilt[i].nz * (hw + 1) * s; polesAt.push([x, this.ground(x, z) ?? ys[i], z]); }
    const poleM = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.06, 0.06, 1.6, 5).translate(0, 0.8, 0), lam(col.getStyle()), polesAt.length);
    polesAt.forEach(([x, y, z], k) => poleM.setMatrixAt(k, new THREE.Matrix4().makeTranslation(x, y, z)));
    meshes.push(poleM);
    // the course on the run: kickers, slalom gates and obstacles, the same for everyone (seeded by the run)
    const r = rng(hashStr(`ski:${p.id}`)), kicks = [], rocks = [], men = [], gates = [];
    const along = (i) => { const a = P[Math.max(0, i - 2)], b = P[Math.min(P.length - 1, i + 2)], L = Math.hypot(b.x - a.x, b.z - a.z) || 1; return { tx: (b.x - a.x) / L, tz: (b.z - a.z) / L, drop: (ys[Math.max(0, i - 2)] - ys[Math.min(P.length - 1, i + 2)]) / L }; };
    const gated = r() < 0.5;
    for (let i = 15; i < P.length - 12; i++) {
      const s = i * 6, t = along(i), nx = -t.tz, nz = t.tx;
      if (s % 210 === 0 && t.drop > 0.03) { const off = (r() - 0.5) * hw * 0.6; kicks.push({ x: P[i].x + nx * off, z: P[i].z + nz * off, fx: t.tx, fz: t.tz, L: 8, W: 6, H: 2 + r() * 1.2 }); continue; }
      if (gated && s % 66 === 0 && gates.length < 14) { const off = (gates.length % 2 ? 1 : -1) * hw * 0.35; gates.push({ x: P[i].x + nx * off, z: P[i].z + nz * off, nx, nz, half: 3.2, red: gates.length % 2 === 0, key: `${p.id}:${gates.length}` }); continue; }
      if (s % 48 === 0 && r() < 0.55) {
        const off = (r() - 0.5) * hw * 1.6, x = P[i].x + nx * off, z = P[i].z + nz * off;
        (r() < 0.75 ? rocks : men).push({ x, z, y: this.ground(x, z) ?? ys[i], s: 0.7 + r() * 0.8, a: r() * 6.28 });
      }
    }
    // kickers: snow ramps whose surface follows the slope, rising H over L to a lip
    if (kicks.length) {
      const kp = [];
      const K = (o, u, w2, up) => { const x = o.x + o.fx * u + -o.fz * w2, z = o.z + o.fz * u + o.fx * w2; return [x, (this.ground(x, z) ?? 0) + (up ? (o.H * u) / o.L : 0), z]; };
      for (const o of kicks) {
        const quad = (a, b, c, d) => kp.push(...a, ...b, ...c, ...b, ...d, ...c);
        for (let k = 0; k < 4; k++) { const u0 = (o.L * k) / 4, u1 = (o.L * (k + 1)) / 4; quad(K(o, u0, -o.W / 2, 1), K(o, u0, o.W / 2, 1), K(o, u1, -o.W / 2, 1), K(o, u1, o.W / 2, 1)); }
        quad(K(o, o.L, -o.W / 2, 1), K(o, o.L, o.W / 2, 1), K(o, o.L, -o.W / 2, 0), K(o, o.L, o.W / 2, 0)); // the lip's face
        for (const sd of [-1, 1]) for (let k = 0; k < 4; k++) { const u0 = (o.L * k) / 4, u1 = (o.L * (k + 1)) / 4; quad(K(o, u0, (sd * o.W) / 2, 0), K(o, u1, (sd * o.W) / 2, 0), K(o, u0, (sd * o.W) / 2, 1), K(o, u1, (sd * o.W) / 2, 1)); }
        o.kind = 'kick'; this.kicks.push(o); this.addGrid(o);
      }
      const kg = new THREE.BufferGeometry(); kg.setAttribute('position', new THREE.Float32BufferAttribute(kp, 3)); kg.computeVertexNormals();
      const km = new THREE.Mesh(kg, MATS.kick); km.material.side = THREE.DoubleSide; meshes.push(km);
    }
    if (rocks.length) {
      const im = new THREE.InstancedMesh(GEO.rock, MATS.rock, rocks.length), m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      rocks.forEach((o, k) => { im.setMatrixAt(k, m4.compose(new THREE.Vector3(o.x, o.y + 0.2 * o.s, o.z), q.setFromEuler(new THREE.Euler(0, o.a, 0)), new THREE.Vector3(o.s, o.s, o.s))); this.obst.push({ ...o, r: 1.1 * o.s, h: 1.1 * o.s, kind: 'rock' }); this.addGrid(this.obst.at(-1)); });
      meshes.push(im);
    }
    if (men.length) { // snowmen: three balls and a carrot
      const im = new THREE.InstancedMesh(GEO.ball, MATS.snowman, men.length * 3), nose = new THREE.InstancedMesh(new THREE.ConeGeometry(0.08, 0.35, 6).rotateX(-Math.PI / 2), MATS.carrot, men.length), m4 = new THREE.Matrix4();
      men.forEach((o, k) => {
        [[0.75, 0.6], [0.55, 1.6], [0.38, 2.35]].forEach(([s, y], j) => im.setMatrixAt(k * 3 + j, m4.makeScale(s, s, s).setPosition(o.x, o.y + y, o.z)));
        nose.setMatrixAt(k, new THREE.Matrix4().makeRotationY(o.a).setPosition(o.x + Math.sin(o.a) * 0.4, o.y + 2.35, o.z + Math.cos(o.a) * 0.4));
        this.obst.push({ ...o, r: 0.75, h: 2.7, kind: 'snowman' }); this.addGrid(this.obst.at(-1));
      });
      meshes.push(im, nose);
    }
    if (gates.length) { // two poles with flags, red and blue in turn
      for (const red of [true, false]) {
        const gl = gates.filter((o) => o.red === red); if (!gl.length) continue;
        const poles = new THREE.InstancedMesh(GEO.pole, MATS.pole, gl.length * 2), flags = new THREE.InstancedMesh(GEO.flag, red ? MATS.red : MATS.blue, gl.length * 2);
        flags.material.side = THREE.DoubleSide;
        gl.forEach((o, k) => [-1, 1].forEach((sd, j) => {
          const x = o.x + o.nx * o.half * sd, z = o.z + o.nz * o.half * sd, y = this.ground(x, z) ?? 0;
          const m = new THREE.Matrix4().makeRotationY(Math.atan2(o.nx, o.nz) + (sd > 0 ? Math.PI : 0)).setPosition(x, y, z);
          poles.setMatrixAt(k * 2 + j, m); flags.setMatrixAt(k * 2 + j, m);
        }));
        meshes.push(poles, flags);
      }
      for (const o of gates) { o.kind = 'gate'; this.gates.push(o); this.addGrid(o); }
    }
    for (const m of meshes) this.group.add(m);
    this.built.set(`p${p.id}`, { meshes, P, ys, piste: p });
    return true;
  }

  buildLift(l) {
    const P = this.resample(l.pts, 10);
    const gs = this.heights(P);
    if (!gs || P.length < 2) return false;
    if (gs[0] > gs.at(-1)) { P.reverse(); gs.reverse(); } // lifts go up
    const drag = DRAG.test(l.kind), gondola = l.kind === 'gondola' || l.kind === 'cable_car';
    // the cable: straight from station to station, but always well above the ground (pylons hold it up)
    const n = P.length, yb = gs[0] + 8, yt = gs[n - 1] + 8;
    let L = 0; const path = [];
    for (let i = 0; i < n; i++) {
      if (i) L += Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z);
      path.push({ x: P[i].x, z: P[i].z, s: L, g: gs[i] });
    }
    for (const q of path) q.y = drag ? q.g + 3.5 : Math.max(yb + ((yt - yb) * q.s) / (L || 1), q.g + (gondola ? 10 : 7));
    const meshes = [];
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.flatMap((q) => [new THREE.Vector3(q.x, q.y, q.z)])), new THREE.LineBasicMaterial({ color: '#2a2e33' }));
    meshes.push(line);
    // pylons (about every 120 m) and a station at each end
    const py = path.filter((q, i) => i > 0 && i < n - 1 && i % 12 === 0);
    if (py.length) {
      const im = new THREE.InstancedMesh(GEO.pylon, MATS.pylon, py.length);
      py.forEach((q, k) => { im.setMatrixAt(k, new THREE.Matrix4().makeScale(1, q.y - q.g + 0.5, 1).setPosition(q.x, q.g, q.z)); this.obst.push({ x: q.x, z: q.z, y: q.g, r: 0.8, h: q.y - q.g, kind: 'pylon' }); this.addGrid(this.obst.at(-1)); });
      meshes.push(im);
    }
    for (const q of [path[0], path[n - 1]]) {
      const st = new THREE.Mesh(new THREE.BoxGeometry(7, 5, 9).translate(0, 2.5, 0), MATS.station); st.position.set(q.x, q.g, q.z);
      const rf = new THREE.Mesh(new THREE.BoxGeometry(8, 0.6, 10).translate(0, 5.3, 0), MATS.roof); rf.position.copy(st.position);
      const a = Math.atan2(path[n - 1].x - path[0].x, path[n - 1].z - path[0].z); st.rotation.y = rf.rotation.y = a;
      meshes.push(st, rf);
    }
    let chairs = null;
    if (!drag) {
      const count = Math.min(120, Math.max(4, Math.floor(L / (gondola ? 60 : 30)) * 2));
      const geo = gondola ? GEO.cabin.clone() : GEO.chair.clone(); const hanger = GEO.hanger.clone();
      chairs = new THREE.InstancedMesh(mergeTwo(geo, hanger), gondola ? MATS.cabin : MATS.chair, count);
      chairs.frustumCulled = false; meshes.push(chairs);
    }
    for (const m of meshes) this.group.add(m);
    const rec = { lift: l, path, L, chairs, speed: gondola ? 6 : 5, drag, gondola, name: l.name ? `${l.name} ${LIFT_NAME[l.kind] && !new RegExp(LIFT_NAME[l.kind], 'i').test(l.name) ? `(${LIFT_NAME[l.kind]})` : ''}`.trim() : `the ${LIFT_NAME[l.kind] || 'lift'}` };
    this.liftsBuilt.push(rec);
    this.built.set(`l${l.id}`, { meshes, rec });
    return true;
  }
  pathAt(path, s) {
    let i = 1; while (i < path.length - 1 && path[i].s < s) i++;
    const a = path[i - 1], b = path[i], L = b.s - a.s || 1, u = Math.min(1, Math.max(0, (s - a.s) / L));
    const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1;
    return { x: a.x + dx * u, y: a.y + (b.y - a.y) * u, z: a.z + dz * u, g: a.g + (b.g - a.g) * u, tx: dx / d, tz: dz / d };
  }

  /** The height of a kicker under (x, z): { y, kick } or null. */
  kickAt(x, z) {
    for (const o of this.around(x, z)) {
      if (o.kind !== 'kick') continue;
      const dx = x - o.x, dz = z - o.z, u = dx * o.fx + dz * o.fz, w = dx * -o.fz + dz * o.fx;
      if (u < 0 || u > o.L || Math.abs(w) > o.W / 2) continue;
      const g = this.ground(x, z); if (g == null) return null;
      return { y: g + (o.H * u) / o.L, kick: o };
    }
    return null;
  }
  /** Something solid at (x, z) for a skier at height y: a rock, a snowman, a lift pylon. */
  hitAt(x, z, y, r) {
    for (const o of this.around(x, z)) {
      if (!o.r || o.kind === 'kick' || o.kind === 'gate') continue;
      const d = Math.hypot(x - o.x, z - o.z);
      if (d < o.r + r && y < o.y + o.h) return { ...o, d };
    }
    return null;
  }
  /** Slalom gates: crossing the line between a gate's poles from (px, pz) to (x, z). */
  gatesPassed(px, pz, x, z) {
    const out = [];
    for (const o of this.around(x, z)) {
      if (o.kind !== 'gate') continue;
      const a = (px - o.x) * -o.nz + (pz - o.z) * o.nx, b = (x - o.x) * -o.nz + (z - o.z) * o.nx; // which side of the gate line
      if ((a > 0) === (b > 0)) continue;
      const t = a / (a - b), cx = px + (x - px) * t, cz = pz + (z - pz) * t, w = (cx - o.x) * o.nx + (cz - o.z) * o.nz;
      if (Math.abs(w) > o.half) continue;
      if ((this.gateCool.get(o.key) || 0) > this.t) continue;
      this.gateCool.set(o.key, this.t + 20); out.push(o);
    }
    return out;
  }
  /** The run you're on (or nearest within its width): { piste, d } or null. */
  pisteAt(x, z) {
    let best = null;
    for (const [, b] of this.built) {
      if (!b.P) continue;
      for (let i = 0; i < b.P.length; i += 2) { const d = Math.hypot(b.P[i].x - x, b.P[i].z - z); if (d < b.piste.w / 2 + 6 && (!best || d < best.d)) best = { piste: b.piste, d }; }
    }
    return best;
  }
  /** The nearest lift's bottom station: { rec, d, x, z } (lifts not built yet are measured from their mapped ends). */
  nearestLift(x, z) {
    let best = null;
    for (const rec of this.liftsBuilt) { const b = rec.path[0], d = Math.hypot(b.x - x, b.z - z); if (!best || d < best.d) best = { rec, d, x: b.x, z: b.z }; }
    for (const l of this.det.lifts) {
      if (this.built.has(`l${l.id}`)) continue;
      for (const p of [l.pts[0], l.pts.at(-1)]) { const q = this.local(p), d = Math.hypot(q.x - x, q.z - z); if (!best || d < best.d) best = { lift: l, d, x: q.x, z: q.z }; }
    }
    return best;
  }

  // ---- the lift ride ----
  startRide(rec) { this.ride = { rec, s: 0, wait: 0 }; }
  /** One frame on the lift: returns 'done' at the top. hold: the gas speeds the ride up. */
  tickRide(v, dt, hold) {
    const R = this.ride, rec = R.rec, path = rec.path;
    const sp = hold ? 30 : rec.drag ? 4 : rec.speed * 1.6;
    const f0 = this.pathAt(path, R.s);
    if (this.world.isReady(f0.x + f0.tx * 80, f0.z + f0.tz * 80)) R.s += sp * dt;
    const f = this.pathAt(path, Math.min(R.s, rec.L));
    v.x = f.x; v.z = f.z; v.y = rec.drag ? f.g : rec.gondola ? f.y - 3.55 : f.y - 2.85; // (sitting on the chair, standing in the cabin) v.heading = Math.atan2(f.tx, -f.tz);
    v.vx = v.vz = 0; v.vf = 0; v.vy = 0; v.grounded = true; v.riding = rec.drag ? 'drag' : rec.gondola ? 'gondola' : 'chair'; v.pitch = 0; v.roll = 0;
    v.limit = SKI_TOP; v.limitWhy = 'on the lift';
    if (!this.rideChair) {
      this.rideChair = new THREE.Mesh(mergeTwo((rec.gondola ? GEO.cabin : GEO.chair).clone(), GEO.hanger.clone()), rec.gondola ? MATS.cabin : MATS.chair);
      this.group.add(this.rideChair);
    }
    this.rideChair.visible = !rec.drag && !rec.gondola;
    this.rideChair.position.set(f.x, f.y, f.z); this.rideChair.rotation.y = -Math.atan2(f.tx, -f.tz);
    if (R.s < rec.L) return null;
    // off at the top: a few metres on, facing downhill
    const end = path.at(-1), x = end.x + f.tx * 12, z = end.z + f.tz * 12;
    v.x = x; v.z = z; v.y = this.ground(x, z) ?? end.g; v.lastGround = v.y; v.riding = null;
    v.heading = this.downhill(x, z) ?? v.heading;
    this.ride = null; if (this.rideChair) this.rideChair.visible = false;
    this.stats.runs++;
    return 'done';
  }
  /** The heading (radians, as vehicles use) straight down the slope at (x, z). */
  downhill(x, z) {
    const e = 4, g = (a, b) => this.ground(a, b);
    const h1 = g(x + e, z), h2 = g(x - e, z), h3 = g(x, z + e), h4 = g(x, z - e);
    if ([h1, h2, h3, h4].some((h) => h == null)) return null;
    const gx = (h1 - h2) / (2 * e), gz = (h3 - h4) / (2 * e);
    if (Math.hypot(gx, gz) < 1e-3) return null;
    return Math.atan2(-gx, gz); // fwd = (sin h, -cos h) = -grad direction
  }

  /** The floating origin moved: rebuild everything from the map coordinates (rides carry on). */
  rebase() {
    const ride = this.ride;
    this.clear();
    if (ride) {
      const l = ride.rec.lift;
      if (this.buildLift(l)) this.ride = { rec: this.liftsBuilt.at(-1), s: ride.s, wait: 0 };
    }
  }
  clear() {
    for (const [, b] of this.built) for (const m of b.meshes) { this.group.remove(m); m.geometry?.dispose?.(); if (m.isInstancedMesh) m.dispose(); }
    this.built.clear(); this.kicks = []; this.gates = []; this.obst = []; this.grid.clear(); this.liftsBuilt = [];
    if (this.rideChair) { this.group.remove(this.rideChair); this.rideChair = null; }
    this.ride = null;
  }
  dispose() { this.clear(); this.scene.remove(this.group); }
}

function mergeTwo(a, b) {
  const A = a.toNonIndexed(), B = b.toNonIndexed(), g = new THREE.BufferGeometry();
  for (const k of ['position', 'normal']) {
    const x = A.attributes[k].array, y = B.attributes[k].array, z = new Float32Array(x.length + y.length);
    z.set(x); z.set(y, x.length); g.setAttribute(k, new THREE.BufferAttribute(z, 3));
  }
  return g;
}

// ---------- the skier's physics ----------
/**
 * A skier on real terrain: gravity along the slope (a little stronger than real, so the runs are
 * fast), the skis carve the path round to where they point and keep the speed (carving is unlimited
 * drifting: the handbrake skids instead, a hockey stop), the gas tucks (less drag; on the flat it
 * skates), the brake snowploughs. Lips and kickers throw you in the air. Rocks, snowmen, pylons, trees
 * and buildings at speed are a wipeout. Top speed 200 mph.
 */
export function stepSki(v, dt, input, ctx, ev) {
  const w = ctx.world, S = ctx.ski;
  v.surface = 'snow'; v.road = null; v.high = false; v.onDeck = false; v.wet = false; v.rpm = 0;
  v.limit = SKI_TOP; v.limitWhy = 'skiing';
  const H = (x, z) => { let g = w.groundAt(x, z); if (g == null) return null; const k = S?.kickAt(x, z); return k ? Math.max(g, k.y) : g; };
  const g0 = H(v.x, v.z) ?? v.y;
  const e = 2.5;
  const gx = ((w.groundAt(v.x + e, v.z) ?? g0) - (w.groundAt(v.x - e, v.z) ?? g0)) / (2 * e);
  const gz = ((w.groundAt(v.x, v.z + e) ?? g0) - (w.groundAt(v.x, v.z - e) ?? g0)) / (2 * e);
  v.steer += (input.steer - v.steer) * Math.min(1, dt * (input.analog ? 8 : 4));
  let vx = v.vx, vz = v.vz;
  const sp0 = Math.hypot(vx, vz);
  let yaw = 0;
  const near = v.grounded || v.y - g0 < 0.5; // (skimming over little bumps still steers)
  if (v.wipe > 0) { // tumbling: sliding to a stop
    v.wipe -= dt;
    const k = Math.max(0, 1 - (7 * dt) / Math.max(sp0, 0.01)); vx *= k; vz *= k;
    v.drifting = false; v.slip = 0;
    if (v.wipe <= 0) { v.wipe = 0; v.heading = S?.downhill(v.x, v.z) ?? v.heading; }
  } else if (near) {
    const n2 = 1 + gx * gx + gz * gz;
    vx += (-G * gx / n2) * 1.9 * dt; vz += (-G * gz / n2) * 1.9 * dt;
    // turning: quick when slow, wider arcs at speed; the handbrake throws the skis sideways
    const turn = (2.0 / (1 + sp0 / 30)) * (input.handbrake ? 1.6 : 1);
    yaw = v.steer * turn;
    v.heading += yaw * dt;
    let [fx, fz] = v.fwd();
    let vf = vx * fx + vz * fz, vr = vx * -fz + vz * fx;
    // sliding backwards (skis pointing uphill): the skis swing round to the way you're going
    if (vf < -1 && !input.handbrake) { v.heading = Math.atan2(vx, -vz); [fx, fz] = v.fwd(); vf = Math.hypot(vx, vz); vr = 0; }
    const grip = input.handbrake ? 1.3 : 5.5, keep = Math.exp(-grip * dt), lost = Math.abs(vr) * (1 - keep);
    vr *= keep;
    if (!input.handbrake) vf += lost * 0.9 * (vf >= 0 ? 1 : -1); // a carve keeps the speed going round the turn
    const tuck = input.throttle > 0.2, sp = Math.hypot(vf, vr);
    const slope = -(gx * fx + gz * fz); // > 0 facing downhill
    let dec = (tuck ? 0.0008 : 0.0016) * sp * sp + 0.25 + (input.handbrake ? 2.5 + Math.abs(vr) * 0.5 : 0) + input.brake * 5.5;
    if (tuck && vf < 6 && slope < 0.1) vf += 2.4 * dt * input.throttle; // skating on the flat
    const ns = Math.max(0, sp - dec * dt), k = sp > 0.01 ? ns / sp : 0;
    vf *= k; vr *= k;
    vx = fx * vf + -fz * vr; vz = fz * vf + fx * vr;
    v.vf = vf; v.slip = Math.abs(vr);
    v.drifting = sp > 8 && (Math.abs(v.steer) > 0.35 || !!input.handbrake); // carving
    v.tuck = tuck;
  } else {
    v.heading += v.steer * 2.4 * dt; // a spin in the air
    v.drifting = false; v.slip = 0;
  }
  // the speed cap (and never faster than the map loads)
  let sp = Math.hypot(vx, vz);
  const cap = Math.min(SKI_TOP, ctx.loadLimit ?? Infinity);
  if (sp > cap) { const k = (sp > SKI_TOP ? SKI_TOP : sp + (cap - sp) * Math.min(1, dt * 2)) / sp; vx *= k; vz *= k; sp *= k; } // 200 mph is a hard cap; the map-loading limit eases you down
  if (sp > 0.1 && !w.isReady(v.x + (vx / sp) * 40, v.z + (vz / sp) * 40)) { vx = 0; vz = 0; sp = 0; ev.push({ type: 'blocked', why: 'map' }); }
  // a lake: deep snow, hard going
  if (w.isWater(v.x, v.z)) { const k = Math.exp(-dt * 1.5); vx *= k; vz *= k; }
  const px = v.x, pz = v.z;
  v.x += vx * dt; v.z += vz * dt;
  v.vx = vx; v.vz = vz;
  // ---- up and down ----
  const gN = H(v.x, v.z) ?? g0;
  // real ballistics: where the ground drops away faster than gravity can follow (a crest at speed, a
  // kicker's lip, a cliff), you fly
  const rate = Math.max(-60, Math.min(60, (gN - (v.lastGround ?? gN)) / dt));
  v.vy -= G * dt;
  const yb = v.y + v.vy * dt;
  if (yb <= gN) { // on the snow
    if (!v.grounded) {
      const vn = v.vy - rate; // how hard you meet the slope
      if (vn < -17 && !(v.wipe > 0)) wipeout(v, ev, 'landing', S);
      else if (v.air > 0.5 && v.airH > 0.6) { ev.push({ type: 'land', air: v.air, hard: false, dist: v.takeoff ? Math.hypot(v.x - v.takeoff.x, v.z - v.takeoff.z) : 0 }); if (S) S.stats.jumps++; }
    }
    v.y = gN; v.vy = rate; v.grounded = true; v.air = 0; v.airH = 0;
  } else {
    if (v.grounded) v.takeoff = { x: px, z: pz };
    v.grounded = false; v.y = yb; v.air += dt; v.airH = Math.max(v.airH || 0, v.y - gN);
  }
  v.lastGround = gN;
  // ---- things in the way ----
  if (!(v.wipe > 0)) {
    const b = w.collide(v.x, v.z, 0.5, v.y + 0.3);
    if (b) { v.x = b.x; v.z = b.z; if (sp > 7) wipeout(v, ev, 'wall', S); else { v.vx *= 0.3; v.vz *= 0.3; } }
    const o = S?.hitAt(v.x, v.z, v.y, 0.45);
    if (o) {
      const dx = v.x - o.x, dz = v.z - o.z, d = Math.hypot(dx, dz) || 1;
      v.x = o.x + (dx / d) * (o.r + 0.46); v.z = o.z + (dz / d) * (o.r + 0.46);
      if (sp > 6) wipeout(v, ev, o.kind, S); else { v.vx *= 0.2; v.vz *= 0.2; }
    }
    if (S && sp > 3) for (const gt of S.gatesPassed(px, pz, v.x, v.z)) { S.stats.gates++; S.onPoints?.('Gate', 150, gt); }
  }
  if (S) S.stats.top = Math.max(S.stats.top, sp);
  // ---- looks ----
  const [fx, fz] = v.fwd();
  const tp = Math.atan(gx * fx + gz * fz);
  v.pitch += ((v.grounded ? tp : -0.1) - v.pitch) * Math.min(1, dt * 6);
  const lean = v.grounded && !(v.wipe > 0) ? Math.max(-0.75, Math.min(0.75, yaw * sp * 0.045)) : 0;
  v.roll += (lean - v.roll) * Math.min(1, dt * 7);
  v.odo = (v.odo || 0) + Math.hypot(v.x - px, v.z - pz);
  return ev;
}

function wipeout(v, ev, why, S) {
  const sp = Math.hypot(v.vx, v.vz);
  v.wipe = 1.8; v.vx *= 0.35; v.vz *= 0.35; v.drifting = false;
  ev.push({ type: 'crash', impact: Math.min(14, 4 + sp * 0.2), cause: 'wipeout', why });
  if (S) S.stats.wipeouts = (S.stats.wipeouts || 0) + 1;
}
