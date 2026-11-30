// Proof for the haze culling in src/main.js: renders the same instant with culling off and on and compares every
// pixel, and reports how much less is drawn. Run with the dev server up:
//   npx vite --port 5187   (in another terminal)
//   node scripts/haze-check.mjs
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://localhost:5187/';
const PROFILE = (mode) => ({ settings: { mode, controls: 'slider', cam: 0, traffic: 1 }, unlocked: { bike: true, car: true, pickup: true, moto: true, truck: true, boat: true, para: true }, coins: 100, stats: {} });
// [label, url params, play mode]
const PLACES = [
  ['Paris, noon', 'hour=12&at=48.8606,2.3376', 'explorer'],
  ['Burlington VT, dusk', 'hour=22&at=44.4764,-73.2120', 'explorer'],
  ['Stelvio Pass, morning', 'hour=9&at=46.5287,10.4533', 'explorer'],
  ['Paris, gamer mode', 'hour=12&at=48.8530,2.3499', 'gamer'],
  ['Tokyo, night', 'hour=13&at=35.6595,139.7005', 'explorer'],
];
const HEADINGS = [0, 1.57, 3.14, 4.71];
const FOGS = [1400, 950, 700, 420]; // clear, rain, snow, fog (sky.js)

const browser = await chromium.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = 0, worst = 0, totals = { off: 0, on: 0, toff: 0, ton: 0, n: 0 };
for (const [label, params, mode] of PLACES) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 1, hasTouch: true });
  const page = await ctx.newPage();
  try {
    await page.addInitScript((p) => localStorage.setItem('earthracer-profile', JSON.stringify(p)), PROFILE(mode));
    await page.goto(`${BASE}?dev&timer&touch&${params}`);
    await page.waitForFunction(() => window.__er?.game.state === 'driving', null, { timeout: 180000 });
    await page.waitForFunction(() => window.__er.world.readyChunks().length >= 9, null, { timeout: 180000 }).catch(() => {});
    await page.waitForTimeout(4000);
    const res = await page.evaluate(({ HEADINGS, FOGS }) => {
      const er = window.__er, { renderer, scene, camera, game } = er;
      const gl = renderer.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
      const shot = () => { const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
      const out = [];
      const fog0 = [scene.fog.near, scene.fog.far];
      for (const hd of HEADINGS) for (const far of FOGS) {
        // the same instant, twice: turn the camera, set the haze, render without and with culling
        camera.rotation.set(0, hd, 0); camera.position.set(game.v.x, game.v.y + 4, game.v.z); camera.rotation.x = -0.12; camera.updateMatrixWorld();
        scene.fog.far = far; scene.fog.near = far * 0.22;
        er.hazeOff = true; er.hazeCull(camera); renderer.render(scene, camera);
        const a = shot(), callsOff = renderer.info.render.calls, triOff = renderer.info.render.triangles;
        er.hazeOff = false; er.hazeCull(camera); renderer.render(scene, camera);
        const b = shot(), callsOn = renderer.info.render.calls, triOn = renderer.info.render.triangles;
        // and off again: the comparison is against this second render, so a first-draw difference (a texture upload) is not counted
        er.hazeOff = true; er.hazeCull(camera); renderer.render(scene, camera);
        const a2 = shot(); er.hazeOff = false; er.hazeCull(camera);
        let noise = 0; for (let i = 0; i < a.length; i++) if (a[i] !== a2[i]) noise++;
        let diff = 0, maxd = 0;
        for (let i = 0; i < a2.length; i++) { const d = Math.abs(a2[i] - b[i]); if (d) { diff++; if (d > maxd) maxd = d; } }
        const hidden = er.world.readyChunks().filter((c) => !c.group.visible).length;
        out.push({ hd, far, noise, diff, maxd, callsOff, callsOn, triOff, triOn, hidden, tiles: er.world.readyChunks().length });
      }
      scene.fog.near = fog0[0]; scene.fog.far = fog0[1]; er.hazeCull(camera);
      return out;
    }, { HEADINGS, FOGS });
    for (const r of res) {
      worst = Math.max(worst, r.diff);
      totals.off += r.callsOff; totals.on += r.callsOn; totals.toff += r.triOff; totals.ton += r.triOn; totals.n++;
      console.log(`${label.padEnd(24)} heading ${r.hd.toFixed(2)} haze ${String(r.far).padStart(4)} m: ${r.diff ? `${r.diff} values differ (max ${r.maxd})` : 'identical'}${r.noise ? ` (two renders without culling already differed in ${r.noise} values)` : ''}; draw calls ${r.callsOff} -> ${r.callsOn}, triangles ${r.triOff} -> ${r.triOn}, tiles hidden ${r.hidden}/${r.tiles}`);
    }
  } catch (e) { failed++; console.error(`${label}: ${String(e).slice(0, 300)}`); }
  finally { await ctx.close(); }
}
await browser.close();
console.log(`\nWorst pixel difference: ${worst ? worst + ' values' : 'none (every frame identical)'}`);
if (totals.n) console.log(`Average draw calls ${(totals.off / totals.n).toFixed(0)} -> ${(totals.on / totals.n).toFixed(0)}, triangles ${(totals.toff / totals.n / 1000).toFixed(0)}k -> ${(totals.ton / totals.n / 1000).toFixed(0)}k`);
