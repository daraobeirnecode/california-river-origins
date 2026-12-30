// End-to-end check of the built app. Desktop and mobile run in parallel, each in its own browser context.
// Usage: npm run build && npm run verify
// Against a deployed site, without a local server: VERIFY_URL=https://example.vercel.app npm run verify
import { chromium } from 'playwright';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { creditFit, flightSpeed, tourAutoplay, tourControls, tourLinks, tourStops } from './verify-tour.mjs';
import { flowDirection, flowIntro, flowLateTiles, flowMotion, flowReduced, flowSkip } from './verify-flow.mjs';
import { frameTimes, terrainControls, terrainFallback, terrainPick, terrainTour } from './verify-terrain.mjs';

// With VERIFY_URL set, test that site. Otherwise serve dist/ on a free port from the OS: fixed ports collide with other projects' preview servers.
const REMOTE = process.env.VERIFY_URL?.trim();
const PORT = REMOTE ? 0 : await new Promise((done) => { const s = createServer().listen(0, 'localhost', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const URL = REMOTE ? new globalThis.URL('./', REMOTE).href : `http://localhost:${PORT}/`;
const OUT = 'tmp/shots';
const AMERICAN = [-121.4247, 38.5676];         // near Sacramento State, below Folsom Dam
mkdirSync(OUT, { recursive: true });
const server = REMOTE ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
for (let i = 0; ; i++) {
  try { if ((await (await fetch(URL)).text()).includes("Where California's rivers come from")) break; } catch { /* not up yet */ }
  if (i > (REMOTE ? 20 : 60)) { server?.kill(); throw new Error(`${URL} did not serve the app`); }
  await new Promise((r) => setTimeout(r, 250));
}
// The map reads tiles as byte ranges of one file, so the host must answer 206 with exactly the bytes asked for, uncompressed.
async function byteRanges() {
  const file = new globalThis.URL('data/ca-rivers.pmtiles', URL);
  const get = async (range) => {
    const r = await fetch(file, { headers: { range: `bytes=${range}` } });
    if (r.status !== 206) { await r.body?.cancel(); return { status: r.status, bytes: null }; }
    return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()), contentRange: r.headers.get('content-range') ?? '', encoding: r.headers.get('content-encoding'), type: r.headers.get('content-type'), cache: r.headers.get('cache-control') };
  };
  const head = await get('0-126');
  const size = Number(head.contentRange?.split('/')[1]);
  const tail = size ? await get(`${size - 100}-${size - 1}`) : { status: 0, bytes: null };
  return {
    partialContent: head.status === 206 && tail.status === 206, magic: head.bytes !== null && new TextDecoder().decode(head.bytes.slice(0, 7)) === 'PMTiles',
    exactLength: head.bytes?.length === 127 && tail.bytes?.length === 100, notCompressed: !head.encoding && !tail.encoding, size, type: head.type, cache: head.cache,
  };
}
const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

async function run(name, options) {
  const checks = {};
  const problems = [];
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page: ${e.message}`));
  let tileBytes = 0;
  let tileOk = 0;
  const hosts = new Set();
  page.on('response', async (r) => {
    if (r.url().startsWith('http')) hosts.add(new globalThis.URL(r.url()).host);
    if (r.url().includes('.pmtiles') && r.status() === 206) { tileOk++; tileBytes += Number(r.headers()['content-length'] ?? 0); }
  });
  const mobile = Boolean(options.isMobile);
  const shot = (file) => page.screenshot({ path: `${OUT}/${file}.png` });
  // Filters are applied in the worker, so wait until two checks 150 ms apart both report a settled map.
  const idle = () => page.evaluate(async () => {
    const { map } = window.riverMap;
    for (let calm = 0, i = 0; calm < 2 && i < 100; i++) {
      await new Promise((r) => setTimeout(r, 150));
      calm = map.loaded() && map.areTilesLoaded() && !map.isMoving() ? calm + 1 : 0;
    }
  });
  const drawn = (layer) => page.evaluate((l) => {
    const f = window.riverMap.map.queryRenderedFeatures({ layers: [l] });
    return { n: f.length, origins: [...new Set(f.map((x) => x.properties.o))], reg: [...new Set(f.map((x) => x.properties.r))] };
  }, layer);
  // On a busy machine the worker can start late, so give a filter a few seconds to show before the checks read the map.
  const filtered = async (prop, value) => {
    await page.waitForFunction(([k, v]) => {
      const f = window.riverMap.map.queryRenderedFeatures({ layers: ['rivers'] });
      return f.length > 0 && f.every((x) => x.properties[k] === v);
    }, [prop, value], { timeout: 8000, polling: 200 }).catch(() => {});   // the check itself reports a failure
    await idle();
  };
  const drawer = async () => { if (mobile) { await page.click('#drawer'); await page.waitForTimeout(150); } };

  const began = Date.now();
  await page.goto(URL);
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout: 25000 }).catch(async (e) => {
    await shot(`${name}-failed`);
    throw new Error(`${name} never became ready: ${problems.join(' | ') || 'no page errors'}; status "${await page.innerText('#status')}"`, { cause: e });
  });
  checks.loadMs = Date.now() - began;
  await page.waitForFunction(() => window.riverMap.flow.status.phase === 'done', null, { timeout: 20000 });
  const all = await drawn('rivers');
  checks.pmtilesLoaded = tileOk > 0 && all.n > 10000;
  checks.initialTileBytes = tileBytes;
  checks.initialFeatures = all.n;
  await shot(`${name}-state`);

  await drawer();
  if (mobile) await shot(`${name}-drawer`);
  await page.click('.origin[data-origin="0"]');
  await filtered('o', 0);
  const sierra = await drawn('rivers');
  checks.originFilter = sierra.n > 1000 && sierra.origins.length === 1 && sierra.origins[0] === 0;
  // The Sierra foothills are their own region: find the button by its label, then check that only that region is drawn.
  const foothills = await page.evaluate(() => window.riverMap.table.meta.origins.findIndex((o) => o.name === 'Sierra foothills'));
  await page.click('.origin:has-text("Sierra foothills")');
  await filtered('o', foothills);
  const foot = await drawn('rivers');
  checks.foothillsFeatures = foot.n;
  checks.foothillsFilter = foothills >= 0 && foot.n > 1000 && foot.origins.length === 1 && foot.origins[0] === foothills
    && (await page.innerText('#callout strong')).includes('Sierra foothills');
  if (mobile) await drawer();
  await shot(`${name}-foothills`);
  await drawer();
  checks.legendComplete = await page.evaluate(() => {
    const shown = [...document.querySelectorAll('.origin[data-origin] span')].map((s) => s.textContent);
    return window.riverMap.table.meta.origins.every((o) => shown.includes(o.name)) && shown.length === window.riverMap.table.meta.origins.length + 1;
  });
  checks.legendFits = await page.evaluate(() => [...document.querySelectorAll('.origin, .toggle')].every((b) => b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight));
  checks.togglesInView = await page.evaluate(() => [...document.querySelectorAll('.toggle')].every((b) => b.getBoundingClientRect().bottom <= innerHeight));
  await page.click('.origin[data-origin="-1"]');
  await page.click('.toggle[data-layer="dams"]');
  await filtered('r', 1);
  const reg = await drawn('rivers');
  checks.regulatedFeatures = { n: reg.n, r: reg.reg };
  checks.damFilter = reg.n > 500 && reg.n < all.n / 4 && reg.reg.length === 1 && reg.reg[0] === 1;
  if (mobile) await drawer();
  await shot(`${name}-dams`);
  await drawer();
  await page.click('.toggle[data-layer="dams"]');
  for (const [key, layer] of [['canals', 'aqueducts'], ['lakes', 'lakes']]) {
    await page.click(`.toggle[data-layer="${key}"]`);
    const off = await page.evaluate((l) => window.riverMap.map.getLayoutProperty(l, 'visibility'), layer);
    await page.click(`.toggle[data-layer="${key}"]`);
    checks[`${key}Toggle`] = off === 'none';
  }
  await page.click('.toggle[data-layer="relief"]');
  await page.waitForFunction(() => window.riverMap.map.getLayer('relief'));
  await idle();
  await shot(`${name}-relief`);
  await page.click('.toggle[data-layer="relief"]');
  checks.smallTargets = await page.evaluate((min) => [...document.querySelectorAll('button')].filter((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && (r.width < min || r.height < min);
  }).map((b) => b.textContent), mobile ? 40 : 24);
  await drawer();

  await page.evaluate(() => window.riverMap.map.jumpTo({ center: [-120.9, 38.35], zoom: 7.7 }));
  await idle();
  await shot(`${name}-sierra`);
  await page.evaluate((m) => window.riverMap.map.jumpTo(m ? { center: [-118.3, 35.2], zoom: 5.35 } : { center: [-118.6, 35], zoom: 6.3 }), mobile);
  await idle();
  checks.aqueductLabelsOnScreen = await page.evaluate(() => [...new Set(window.riverMap.map.queryRenderedFeatures({ layers: ['aqueduct-labels'] }).map((f) => f.properties.name))]);
  await shot(`${name}-south`);

  // A real tap on the canvas, at the screen position of the lower American River.
  await page.evaluate(({ c: [lng, lat], m }) => window.riverMap.map.jumpTo(m ? { center: [lng + 0.28, lat - 0.2], zoom: 8.2 } : { center: [lng + 0.5, lat + 0.18], zoom: 8.6 }), { c: AMERICAN, m: mobile });
  await idle();
  const at = await page.evaluate((c) => window.riverMap.map.project(c), AMERICAN);
  if (mobile) await page.touchscreen.tap(at.x, at.y); else await page.mouse.click(at.x, at.y);
  await page.waitForSelector('#card:not([hidden])', { timeout: 5000 });
  await idle();
  const text = await page.innerText('#card');
  checks.card = text.replace(/\s+/g, ' ');
  checks.americanCard = ['American River', 'Folsom Dam', 'Sierra Nevada', 'Sierra foothills', 'SF Bay via the Delta'].every((s) => text.includes(s)) && !text.includes('Coast Range');
  const trace = await page.evaluate(() => {
    const { map, table, state } = window.riverMap;
    const t0 = performance.now();
    const up = table.upstream(state.selected);
    return { ms: +(performance.now() - t0).toFixed(1), reaches: up.reaches, km: Math.round(up.km), ranges: up.ranges.length, shown: map.queryRenderedFeatures({ layers: ['trace'] }).length };
  });
  checks.trace = trace;
  checks.traceHighlights = trace.shown > 200 && trace.reaches > 500;
  await shot(`${name}-trace`);
  // Worst case: the whole Delta watershed from Suisun Bay.
  checks.widestTraceMs = await page.evaluate(() => {
    const { table } = window.riverMap;
    let best = 0; let id = 0;
    for (let i = 0; i < table.meta.count; i++) { const s = table.reach(i).areaKm2 ?? 0; if (s > best && table.reach(i).destination.startsWith('SF')) { best = s; id = i; } }
    const t0 = performance.now(); table.upstream(id); return +(performance.now() - t0).toFixed(1);
  });
  if (mobile) await page.tap('#card .close'); else await page.keyboard.press('Escape');
  checks.closes = await page.evaluate(() => document.querySelector('#card').hidden && window.riverMap.state.selected === null);
  checks.noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  checks.hosts = [...hosts];
  checks.errors = problems;
  await context.close();
  return checks;
}

let failed = false;
try {
  const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const DESKTOP = { viewport: { width: 1440, height: 900 } };
  const report = { url: URL };
  const batch = async (checks) => { await Promise.all(Object.entries(checks).map(async ([name, check]) => { const t0 = Date.now(); report[name] = await check(); report[name].seconds = Math.round((Date.now() - t0) / 1000); })); };
  // Independent checks run side by side, in batches so that the GPU is not shared by too many maps at once.
  // The autoplay checks time a hold in real seconds, so their batch stays small.
  await batch({
    byteRanges,
    desktop: () => run('desktop', DESKTOP), mobile: () => run('mobile', PHONE),
    autoplayDesktop: () => tourAutoplay(browser, URL, DESKTOP), autoplayMobile: () => tourAutoplay(browser, URL, PHONE),
  });
  await batch({
    introDesktop: () => flowIntro(browser, URL, DESKTOP), introMobile: () => flowIntro(browser, URL, PHONE),
  });
  await batch({
    flowSkip: () => flowSkip(browser, URL), flowReduced: () => flowReduced(browser, URL), flowDirection: () => flowDirection(browser, URL),
    flowMotionDesktop: () => flowMotion(browser, URL, DESKTOP), flowMotionMobile: () => flowMotion(browser, URL, PHONE), flowLateTiles: () => flowLateTiles(browser, URL),
  });
  await batch({
    controlsMobile: () => tourControls(browser, URL, true), links: () => tourLinks(browser, URL), credits: () => creditFit(browser, URL), terrainFallback: () => terrainFallback(browser, URL),
  });
  await batch({
    tourMobile: () => tourStops(browser, URL, 'tour-mobile', { width: 390, height: 844 }, true),
    tourSmallPhone: () => tourStops(browser, URL, 'tour-small', { width: 360, height: 640 }, true),
    tourDesktop: () => tourStops(browser, URL, 'tour-desktop', { width: 1440, height: 900 }, false),
    tourLaptop: () => tourStops(browser, URL, 'tour-laptop', { width: 1366, height: 768 }, false),
    tourTablet: () => tourStops(browser, URL, 'tour-tablet', { width: 1024, height: 768 }, false),
    controlsDesktop: () => tourControls(browser, URL, false), terrainTour: () => terrainTour(browser, URL),
    terrainDesktop: () => terrainControls(browser, URL, false), terrainMobile: () => terrainControls(browser, URL, true),
    pickDesktop: () => terrainPick(browser, URL, false), pickMobile: () => terrainPick(browser, URL, true),
  });
  // Frame times need the GPU to themselves.
  await batch({ flight: () => flightSpeed(browser, URL) });
  await batch({ framesDesktop: () => frameTimes(browser, URL, false) });
  await batch({ framesMobile: () => frameTimes(browser, URL, true) });
  writeFileSync('tmp/verify.json', JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
  for (const [name, c] of Object.entries(report)) {
    if (name === 'url') continue;
    const bad = Object.entries(c).filter(([k, v]) => v === false || (['errors', 'smallTargets'].includes(k) && v.length)).map(([k]) => k);
    if (c.aqueductLabelsOnScreen && c.aqueductLabelsOnScreen.length !== 4) bad.push('aqueductLabelsOnScreen');
    if (c.hosts && c.hosts.length !== 1) bad.push('externalHosts');
    console.log(`${bad.length ? 'FAIL' : 'PASS'} ${name} ${bad.join(', ')}`);
    failed ||= bad.length > 0;
  }
  if (!failed) {
    ['desktop-state', 'desktop-sierra', 'desktop-trace'].forEach((f, i) => copyFileSync(`${OUT}/${f}.png`, path.join(homedir(), `ca-river-origins-frame-${i + 1}.png`)));
    console.log('copied 3 screenshots to the home folder');
  }
} finally {
  await browser.close();
  server?.kill();
}
process.exit(failed ? 1 : 0);
