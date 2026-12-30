// Checks of the intro and of the moving water, used by verify.mjs. Each function opens its own browser context.
import { open } from './verify-tour.mjs';

const OUT = 'tmp/shots';
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const flow = (page) => page.evaluate(() => ({ ...window.riverMap.flow.status }));
const done = (page, timeout = 20000) => page.waitForFunction(() => window.riverMap?.flow.status.phase === 'done', null, { timeout }).then(() => true, () => false);
const calm = (page) => page.evaluate(async () => {
  const { map } = window.riverMap;
  for (let n = 0, i = 0; n < 2 && i < 100; i++) { await new Promise((r) => setTimeout(r, 150)); n = map.loaded() && map.areTilesLoaded() && !map.isMoving() ? n + 1 : 0; }
});
const result = (c, errors) => ({ ok: Object.values(c).every((v) => v !== false), ...c, errors });
/** Runs a function on the pixels of screenshots, inside the page. */
const pixels = async (page, shots, fn, arg) => page.evaluate(async ([urls, source, a]) => {
  const images = [];
  for (const u of urls) {
    const bitmap = await createImageBitmap(await (await fetch(u)).blob());
    const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    g.drawImage(bitmap, 0, 0);
    images.push(g.getImageData(0, 0, bitmap.width, bitmap.height));
  }
  return (0, eval)(`(${source})`)(images, a);
}, [shots.map((s) => `data:image/png;base64,${s.toString('base64')}`), fn.toString(), arg]);
/** Percent of pixels in a box that differ clearly between two pictures. */
const changed = (page, a, b, [x0, y0, x1, y1]) => pixels(page, [a, b], ([p, q], [l, t, r, m]) => {
  let n = 0; let all = 0;
  for (let y = t; y < m; y++) for (let x = l; x < r; x++) {
    const i = (y * p.width + x) * 4;
    all++;
    if (Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]) > 24) n++;
  }
  return +((100 * n) / all).toFixed(2);
}, [x0, y0, x1, y1].map(Math.round));
/** Percent of bright pixels in the picture of the map. */
const bright = (page, shot, box) => pixels(page, [shot], ([p], [l, t, r, m]) => {
  let n = 0; let all = 0;
  for (let y = t; y < m; y++) for (let x = l; x < r; x++) { const i = (y * p.width + x) * 4; all++; if (Math.max(p.data[i], p.data[i + 1], p.data[i + 2]) > 90) n++; }
  return +((100 * n) / all).toFixed(1);
}, box.map(Math.round));

/** The intro by itself: it runs, the network grows, it ends after 4 to 7.5 s and leaves nothing behind. */
export async function flowIntro(browser, url, options) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, url, options, errors);
  const scale = options.deviceScaleFactor ?? 1;
  const [w, h] = [options.viewport.width * scale, options.viewport.height * scale];
  const box = options.isMobile ? [0, h * 0.25, w, h * 0.8] : [w * 0.3, 0, w * 0.9, h];
  const [fronts, shots] = [[], []];
  for (let next = 0.05; next < 1 && (await flow(page)).phase !== 'done'; next += 0.3) {
    await page.waitForFunction((v) => window.riverMap.flow.status.front >= v, next, { timeout: 20000 });
    shots.push(await page.screenshot());
    fronts.push(+(await flow(page)).front.toFixed(2));
  }
  c.ends = await done(page);
  shots.push(await page.screenshot());
  const s = await flow(page);
  c.introMs = Math.round(s.introMs);
  c.lengthOk = c.introMs > 4000 && c.introMs < 7500;
  c.fronts = fronts;
  c.brightPct = [];
  for (const shot of shots) c.brightPct.push(await bright(page, shot, box));
  c.grows = c.brightPct.length >= 4 && c.brightPct[0] < c.brightPct.at(-1) * 0.6 && c.brightPct.slice(1).every((v, i) => v > c.brightPct[i] * 0.97);
  c.cleansUp = s.front === 9 && s.open === 1;
  c.keepsFlowing = s.playing && s.ticking;
  await context.close();
  return result(c, errors);
}

/** Every kind of interaction ends the intro, and does what it always does. A link into the tour has no intro. */
export async function flowSkip(browser, url) {
  const errors = [];
  const c = {};
  const start = async (options = DESKTOP) => {
    const o = await open(browser, url, options, errors);
    await o.page.waitForFunction(() => window.riverMap.flow.status.phase === 'running', null, { timeout: 15000 });
    return o;
  };
  await Promise.all([
    ['wheel', async (p) => { await p.mouse.move(900, 500); await p.mouse.wheel(0, -200); }, (p) => p.evaluate(() => window.riverMap.map.getZoom() > 5)],
    ['key', (p) => p.keyboard.press('ArrowRight'), async () => true],
    ['tour', (p) => p.click('#tour-start'), (p) => p.evaluate(() => window.riverMap.tour.active)],
    ['terrain', (p) => p.click('#terrain-toggle'), (p) => p.evaluate(() => window.riverMap.terrain.on)],
  ].map(async ([name, act, worked]) => {
    const { context, page } = await start();
    await act(page);
    c[`${name}Skips`] = await done(page, 2500) && await worked(page);
    await context.close();
  }));
  const { context, page } = await open(browser, `${url}?tour=1&stop=3`, DESKTOP, errors);
  const s = await flow(page);
  c.tourLinkHasNoIntro = s.phase === 'done' && s.introMs === 0 && s.playing && await page.evaluate(() => window.riverMap.tour.status.index === 2);
  await context.close();
  return result(c, errors);
}

/** Tiles that come late grow their rivers when they arrive, and never hold up the end of the intro. */
export async function flowLateTiles(browser, url) {
  const errors = [];
  const c = {};
  let seen = 0;
  const { context, page } = await open(browser, url, DESKTOP, errors, (ctx) => ctx.route(/\.pmtiles/, async (r) => { if (++seen > 4) await new Promise((f) => setTimeout(f, 3500)); await r.continue().catch(() => {}); }));
  c.delayed = seen > 4;
  c.ends = await done(page, 25000);
  const s = await flow(page);
  c.introMs = Math.round(s.introMs);
  c.allTiles = s.tiles >= 4;
  await context.close();
  return result(c, errors);
}

/** Pixels change over time on the rivers and nowhere else, in 2D, in 3D, and during a trace. Pausing and hiding the page stop it. */
export async function flowMotion(browser, url, options) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, url, options, errors);
  const phone = Boolean(options.isMobile);
  const scale = options.deviceScaleFactor ?? 1;
  const [w, h] = [options.viewport.width * scale, options.viewport.height * scale];
  const middle = phone ? [w * 0.05, h * 0.3, w * 0.8, h * 0.7] : [w * 0.35, h * 0.25, w * 0.85, h * 0.9];
  const pair = async (box, ms = 700) => { const a = await page.screenshot(); await page.waitForTimeout(ms); return changed(page, a, await page.screenshot(), box); };
  await page.keyboard.press('Shift');
  await done(page);
  await calm(page);
  // The empty sea west of the state, at the statewide view.
  const sea = phone ? [0, h * 0.62, w * 0.18, h * 0.72] : [w * 0.24, h * 0.72, w * 0.34, h * 0.95];
  c.statewidePct = await pair(middle);
  c.seaPct = await pair(sea);
  c.statewideMoves = c.statewidePct > 1 && c.seaPct === 0;
  await page.evaluate(() => window.riverMap.map.jumpTo({ center: [-120.9, 38.6], zoom: 8.6 }));
  await calm(page);
  c.closePct = await pair(middle);
  c.closeMoves = c.closePct > 1;
  await page.evaluate(() => { const { select, table } = window.riverMap; select(table.find(15025029)); });
  await calm(page);
  c.tracePct = await pair(middle);
  c.traceMoves = c.tracePct > 0.5;
  await page.screenshot({ path: `${OUT}/flow-${phone ? 'mobile' : 'desktop'}-trace.png` });
  await page.evaluate(() => { const { clear, map, terrain } = window.riverMap; clear(); map.jumpTo({ center: [-118.9, 37.1], zoom: 9.1, pitch: 65, bearing: 52 }); terrain.show(); });
  await calm(page);
  await page.waitForTimeout(800);
  c.terrainPct = await pair(middle);
  c.terrainMoves = c.terrainPct > 0.5;
  await page.screenshot({ path: `${OUT}/flow-${phone ? 'mobile' : 'desktop'}-3d.png` });
  // A page in the background: no frames.
  const hide = (on) => page.evaluate((v) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, on);
  const frames = async () => { const a = (await flow(page)).frames; await page.waitForTimeout(400); return (await flow(page)).frames - a; };
  await hide(true);
  // The clock, not the frame count: elevation tiles that are still on their way make MapLibre draw, too.
  const clock = async () => { const s = await flow(page); return s.ticking ? -1 : s.time; };
  const at = await clock();
  await page.waitForTimeout(400);
  c.hiddenStops = at >= 0 && (await clock()) === at;
  await hide(false);
  c.shownResumes = (await frames()) > 2;
  await page[phone ? 'tap' : 'click']('#flow-toggle');
  await page.waitForTimeout(900);
  c.pauseStops = (await frames()) === 0 && (await pair(middle, 300)) === 0;
  c.pauseLabel = (await page.getAttribute('#flow-toggle', 'aria-label')).startsWith('Play');
  // Moving the paused map and playing again must bring in tiles that the animation has not seen.
  await page.evaluate(() => window.riverMap.map.jumpTo({ center: [-123, 40.6], zoom: 9, pitch: 0, bearing: 0 }));
  await calm(page);
  await page[phone ? 'tap' : 'click']('#flow-toggle');
  await page.waitForTimeout(1200);
  c.resumePct = await pair(middle);
  c.resumes = c.resumePct > 1;
  await context.close();
  return result(c, errors);
}

/** With reduced motion the map is still from the start, and the button can start the water. */
export async function flowReduced(browser, url) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, url, { ...DESKTOP, reducedMotion: 'reduce' }, errors);
  const s = await flow(page);
  c.noIntro = s.phase === 'done' && s.introMs === 0 && !s.playing && !s.ticking;
  await page.waitForTimeout(500);
  const a = await page.screenshot();
  await page.waitForTimeout(500);
  c.still = (await changed(page, a, await page.screenshot(), [430, 0, 1300, 900])) === 0;
  c.playOffered = (await page.getAttribute('#flow-toggle', 'aria-label')) === 'Play the moving water';
  await page.click('#flow-toggle');
  await page.waitForTimeout(1500);
  const b = await page.screenshot();
  await page.waitForTimeout(700);
  c.playsPct = await changed(page, b, await page.screenshot(), [500, 200, 1200, 800]);
  c.plays = c.playsPct > 1;
  await context.close();
  return result(c, errors);
}

/**
 * Which way the light really moves, on rivers whose direction everybody knows. For each river:
 * 1. the drawn lines run that way from their first to their last point, and the pulse phase grows along every reach;
 * 2. the picture itself: brightness is read along the river, upstream to downstream, at two moments 0.12 pulses apart. The
 *    shift that best maps the first profile onto the second must be downstream, and close to 0.12 wavelengths.
 */
export async function flowDirection(browser, url) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, url, DESKTOP, errors);
  await page.keyboard.press('Shift');
  await done(page);
  for (const [name, heading, center] of [['Sacramento River', 'south', [-122.1, 39.3]], ['American River', 'west', [-121.25, 38.62]], ['San Joaquin River', 'north', [-121.0, 37.45]]]) {
    await page.evaluate((v) => window.riverMap.map.jumpTo({ center: v, zoom: 9 }), center);
    await calm(page);
    const path = await page.evaluate((river) => {
      const { map, table, flow: { reach } } = window.riverMap;
      const parts = new Map();
      for (const f of map.queryRenderedFeatures({ layers: ['rivers'] })) {
        const id = Number(f.id) - 1;
        if (table.reach(id).name !== river) continue;
        const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
        const line = lines.flat();
        if (!parts.has(id) || line.length > parts.get(id).length) parts.set(id, line);
      }
      // Only the longest unbroken chain of reaches: each one starts where the one before it ends.
      const ids = [...parts.keys()].sort((a, b) => reach.startKm[a] - reach.startKm[b]);
      let best = []; let run = [];
      for (const id of ids) {
        if (run.length && Math.abs(reach.endKm[run.at(-1)] - reach.startKm[id]) > 0.05) run = [];
        run.push(id);
        if (run.length > best.length) best = [...run];
      }
      const pts = best.flatMap((id) => parts.get(id)).map((p) => map.project(p));
      const [a, b] = [parts.get(best[0])[0], parts.get(best.at(-1)).at(-1)];
      const samples = [];
      for (let i = 1, left = 0; i < pts.length; i++) {
        const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        for (; left < len; left++) samples.push([pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * left) / len, pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * left) / len]);
        left -= len;
      }
      return { reaches: best.length, dx: b[0] - a[0], dy: b[1] - a[1], phaseGrows: best.every((id) => reach.endPhase[id] > reach.startPhase[id]),
        waves: reach.endPhase[best.at(-1)] - reach.startPhase[best[0]], samples: samples.filter(([x, y]) => x > 340 && x < innerWidth - 60 && y > 5 && y < innerHeight - 5) };
    }, name);
    const shots = [];
    for (const t of [0.2, 0.32, 0.45, 0.58, 0.7, 0.83, 0.95]) {
      await page.evaluate((v) => window.riverMap.flow.freeze(v), t);
      await page.waitForTimeout(150);
      shots.push(await page.screenshot());
    }
    await page.evaluate(() => window.riverMap.flow.freeze(null));
    const shift = await pixels(page, shots, (images, samples) => {
      const rows = images.map((im) => samples.map(([x, y]) => { let v = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const k = ((Math.round(y) + j) * im.width + Math.round(x) + i) * 4; v += im.data[k] + im.data[k + 1] + im.data[k + 2]; } return v; }));
      const mean = samples.map((_, i) => rows.reduce((s, r) => s + r[i], 0) / rows.length);   // the part of the picture that does not move
      const [a, b] = rows.map((r) => r.map((v, i) => v - mean[i]));
      let best = { px: 0, fit: -Infinity };
      for (let d = -50; d <= 50; d++) { let s = 0; let n = 0; for (let i = Math.max(0, -d); i < a.length - Math.max(0, d); i++) { s += a[i] * b[i + d]; n++; } if (n > 40 && s / n > best.fit) best = { px: d, fit: s / n }; }
      return best.px;
    }, path.samples);
    const along = { south: path.dy < 0, north: path.dy > 0, west: path.dx < 0 }[heading];
    const key = name.split(' ')[0].toLowerCase();
    c[`${key}Line`] = along && path.phaseGrows && path.reaches >= 3;
    c[`${key}Light`] = shift > 3 && shift < 40;
    c[`${key}ShiftPx`] = shift;
    c[`${key}Samples`] = `${path.reaches} reaches, ${path.samples.length} px, ${heading}`;
  }
  // The whole network: wherever one reach runs into the next, the last point of the first is the first point of the second.
  c.joints = await page.evaluate(() => {
    const { map, table } = window.riverMap;
    map.jumpTo({ center: [-120.6, 38.8], zoom: 11 });
    return new Promise((f) => map.once('idle', () => setTimeout(() => {
      const { reach } = window.riverMap.flow;
      const ends = new Map();
      const at = (p) => p.map((v) => v.toFixed(4)).join();
      const fs = map.queryRenderedFeatures({ layers: ['rivers'] }).filter((x) => x.geometry.type === 'LineString' && table.reach(x.id - 1).onNetwork);
      for (const x of fs) ends.set(at(x.geometry.coordinates[0]), x.id - 1);
      let good = 0; let bad = 0;
      for (const x of fs) { const next = ends.get(at(x.geometry.coordinates.at(-1))); if (next === undefined || next === x.id - 1) continue; if (reach.startKm[next] >= reach.endKm[x.id - 1] - 0.05) good++; else bad++; }
      f({ good, bad });
    }, 800)));
  });
  c.networkRunsDownstream = c.joints.good > 100 && c.joints.bad === 0;
  await context.close();
  return result(c, errors);
}
