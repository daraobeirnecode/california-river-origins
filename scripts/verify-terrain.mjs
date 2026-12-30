// Checks of the 3D terrain, used by verify.mjs. Each function opens its own browser context.
import { open, settled, status } from './verify-tour.mjs';

const OUT = 'tmp/shots';
const DEM = /elevation-tiles-prod/;
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const view = (page) => page.evaluate(() => {
  const { map, terrain } = window.riverMap;
  const b = document.querySelector('#terrain-toggle');
  return { pitch: map.getPitch(), bearing: map.getBearing(), zoom: map.getZoom(), terrain: map.getTerrain() !== null, on: terrain.on, tiles: terrain.loaded, pressed: b.getAttribute('aria-pressed') };
});
const calm = (page) => page.evaluate(async () => {
  const { map } = window.riverMap;
  for (let n = 0, i = 0; n < 2 && i < 130; i++) { await new Promise((r) => setTimeout(r, 150)); n = map.loaded() && map.areTilesLoaded() && !map.isMoving() ? n + 1 : 0; }
});
const is3d = (v) => v.terrain && v.on && v.pressed === 'true' && v.pitch > 50;
const is2d = (v) => !v.terrain && !v.on && v.pressed === 'false' && v.pitch < 0.01 && Math.abs(v.bearing) < 0.01;
/** Map buttons that touch another part of the interface. */
const collisions = (page) => page.evaluate(() => {
  const box = (e) => e.getBoundingClientRect();
  const shown = (r) => r.width > 0 && r.height > 0;
  const controls = [...document.querySelectorAll('.maplibregl-ctrl-group')].map(box).filter(shown);
  const text = [...document.querySelectorAll('#head h1, #head .sub, #tour-start, #callout strong, #panel, #card, #tour')].filter((e) => shown(box(e))).flatMap((e) => {
    if (!e.matches('h1, .sub')) return [[e.id || e.tagName, box(e)]];
    const range = document.createRange(); range.selectNodeContents(e);   // the lines of text, not the full-width block
    return [...range.getClientRects()].map((r) => [e.tagName, r]);
  });
  return text.filter(([, r]) => controls.some((c) => c.left < r.right && r.left < c.right && c.top < r.bottom && r.top < c.bottom)).map(([n]) => n);
});

/** The button, the compass, and tilting by hand. */
export async function terrainControls(browser, url, phone) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, url, phone ? PHONE : DESKTOP, errors);
  let dem = 0;
  page.on('response', (r) => { if (DEM.test(r.url()) && r.status() === 200 && r.headers()['access-control-allow-origin'] === '*') dem++; });
  const press = (sel) => (phone ? page.tap(sel) : page.click(sel));
  c.startsFlat = is2d(await view(page));
  c.noCollision2d = (await collisions(page)).length === 0;
  if (phone) await press('#terrain-toggle'); else { await page.focus('#terrain-toggle'); await page.keyboard.press('Enter'); }
  await page.waitForTimeout(500);
  await calm(page);
  const up = await view(page);
  c.toggleOn = is3d(up);
  c.demTiles = up.tiles > 0 && dem > 0;
  // Mount Whitney is 4,421 m high. Read it from the terrain mesh, without the exaggeration.
  await page.evaluate(() => window.riverMap.map.jumpTo({ center: [-118.2923, 36.5785], zoom: 10.5 }));
  await calm(page);
  const whitney = await page.evaluate(() => { const { map, terrain } = window.riverMap; return Math.round(map.queryTerrainElevation([-118.2923, 36.5785]) / terrain.exaggeration); });
  c.elevation = whitney > 3900 && whitney < 4500;
  c.whitneyM = whitney;
  c.relief = await page.evaluate(() => window.riverMap.map.getLayoutProperty('terrain-shade', 'visibility') !== 'none' && document.querySelector('.toggle[data-layer="relief"]').getAttribute('aria-pressed') === 'true');
  c.compass = await page.evaluate(() => document.querySelector('.maplibregl-ctrl-compass').offsetWidth >= 40);
  const hit3d = await collisions(page);
  c.noCollision3d = hit3d.length === 0;
  await page.screenshot({ path: `${OUT}/terrain-${phone ? 'mobile' : 'desktop'}-whitney.png` });
  await press('.maplibregl-ctrl-compass');
  await page.waitForTimeout(400);
  await calm(page);
  c.compassLevels = is2d(await view(page));
  // Tilting by hand switches the terrain on.
  const [x, y] = phone ? [195, 500] : [760, 750];   // below the middle, where a drag to the right turns the map one way only
  if (phone) {
    const cdp = await context.newCDPSession(page);
    const touch = (type, dy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x - 40, y: y + dy, id: 0 }, { x: x + 40, y: y + dy, id: 1 }] });
    await touch('touchStart', 0);
    for (let i = 1; i <= 20; i++) { await touch('touchMove', -8 * i); await page.waitForTimeout(16); }
    await touch('touchEnd');
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(x + 200, y - 100, { steps: 12 });
    await page.mouse.up({ button: 'right' });
  }
  await calm(page);
  const tilted = await view(page);
  c.tiltTurnsOn = tilted.terrain && tilted.pressed === 'true' && tilted.pitch > 10;
  c.rotates = phone || Math.abs(tilted.bearing) > 5;
  await press('#terrain-toggle');
  await page.waitForTimeout(400);
  await calm(page);
  c.toggleOff = is2d(await view(page));
  if (!phone) {
    await page.keyboard.down('Control'); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y - 100, { steps: 12 }); await page.mouse.up(); await page.keyboard.up('Control');
    await calm(page);
    c.ctrlDragTilts = (await view(page)).terrain;
  }
  await context.close();
  return { ok: Object.values(c).every((v) => v !== false), ...c, hit3d, errors };
}

/** Taps rivers on a tilted view of the Sierra and of the American River, and compares the trace with the river under the finger. */
export async function terrainPick(browser, url, phone) {
  const errors = [];
  const { context, page } = await open(browser, url, { ...(phone ? PHONE : DESKTOP), reducedMotion: 'reduce' }, errors);
  const go = async (camera) => { await page.evaluate((v) => { window.riverMap.map.jumpTo(v); window.riverMap.terrain.show(); }, camera); await calm(page); };
  const tap = (p) => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  await go({ center: phone ? [-121.2, 38.6] : [-121.35, 38.6], zoom: phone ? 8.6 : 9.2, pitch: 62, bearing: 75 });
  await tap(await page.evaluate(() => window.riverMap.map.project([-121.4247, 38.5676])));
  await page.waitForSelector('#card:not([hidden])', { timeout: 5000 });
  const american = (await page.innerText('#card')).includes('American River') && (await page.innerText('#card')).includes('Folsom Dam');
  await calm(page);
  await page.screenshot({ path: `${OUT}/terrain-${phone ? 'mobile' : 'desktop'}-trace.png` });
  await page.evaluate(() => window.riverMap.clear());
  // In the mountains: large streams near the middle of the screen, at their projected position on the slope.
  await go({ center: [-118.75, 37.0], zoom: 9.6, pitch: 65, bearing: 60 });
  const targets = await page.evaluate(() => {
    const { map, table } = window.riverMap;
    const [w, h] = [innerWidth, innerHeight];
    const area = w < 760 ? [[50, h * 0.3], [w - 80, h * 0.7]] : [[420, h * 0.3], [w - 420, h * 0.8]];
    const seen = new Map();
    for (const f of map.queryRenderedFeatures(area, { layers: ['hit'] })) {
      if (f.properties.s < 4 || f.geometry.type !== 'LineString') continue;
      const p = map.project(f.geometry.coordinates[f.geometry.coordinates.length >> 1]);
      const id = Number(f.id) - 1;
      const name = table.reach(id).name;
      if (!name || p.x < area[0][0] || p.y < area[0][1] || p.x > area[1][0] || p.y > area[1][1]) continue;
      // Skip places behind a ridge, and confluences, where the larger river wins on purpose.
      const c = f.geometry.coordinates[f.geometry.coordinates.length >> 1];
      if (map.unproject(p).distanceTo(map.unproject(p).constructor.convert(c)) > 300) continue;
      const near = map.queryRenderedFeatures([[p.x - 14, p.y - 14], [p.x + 14, p.y + 14]], { layers: ['hit'] });
      if (near.some((g) => g.properties.s >= f.properties.s && table.reach(Number(g.id) - 1).name !== name)) continue;
      if (!seen.has(name)) seen.set(name, { id, name, x: p.x, y: p.y });
    }
    return [...seen.values()].slice(0, 6);
  });
  const wrong = [];
  for (const t of targets) {
    await tap(t);
    await page.waitForTimeout(700);   // longer than a double tap
    const got = await page.evaluate(() => { const { state, table } = window.riverMap; return state.selected === null ? null : table.reach(state.selected).name; });
    if (got !== t.name) wrong.push(`${t.name} gave ${got}`);
    await page.evaluate(() => window.riverMap.clear());
  }
  await context.close();
  return { ok: american && targets.length >= 3 && wrong.length === 0, american, tapped: targets.map((t) => t.name), wrong, errors };
}

/** Without the DEM the app must stay a working 2D map. Failed requests are expected in the console, nothing else is. */
export async function terrainFallback(browser, url) {
  const all = [];
  const c = {};
  const { context, page } = await open(browser, url, { ...DESKTOP, reducedMotion: 'reduce' }, all, (ctx) => ctx.route(DEM, (r) => r.abort()));
  const flat = () => page.waitForFunction(() => { const { map, terrain } = window.riverMap; return terrain.failed && !terrain.on && map.getTerrain() === null && map.getPitch() === 0; }, null, { timeout: 15000 }).then(() => true, () => false);
  await page.click('#terrain-toggle');
  c.fallsBack = await flat();
  c.toggleReflects = is2d(await view(page)) && (await page.getAttribute('#terrain-toggle', 'title')).includes('did not load');
  c.message = (await page.innerText('#status')).includes('3D terrain did not load');
  await page.click('#tour-start');
  await page.evaluate(() => window.riverMap.tour.setRate(0));
  c.tourFlat = await flat();
  await page.keyboard.press('ArrowRight');
  await settled(page);
  const s = await status(page);
  c.tourRuns = s.index === 1 && s.arrived && is2d(await view(page));
  await page.screenshot({ path: `${OUT}/terrain-fallback.png` });
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.riverMap.map.jumpTo({ center: [-121.3, 38.62], zoom: 9 }));
  await calm(page);
  const p = await page.evaluate(() => window.riverMap.map.project([-121.4247, 38.5676]));
  await page.mouse.click(p.x, p.y);
  c.traces = await page.waitForSelector('#card:not([hidden])', { timeout: 4000 }).then(async () => (await page.innerText('#card')).includes('American River'), () => false);
  // The connection is back: the same button works again.
  await context.unroute(DEM);
  await page.click('#terrain-toggle');
  await calm(page);
  c.recovers = is3d(await view(page));
  await context.close();
  return { ok: Object.values(c).every(Boolean), ...c, errors: all.filter((e) => !/Failed to load resource|ERR_FAILED/.test(e)) };
}

/** The tour and a user in 3D: switching to 2D and back, taking over by hand, and leaving. The picture may not jump. */
export async function terrainTour(browser, url) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, `${url}?tour=1&stop=5`, { ...DESKTOP, reducedMotion: 'reduce' }, errors);
  await page.evaluate(() => window.riverMap.tour.setRate(0));
  await settled(page);
  const spot = () => page.evaluate(() => { const p = window.riverMap.map.project([-119.65, 37.87]); return [p.x, p.y]; });
  const moved = (a, b) => +Math.hypot(a[0] - b[0], a[1] - b[1]).toFixed(1);
  await page.click('#terrain-toggle');
  await settled(page); await calm(page);
  c.tourIn2d = is2d(await view(page)) && (await status(page)).index === 4;
  await page.click('#terrain-toggle');
  await settled(page);
  c.tourBackIn3d = is3d(await view(page));
  // A short drag: the terrain must follow the pointer and not jump when the center goes back to the ground.
  const a = await spot();
  await page.mouse.move(700, 640); await page.mouse.down(); await page.mouse.move(712, 640, { steps: 6 }); await page.waitForTimeout(200); await page.mouse.up();
  await calm(page);
  c.dragPx = moved(a, await spot());
  c.dragNoJump = c.dragPx < 40;
  c.dragPauses = !(await status(page)).playing;
  const before = await view(page);
  const b = await spot();
  await page.keyboard.press('Escape');
  await calm(page);
  const after = await view(page);
  c.exitPx = moved(b, await spot());
  c.exitKeepsView = c.exitPx < 8 && is3d(after) && Math.abs(after.pitch - before.pitch) < 2 && Math.abs(after.bearing - before.bearing) < 1;
  // Untouched, the tour hands back a flat map.
  await page.click('#terrain-toggle'); await calm(page);
  await page.click('#tour-start'); await settled(page);
  await page.click('.tour-exit'); await calm(page);
  c.exitLevels = is2d(await view(page));
  await context.close();
  return { ok: Object.values(c).every((v) => v !== false), ...c, errors };
}

/** Frame times at rest and in motion, statewide in 2D and over the Sierra in 3D. Run it with nothing else on the GPU. */
export async function frameTimes(browser, url, phone) {
  const errors = [];
  const { context, page } = await open(browser, url, phone ? PHONE : DESKTOP, errors);
  if (phone) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.waitForFunction(() => window.riverMap.flow.status.phase === 'done', null, { timeout: 30000 });
  const sample = (move) => page.evaluate((pan) => new Promise((done) => {
    const { map } = window.riverMap;
    if (pan) map.easeTo({ ...pan, duration: 3000, easing: (t) => t });
    const t = []; const t0 = performance.now(); const drawn = window.riverMap.flow.status.frames; let last = t0;
    const f = (now) => {
      t.push(now - last); last = now;
      if (now - t0 < 3000) { requestAnimationFrame(f); return; }
      const s = t.slice(1).sort((a, b) => a - b);
      done({ medianMs: +s[s.length >> 1].toFixed(1), p95Ms: +s[Math.floor(s.length * 0.95)].toFixed(1), maxMs: +s.at(-1).toFixed(1), flowFps: Math.round((window.riverMap.flow.status.frames - drawn) / 3), flowLevel: window.riverMap.flow.status.level });
    };
    requestAnimationFrame(f);
  }), move);
  const out = {};
  out.statewideIdle = await sample(null);
  out.statewideMoving = await sample({ center: [-118.5, 36.2] });
  await page.evaluate(() => { window.riverMap.map.jumpTo({ center: [-118.9, 37.1], zoom: 9.1, pitch: 65, bearing: 52 }); window.riverMap.terrain.show(); });
  await calm(page);
  out.sierraIdle = await sample(null);
  out.sierraPan = await sample({ center: [-119.4, 37.7] });
  await calm(page);
  out.sierraRotateZoom = await sample({ bearing: 110, zoom: 9.8 });
  await context.close();
  return { ok: true, idleSmooth: out.statewideIdle.medianMs < (phone ? 34 : 17.5) && out.sierraIdle.medianMs < (phone ? 34 : 17.5), cpuThrottle: phone ? 4 : 1, ...out, errors };
}
