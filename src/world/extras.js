// Gamer extras, placed from the map and the tile's seed (the same for everyone). The seed picks
// two of the first four for each tile, so no tile gets crowded:
//   launch - a big launch ramp in open land, with a bullseye painted where a good jump lands
//   bowl   - a wall-of-death bowl: drive in through the gate and ride round the wall (faster = higher)
//   box    - a parking box in a real car park: come in fast and stop dead inside it
//   pins   - ten giant bowling pins in a car park or a field
//   summit - a flag on the highest road of a hilly tile (king of the hill)
// Each is one mesh (or one instanced mesh), built with the tile and thrown away with it.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { wedge } from './wedge.js';

export const LAUNCH = { L: 18, W: 7, H: 6 };
export const TARGET_D = 30;          // from the lip to the bullseye (a jump at about 68 km/h)
export const TARGET_RINGS = [4, 9, 15];
export const BOWL = { R: 22, H: 6, GATE: 0.45 }; // outer radius, wall height, gate opening (radians)
export const BOX = { L: 6.5, W: 3.4 };

const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; }; // (THREE.Color stores linear values)

const geos = {
  launch: wedge(LAUNCH, '#ff3b30', '#ffffff'),
  pin: (() => {
    const pts = [[0, 0], [0.3, 0], [0.42, 0.35], [0.4, 0.75], [0.22, 1.15], [0.18, 1.3], [0.27, 1.55], [0.22, 1.8], [0, 1.88]].map(([x, y]) => new THREE.Vector2(x, y));
    const g = new THREE.LatheGeometry(pts, 14).toNonIndexed();
    const p = g.attributes.position, col = [];
    for (let i = 0; i < p.count; i++) { const y = p.getY(i), band = y > 1.2 && y < 1.36; col.push(...lin(band ? '#d81e1e' : '#f7f5ef')); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  })(),
  box: (() => { // a painted outline with a stop bar at the far end
    const { L, W } = BOX, t = 0.28, parts = [];
    parts.push(new THREE.BoxGeometry(t, 0.04, L).translate(-W / 2, 0.02, 0), new THREE.BoxGeometry(t, 0.04, L).translate(W / 2, 0.02, 0));
    parts.push(new THREE.BoxGeometry(W, 0.04, t * 2.2).translate(0, 0.02, -L / 2));        // the stop bar (far end: -z is the way in)
    parts.push(new THREE.BoxGeometry(W * 0.5, 0.04, t).translate(0, 0.02, 0));              // a mark across the middle
    return mergeGeometries(parts.map((g) => g.toNonIndexed()));
  })(),
  flag: (() => {
    const pole = new THREE.CylinderGeometry(0.12, 0.16, 9, 8).translate(0, 4.5, 0).toNonIndexed();
    const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.lineTo(3.6, -1.1); sh.lineTo(0, -2.2); sh.closePath();
    const flag = new THREE.ShapeGeometry(sh).translate(0.12, 9, 0).toNonIndexed();
    const paint = (g, hex) => { const c = lin(hex), a = []; for (let i = 0; i < g.attributes.position.count; i++) a.push(...c); g.setAttribute('color', new THREE.Float32BufferAttribute(a, 3)); g.deleteAttribute('uv'); return g; };
    return mergeGeometries([paint(pole, '#e8e8e8'), paint(flag, '#ff2d55')]);
  })(),
};
const mats = {
  launch: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  pin: new THREE.MeshLambertMaterial({ vertexColors: true }),
  box: new THREE.MeshBasicMaterial({ color: '#ffd400', polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
  flag: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, emissive: '#2a0a10' }),
  target: new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
  bowl: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
};

/**
 * h: helpers from addStunts { r (seeded random), rand, open, far, lineOk, fw }
 * Adds st.launch, st.boxes, st.pins, st.bowl and st.summit, and their meshes.
 */
export function addExtras(chunk, st, { r, rand, open, far, lineOk, fw }) {
  st.launch = []; st.boxes = []; st.pins = []; st.bowl = null; st.summit = null;
  const clear = (x, z) => !chunk.isWater(x, z) && !chunk.collide(x, z, 1.6) && Math.abs(x) < chunk.half - 60 && Math.abs(z) < chunk.half - 60;
  const offRoad = (x, z) => { const rd = chunk.roadAt(x, z, 1); return !rd || rd.d > 0.5 || rd.road.c >= 6; };
  const parks = chunk.parking.slice();
  const takePark = () => parks.length ? parks.splice(Math.floor(r() * parks.length), 1)[0] : null;
  const kinds = ['launch', 'bowl', 'box', 'pins'];
  for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
  const want = new Set(kinds.slice(0, 2));
  const used = [];
  const spaced = (x, z, d = 140) => far(used, x, z, d) && far(st.ramps, x, z, 60);

  if (want.has('launch')) {
    for (let k = 0; k < 80; k++) {
      const x = rand(), z = rand(), a = r() * Math.PI * 2;
      if (!open(x, z) || !spaced(x, z) || !lineOk(x, z, a, -60, LAUNCH.L + TARGET_D + 22, 9, open)) continue;
      const [fx, fz] = fw(a), tx = x + fx * (LAUNCH.L + TARGET_D), tz = z + fz * (LAUNCH.L + TARGET_D);
      st.launch.push({ x, z, a, y: chunk.heightAt(x, z), ...LAUNCH, target: { x: tx, z: tz, y: chunk.heightAt(tx, tz) }, key: `${chunk.key}:L0` });
      used.push({ x, z }, { x: tx, z: tz });
      break;
    }
  }
  if (want.has('bowl')) {
    const R = BOWL.R + 3;
    const fits = (x, z) => {
      if (!clear(x, z)) return null;
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < 16; k++) for (const rr of [R * 0.5, R]) {
        const px = x + Math.sin(k * Math.PI / 8) * rr, pz = z + Math.cos(k * Math.PI / 8) * rr;
        if (!clear(px, pz) || !offRoad(px, pz)) return null;
        const y = chunk.heightAt(px, pz); lo = Math.min(lo, y); hi = Math.max(hi, y);
      }
      return hi - lo < 0.9 ? (lo + hi) / 2 : null;
    };
    for (let k = 0; k < 70 && !st.bowl; k++) {
      const p = k < 10 ? takePark() : null;
      const x = p ? p.x : rand(), z = p ? p.z : rand();
      if (!p && !open(x, z)) continue;
      if (!spaced(x, z)) continue;
      const y = fits(x, z);
      if (y == null) continue;
      // the gate faces the nearest road, if there's one close
      let gate = r() * Math.PI * 2;
      for (let a = 0; a < 16; a++) { const g = a * Math.PI / 8, d = R + 12; const rd = chunk.roadAt(x + Math.sin(g) * d, z + Math.cos(g) * d, 2); if (rd && rd.road.c <= 6) { gate = g; break; } }
      st.bowl = { x, z, y: y + 0.03, gate, ...BOWL, key: `${chunk.key}:B0` };
      used.push({ x, z });
    }
  }
  // a car park spot with a clear run-up of 35 m in some direction: { x, z, y, a } or null
  const runUp = (x, z, need = 35) => {
    const a0 = r() * Math.PI * 2;
    for (let k = 0; k < 8; k++) {
      const a = a0 + k * Math.PI / 4, [fx, fz] = fw(a);
      let ok = true;
      for (let d = -need; d <= BOX.L; d += 3) for (const s of [-2, 0, 2]) if (!clear(x + fx * d - fz * s, z + fz * d + fx * s)) { ok = false; break; }
      if (ok) return { x, z, y: chunk.heightAt(x, z), a };
    }
    return null;
  };
  if (want.has('box')) {
    for (let k = 0; k < 40 && st.boxes.length < 2; k++) {
      const p = takePark() || (k > 12 ? (() => { const x = rand(), z = rand(); return open(x, z) ? { x, z } : null; })() : null);
      if (!p || !spaced(p.x, p.z, 90)) continue;
      const s = runUp(p.x, p.z);
      if (!s) continue;
      st.boxes.push({ ...s, ...BOX, key: `${chunk.key}:P${st.boxes.length}` });
      used.push(s);
    }
  }
  if (want.has('pins')) {
    for (let k = 0; k < 40; k++) {
      const p = takePark() || (() => { const x = rand(), z = rand(); return open(x, z) ? { x, z } : null; })();
      if (!p || !spaced(p.x, p.z, 90)) continue;
      const s = runUp(p.x, p.z, 30);
      if (!s) continue;
      const [fx, fz] = fw(s.a);
      // a triangle of ten, point towards you (rows of 1, 2, 3, 4, 1.3 m apart)
      for (let row = 0, n = 0; row < 4; row++) for (let j = 0; j <= row; j++, n++) {
        const along = -row * 1.15, side = (j - row / 2) * 1.3, px = s.x - fx * along - fz * side, pz = s.z - fz * along + fx * side;
        const y = chunk.heightAt(px, pz);
        st.pins.push({ x: px, z: pz, y, x0: px, z0: pz, y0: y, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0, hit: 0 });
      }
      st.pinSet = { x: s.x, z: s.z, key: `${chunk.key}:N0` };
      used.push(s);
      break;
    }
  }
  // king of the hill: the highest road point, in a tile with real hills
  {
    let best = null, lo = Infinity;
    const lim = chunk.half - 70;
    for (const rd of chunk.roads) {
      if (rd.c > 7 || (rd.f & 2)) continue;
      for (let i = 0; i < rd.p.length; i += 3) {
        const x = rd.p[i], y = rd.p[i + 1], z = rd.p[i + 2];
        if (Math.abs(x) > lim || Math.abs(z) > lim) continue;
        lo = Math.min(lo, y);
        if (!best || y > best.y) best = { x, y, z };
      }
    }
    if (best && best.y - lo > 45) st.summit = { ...best, key: `${chunk.key}:H` };
  }

  // ---- meshes ----
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const add = (m) => { chunk.group.add(m); st.meshes.push(m); return m; };
  if (st.launch.length) {
    const im = new THREE.InstancedMesh(geos.launch, mats.launch, st.launch.length);
    st.launch.forEach((o, i) => im.setMatrixAt(i, m4.compose(v.set(o.x, o.y - 0.05, o.z), q.setFromEuler(e.set(0, -o.a, 0)), one)));
    add(im);
    for (const o of st.launch) add(target(chunk, o.target));
  }
  if (st.bowl) add(bowlMesh(st.bowl));
  if (st.boxes.length) {
    const im = new THREE.InstancedMesh(geos.box, mats.box, st.boxes.length);
    st.boxes.forEach((o, i) => im.setMatrixAt(i, m4.compose(v.set(o.x, o.y + 0.04, o.z), q.setFromEuler(e.set(0, -o.a, 0)), one)));
    add(im);
  }
  if (st.pins.length) {
    st.pinMesh = add(new THREE.InstancedMesh(geos.pin, mats.pin, st.pins.length));
    st.pins.forEach((o, i) => st.pinMesh.setMatrixAt(i, m4.compose(v.set(o.x, o.y, o.z), q.identity(), one)));
  }
  if (st.summit) {
    const m = new THREE.Mesh(geos.flag, mats.flag);
    m.position.set(st.summit.x, st.summit.y - 0.2, st.summit.z);
    add(m);
  }
}

// The bullseye: rings painted on the ground, following its slopes.
function target(chunk, t) {
  const pos = [], col = [], R = TARGET_RINGS[2], N = 36, M = 9;
  const red = lin('#e0312b'), white = lin('#f4f1e8'), gold = lin('#ffd23f');
  const ring = (rad) => (rad <= TARGET_RINGS[0] ? gold : rad <= TARGET_RINGS[1] ? red : white);
  const pt = (rad, ang) => { const x = t.x + Math.sin(ang) * rad, z = t.z + Math.cos(ang) * rad; return [x, chunk.heightAt(x, z) + 0.1, z]; };
  for (let j = 0; j < M; j++) {
    const r0 = (j / M) * R, r1 = ((j + 1) / M) * R, c = ring((r0 + r1) / 2);
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2;
      const A = pt(r0, a0), B = pt(r0, a1), C = pt(r1, a0), D = pt(r1, a1);
      pos.push(...A, ...C, ...B, ...B, ...C, ...D);
      for (let n = 0; n < 6; n++) col.push(...c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return new THREE.Mesh(g, mats.target);
}

// The bowl: a flat floor, then a quarter-circle wall rising to near vertical, and a lip; an opening for the gate.
function bowlMesh(b) {
  const { R, H } = b, wr = H, pts = [new THREE.Vector2(0.01, 0), new THREE.Vector2(R - wr, 0)];
  for (let k = 1; k <= 10; k++) { const ph = (k / 10) * (Math.PI / 2) * 0.95; pts.push(new THREE.Vector2(R - wr + wr * Math.sin(ph), wr - wr * Math.cos(ph))); }
  const top = pts[pts.length - 1];
  pts.push(new THREE.Vector2(R + 0.7, top.y), new THREE.Vector2(R + 0.9, 0));
  const g = new THREE.LatheGeometry(pts, 48, b.gate + BOWL.GATE / 2, Math.PI * 2 - BOWL.GATE).toNonIndexed();
  const p = g.attributes.position, col = [];
  const floor = lin('#5b6770'), floor2 = lin('#4d5860'), wall = lin('#ff7a1a'), wall2 = lin('#ffffff'), lip = lin('#1f6fd0');
  for (let i = 0; i < p.count; i += 3) {
    const y = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
    const ang = Math.atan2(p.getX(i), p.getZ(i)), band = Math.floor((ang + Math.PI) / (Math.PI / 12)) % 2;
    const c = y < 0.05 ? (Math.floor(Math.hypot(p.getX(i), p.getZ(i)) / 3) % 2 ? floor : floor2) : y > H * 0.9 ? lip : band ? wall : wall2;
    for (let n = 0; n < 3; n++) col.push(...c);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mats.bowl);
  m.position.set(b.x, b.y, b.z);
  return m;
}

/** Height (y above the floor) and up-direction factor of the bowl wall at angle ph (0 = floor edge, up to 0.95·π/2). */
export function bowlWall(b, ph) {
  const wr = b.H;
  return { r: b.R - wr + wr * Math.sin(ph), y: wr - wr * Math.cos(ph) };
}

/** Knocked pins tumble until they settle. */
export function animateExtras(ch, dt, groundAt) {
  const st = ch.stunts;
  if (!st?.pinMesh || !st.pinsMoving) return;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  let moving = false;
  st.pins.forEach((c, i) => {
    if (c.hit) {
      c.hit += dt;
      c.vy -= 9.81 * dt; c.x += c.vx * dt; c.z += c.vz * dt; c.y += c.vy * dt;
      c.rx = Math.min(Math.PI / 2, c.rx + Math.abs(c.vz) * dt * 1.2 + dt * 2); c.rz += c.vx * dt * 0.6;
      const g = groundAt(ch, c.x, c.z) ?? c.y0;
      if (c.y < g) { c.y = g; c.vy = Math.abs(c.vy) > 2 ? -c.vy * 0.3 : 0; c.vx *= 0.7; c.vz *= 0.7; }
      if (c.hit < 4) moving = true; else { c.vx = c.vz = c.vy = 0; }
      // a flying pin knocks over the ones it meets
      const sp = Math.hypot(c.vx, c.vz);
      if (sp > 1.5) for (const o of st.pins) if (!o.hit && Math.abs(o.x - c.x) < 0.8 && Math.abs(o.z - c.z) < 0.8) {
        o.hit = 0.001; o.vx = c.vx * 0.6 + (o.x - c.x) * 2; o.vz = c.vz * 0.6 + (o.z - c.z) * 2; o.vy = 1.5; o.ry = c.ry; moving = true;
      }
    }
    e.set(c.rx, c.ry || 0, c.rz, 'YXZ');
    st.pinMesh.setMatrixAt(i, m4.compose(v.set(c.x, c.y, c.z), q.setFromEuler(e), one));
  });
  st.pinMesh.instanceMatrix.needsUpdate = true;
  st.pinsMoving = moving;
}
