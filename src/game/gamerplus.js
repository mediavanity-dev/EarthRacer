// Gamer mode, the game layer: things to chase, beat and collect, all built from the map and seeded
// by the tile and the date (the same for everyone), drawing nothing a tile doesn't already have.
//   tile card     - each tile's list of things to do; finish it to claim the tile (gold on the minimap)
//   golden car    - one gold car in the traffic now and then: tag it for coins
//   getaway van   - sometimes a van makes a run for it: ram it three times before it gets away
//   level crossing- cross just ahead of a train (the closer, the more points)
//   roundabouts   - lap timer and record for every real roundabout
//   summit        - king of the hill: race to the flag on the highest road of a hilly tile
//   parking box   - come in fast and stop dead inside the box
//   bowling pins  - knock them down; a strike is all ten
//   launch ramp   - land on the bullseye
//   bowl          - ride the wall of death (faster = higher up the wall)
//   sky tracks    - medals against a par time, a ghost of your best run, a daily twist per track,
//                   and chains (reach the next track in time to keep the multiplier)
//   hot delivery  - a delivery against a clock that only checkpoints top up
import * as THREE from 'three';
import { rng, hashStr, haversine } from '../geo.js';
import { profile, save, today } from './profile.js';
import { frameAt, parTime, cross as cross3, v3n } from '../world/skytrack.js';
import { TARGET_RINGS, BOWL, bowlWall } from '../world/extras.js';
import { DRIFT, driftAt } from '../world/drift.js';

const TAU = Math.PI * 2;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const now = () => performance.now();

export const TILE_ITEMS = {
  style: { icon: '✨', what: 'Earn 2,000 style points here' },
  coins: { icon: '🪙', what: 'Pick up 25 coins here' },
  sky: { icon: '🎢', what: 'Win a medal on the sky track' },
  launch: { icon: '🎯', what: 'Land on the bullseye' },
  bowl: { icon: '🌀', what: 'Ride 3 laps of the bowl wall' },
  box: { icon: '🅿️', what: 'Stop dead in a parking box' },
  pins: { icon: '🎳', what: 'Knock down 8 pins in one go' },
  hill: { icon: '⛳', what: 'Reach the summit flag in time' },
  rbt: { icon: '🔄', what: 'Lap a roundabout' },
  train: { icon: '🚆', what: 'Beat a train over a level crossing' },
  drift: { icon: '🏁', what: 'Drift the sky track (a lap or a downhill run) without touching a barrier' },
};
const TWISTS = {
  back: 'ride it backwards (from the far end)',
  nobrake: 'no brakes, start to finish',
  loop: 'keep above 70 km/h through the loop',
  coins: 'grab every coin on the main deck',
};
export const MEDALS = ['', '🥉 Bronze', '🥈 Silver', '🥇 Gold'];
const MEDAL_PAY = [0, 40, 80, 150];

function emojiTex(e) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); g.font = '52px serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(e, 32, 36);
  return new THREE.CanvasTexture(c);
}

export class GamerPlus {
  /** ctx: { scene, world, traffic, trains, sound, input, toast, sidePop, stylePop, checkUnlocks, buildModel, game, fmtTime, fmtDist, taskEl } */
  constructor(ctx) {
    Object.assign(this, ctx);
    const gp = (profile.gp ||= {});
    for (const k of ['tiles', 'sky', 'rbt', 'hill', 'twist', 'drift']) gp[k] ||= {};
    this.dr = null; this.driftHinted = new Set();
    this.gp = gp;
    this.cool = { gold: now() + 20000, van: now() + 90000 };
    this.sprites = {};
    for (const [k, e] of [['gold', '⭐'], ['van', '💰']]) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTex(e), transparent: true, depthWrite: false }));
      s.scale.setScalar(2.6); s.visible = false; this.scene.add(s); this.sprites[k] = s;
    }
    this.crossSide = new Map(); this.crossCool = new Map();
    this.rb = null; this.hill = null; this.hillCool = new Map();
    this.box = { fastT: 0, done: new Map() };
    this.pinRun = null; this.arm = null; this.chain = null; this.toldTile = new Set();
    this.clock = 0;
  }

  on() { return (profile.settings.mode || 'explorer') === 'gamer'; }
  /** A tile is rebuilt when its building detail arrives: the same tile (same key) with fresh stunts,
   *  which are the same as before (they're seeded). Returns the live copy of a tile, or null. */
  live(ch) { if (ch.group.parent) return ch; return this.world.readyChunks().find((c) => c.key === ch.key) || null; }
  chunkOf(v) { return this.world.chunkAt(v.x, v.z); }
  W(ch, x, z) { return { x: ch.ox + x * ch.sx, z: ch.oz + z }; }

  // ---------- the tile card ----------
  card(key) { const t = (this.gp.tiles[key] ||= { s: 0, c: 0, d: [] }); t.at = Date.now(); return t; }
  /** The items this tile's card has (it depends on what's here). */
  itemsFor(ch) {
    const st = ch?.stunts;
    if (!st || st.mode !== 'gamer') return [];
    const out = ['style', 'coins'];
    if (st.sky) out.push('sky');
    if (st.launch?.length) out.push('launch');
    if (st.bowl) out.push('bowl');
    if (st.boxes?.length) out.push('box');
    if (st.pins?.length) out.push('pins');
    if (st.summit) out.push('hill');
    if (this.rbtsFor(ch).length) out.push('rbt');
    if (this.crossingsFor(ch).length) out.push('train');
    if (st.drift) out.push('drift');
    return out;
  }
  credit(ch, id) {
    if (!ch || !this.on()) return;
    const t = this.card(ch.key), items = this.itemsFor(ch);
    if (!items.includes(id) || t.d.includes(id) || t.cl) return;
    t.d.push(id); save();
    const done = items.filter((i) => t.d.includes(i)).length;
    if (done >= items.length) {
      t.cl = Date.now(); profile.coins += 500; profile.stats.tilesClaimed = (profile.stats.tilesClaimed || 0) + 1; save();
      this.sound.chime();
      this.toast(`🏆 <b>Tile claimed${ch.areaName ? `: ${ch.areaName}` : ''}!</b> Every item on its card done. +500 coins. It shows gold on your minimap.`, { ms: 7000 });
      this.checkUnlocks();
    } else this.sidePop(`<b>${TILE_ITEMS[id].icon} Tile card ${done}/${items.length}</b><br><span class="dim">${TILE_ITEMS[id].what} ✓</span>`, 'note', 4000);
    this.prune();
  }
  addStyle(pts) {
    const ch = this.game.v && this.chunkOf(this.game.v);
    if (!ch || !this.on()) return;
    const t = this.card(ch.key); t.s += pts;
    if (t.s >= 2000) this.credit(ch, 'style');
  }
  addCoin(ch) {
    if (!ch || !this.on()) return;
    const t = this.card(ch.key); t.c++;
    if (t.c >= 25) this.credit(ch, 'coins');
  }
  prune() {
    const keys = Object.keys(this.gp.tiles);
    if (keys.length < 400) return;
    keys.filter((k) => !this.gp.tiles[k].cl).sort((a, b) => (this.gp.tiles[a].at || 0) - (this.gp.tiles[b].at || 0)).slice(0, 80).forEach((k) => delete this.gp.tiles[k]);
  }
  /** Claimed tiles around, as world rectangles for the minimap. */
  claimed() {
    const out = [];
    for (const ch of this.world.readyChunks()) if (this.gp.tiles[ch.key]?.cl) out.push({ x: ch.ox, z: ch.oz, half: ch.half - 80, sx: ch.sx });
    return out;
  }
  cardHtml(ch) {
    const items = this.itemsFor(ch);
    if (!items.length) return '';
    const t = this.gp.tiles[ch.key] || { s: 0, c: 0, d: [] };
    const done = items.filter((i) => t.d.includes(i)).length;
    return `<h3>🏆 Tile card${ch.areaName ? `: ${ch.areaName}` : ''} · ${done}/${items.length}${t.cl ? ' · claimed' : ''}</h3><p class="note">Do everything on a tile's card to claim it (+500 coins; it shows gold on the minimap). Each tile's card lists what's there.</p><div class="list">${items.map((i) => {
      const ok = t.d.includes(i), prog = i === 'style' ? ` (${Math.min(2000, Math.round(t.s)).toLocaleString()}/2,000)` : i === 'coins' ? ` (${Math.min(25, t.c)}/25)` : '';
      return `<div class="item"><div class="ic">${TILE_ITEMS[i].icon}</div><div class="tx"><b>${TILE_ITEMS[i].what}</b><small>${ok ? 'Done ✓' : `Not yet${prog}`}</small></div></div>`;
    }).join('')}</div>`;
  }

  // ---------- every frame (Gamer mode, driving) ----------
  tick(dt, v) {
    if (!this.on() || !v) { this.hideSprites(); return; }
    const ch = this.chunkOf(v);
    if (ch && !this.toldTile.has(ch.key) && ch.stunts?.mode === 'gamer') {
      this.toldTile.add(ch.key);
      const items = this.itemsFor(ch), t = this.gp.tiles[ch.key];
      if (items.length && !t?.cl) setTimeout(() => this.sidePop(`<b>🏆 Tile card ${items.filter((i) => t?.d.includes(i)).length}/${items.length}</b><br><span class="dim">☰ Things to do shows what's here</span>`, 'note', 4500), 1500);
    }
    this.specials(dt, v);
    const side = this.dr?.phase === 'run'; // on a drift track the panel moves out of the way, to the left
    if (side !== this.sideTask) { this.sideTask = side; this.taskEl().classList.toggle('side', side); }
    if (this.dr?.phase === 'run') this.driftRun(v);
    else if (ch && !this.dr && v.spec.terrain === 'land' && !this.game.sky && !this.game.elevator) this.driftDoor(ch, v);
    if (v.spec.terrain === 'land' && !this.game.sky && !v.high && !this.dr) {
      if (ch) { this.crossings(ch, v); this.roundabout(ch, v); this.parking(ch, v); this.bowlWalls(ch, v); this.launcher(ch, v); }
    }
    this.pins(dt, v);
    this.summit(dt, v);
    this.tickChain();
  }
  hideSprites() { for (const s of Object.values(this.sprites)) s.visible = false; }

  // ---------- golden car and getaway van ----------
  specials(dt, v) {
    const tr = this.traffic;
    if (!tr.density) { this.hideSprites(); return; }
    const gold = tr.cars.find((c) => c.special === 'gold'), van = tr.cars.find((c) => c.special === 'van');
    if ((this.clock -= dt) <= 0) {
      this.clock = 5;
      if (!gold && now() > this.cool.gold) { const c = tr.spawn(v, this.world, { special: 'gold' }); if (c) this.cool.gold = now() + 60000; }
      if (!van && !this.vanOn && now() > this.cool.van && Math.random() < 0.3) {
        const c = tr.spawn(v, this.world, { special: 'van' });
        if (c) { this.vanOn = { hits: 0, last: 0 }; this.toast('🚐💰 <b>A getaway van is making a run for it!</b> Ram it three times before it gets away (purple on the minimap).', { ms: 6000 }); this.sound.whoosh(); }
      }
    }
    if (this.vanOn && !van) { // out of range: it got away
      this.vanOn = null; this.cool.van = now() + 240000;
      this.toast('🚐 The getaway van got away. Another will try its luck later.', { ms: 4000 });
    }
    for (const [k, c] of [['gold', gold], ['van', van]]) {
      const s = this.sprites[k];
      s.visible = !!c;
      if (c) s.position.set(c.x, c.y + 3.4 + Math.sin(now() / 250) * 0.2, c.z);
    }
  }
  onTrafficHit(c, J) {
    if (!this.on()) return;
    if (c.special === 'gold' && J > 1) {
      c.special = null; this.cool.gold = now() + 120000;
      profile.coins += 250; profile.stats.goldCars = (profile.stats.goldCars || 0) + 1;
      this.stylePop('Golden car tagged', 300); this.toast('⭐ Golden car tagged! +250 coins. Another will turn up later.', { ms: 3500 });
      save(); this.checkUnlocks();
    } else if (c.special === 'van' && J > 2 && this.vanOn && now() - this.vanOn.last > 1200) {
      this.vanOn.last = now(); this.vanOn.hits++;
      if (this.vanOn.hits >= 3) {
        c.special = null; c.caught = true; this.vanOn = null; this.cool.van = now() + 300000;
        profile.coins += 400; profile.stats.vans = (profile.stats.vans || 0) + 1;
        this.stylePop('Getaway van stopped', 500); this.toast('🚐 <b>Stopped the getaway van!</b> +400 coins.', { ms: 4000 });
        save(); this.checkUnlocks();
      } else this.sidePop(`<b>🚐 Hit ${this.vanOn.hits}/3</b><br><span class="dim">Keep after it!</span>`, 'note', 2500);
    }
  }

  // ---------- level crossings: beat the train ----------
  crossingsFor(ch) {
    if (ch._xings) return ch._xings;
    const out = [];
    const rails = (ch.rails || []).filter((r) => !r.s && r.k !== 'tram' && r.k !== 'subway');
    for (const r of rails) {
      const a = r.p;
      for (let i = 3; i < a.length; i += 3) {
        const ax = a[i - 3], az = a[i - 1], bx = a[i], bz = a[i + 2];
        const x0 = Math.min(ax, bx) - 1, x1 = Math.max(ax, bx) + 1, z0 = Math.min(az, bz) - 1, z1 = Math.max(az, bz) + 1;
        for (const rd of ch.roads) {
          if (rd.c > 6 || (rd.f & 2)) continue;
          const p = rd.p;
          for (let k = 3; k < p.length; k += 3) {
            const cx = p[k - 3], cz = p[k - 1], dx = p[k], dz = p[k + 2];
            if (Math.max(cx, dx) < x0 || Math.min(cx, dx) > x1 || Math.max(cz, dz) < z0 || Math.min(cz, dz) > z1) continue;
            const r1x = bx - ax, r1z = bz - az, r2x = dx - cx, r2z = dz - cz, den = r1x * r2z - r1z * r2x;
            if (Math.abs(den) < 1e-6) continue;
            const t = ((cx - ax) * r2z - (cz - az) * r2x) / den, u = ((cx - ax) * r1z - (cz - az) * r1x) / den;
            if (t < 0 || t > 1 || u < 0 || u > 1) continue;
            const x = ax + r1x * t, z = az + r1z * t, L = Math.hypot(r1x, r1z) || 1;
            if (out.some((o) => Math.hypot(o.x - x, o.z - z) < 15)) continue;
            out.push({ x, z, y: a[i - 2], dx: r1x / L, dz: r1z / L, key: `${ch.key}:x${out.length}` });
          }
        }
      }
    }
    return (ch._xings = out);
  }
  crossings(ch, v) {
    for (const o of this.crossingsFor(ch)) {
      const p = this.W(ch, o.x, o.z), ex = v.x - p.x, ez = v.z - p.z;
      if (Math.abs(ex) > 30 || Math.abs(ez) > 30) { this.crossSide.delete(o.key); continue; }
      const side = Math.sign(ex * -o.dz + ez * o.dx) || 1, along = Math.abs(ex * o.dx + ez * o.dz);
      const prev = this.crossSide.get(o.key);
      this.crossSide.set(o.key, side);
      if (!prev || prev === side || along > 12 || now() < (this.crossCool.get(o.key) || 0)) continue;
      // crossed: was a train coming?
      let best = null;
      for (const t of this.trains.list) {
        for (let d = 0; d <= 260; d += 4) {
          const q = this.trains.at(t, t.s + d);
          if (!q) break;
          if (Math.abs(q[0] - p.x) < 9 && Math.abs(q[2] - p.z) < 9 && Math.hypot(q[0] - p.x, q[2] - p.z) < 7) { const time = d / Math.max(1, t.speed); if (!best || time < best) best = time; break; }
        }
      }
      if (best != null && best < 6) {
        this.crossCool.set(o.key, now() + 10000);
        profile.stats.trainDodges = (profile.stats.trainDodges || 0) + 1;
        this.stylePop(`Beat the train by ${best.toFixed(1)} s`, 150 + Math.round(350 * (1 - best / 6)));
        this.credit(ch, 'train'); this.checkUnlocks();
      }
    }
  }

  // ---------- roundabouts: lap timer and record ----------
  rbtsFor(ch) {
    if (ch._rbts) return ch._rbts;
    // Roundabouts come in pieces that rarely meet end to end in map tiles, so they're found by a vote:
    // every three neighbouring points along a road vote for the centre of the circle through them
    // (when it's roundabout-sized), and a centre counts when its votes come from all the way round.
    const votes = new Map(), CELL = 5;
    for (const rd of ch.roads) {
      if (rd.c > 5 || (rd.f & 2)) continue;
      const p = rd.p, n = p.length / 3;
      for (let i = 1; i < n - 1; i++) {
        const ax = p[i * 3 - 3], az = p[i * 3 - 1], bx = p[i * 3], bz = p[i * 3 + 2], cx = p[i * 3 + 3], cz = p[i * 3 + 5];
        const d = 2 * (ax * (bz - cz) + bx * (cz - az) + cx * (az - bz));
        if (Math.abs(d) < 1e-6) continue;
        const a2 = ax * ax + az * az, b2 = bx * bx + bz * bz, c2 = cx * cx + cz * cz;
        const ox = (a2 * (bz - cz) + b2 * (cz - az) + c2 * (az - bz)) / d, oz = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
        const r = Math.hypot(bx - ox, bz - oz);
        if (r < 9 || r > 55) continue;
        const k = `${Math.round(ox / CELL)},${Math.round(oz / CELL)}`;
        let v = votes.get(k); if (!v) votes.set(k, (v = { x: 0, z: 0, r: 0, n: 0, bins: 0, w: rd.w }));
        v.x += ox; v.z += oz; v.r += r; v.n++;
        v.bins |= 1 << Math.floor(((Math.atan2(bx - ox, bz - oz) + Math.PI) / TAU) * 12) % 12;
      }
    }
    const out = [];
    const bits = (m) => { let c = 0; for (; m; m &= m - 1) c++; return c; };
    for (const [k, v] of votes) {
      // a centre's votes can straddle two cells: pool the neighbours
      const [gx, gz] = k.split(',').map(Number);
      let bins = 0, n = 0, x = 0, z = 0, r = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const u = votes.get(`${gx + i},${gz + j}`); if (u) { bins |= u.bins; n += u.n; x += u.x; z += u.z; r += u.r; } }
      if (bits(bins) < 9 || n < 6) continue;
      x /= n; z /= n; r /= n;
      if (out.some((o) => Math.hypot(o.x - x, o.z - z) < Math.max(12, o.r))) continue;
      out.push({ x, z, r, w: v.w, key: `${ch.key}:${Math.round(x)},${Math.round(z)}` });
    }
    return (ch._rbts = out);
  }
  roundabout(ch, v) {
    const sp = Math.hypot(v.vx, v.vz);
    let on = null;
    for (const o of this.rbtsFor(ch)) {
      const p = this.W(ch, o.x, o.z), d = Math.hypot(v.x - p.x, v.z - p.z);
      if (Math.abs(d - o.r) < Math.max(5, o.w * 0.75)) { on = { o, ang: Math.atan2(v.x - p.x, v.z - p.z) }; break; }
    }
    const R = this.rb;
    if (!on || sp < 3) {
      if (R && now() - R.seen > 800) this.rb = null;
      return;
    }
    if (!R || R.key !== on.o.key) { this.rb = { key: on.o.key, last: on.ang, acc: 0, t0: now(), seen: now(), laps: 0 }; return; }
    R.seen = now();
    R.acc += wrap(on.ang - R.last); R.last = on.ang;
    if (Math.abs(R.acc) >= TAU) {
      const secs = (now() - R.t0) / 1000;
      R.acc -= Math.sign(R.acc) * TAU; R.t0 = now(); R.laps++;
      const best = this.gp.rbt[R.key], record = !best || secs < best;
      if (record) { this.gp.rbt[R.key] = +secs.toFixed(2); const ks = Object.keys(this.gp.rbt); if (ks.length > 300) delete this.gp.rbt[ks[0]]; }
      profile.stats.rbtLaps = (profile.stats.rbtLaps || 0) + 1; save();
      this.stylePop(`Roundabout lap ${secs.toFixed(1)} s${record ? (best ? ' · record!' : ' · first lap') : ` · record ${best.toFixed(1)} s`}${R.laps > 1 ? ` ×${R.laps}` : ''}`, 60 + (record && best ? 140 : 0) + R.laps * 10);
      this.credit(ch, 'rbt');
    }
  }

  // ---------- parking boxes ----------
  parking(ch, v) {
    const sp = Math.hypot(v.vx, v.vz);
    for (const o of ch.stunts?.boxes || []) {
      const p = this.W(ch, o.x, o.z), dx = v.x - p.x, dz = v.z - p.z;
      if (Math.abs(dx) > 45 || Math.abs(dz) > 45) continue;
      if (sp > 11) this.box.fastT = now();
      if (sp > 0.4 || now() - this.box.fastT > 5000 || now() < (this.box.done.get(o.key) || 0)) continue;
      const fx = Math.sin(o.a), fz = -Math.cos(o.a), u = dx * fx + dz * fz, w = dx * -fz + dz * fx;
      if (Math.abs(u) > o.L / 2 - 0.4 || Math.abs(w) > o.W / 2 - 0.3) continue;
      const [hx, hz] = v.fwd();
      if (hx * fx + hz * fz < 0.94) continue; // nose in, straight
      const err = Math.abs(w) / (o.W / 2) + Math.abs(u) / (o.L / 2);
      this.box.done.set(o.key, now() + 60000);
      profile.stats.parks = (profile.stats.parks || 0) + 1; save();
      this.stylePop(err < 0.35 ? 'Perfect park' : 'Parked in the box', Math.round(400 * (1 - err / 2)));
      this.credit(ch, 'box'); this.checkUnlocks();
    }
  }

  // ---------- bowling pins ----------
  /** Called by the cone loop when a pin is knocked. */
  pinHit(ch) {
    if (!this.pinRun || this.pinRun.key !== ch.key) this.pinRun = { key: ch.key, ch, t: now() };
  }
  pins(dt, v) {
    const P = this.pinRun;
    if (P && now() - P.t > 2500 && !P.scored) {
      P.scored = true;
      const n = P.ch.stunts?.pins?.filter((p) => p.hit).length || 0;
      if (n) {
        if (n >= 10) profile.stats.strikes = (profile.stats.strikes || 0) + 1;
        this.stylePop(n >= 10 ? 'STRIKE!' : `Pins ×${n}`, n >= 10 ? 600 : n * 30);
        if (n >= 8) this.credit(P.ch, 'pins');
        save(); this.checkUnlocks();
      }
    }
    // stand them up again once you're away from them
    if (P && P.scored && now() - P.t > 15000) {
      const st = P.ch.stunts, s = st?.pinSet;
      if (!s) { this.pinRun = null; return; }
      const p = this.W(P.ch, s.x, s.z);
      if (Math.hypot(v.x - p.x, v.z - p.z) > 40) {
        for (const c of st.pins) Object.assign(c, { x: c.x0, z: c.z0, y: c.y0, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0, hit: 0 });
        st.pinsMoving = true; // (one more pass of the animation puts them back)
        for (const c of st.pins) c.hit = 0;
        this.pinRun = null;
      }
    }
  }

  // ---------- launch ramp and bullseye ----------
  launcher(ch, v) {
    for (const o of ch.stunts?.launch || []) {
      const p = this.W(ch, o.x, o.z), dx = v.x - p.x, dz = v.z - p.z;
      if (Math.abs(dx) > 25 || Math.abs(dz) > 25) continue;
      const fx = Math.sin(o.a), fz = -Math.cos(o.a), u = dx * fx + dz * fz, w = dx * -fz + dz * fx;
      if (u > 0 && u < o.L + 1 && Math.abs(w) < o.W / 2) this.arm = { ch, o, t: now() };
    }
  }
  onLand(v) {
    const A = this.arm;
    if (!A || now() - A.t > 7000) return false;
    this.arm = null;
    const T = this.W(A.ch, A.o.target.x, A.o.target.z), d = Math.hypot(v.x - T.x, v.z - T.z);
    const [r0, r1, r2] = TARGET_RINGS;
    if (d > r2) { this.sidePop(`<b>🎯 Missed the target</b><br><span class="dim">${Math.round(d - r2)} m out. Speed decides the distance.</span>`, 'note', 3000); return false; }
    profile.stats.bullseyes = (profile.stats.bullseyes || 0) + (d <= r0 ? 1 : 0); save();
    this.stylePop(d <= r0 ? 'BULLSEYE!' : d <= r1 ? 'Inner ring' : 'On the target', d <= r0 ? 600 : d <= r1 ? 300 : 120);
    this.credit(A.ch, 'launch'); this.checkUnlocks();
    return true;
  }

  // ---------- the bowl (wall of death) ----------
  bowlWalls(ch, v) {
    const b = ch.stunts?.bowl;
    if (!b || performance.now() < (this.game.skyCool || 0)) return;
    const c = this.W(ch, b.x, b.z), dx = v.x - c.x, dz = v.z - c.z, r = Math.hypot(dx, dz);
    if (r > b.R + 4) return;
    const th = Math.atan2(dx, dz), inGate = Math.abs(wrap(th - b.gate)) < BOWL.GATE / 2 - 0.05, rad = v.spec.radius || 1.2;
    const nx = dx / (r || 1), nz = dz / (r || 1), vr = v.vx * nx + v.vz * nz, tx = nz, tz = -nx, vt = v.vx * tx + v.vz * tz;
    if (inGate) return;
    if (r > b.R + 0.9 - 0.2 && r < b.R + 0.9 + rad) { // the outside of the wall
      const k = b.R + 0.9 + rad; v.x = c.x + nx * k; v.z = c.z + nz * k;
      if (vr < 0) { v.vx -= nx * vr * 1.5; v.vz -= nz * vr * 1.5; if (-vr > 3) { this.sound.crash(-vr * 0.4); this.game.shake = 0.2; } }
      v.vf = Math.hypot(v.vx, v.vz) * Math.sign(v.vx * Math.sin(v.heading) - v.vz * Math.cos(v.heading) || 1);
      return;
    }
    if (r > b.R - b.H + 0.5 && r <= b.R + 0.7) { // inside, onto the wall: ride it, or bump back if too slow
      if (Math.abs(vt) > 4.5 && !v.flying) { this.enterBowl(ch, b, th, Math.sign(vt), Math.abs(vt)); return; }
      const k = b.R - b.H + 0.5; v.x = c.x + nx * k; v.z = c.z + nz * k;
      if (vr > 0) { v.vx -= nx * vr * 1.3; v.vz -= nz * vr * 1.3; }
      v.vf = Math.hypot(v.vx, v.vz) * Math.sign(v.vx * Math.sin(v.heading) - v.vz * Math.cos(v.heading) || 1);
    }
  }
  enterBowl(ch, b, th, dirn, sp) {
    this.game.sky = { bowl: b, ch, th, dirn, v: sp, ph: 0.12, acc: 0, laps: 0, minPh: 9, q: new THREE.Quaternion(), f: null, t0: now() };
    this.sound.whoosh();
    if (!profile.bowlSeen) { profile.bowlSeen = true; save(); this.toast('🌀 On the wall of death. Hold the throttle to climb the wall; slow down to drop off.', { ms: 5500 }); }
  }
  /** The bowl has the wheel (called in fixed steps while game.sky.bowl). */
  tickBowl(v, dt, inp) {
    const S = this.game.sky;
    if (S.ch.stunts?.bowl !== S.bowl) { const nc = this.live(S.ch); if (nc?.stunts?.bowl) { S.ch = nc; S.bowl = nc.stunts.bowl; } }
    const b = S.bowl, ch = S.ch;
    if (ch.stunts?.bowl !== b) { this.leaveBowl(v); return; }
    const PH = (Math.PI / 2) * 0.88;
    S.v = Math.max(0, Math.min(27, S.v + (inp.throttle * 9 - inp.brake * 14 - 0.006 * S.v * S.v - 2.5 * Math.sin(S.ph)) * dt));
    const want = PH * Math.min(1, Math.max(0, (S.v - 8) / 13));
    S.ph += (want - S.ph) * Math.min(1, dt * 2.2);
    S.minPh = Math.min(S.minPh, S.ph);
    const wall = bowlWall(b, S.ph), rr = Math.max(4, wall.r);
    const dth = (S.dirn * S.v / rr) * dt;
    S.th += dth; S.acc += Math.abs(dth);
    if (S.acc >= TAU) {
      S.acc -= TAU; S.laps++;
      const top = S.minPh > PH * 0.75;
      profile.stats.bowlLaps = (profile.stats.bowlLaps || 0) + 1; save();
      this.stylePop(top ? 'Wall of death: top lap' : 'Bowl lap', 60 + (top ? 150 : 0));
      if (S.laps >= 3) this.credit(ch, 'bowl');
      S.minPh = 9;
    }
    // over the gate: low down you leave by it; high up you jump the gap
    if (Math.abs(wrap(S.th - b.gate)) < BOWL.GATE / 2 && S.ph < 0.35) { this.leaveBowl(v, true); return; }
    if (S.v < 5.5) { this.leaveBowl(v); return; }
    const ox = Math.sin(S.th), oz = Math.cos(S.th); // out from the middle
    const T = [S.dirn * oz, 0, -S.dirn * ox];
    const N = v3n(-ox * Math.sin(S.ph), Math.cos(S.ph), -oz * Math.sin(S.ph));
    const R = cross3(T, N);
    v.x = ch.ox + (b.x + ox * wall.r) * ch.sx; v.z = ch.oz + b.z + oz * wall.r; v.y = b.y + wall.y;
    v.heading = Math.atan2(T[0], -T[2]);
    v.vx = T[0] * S.v; v.vz = T[2] * S.v; v.vy = 0; v.vf = S.v; v.grounded = true; v.air = 0; v.pitch = 0; v.roll = 0; v.steer = inp.steer;
    S.q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...R), new THREE.Vector3(...N), new THREE.Vector3(-T[0], -T[1], -T[2])));
    S.f = { T, N, R, pos: [v.x, v.y, v.z], lc: null, loopT: 0 };
  }
  leaveBowl(v, viaGate = false) {
    const S = this.game.sky;
    this.game.sky = null; this.game.skyCool = performance.now() + 1500;
    if (!S?.bowl) return;
    const b = S.bowl, ch = S.ch, ox = Math.sin(S.th), oz = Math.cos(S.th), k = viaGate ? b.R + 2 : b.R - b.H - 0.5;
    v.x = ch.ox + (b.x + ox * k) * ch.sx; v.z = ch.oz + b.z + oz * k;
    const T = [S.dirn * oz, 0, -S.dirn * ox], sp = S.v * 0.85;
    v.heading = Math.atan2(T[0], -T[2]);
    v.vx = T[0] * sp; v.vz = T[2] * sp; v.vy = 0; v.vf = sp; v.pitch = 0; v.roll = 0;
    v.settle(this.world);
    if (S.laps) this.sidePop(`<b>🌀 ${S.laps} lap${S.laps > 1 ? 's' : ''} of the bowl</b>`, 'note', 2500);
  }

  // ---------- drift tracks in the sky ----------
  onDrift() { return this.dr?.phase === 'run'; }
  relink(D) {
    const nc = this.live(D.ch), d = nc?.stunts?.drift;
    if (d && d.n === D.d.n) { D.ch = nc; D.d = d; D.plat = nc.stunts.driftPlat; if (D.plat && this.game.elevator) D.plat.position.y = this.game.v.y - 0.2; }
  }
  /** Near a drift track's elevator: a hint, and a stop on the platform takes you up. */
  driftDoor(ch, v) {
    const d = ch.stunts?.drift;
    if (!d) return;
    const p = this.W(ch, d.lift.x, d.lift.z), dist = Math.hypot(v.x - p.x, v.z - p.z);
    if (dist < 200 && !this.driftHinted.has(d.key)) {
      this.driftHinted.add(d.key);
      const best = this.gp.drift[d.key];
      this.toast(`🏁 <b>${d.open ? 'A downhill drift run from the sky!' : 'A drift track up in the sky!'}</b> Stop on the yellow elevator platform to go up. Drifting never wears your tyres out up there; a clean ${d.open ? 'run' : 'lap'} scores most.${best ? ` Your best: ${best.toLocaleString()}` : ''}`, { ms: 7000 });
    }
    if (dist > 3.6 || Math.hypot(v.vx, v.vz) > 2 || v.flying || v.kind === 'dog') return;
    this.dr = { ch, d, phase: 'up', t: 0, hits: 0, style0: profile.stats.style, prog: 0, lastI: 0, plat: ch.stunts.driftPlat, hitCool: 0 };
    this.game.elevator = true;
    this.sound.whoosh();
    this.sidePop('<b>🛗 Going up…</b><br><span class="dim">150 m, so don\'t look down</span>', 'note', 4000);
  }
  /** The elevator, going up or down (it has the wheel). */
  tickLift(v, dt) {
    const D = this.dr;
    if (D && D.ch.stunts?.drift !== D.d) this.relink(D);
    if (!D || D.ch.stunts?.drift !== D.d) { this.dr = null; this.game.elevator = false; return; }
    D.t += dt;
    const L = D.d.lift, u = Math.min(1, D.t / DRIFT.LIFT_S), e = u * u * (3 - 2 * u), y0 = L.y + 0.4, y1 = D.d.y;
    const y = D.phase === 'up' ? y0 + (y1 - y0) * e : y1 + (y0 - y1) * e;
    const p = this.W(D.ch, L.x, L.z);
    v.x = p.x; v.z = p.z; v.y = y; v.vx = v.vz = v.vy = 0; v.vf = 0; v.grounded = true; v.air = 0; v.lastGround = y; v.heading = L.a;
    if (D.plat) D.plat.position.y = y - 0.2;
    if (u < 1) return;
    if (D.phase === 'up') { // onto the start line, facing round the track
      const [sx, sz] = D.d.pts[1], [tx, tz] = D.d.pts[3], q = this.W(D.ch, sx, sz), r = this.W(D.ch, tx, tz);
      const y1 = D.d.ys ? D.d.ys[1] : D.d.y;
      v.x = q.x; v.z = q.z; v.y = y1; v.lastGround = y1; v.heading = Math.atan2(r.x - q.x, -(r.z - q.z));
      D.phase = 'run'; D.lastI = 1; D.prog = 0; D.style0 = profile.stats.style; D.t = 0;
      this.game.elevator = false;
      this.toast(D.d.open
        ? '🏁 <b>Downhill drift run.</b> It slopes all the way down to the ground: no gas needed, just steer and drift down to the chequered line at the bottom. Every barrier you touch costs you, but they\'re tough.'
        : '🏁 <b>Drift circuit.</b> One lap, round to the chequered line. Drift as much as you like; every barrier you touch costs you, but they\'re tough.', { ms: 6000 });
    } else {
      if (D.plat) D.plat.position.y = L.y + 0.2;
      this.dr = null; this.game.elevator = false;
      const [fx, fz] = [L.ox, L.oz], q = this.W(D.ch, L.x + fx * 10, L.z + fz * 10); // roll off the platform, away from the tower
      v.x = q.x; v.z = q.z; v.heading = Math.atan2(fx, -fz); v.settle(this.world);
      const t = this.taskEl(); if (!this.game.activity) t.hidden = true;
    }
  }
  driftRun(v) {
    if (this.dr.ch.stunts?.drift !== this.dr.d) this.relink(this.dr);
    const D = this.dr, d = D.d, ch = D.ch;
    if (ch.stunts?.drift !== d) { this.dr = null; return; }
    D.t += 1 / 60;
    const lx = (v.x - ch.ox) / ch.sx, lz = v.z - ch.oz, q0 = driftAt(d, lx, lz, D.broke ? undefined : 7), q = q0 && (q0.dist <= DRIFT.W / 2 + DRIFT.WALLW || Math.abs(v.y - q0.y) < 2.5) ? q0 : null;
    if (q) D.lastY = q.y;
    // over the edge (or, low down on a run, off the side onto the ground)
    if (v.y < (D.lastY ?? d.y) - 3 || (!q && v.grounded && !v.onDeck)) {
      const high = !d.open || (D.lastY ?? d.y) - (this.world.groundAt(v.x, v.z) ?? 0) > 20;
      this.dr = null; this.breakCombo();
      this.toast(high ? '💥 Over the edge: it\'s a long way down. Back up the elevator to try again.' : '💥 Off the track. Back up the elevator to try again.', { ms: 4500 });
      const t = this.taskEl(); if (!this.game.activity) t.hidden = true;
      return;
    }
    if (!q) return; // through the barrier: falling
    const rad = (v.spec.radius || 1.2) * 0.75, lim = DRIFT.W / 2 - rad;
    if (q.dist > lim && !D.broke) {
      const vn = v.vx * q.nx + v.vz * q.nz;
      if (vn > 60) { // tough barriers: only a head-on hit at well over 100 mph goes straight through
        D.broke = true; this.sound.crash(8); this.game.shake = 0.8;
        this.debris?.bits(v.x, v.y + 0.8, v.z, q.nx, q.nz, vn, '#e8e6e0', { n: 10, size: 0.6, lift: 0.5 });
        this.toast('💥 Straight through the barrier!', { ms: 2500 });
      } else {
        const back = q.dist - lim; v.x -= q.nx * back * ch.sx; v.z -= q.nz * back;
        if (vn > 0) {
          v.vx -= q.nx * vn * 1.4; v.vz -= q.nz * vn * 1.4;
          v.vf = Math.hypot(v.vx, v.vz) * Math.sign(v.vx * Math.sin(v.heading) - v.vz * Math.cos(v.heading) || 1);
          if (vn > 1.2 && now() > D.hitCool) { D.hits++; D.hitCool = now() + 700; this.sound.crash(2 + vn); this.game.shake = 0.3; this.breakCombo(); this.sidePop(`<b>🧱 Barrier · −100</b><br><span class="dim">${D.hits} hit${D.hits > 1 ? 's' : ''}</span>`, 'note', 1800); }
        }
      }
    }
    // progress round the loop (either way round counts); a run only goes down
    let di = q.i - D.lastI; if (!d.open) { if (di > d.n / 2) di -= d.n; if (di < -d.n / 2) di += d.n; }
    D.prog += di; D.lastI = q.i;
    const task = this.taskEl();
    if (!this.game.activity) {
      task.hidden = false;
      task.innerHTML = `<div>🏁 ${d.open ? 'Drift run' : 'Drift circuit'} · ${Math.max(0, Math.min(100, Math.round(((d.open ? D.prog : Math.abs(D.prog)) / d.n) * 100)))}%</div><div class="big">${Math.max(0, profile.stats.style - D.style0).toLocaleString()}</div><div class="sub">drift points · barrier hits ${D.hits}${D.hits ? '' : ' (clean so far)'}</div>`;
    }
    if (d.open ? D.prog >= d.n - 3 : Math.abs(D.prog) >= d.n - 1) this.driftFinish(v);
  }
  driftFinish(v) {
    const D = this.dr, d = D.d, clean = D.hits === 0;
    const drift = Math.max(0, profile.stats.style - D.style0), bonus = Math.max(0, 300 + (clean ? 700 : 0) - D.hits * 100);
    const total = drift + bonus, best = this.gp.drift[d.key];
    if (!best || total > best) this.gp.drift[d.key] = total;
    const coins = 100 + (clean ? 200 : 0);
    profile.coins += coins;
    if (clean) profile.stats.driftClean = (profile.stats.driftClean || 0) + 1;
    save();
    const what = d.open ? 'run' : 'circuit';
    this.stylePop(clean ? `CLEAN ${what.toUpperCase()}` : `${what[0].toUpperCase() + what.slice(1)} · ${D.hits} barrier hit${D.hits > 1 ? 's' : ''}`, bonus);
    this.toast(`🏁 <b>${d.open ? 'Run' : 'Lap'} done${clean ? ', clean!' : ''}</b> ${drift.toLocaleString()} drift + ${bonus.toLocaleString()} ${d.open ? 'run' : 'lap'} bonus = <b>${total.toLocaleString()}</b>${!best || total > best ? (best ? ' · new best!' : '') : ` · best ${best.toLocaleString()}`} · +${coins} coins.${d.open ? '' : ' Going down…'}`, { ms: 7000 });
    if (clean) this.credit(D.ch, 'drift');
    this.checkUnlocks();
    if (d.open) { // a run ends on the ground: drive on
      this.dr = null;
      const t = this.taskEl(); if (!this.game.activity) t.hidden = true;
      return;
    }
    // onto the elevator at the top, and down
    D.phase = 'down'; D.t = 0; this.game.elevator = true;
    if (D.plat) D.plat.position.y = d.y - 0.2;
  }

  // ---------- king of the hill ----------
  summit(dt, v) {
    const H = this.hill, task = this.taskEl();
    if (H) {
      H.left -= dt;
      const d = Math.hypot(v.x - H.x, v.z - H.z);
      if (d < 18) {
        this.hill = null; this.gp.hill[H.key] = today();
        const pay = 150 + Math.round(H.left * 4);
        profile.coins += pay; profile.stats.summits = (profile.stats.summits || 0) + 1; save();
        this.stylePop('King of the hill', 300); this.toast(`⛳ <b>King of the hill!</b> ${this.fmtTime(H.left)} to spare · +${pay} coins`, { ms: 4000 });
        this.credit(H.ch, 'hill'); this.checkUnlocks();
        if (!this.game.activity) task.hidden = true;
        return;
      }
      if (H.left <= 0 || d > 2200 || this.game.activity) {
        this.hill = null; this.hillCool.set(H.key, now() + 90000);
        if (H.left <= 0) this.toast('⛳ Out of time. The flag will still be there: come back at it.', { ms: 3500 });
        if (!this.game.activity) task.hidden = true;
        return;
      }
      if (!this.game.activity) {
        task.hidden = false;
        task.innerHTML = `<div>⛳ King of the hill: reach the summit flag</div><div class="big ${H.left < 10 ? 'late' : ''}">${this.fmtTime(Math.max(0, H.left))}</div><div class="sub">${this.fmtDist(d)} away · ${Math.max(0, Math.round(H.y - v.y))} m up</div><div class="tdir"><i></i></div>`;
        const rel = Math.atan2(H.x - v.x, -(H.z - v.z)) - v.heading, el = task.querySelector('.tdir');
        if (el) el.style.transform = `rotate(${rel}rad)`;
      }
      return;
    }
    if (this.game.activity || this.dr || v.high || v.spec.terrain !== 'land' || (this.sumT = (this.sumT || 0) + dt) < 1) return;
    this.sumT = 0;
    const sp = Math.hypot(v.vx, v.vz);
    if (sp < 5) return;
    for (const ch of this.world.readyChunks()) {
      const s = ch.stunts?.summit;
      if (!s || this.gp.hill[s.key] === today() || now() < (this.hillCool.get(s.key) || 0)) continue;
      const p = this.W(ch, s.x, s.z), d = Math.hypot(p.x - v.x, p.z - v.z);
      if (d < 150 || d > 800 || s.y - v.y < 20) continue;
      if (((p.x - v.x) * v.vx + (p.z - v.z) * v.vz) / (d * sp) < 0.5) continue; // heading that way
      this.hill = { key: s.key, ch, x: p.x, z: p.z, y: s.y, left: Math.round((d * 1.7) / 12 + 15) };
      this.sound.checkpoint?.();
      this.sidePop(`<b>⛳ King of the hill</b><br><span class="dim">The summit flag is ${this.fmtDist(d)} away and ${Math.round(s.y - v.y)} m up. Go!</span>`, 'note', 4000);
      return;
    }
  }

  // ---------- sky tracks: medals, ghosts, twists, chains ----------
  skyKey(ch, dir) { return `${ch.key}|${dir > 0 ? 'f' : 'b'}`; }
  twistFor(ch, tr) {
    const list = Object.keys(TWISTS).filter((k) => k !== 'coins' || tr.coins?.some((c) => !c.alt));
    return list[hashStr(`${today()}|${ch.key}|twist`) % list.length];
  }
  twistText(ch, tr) { const t = this.twistFor(ch, tr); return { id: t, text: TWISTS[t], done: !!this.gp.twist[`${today()}|${ch.key}`] }; }
  /** A run starts (S = game.sky). */
  skyStart(S) {
    S.rec = []; S.recT = 0; S.loopMin = 99; S.braked = false;
    const best = this.gp.sky[this.skyKey(S.ch, S.dir)];
    if (best?.g) this.startGhost(S.ch, best.g);
    if (this.chain && this.chain.key === S.ch.key && now() < this.chain.until) { S.chain = this.chain.n + 1; this.sidePop(`<b>🔗 Chain ×${S.chain}</b><br><span class="dim">Finish this one to keep it going</span>`, 'note', 3000); }
    this.chain = null;
  }
  /** Each step on the track (after the position is set): for the ghost and the twist. */
  skyStep(S, f, dt, inp, v) {
    S.recT += dt;
    if (S.recT >= 0.2) {
      S.recT = 0;
      const lx = (v.x - S.ch.ox) / S.ch.sx, lz = v.z - S.ch.oz, N = S.f?.N || [0, 1, 0];
      if (S.rec.length < 900) S.rec.push(+lx.toFixed(1), +v.y.toFixed(1), +lz.toFixed(1), +N[0].toFixed(2), +N[1].toFixed(2), +N[2].toFixed(2));
    }
    if (inp.brake > 0.2) S.braked = true;
    if (f?.loop) S.loopMin = Math.min(S.loopMin, S.v);
    this.moveGhost(S, S.time || 0);
  }
  /** The run is over (finished or fell). Returns extra coins for a finish. */
  skyEnd(S, finished, secs, v) {
    this.stopGhost();
    if (!finished) return 0;
    const ch = S.ch, tr = S.tr, key = this.skyKey(ch, S.dir);
    tr.par ||= {};
    const par = (tr.par[S.dir] ||= parTime(tr, S.dir));
    const medal = secs <= par * 1.08 ? 3 : secs <= par * 1.25 ? 2 : secs <= par * 1.5 ? 1 : 0;
    const prev = this.gp.sky[key];
    let extra = 0;
    const lines = [];
    if (medal) lines.push(`${MEDALS[medal]} (gold is ${par * 1.08 < 60 ? (par * 1.08).toFixed(1) + ' s' : this.fmtTime(par * 1.08)})`);
    else lines.push(`No medal: bronze is ${(par * 1.5).toFixed(1)} s`);
    if (medal > (prev?.m || 0)) { extra += MEDAL_PAY[medal] - MEDAL_PAY[prev?.m || 0]; if (medal === 3) profile.stats.skyGold = (profile.stats.skyGold || 0) + 1; }
    if (!prev || secs < prev.t) {
      this.gp.sky[key] = { t: +secs.toFixed(2), m: Math.max(medal, prev?.m || 0), g: S.rec };
      if (prev) lines.push(`new best (was ${prev.t.toFixed(1)} s)`);
      // keep ghosts for the 12 most recent bests only (each is a few kB)
      const withG = Object.entries(this.gp.sky).filter(([, o]) => o.g);
      if (withG.length > 12) for (const [k] of withG.slice(0, withG.length - 12)) delete this.gp.sky[k].g;
      const all = Object.keys(this.gp.sky); if (all.length > 300) delete this.gp.sky[all[0]];
    } else if (medal > (prev.m || 0)) prev.m = medal;
    if (medal) this.credit(ch, 'sky');
    // the daily twist
    const tw = this.twistFor(ch, tr), twKey = `${today()}|${ch.key}`;
    if (!this.gp.twist[twKey]) {
      const deck = tr.coins.map((c, i) => ({ c, key: `${ch.key}:k${i}` })).filter((o) => !o.c.alt);
      const ok = tw === 'back' ? S.dir < 0 : tw === 'nobrake' ? !S.braked : tw === 'loop' ? S.loopMin >= 19.4 : tw === 'coins' ? deck.length && deck.every((o) => (this.collected.get(o.key) || 0) >= Date.now() - secs * 1000 - 1000) : false;
      if (ok) {
        this.gp.twist[twKey] = true; extra += 200;
        const ks = Object.keys(this.gp.twist); for (const k of ks) if (k.slice(0, 10) !== today()) delete this.gp.twist[k];
        lines.push(`🎲 Daily twist done: ${TWISTS[tw]} (+200)`);
        this.stylePop('Daily twist', 250);
      }
    }
    if (S.chain) { const mult = Math.min(3, 1 + 0.5 * (S.chain - 1)); lines.push(`🔗 Chain ×${S.chain}`); S.mult = mult; }
    profile.coins += extra; save();
    this.setChain(ch, S.chain || 1);
    return { extra, lines };
  }
  setChain(fromCh, n) {
    let best = null;
    const v = this.game.v;
    for (const ch of this.world.readyChunks()) {
      const tr = ch.stunts?.sky;
      if (!tr || ch === fromCh) continue;
      for (const f of [tr.frames[0], tr.frames[tr.frames.length - 1]]) {
        const p = this.W(ch, f.p[0], f.p[2]), d = Math.hypot(p.x - v.x, p.z - v.z);
        if (d < 3000 && (!best || d < best.d)) best = { d, ch, p };
      }
    }
    if (!best) return;
    const secs = Math.round((best.d * 1.6) / 14 + 20);
    this.chain = { key: best.ch.key, until: now() + secs * 1000, n, x: best.p.x, z: best.p.z };
    const dir = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((Math.atan2(best.p.x - v.x, -(best.p.z - v.z)) * 180) / Math.PI + 360) % 360) / 45) % 8];
    this.sidePop(`<b>🔗 Next sky track: ${this.fmtDist(best.d)} ${dir}</b><br><span class="dim">Get on it within ${this.fmtTime(secs)} to chain ×${n + 1}</span>`, 'note', 6000);
  }
  tickChain() {
    if (this.chain && now() > this.chain.until) { this.chain = null; this.sidePop('<b>🔗 Chain ran out</b>', 'note', 2500); }
  }
  startGhost(ch, rec) {
    this.stopGhost();
    const g = this.buildModel('car', '#ffd0f0');
    g.group.traverse((o) => { if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.35; o.material.depthWrite = false; } });
    this.ghost = { g, rec, ch, m: new THREE.Matrix4(), a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3() };
    this.scene.add(g.group);
  }
  moveGhost(S, t) {
    const G = this.ghost;
    if (!G) return;
    const r = G.rec, n = r.length / 6, f = t / 0.2, i = Math.min(n - 2, Math.floor(f)), u = Math.min(1, f - i);
    if (n < 2 || f >= n - 1) { G.g.group.visible = false; return; }
    const at = (k, o) => r[k * 6 + o];
    const L = (o) => at(i, o) + (at(i + 1, o) - at(i, o)) * u;
    const ch = G.ch;
    G.g.group.position.set(ch.ox + L(0) * ch.sx, L(1), ch.oz + L(2));
    const T = v3n(at(i + 1, 0) - at(i, 0), at(i + 1, 1) - at(i, 1), at(i + 1, 2) - at(i, 2)), N = v3n(L(3), L(4), L(5)), R = v3n(...cross3(T, N));
    const N2 = cross3(R, T);
    G.g.group.quaternion.setFromRotationMatrix(G.m.makeBasis(G.a.set(...R), G.b.set(...N2), G.c.set(-T[0], -T[1], -T[2])));
    G.g.group.visible = true;
  }
  stopGhost() { if (this.ghost) { this.scene.remove(this.ghost.g.group); this.ghost = null; } }

  // ---------- hot delivery ----------
  /** A hot delivery from here: a named place 0.9-2.2 km away, checkpoints on the way. Or null. */
  rushFrom(v, toGeo, toLocal) {
    const ch = this.chunkOf(v);
    if (!ch) return null;
    const n = (profile.stats.rush || 0);
    const r = rng(hashStr(`${today()}|rush|${ch.key}|${n}`));
    const here = toGeo(v.x, v.z), cands = [];
    for (const c of this.world.readyChunks()) for (const p of c.pois) {
      if (!p.name || /^fuel/.test(p.kind)) continue;
      const d = haversine(here.lat, here.lon, p.lat, p.lon);
      if (d > 900 && d < 2200) cands.push(p);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => (a.lat - b.lat) || (a.lon - b.lon));
    const to = cands[Math.floor(r() * cands.length)];
    const T = toLocal(to.lat, to.lon), D = Math.hypot(T.x - v.x, T.z - v.z), legs = Math.max(2, Math.round(D / 330));
    const cps = [];
    for (let k = 1; k < legs; k++) {
      const x = v.x + ((T.x - v.x) * k) / legs, z = v.z + ((T.z - v.z) * k) / legs, c = this.world.chunkAt(x, z);
      const rd = c?.roadAt((x - c.ox) / c.sx, z - c.oz, 90, (q) => q.c <= 6);
      const px = rd ? c.ox + rd.px * c.sx : x, pz = rd ? c.oz + rd.pz : z;
      cps.push(toGeo(px, pz));
    }
    cps.push({ lat: to.lat, lon: to.lon });
    const food = ['a hot pizza', 'a curry for six', 'a box of hot doughnuts', 'a melting ice-cream cake', 'fresh noodles', 'a tray of tacos'];
    return { to: { name: to.name, lat: to.lat, lon: to.lon }, cps, dist: D, cargo: food[Math.floor(r() * food.length)] };
  }
}
