// Checks of the guided tour, used by verify.mjs. Each function opens its own browser context.
const OUT = 'tmp/shots';
const PHONE = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

export async function open(browser, url, options, problems, prepare = null) {
  const context = await browser.newContext(options);
  await prepare?.(context);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page: ${e.message}`));
  await page.goto(url);
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout: 25000 });
  return { context, page };
}
export const status = (page) => page.evaluate(() => { const { index, playing, arrived, key } = window.riverMap.tour.status; return { index, playing, arrived, key }; });
export const settled = (page) => page.evaluate(async () => {
  const { map, tour } = window.riverMap;
  for (let calm = 0, i = 0; calm < 2 && i < 100; i++) {
    await new Promise((r) => setTimeout(r, 150));
    calm = tour.status.arrived && map.loaded() && map.areTilesLoaded() && !map.isMoving() ? calm + 1 : 0;
  }
});

/** Length of the lit lines on screen, and how much of it lies under the interface. The river trace and the aqueduct are measured apart. */
const overlap = (page) => page.evaluate(() => {
  const { map, tour } = window.riverMap;
  const boxes = [...document.querySelectorAll('#tour, #panel, #head, .maplibregl-ctrl-group')].map((e) => e.getBoundingClientRect()).filter((r) => r && r.width && r.height);
  const card = document.querySelector('#tour').getBoundingClientRect();
  // The camera frames only the first part of the LA Aqueduct. The rest may run under a panel or off screen; the river may not.
  const aqueductMayLeave = tour.status.key === 'owens';
  const lit = { trace: { total: 0, hidden: 0 }, 'aqueduct-lit': { total: 0, hidden: 0 } };
  let gap = Infinity;
  for (const f of map.queryRenderedFeatures({ layers: ['trace', 'aqueduct-lit'] })) {
    const sum = lit[f.layer.id];
    const parts = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const part of parts) {
      let a = null;
      for (const c of part) {
        const b = map.project(c);
        if (a) {
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          const n = Math.max(1, Math.ceil(len / 2));   // sample every 2 px or finer
          for (let i = 0; i < n; i++) {
            const [x, y] = [a.x + ((b.x - a.x) * (i + 0.5)) / n, a.y + ((b.y - a.y) * (i + 0.5)) / n];
            if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
            sum.total += len / n;
            if (boxes.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) sum.hidden += len / n;
            if (f.layer.id === 'trace' || !aqueductMayLeave) gap = Math.min(gap, Math.hypot(Math.max(card.left - x, 0, x - card.right), Math.max(card.top - y, 0, y - card.bottom)));
          }
        }
        a = b;
      }
    }
  }
  const off = tour.status.outline.map((c) => map.project(c)).filter((p) => p.x < 0 || p.y < 0 || p.x > innerWidth || p.y > innerHeight).length;
  const { trace, 'aqueduct-lit': aq } = lit;
  const strict = aqueductMayLeave ? [trace] : [trace, aq];
  const [total, hidden] = ['total', 'hidden'].map((k) => strict.reduce((s, v) => s + v[k], 0));
  return { litPx: Math.round(total), aqueductClearPx: Math.round(aq.total - aq.hidden), hiddenPct: +((100 * hidden) / (total || 1)).toFixed(2), cardGapPx: Math.round(gap), outlineOffScreen: off };
});

/** Visits every stop with the arrow key and measures the overlap and the caption at each one. */
export async function tourStops(browser, url, name, viewport, phone) {
  const errors = [];
  const { context, page } = await open(browser, `${url}?tour=1`, { viewport, ...(phone ? PHONE : {}), reducedMotion: 'reduce' }, errors);
  await page.evaluate(() => window.riverMap.tour.setRate(0));
  const stops = {};
  const bad = [];
  for (let i = 0; i <= 10; i++) {
    await settled(page);
    const s = await status(page);
    if (s.index !== i) bad.push(`expected stop ${i + 1}, got ${s.index + 1}`);
    const caption = (await page.innerText('.tour-body')).replace(/\s+/g, ' ');
    if (i < 10) {
      const o = await overlap(page);
      stops[s.key] = { ...o, caption };
      if (o.litPx < 200 || o.hiddenPct > 0 || o.outlineOffScreen || o.cardGapPx < 10) bad.push(`${s.key} ${JSON.stringify(o)}`);
      if (await page.evaluate((k) => Boolean(window.riverMap.tour.facts(k).aqueduct), s.key) && o.aqueductClearPx < 60) bad.push(`${s.key} aqueduct is not visible`);
      // The caption must quote the values the table returns for this stop.
      const missing = await page.evaluate(({ key, text }) => {
        const { table, tour } = window.riverMap;
        const f = tour.facts(key);
        const want = [...f.mix.filter((m) => m.pct >= 1).slice(0, key === 'delta' ? 4 : 5).map((m) => `${Math.round(m.pct)}% ${table.meta.origins[m.index].name}`),
          ...f.dams.filter(Boolean).map((d) => d[0]), ...(key === 'delta' ? f.dams.map((d) => d[8]).filter((r, i) => r !== f.rivers[i]) : []), ...(f.km ? [`${Math.round(f.km).toLocaleString('en-US')} km`] : []), ...(f.aqueductKm ? [`${f.aqueductKm} km`] : []), f.destination];
        return want.filter((w) => !text.includes(w));
      }, { key: s.key, text: caption });
      if (missing.length) bad.push(`${s.key} caption lacks ${missing.join('; ')}`);
    } else {
      stops.end = { caption };
      if (!caption.includes('22% Coast Range') || !caption.includes('km drawn')) bad.push('ending lacks the stat line');
      if (await page.evaluate(() => window.riverMap.map.getPitch() > 25)) bad.push('ending is steep');
    }
    const camera = await page.evaluate(() => { const { map } = window.riverMap; return { pitch: Math.round(map.getPitch()), terrain: map.getTerrain() !== null }; });
    if (!camera.terrain || (i < 10 && (camera.pitch < 55 || camera.pitch > 70))) bad.push(`${s.key} camera ${JSON.stringify(camera)}`);
    const cut = await page.evaluate(() => { const c = document.querySelector('#tour'); const r = c.getBoundingClientRect(); return c.scrollHeight > c.clientHeight + 1 || r.top < 0 || r.bottom > innerHeight; });
    if (cut) bad.push(`${s.key} card is cut off`);
    await page.screenshot({ path: `${OUT}/${name}-${String(i + 1).padStart(2, '0')}.png` });
    if (i < 10) await page.keyboard.press('ArrowRight');
  }
  await context.close();
  return { ok: bad.length === 0, bad, stops, errors };
}

/** Lets the tour play by itself to the end. The first hold runs at real speed, the others are shortened. */
export async function tourAutoplay(browser, url, options) {
  const errors = [];
  const { context, page } = await open(browser, url, options, errors);
  await page.click('#tour-start');
  const seen = await page.evaluate(() => new Promise((done) => {
    const { tour } = window.riverMap;
    const out = { order: [], firstHoldMs: 0 };
    let landed = 0;
    const t0 = performance.now();
    const timer = setInterval(() => {
      const { key, arrived, playing } = tour.status;
      if (out.order.at(-1) !== key) {
        if (out.order.length === 1) { out.firstHoldMs = Math.round(performance.now() - landed); tour.setRate(7); }
        out.order.push(key);
      }
      if (arrived && !landed) landed = performance.now();
      if ((key === 'end' && arrived) || performance.now() - t0 > 80000) { clearInterval(timer); done({ ...out, stoppedAtEnd: !playing }); }
    }, 50);
  }));
  const want = await page.evaluate(() => [...window.riverMap.table.meta.tour.map((s) => s.key), 'end']);
  await context.close();
  return { ok: JSON.stringify(seen.order) === JSON.stringify(want) && seen.stoppedAtEnd && Math.abs(seen.firstHoldMs - 7000) < 700, ...seen, errors };
}

/** Buttons, keys, deep links, the sheet, and the state of the map after leaving. */
export async function tourControls(browser, url, phone) {
  const errors = [];
  const c = {};
  const { context, page } = await open(browser, `${url}?tour=1&stop=3`, phone ? { viewport: { width: 390, height: 844 }, ...PHONE, reducedMotion: 'reduce' } : { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }, errors);
  const press = async (sel) => { if (phone) await page.tap(sel); else await page.click(sel); };
  const at = async (index, playing) => { const s = await status(page); return s.index === index && s.playing === playing; };
  c.deepLink = await at(2, true) && (await page.innerText('.tour-count')) === '3/10' && (await page.innerText('#tour')).includes('Folsom Dam');
  await press('.tour-play');
  c.pauseButton = await at(2, false);
  await settled(page);
  const width = () => page.evaluate(() => document.querySelector('.tour-progress i').style.width);
  const w = await width();
  await page.waitForTimeout(500);
  c.pauseHolds = w === await width() && await at(2, false);
  await press('.tour-next');
  c.nextButton = await at(3, false);
  await press('.tour-prev'); await press('.tour-prev');
  c.prevButton = await at(1, false);
  await page.keyboard.press('Space');
  c.spacePlays = await at(1, true);
  await page.keyboard.press('Space');
  c.spacePauses = await at(1, false);
  await page.keyboard.press('ArrowRight');
  c.arrowRight = await at(2, false);
  await page.keyboard.press('ArrowLeft');
  c.arrowLeft = await at(1, false);
  await page.keyboard.press('Tab');
  c.focusVisible = await page.evaluate(() => { const e = document.activeElement; const s = getComputedStyle(e); return e.classList.contains('tour-next') && s.outlineStyle === 'solid' && parseFloat(s.outlineWidth) >= 2; });
  c.targets = await page.evaluate(() => [...document.querySelectorAll('#tour button')].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 40 && r.height >= 40; }));
  c.collapsed = !phone || await page.evaluate(() => document.querySelector('#panel').offsetHeight <= 60);
  if (phone) {
    await press('#drawer');
    await page.waitForTimeout(300);
    c.sheet = await page.evaluate(() => {
      const [p, t] = ['#panel', '#tour'].map((s) => document.querySelector(s).getBoundingClientRect());
      return p.height <= innerHeight * 0.47 && t.bottom <= p.top && t.top > innerHeight * 0.35;
    });
    await page.screenshot({ path: `${OUT}/tour-mobile-sheet.png` });
    await press('.tour-play');
    c.playClosesSheet = await page.evaluate(() => document.querySelector('#panel').offsetHeight <= 60) && await at(1, true);
  }
  await page.keyboard.press('Escape');
  // The trace leaves the screen once the map worker has caught up, so allow a few seconds.
  c.exit = await page.waitForFunction(() => {
    const { map, tour, state } = window.riverMap;
    return !tour.active && document.querySelector('#tour').hidden && !location.search && map.getPitch() === 0 && Math.abs(map.getBearing()) < 0.01 && state.selected === null
      && document.activeElement.id === 'tour-start' && map.queryRenderedFeatures({ layers: ['trace', 'aqueduct-lit'] }).length === 0;
  }, null, { timeout: 5000, polling: 100 }).then(() => true, () => false);
  // The map must still trace a river after the tour.
  await page.evaluate(() => window.riverMap.map.jumpTo({ center: [-121.3, 38.62], zoom: 9 }));
  await page.waitForTimeout(1500);
  const p = await page.evaluate(() => window.riverMap.map.project([-121.4247, 38.5676]));
  if (phone) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
  c.usableAfterExit = await page.waitForSelector('#card:not([hidden])', { timeout: 4000 }).then(async () => (await page.innerText('#card')).includes('American River'), () => false);
  await press('#card .close');
  await press('#tour-start');
  await press('.tour-exit');
  c.exitButton = await page.evaluate(() => !window.riverMap.tour.active);
  await context.close();
  return { ok: Object.values(c).every(Boolean), ...c, errors };
}

/** Bad stop numbers fall back to stop 1, and tour=0 does nothing. */
export async function tourLinks(browser, url) {
  const errors = [];
  const out = {};
  const want = { 'tour=1': 0, 'tour=1&stop=10': 9, 'tour=1&stop=0': 0, 'tour=1&stop=99': 0, 'tour=1&stop=abc': 0, 'tour=1&stop=2.5': 0, 'tour=0&stop=3': -1 };
  for (const q of Object.keys(want)) {
    const { context, page } = await open(browser, `${url}?${q}`, { viewport: { width: 500, height: 700 } }, errors);
    out[q] = (await status(page)).index;
    await context.close();
  }
  return { ok: Object.entries(want).every(([q, i]) => out[q] === i), ...out, errors };
}

/** The last line of the credits must be visible at laptop heights without scrolling. */
export async function creditFit(browser, url) {
  const errors = [];
  const { context, page } = await open(browser, url, { viewport: { width: 1366, height: 768 } }, errors);
  const out = {};
  for (const [width, height] of [[1366, 768], [1024, 768], [1280, 720], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    out[`${width}x${height}`] = await page.evaluate(() => {
      const [p, k] = ['#panel', '#credits'].map((s) => document.querySelector(s));
      return { spare: Math.round(innerHeight - k.getBoundingClientRect().bottom), scrolls: p.scrollHeight > p.clientHeight, clear: document.querySelector('#head').getBoundingClientRect().bottom <= p.getBoundingClientRect().top };
    });
    if (height === 768 && width === 1366) await page.screenshot({ path: `${OUT}/desktop-768.png` });
  }
  await context.close();
  return { ok: Object.values(out).every((v) => v.spare >= 0 && !v.scrolls && v.clear), ...out, errors };
}

/** Frame times during one flight, with nothing else running. */
export async function flightSpeed(browser, url) {
  const errors = [];
  const { context, page } = await open(browser, url, { viewport: { width: 390, height: 844 }, ...PHONE }, errors);
  await page.click('#tour-start');
  const ms = await page.evaluate(() => new Promise((done) => {
    const t = []; let last = performance.now();
    const f = (now) => { t.push(now - last); last = now; if (window.riverMap.tour.status.arrived) done(t.slice(1).sort((a, b) => a - b)); else requestAnimationFrame(f); };
    requestAnimationFrame(f);
  }));
  await context.close();
  return { ok: true, frames: ms.length, medianMs: +ms[ms.length >> 1].toFixed(1), p95Ms: +ms[Math.floor(ms.length * 0.95)].toFixed(1), errors };
}
