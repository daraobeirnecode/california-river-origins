/** Guided tour: ten stops and a statewide ending. Every number in a caption is read from the trace table at run time. */
import type { Map as MapLibre } from 'maplibre-gl';
import type { Dam, Range, TourStop, TraceTable } from './trace';
import type { Terrain } from './terrain';

export interface Highlight { ranges: Range[]; picks: number[]; dams: Dam[]; aqueduct: string | null }
interface Share { index: number; pct: number }
interface Facts extends Omit<Highlight, 'dams'> { mix: Share[]; rivers: string[]; dams: (Dam | null)[]; controlled: number; destination: string; km: number; tributaryDams: Dam[]; aqueductKm: number }
interface Content { title: string; lead: (f: Facts) => string; text: (f: Facts, say: Say) => string; pitch: number; bearing: number }
interface Say { mix: (f: Facts, max?: number) => string; dam: (d: Dam | null) => string; km: (v: number) => string }
export interface TourDeps {
  map: MapLibre; table: TraceTable; aqueductKm: Record<string, number>; statLine: () => HTMLElement;
  show: (h: Highlight | null) => void; onStart: () => void; onExit: () => void; closeSheet: () => void; terrain: Terrain;
}

const FLY_MS = 2600;
const HOLD_MS = 7000;
const ENDING = { pitch: 20, bearing: 0 };
const MARGIN = { x: 40, y: 26 };   // keeps glow and dam labels clear of the interface and the screen edge
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);
const list = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
/** Names the controlling dam of one side of the Delta, and its river when that is a tributary rather than the side's own stem. */
const side = (river: string, dam: Dam | null, name: string) => {
  const basin = `the ${river.replace(/ River$/, '')} side`;
  return !dam || !dam[8] || dam[8] === river ? `${basin} is controlled by ${name}`
    : `the controlling dam this data names for ${basin} is ${name}, on a tributary, the ${dam[8]}`;
};
const flowsTo = (f: Facts) => `Flows to: ${f.destination}`;

// Shares are of upstream drainage area, never of water volume. Keyed by the stops in pipeline/common.py.
const CONTENT: Record<string, Content> = {
  shasta: { title: 'Pit and McCloud into Shasta Lake', pitch: 60, bearing: 25, lead: flowsTo, text: (f, s) =>
    `The Pit and McCloud rivers join the upper Sacramento in Shasta Lake. The land draining to ${s.dam(f.dams[0])} is ${s.mix(f)}. ${s.km(f.km)} of California streams are lit above the dam.` },
  feather: { title: 'Feather River at Oroville', pitch: 62, bearing: 45, lead: flowsTo, text: (f, s) =>
    `${s.dam(f.dams[0])} controls the Feather, with ${s.km(f.km)} of streams above it. The drainage area is ${s.mix(f)}. The mapped line between the Sierra and the Cascades is approximate here.` },
  american: { title: 'American River at Folsom', pitch: 65, bearing: 80, lead: flowsTo, text: (f, s) =>
    `${s.dam(f.dams[0])} controls the American River upstream of Sacramento. The land above it is ${s.mix(f)}. ${s.km(f.km)} of streams feed this one point.` },
  delta: { title: 'The Sacramento–San Joaquin Delta', pitch: 55, bearing: -30, lead: flowsTo, text: (f, s) =>
    `Rivers from the Sierra and the Cascades meet here: ${s.km(f.km)} of streams. Together the two basins are mainly ${s.mix(f, 4)} by area. ${capital(f.rivers.map((r, i) => side(r, f.dams[i], s.dam(f.dams[i]))).join('; '))}.` },
  tuolumne: { title: 'Tuolumne River below Don Pedro', pitch: 65, bearing: 70, lead: flowsTo, text: (f, s) =>
    `${s.dam(f.dams[0])} controls the Tuolumne before it reaches the Central Valley. The land above is ${s.mix(f)}. ${s.km(f.km)} of streams are lit, up to the Sierra crest.` },
  kern: { title: 'Kern River into the Tulare Basin', pitch: 62, bearing: 20, lead: flowsTo, text: (f, s) =>
    `In this data the Kern ends in a closed basin, not at the sea. It drains ${s.km(f.km)} of streams on land that is ${s.mix(f)}. The controlling dam is ${s.dam(f.dams[0])}.` },
  owens: { title: 'Owens River and the LA Aqueduct', pitch: 65, bearing: -75, lead: flowsTo, text: (f, s) =>
    `Colored lines: ${s.km(f.km)} of natural streams above the aqueduct intake, on land that is ${s.mix(f)}. The controlling dam is ${s.dam(f.dams[0])}. Dashed white line: the Los Angeles Aqueduct (${s.km(f.aqueductKm)} mapped), a built canal that continues south out of view.` },
  aqueduct: { title: 'California Aqueduct', pitch: 55, bearing: 135, lead: () => 'An aqueduct, not a river', text: (f, s) =>
    `The dashed white line is a built waterway, ${s.km(f.aqueductKm)} mapped, that carries Delta water south. No rivers are lit, because canals are not part of the natural upstream trace; that also means no origin mix or controlling dam here.` },
  colorado: { title: 'Colorado River and All-American Canal', pitch: 55, bearing: 10, lead: flowsTo, text: (f, s) =>
    `Colored lines: the Colorado above Imperial Dam, with only its ${s.km(f.km)} of California streams drawn. Its whole drainage area is ${s.mix(f)}, and ${s.dam(f.dams[0])} controls it. Dashed white line: the All-American Canal (${s.km(f.aqueductKm)}), a built canal to the Imperial Valley.` },
  russian: { title: 'Russian River at the coast', pitch: 60, bearing: 20, lead: flowsTo, text: (f, s) =>
    `No major dam controls the Russian River at its mouth, but ${f.controlled}% of its area lies above dams on tributaries, such as ${list(f.tributaryDams.slice(0, 2).map(s.dam))}. The land is ${s.mix(f)}. ${s.km(f.km)} of streams are lit.` },
};

const ICON = {
  prev: '<path d="M15 5 8 12l7 7"/>', next: '<path d="m9 5 7 7-7 7"/>', pause: '<path d="M9 6v12M15 6v12"/>',
  play: '<path d="M8 5.500v13l11-6.500z" fill="currentColor"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
const svg = (d: string) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** Web Mercator, 0 to 1. */
const mercator = ([lon, lat]: number[]) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2];

export interface Free { left: number; top: number; right: number; bottom: number }

/**
 * Center and zoom that place a set of points inside a free rectangle of the screen, for a given pitch and bearing.
 * Points are lon, lat and height in metres (already exaggerated). The center is taken at sea level, see aim().
 */
function fit(points: number[][], free: Free, width: number, height: number, pitch: number, bearing: number): { center: [number, number]; zoom: number } {
  const pts = points.map(mercator);
  const [b, p] = [(bearing * Math.PI) / 180, (pitch * Math.PI) / 180];
  const eye = 1.5 * height;   // MapLibre's camera distance at its default field of view
  let cx = pts.reduce((s, q) => s + q[0], 0) / pts.length;
  let cy = pts.reduce((s, q) => s + q[1], 0) / pts.length;
  let zoom = 6;
  for (let i = 0; i < 120; i++) {
    const world = 512 * 2 ** zoom;
    const perMeter = (world * Math.cosh(Math.PI * (1 - 2 * cy))) / 40075016.7;
    const screen = pts.map(([x, y], n) => {
      const [dx, dy, up] = [(x - cx) * world, (y - cy) * world, (points[n][2] ?? 0) * perMeter];
      const down = -dx * Math.sin(b) + dy * Math.cos(b);
      const k = eye / Math.max(eye - down * Math.sin(p) - up * Math.cos(p), eye * 0.2);
      return [(dx * Math.cos(b) + dy * Math.sin(b)) * k, (down * Math.cos(p) - up * Math.sin(p)) * k];
    });
    const xs = screen.map((q) => q[0]);
    const ys = screen.map((q) => q[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const ex = (x0 + x1) / 2 - ((free.left + free.right) / 2 - width / 2);
    const ey = ((y0 + y1) / 2 - ((free.top + free.bottom) / 2 - height / 2)) / Math.cos(p);
    cx += (0.5 * (ex * Math.cos(b) - ey * Math.sin(b))) / world;
    cy += (0.5 * (ex * Math.sin(b) + ey * Math.cos(b))) / world;
    const scale = Math.min((free.right - free.left - 2 * MARGIN.x) / (x1 - x0), (free.bottom - free.top - 2 * MARGIN.y) / (y1 - y0));
    zoom = Math.max(4, Math.min(10, zoom + 0.5 * Math.log2(Math.max(scale, 0.01))));
  }
  return { center: [cx * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * cy))) * 180) / Math.PI], zoom };
}

export function createTour(deps: TourDeps) {
  const { map, table, terrain } = deps;
  const { tour, origins, outline: stateOutline } = table.meta;
  const card = document.querySelector<HTMLElement>('#tour')!;
  const total = tour.length;
  let index = -1;          // 0 to total - 1 are stops, total is the ending
  let playing = false;
  let arrived = false;     // the camera has landed on the current stop
  let moved = false;       // the user moved the map since then
  let flat = false;        // the user switched 3D off, or the terrain did not load
  let was3d = false;       // the map was in 3D before the tour
  let held = 0;
  let last = 0;
  let frame = 0;
  let flight = 0;
  let rate = 1;            // the tests shorten the hold with this

  const say: Say = {
    mix: (f, max = 5) => list(f.mix.filter((m) => m.pct >= 1).slice(0, max).map((m) => `${Math.round(m.pct)}% ${origins[m.index].name}`)),
    dam: (d) => (d ? `${/dam$/i.test(d[0]) ? d[0] : `${d[0]} Dam`}${d[7] && d[7] !== 'California' ? ` (${d[7]})` : ''}` : 'no major dam'),
    km: (v) => `${Math.round(v).toLocaleString('en-US')} km`,
  };

  const facts = (stop: TourStop): Facts => {
    const reaches = stop.reaches.map((c) => table.reach(table.find(c)));
    const up = table.upstream(...reaches.map((r) => r.id));
    const mix = stop.mix.map((pct, i) => ({ index: i, pct }))
      .filter((m) => m.pct >= 0.5).sort((a, b) => b.pct - a.pct);
    const dams = reaches.map((r) => r.dam);
    return {
      mix, dams, rivers: reaches.map((r) => r.name ?? 'unnamed river'), controlled: reaches[0]?.controlled ?? 0, destination: reaches[0]?.destination ?? '', km: up.km, tributaryDams: table.damsIn(up.ranges),
      aqueductKm: stop.aqueduct ? deps.aqueductKm[stop.aqueduct] : 0, ranges: up.ranges, picks: reaches.map((r) => r.id), aqueduct: stop.aqueduct,
    };
  };

  // ---- card
  const button = (cls: string, icon: keyof typeof ICON, label: string, act: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.innerHTML = svg(ICON[icon]);
    b.setAttribute('aria-label', label);
    // After a mouse click or tap, focus goes to play/pause so that the space bar keeps meaning play/pause.
    b.onclick = (e) => { act(); if (e.detail > 0 && index >= 0) toggle.focus({ preventScroll: true }); };
    return b;
  };
  const div = (tag: string, cls: string) => Object.assign(document.createElement(tag), { className: cls });
  const [progress, body, title, lead, bar, text, controls, counter] = [
    div('div', 'tour-progress'), div('div', 'tour-body'), div('h2', ''), div('p', 'tour-lead'), div('div', 'bar'), div('p', 'tour-text'), div('div', 'tour-controls'), div('span', 'tour-count')];
  const fill = document.createElement('i');
  progress.append(fill);
  progress.setAttribute('aria-hidden', 'true');
  bar.setAttribute('aria-hidden', 'true');
  body.setAttribute('aria-live', 'polite');
  body.append(title, lead, bar, text);
  const back = button('tour-prev', 'prev', 'Previous stop', () => step(-1));
  const toggle = button('tour-play', 'pause', 'Pause the tour', () => (playing ? pause() : play()));
  const forward = button('tour-next', 'next', 'Next stop', () => step(1));
  const leave = button('tour-exit', 'close', 'Exit the tour', () => exit());
  controls.append(back, toggle, forward, counter, leave);
  card.replaceChildren(progress, body, controls);

  const refresh = () => {
    toggle.innerHTML = svg(playing ? ICON.pause : ICON.play);
    toggle.setAttribute('aria-label', playing ? 'Pause the tour' : index === total ? 'Play the tour again' : 'Play the tour');
    // aria-disabled, not disabled: a disabled button would drop keyboard focus.
    back.setAttribute('aria-disabled', String(index === 0));
    forward.setAttribute('aria-disabled', String(index === total));
    counter.textContent = index === total ? 'The end' : `${index + 1}/${total}`;
  };

  const render = (): Highlight | null => {
    bar.replaceChildren();
    if (index === total) {
      title.textContent = 'All of California, by river length';
      lead.textContent = 'Shares of stream length, not of water volume';
      text.replaceChildren(deps.statLine());
      return null;
    }
    const f = facts(tour[index]);
    const c = CONTENT[tour[index].key];
    title.textContent = c.title;
    lead.textContent = c.lead(f);
    text.textContent = c.text(f, say);
    for (const m of f.mix) {
      const seg = document.createElement('i');
      seg.style.cssText = `width:${m.pct}%;background:${origins[m.index].color}`;
      bar.append(seg);
    }
    return { ...f, dams: f.dams.filter((d): d is Dam => d !== null) };
  };

  // ---- camera
  /** The part of the screen that no panel covers. */
  const free = (): Free => {
    const [w, h] = [innerWidth, innerHeight];
    const c = card.getBoundingClientRect();
    const controls = document.querySelector('.maplibregl-ctrl-bottom-right')!.getBoundingClientRect();
    if (matchMedia('(max-width: 760px)').matches) return { left: 0, right: w, top: Math.max(document.querySelector('#head')!.getBoundingClientRect().bottom, controls.bottom), bottom: c.top };
    const left = document.querySelector('#panel')!.getBoundingClientRect().right;
    // Wide windows have the card on the right, narrower ones along the bottom.
    return c.left - left > 260 ? { left, right: c.left, top: 0, bottom: h } : { left, right: controls.top < c.top ? controls.left : w, top: 0, bottom: c.top };
  };
  const aim = (duration: number) => {
    const ending = index === total;
    const { pitch, bearing } = flat ? { pitch: 0, bearing: 0 } : ending ? ENDING : CONTENT[tour[index].key];
    const { clientWidth, clientHeight } = map.getContainer();
    const lift = flat ? 0 : terrain.exaggeration;
    const points = ending ? stateOutline : tour[index].frame.map(([x, y, m]) => [x, y, m * lift]);
    const view = { ...fit(points, free(), clientWidth, clientHeight, pitch, bearing), pitch, bearing };
    // The center stays at sea level for the whole tour, so the framing does not depend on which DEM tiles are in.
    map.setCenterClampedToGround(false);
    if (map.getCameraTargetElevation() !== 0) map.setCenterElevation(0);
    if (!flat) terrain.show();
    const mine = ++flight;
    map.stop();
    arrived = false;
    moved = false;
    map.once('moveend', () => { if (mine !== flight) return; arrived = true; if (flat) terrain.hide(); });
    if (duration) map.flyTo({ ...view, duration, curve: 1.25 }); else map.jumpTo(view);
  };

  const go = (to: number) => {
    index = to;
    held = 0;
    fill.style.width = '0';
    deps.show(render());
    if (to === total) playing = false;
    refresh();
    aim(FLY_MS);
    const url = new URL(location.href);
    url.searchParams.set('tour', '1');
    if (to < total) url.searchParams.set('stop', String(to + 1)); else url.searchParams.delete('stop');
    history.replaceState(history.state, '', url);
  };
  const step = (by: number) => { const to = index + by; if (to >= 0 && to <= total) go(to); };
  const pause = () => { playing = false; refresh(); };
  const play = () => {
    deps.closeSheet();
    playing = true;
    if (index === total) go(0); else if (moved) aim(FLY_MS / 2);
    refresh();
  };

  const tick = (now: number) => {
    const dt = Math.min(now - last, 250);   // a hidden tab gets no frames, so the tour waits
    last = now;
    if (playing && arrived) {
      held += dt * rate;
      fill.style.width = `${Math.min(100, (100 * held) / HOLD_MS)}%`;
      if (held >= HOLD_MS) step(1);
    }
    frame = requestAnimationFrame(tick);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const focused = document.activeElement;
    const act: Record<string, (() => void) | undefined> = {
      ArrowRight: () => step(1), ArrowLeft: () => step(-1), Escape: exit,
      // On any other focused button the space bar presses that button.
      ' ': focused instanceof HTMLButtonElement ? undefined : () => (playing ? pause() : play()),
    };
    const run = act[e.key];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();   // keeps the arrow keys from panning a focused map
    run();
  };
  // Once the user takes over, the center goes back onto the ground. MapLibre does that without moving the camera.
  const onUserMove = (e: { originalEvent?: unknown }) => { if (index >= 0 && e.originalEvent) { moved = true; flight++; map.setCenterClampedToGround(true); pause(); } };
  for (const type of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'] as const) map.on(type, onUserMove);
  map.on('resize', () => { if (index >= 0 && !moved) aim(0); });

  function start(at = 0): void {
    if (index < 0) {
      was3d = terrain.on;
      flat = false;
      deps.onStart();
      document.body.classList.add('touring');
      card.hidden = false;
      addEventListener('keydown', onKey, true);
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
    playing = true;
    go(at);
    toggle.focus({ preventScroll: true });
  }
  function exit(): void {
    if (index < 0) return;
    index = -1;
    playing = false;
    flight++;
    cancelAnimationFrame(frame);
    removeEventListener('keydown', onKey, true);
    card.hidden = true;
    document.body.classList.remove('touring');
    deps.show(null);
    deps.onExit();
    map.stop();
    if (terrain.on && !flat && (was3d || moved)) {
      // The user is exploring in 3D: leave the camera where it is and only put its center back on the ground.
      map.setCenterClampedToGround(true);
      map.easeTo({ zoom: map.getZoom(), duration: 1, freezeElevation: true, essential: true });
    } else {
      map.once('moveend', () => { if (index < 0) map.setCenterClampedToGround(true); });
      map.easeTo({ pitch: 0, bearing: 0, duration: 600 });   // the terrain goes off when the map is level
    }
    const url = new URL(location.href);
    url.searchParams.delete('tour');
    url.searchParams.delete('stop');
    history.replaceState(history.state, '', url);
    document.querySelector<HTMLElement>('#tour-start')?.focus({ preventScroll: true });
  }

  /** ?tour=1 starts at stop 1; &stop=n starts at stop n. Anything that is not a stop number falls back to 1. */
  const fromUrl = () => {
    const q = new URLSearchParams(location.search);
    if (q.get('tour') !== '1') return;
    const n = Number(q.get('stop'));
    start(Number.isInteger(n) && n >= 1 && n <= total ? n - 1 : 0);
  };

  /** Switches the tour between 3D and a flat, north-up map. */
  const setFlat = (value: boolean) => { flat = value; if (index >= 0) aim(FLY_MS / 2); };

  return {
    start, exit, pause, setFlat, fromUrl, free, setRate: (r: number) => { rate = r; },
    get active() { return index >= 0; },
    get status() { return { index, playing, arrived, total, key: tour[index]?.key ?? (index === total ? 'end' : null), outline: index === total ? stateOutline : tour[index]?.outline }; },
    facts: (key: string) => facts(tour.find((s) => s.key === key)!),   // used by scripts/verify.mjs
  };
}
