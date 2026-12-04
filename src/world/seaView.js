// The view from a cruise ship's deck (2026-12-04, the user's idea): open sea to the horizon with
// made-up coasts and islands drifting past, instead of the real map. A cruise is drawn as a straight
// line between ports, which crosses land the real ship would sail round; on the real map the ship
// looked as if it sailed over land. Here the departure coast is behind you at the start, the arrival
// coast rises ahead near the end, and in between islands and headlands come and go on either side,
// the same for everyone on the same cruise (seeded by the trip). The sky follows the real sun.

import * as THREE from 'three';
import * as SunCalc from 'suncalc';
import { rng, hashStr } from '../geo.js';

const SEG = 25000; // metres of route per block of scenery
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const C = { sand: new THREE.Color('#d9c79a'), grass: new THREE.Color('#5f8f4a'), forest: new THREE.Color('#2f5a33'), rock: new THREE.Color('#7b766c'), snow: new THREE.Color('#f2f4f6') };

/** A strip of coast: len metres along the route, its shore at lateral 0, rising to `high` inland (towards +side). */
function coastMesh(r, len, high, depth) {
  const nu = Math.max(8, Math.round(len / 120)), nw = 9;
  const pos = [], col = [], idx = [];
  const ph = [r() * 9, r() * 9, r() * 9];
  for (let i = 0; i <= nu; i++) {
    const u = (i / nu - 0.5) * len, end = sm(0, 0.18, i / nu) * sm(1, 0.82, i / nu); // tapers into the sea at both ends
    const ridge = high * (0.55 + 0.25 * Math.sin(u / 900 + ph[0]) + 0.2 * Math.sin(u / 310 + ph[1])) * end;
    const shore = 60 * Math.sin(u / 700 + ph[2]) + 40 * Math.sin(u / 230 + ph[0]); // a wiggly shoreline
    for (let j = 0; j <= nw; j++) {
      const f = j / nw, w = shore + f * depth;
      let h = j === 0 ? -4 : j === 1 ? 2 * end : ridge * Math.sin(Math.min(1, (f - 0.1) / 0.6) * Math.PI * 0.5) * (1 - sm(0.75, 1, f) * 0.6) + 2;
      h += (j > 1 ? (Math.sin(u / 57 + j) + Math.sin(u / 23 - j * 2)) * high * 0.015 : 0);
      pos.push(w, Math.max(-4, h), u);
      const c = j <= 1 ? C.sand : h > 900 ? C.snow : h > high * 0.75 && high > 250 ? C.rock : (Math.sin(u / 180 + j) > 0.1 ? C.forest : C.grass);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nw; j++) { const a = i * (nw + 1) + j, b = a + nw + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }));
}

export class SeaView {
  constructor() {
    const s = (this.scene = new THREE.Scene());
    this.camera = new THREE.PerspectiveCamera(55, 1, 2, 40000);
    s.fog = new THREE.Fog('#a9c8e4', 3000, 22000);
    this.hemi = new THREE.HemisphereLight('#dcecff', '#2b4a66', 1.5); s.add(this.hemi);
    this.sun = new THREE.DirectionalLight('#fff3dc', 1.6); s.add(this.sun, this.sun.target);
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(80000, 80000).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#1f5d8a' }));
    s.add(this.sea);
    this.land = new THREE.Group(); s.add(this.land);
    this.blocks = new Map(); // block index -> [{ mesh, u, w, side }]
    this.orbit = 0;
  }
  setSize(w, h) { this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  setShip(ship) { if (this.ship !== ship) { if (this.ship) this.scene.remove(this.ship); this.ship = ship; this.scene.add(ship); } }

  /** The scenery for one block of the route (u: metres along the route; w: metres to the right). */
  block(k, seed, total) {
    const out = [], r = rng(hashStr(`${seed}:${k}`));
    const add = (u, w, side, len, high, depth) => { const m = coastMesh(r, len, high, depth); m.scale.x = side; out.push({ mesh: m, u, w }); };
    if (k === -1) add(-1400, 0, 1, 26000, 180 + r() * 260, 5000);    // the port you left, behind you
    if (k === Math.floor(total / SEG)) add(total + 1400, 0, 1, 26000, 180 + r() * 260, 5000); // the port ahead
    if (k >= 0 && k * SEG < total - 6000) {
      for (let n = 0; n < 2; n++) {
        if (r() > 0.55) continue;
        const side = r() < 0.5 ? -1 : 1, u = k * SEG + r() * SEG;
        if (u < 5000 || u > total - 6000) continue;
        add(u, side * (2500 + r() * 6000), side, 2500 + r() * 11000, 40 + r() * r() * 700, 900 + r() * 2200);
      }
    }
    // the ports' coasts lie across the route: turn them sideways
    for (const o of out) if (o.w === 0) { o.mesh.rotation.y = Math.PI / 2; o.mesh.scale.x = o.u < 0 ? -1 : 1; }
    return out;
  }

  /** s: metres sailed; total: the cruise's length (m); seed: the trip; bearing: the ship's real heading (radians). */
  update(dt, { lat, lon, s, total, seed, bearing, now = new Date() }) {
    // scenery within reach: rebuild the blocks around you as you go
    const k0 = Math.floor(s / SEG);
    for (const [k, list] of this.blocks) if (Math.abs(k - k0) > 1) { for (const o of list) { this.land.remove(o.mesh); o.mesh.geometry.dispose(); } this.blocks.delete(k); }
    for (let k = k0 - 1; k <= k0 + 1; k++) if (!this.blocks.has(k)) { const l = this.block(k, seed, total); for (const o of l) this.land.add(o.mesh); this.blocks.set(k, l); }
    // the ship stays at the origin, facing -z; the coast slides past
    for (const [, list] of this.blocks) for (const o of list) o.mesh.position.set(o.w, 0, -(o.u - s));
    const t = performance.now();
    if (this.ship) { this.ship.position.set(0, Math.sin(t / 1400) * 0.3, 0); this.ship.rotation.set(Math.sin(t / 1700) * 0.012, 0, Math.sin(t / 2100) * 0.02); }
    // the sun and the sky, from the real time and place
    const sp = SunCalc.getPosition(now, lat, lon), alt = sp.altitude, day = sm(-0.12, 0.1, alt);
    const az = sp.azimuth + Math.PI - bearing; // compass direction of the sun, relative to the bow
    this.sun.position.set(Math.sin(az) * 1000, Math.max(50, Math.sin(alt) * 1000), -Math.cos(az) * 1000);
    this.sun.intensity = 1.7 * day; this.hemi.intensity = 0.25 + 1.3 * day;
    const sky = new THREE.Color('#0a1422').lerp(new THREE.Color('#9fc4e6'), day);
    if (alt > -0.12 && alt < 0.12) sky.lerp(new THREE.Color('#e9a46a'), 0.35 * (1 - Math.abs(alt) / 0.12)); // dawn and dusk
    this.scene.background = sky; this.scene.fog.color.copy(sky);
    this.sea.material.color.set('#0b2033').lerp(new THREE.Color('#1f5d8a'), day);
    // a slow swing round the ship
    this.orbit += dt * 0.04;
    const a = Math.PI + Math.sin(this.orbit) * 1.2;
    this.camera.position.set(Math.sin(a) * 130, 44, -Math.cos(a) * 130);
    this.camera.lookAt(0, 8, 0);
    return { night: 1 - day };
  }
  clear() { for (const [, list] of this.blocks) for (const o of list) { this.land.remove(o.mesh); o.mesh.geometry.dispose(); } this.blocks.clear(); }
}
