import { LngLat, Map as MapLibre, NavigationControl, addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, LineLayerSpecification, MapMouseEvent, StyleSpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon, Position } from 'geojson';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { Protocol } from 'pmtiles';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { TraceTable, type Dam, type Range, type Reach, type Upstream } from './trace';
import { createTour, type Highlight } from './tour';
import { createTerrain, RELIEF_3D, TerrainToggle } from './terrain';
import { createFlow, FlowToggle, type Flow } from './flow';
import { CORE_WIDTH, WIDTH_BASE } from './widths';

setWorkerUrl(workerUrl);
let flow: Flow | null = null;
const protocol = new Protocol();
// Every river tile that MapLibre receives also goes to the flow animation, so nothing is downloaded twice.
addProtocol('pmtiles', async (params, abort) => {
  const res = await protocol.tile(params, abort) as { data: ArrayBuffer | Uint8Array | null };
  const [, z, x, y] = params.url.match(/\/(\d+)\/(\d+)\/(\d+)$/) ?? [];
  if (z && params.type !== 'json') flow?.offer(+z, +x, +y, res.data);
  return res as { data: ArrayBuffer };
});

const DATA = new URL(`${import.meta.env.BASE_URL}data/`, document.baseURI).href;
const BOUNDS: [number, number, number, number] = [-124.48, 32.53, -114.13, 42.01];
/** Over the Central Valley near Fresno, looking at the high Sierra. */
const SIERRA = { center: [-118.9, 37.1] as [number, number], zoom: 9.1, pitch: 72, bearing: 52 };
const FONT = ['Segoe UI', 'Helvetica Neue', 'Arial', 'sans-serif'];
const mobile = window.matchMedia('(max-width: 760px)');
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const el = (tag: string, cls = '', text = ''): HTMLElement => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};
const num = (v: number, digits = 0) => v.toLocaleString('en-US', { maximumFractionDigits: digits });

const state = { origin: -1, dams: false, canals: true, lakes: true, relief: false, relief3d: true, terrain: false, selected: null as number | null };

// ---------------------------------------------------------------- style
const byOrder = (values: number[]): ExpressionSpecification =>
  ['interpolate', ['linear'], ['get', 's'], ...values.flatMap((v, i) => [i + 1, v])] as unknown as ExpressionSpecification;
/** Interpolate a per-order value across zoom levels. */
const byZoom = (stops: [number, number[]][]): ExpressionSpecification =>
  ['interpolate', ['exponential', WIDTH_BASE], ['zoom'], ...stops.flatMap(([z, v]) => [z, byOrder(v)])] as unknown as ExpressionSpecification;

const scaled = (f: number, add = 0) => byZoom(CORE_WIDTH.map(([z, v]) => [z, v.map((x) => x * f + add)]));
const CORE_OPACITY = byZoom([[5, [0.42, 0.6, 0.8, 0.95, 1, 1, 1]], [7.5, [0.6, 0.75, 0.9, 1, 1, 1, 1]], [10, [0.85, 0.92, 1, 1, 1, 1, 1]]]);

function buildStyle(t: TraceTable): StyleSpecification {
  const color = ['match', ['get', 'o'], ...t.meta.origins.flatMap((o, i) => [i, o.color]), '#ffffff'] as unknown as ExpressionSpecification;
  const river = (id: string, paint: LineLayerSpecification['paint'], filter?: FilterSpecification): LineLayerSpecification => ({
    id, type: 'line', source: 'tiles', 'source-layer': 'rivers', ...(filter ? { filter } : {}),
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 's'] }, paint,
  });
  const label = { 'text-font': FONT, 'text-field': ['get', 'name'] as ExpressionSpecification };
  return {
    version: 8,
    sources: {
      tiles: { type: 'vector', url: `pmtiles://${DATA}ca-rivers.pmtiles` },
      overlay: { type: 'geojson', data: `${DATA}overlay.geojson` },
      dam: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#04060c' } },
      { id: 'ca', type: 'fill', source: 'overlay', filter: ['==', ['get', 'kind'], 'ca'], paint: { 'fill-color': '#141821' } },
      { id: 'lakes', type: 'fill', source: 'tiles', 'source-layer': 'lakes', paint: { 'fill-color': '#17395a', 'fill-opacity': 0.9 } },
      { id: 'canals', type: 'line', source: 'tiles', 'source-layer': 'canals', paint: {
        'line-color': '#7f93a8', 'line-dasharray': [3, 2], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.5, 9, 0.9, 12, 1.5],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.35, 9, 0.6] } },
      river('rivers-glow', { 'line-color': color, 'line-width': scaled(5, 1.2), 'line-blur': scaled(4, 1.2), 'line-opacity': byOrder([0, 0.05, 0.12, 0.22, 0.3, 0.36, 0.4]) }, ['>=', ['get', 's'], 2]),
      river('rivers-reg-glow', { 'line-color': '#eaf6ff', 'line-width': scaled(4, 1), 'line-blur': scaled(3.2, 1), 'line-opacity': 0.26 }, ['==', ['get', 'r'], 1]),
      river('rivers', { 'line-color': color, 'line-width': scaled(1), 'line-opacity': CORE_OPACITY }),
      river('rivers-hot', { 'line-color': '#ffffff', 'line-width': scaled(0.42), 'line-opacity': byOrder([0, 0, 0.1, 0.35, 0.5, 0.6, 0.65]) }, ['>=', ['get', 's'], 3]),
      river('rivers-reg', { 'line-color': '#ffffff', 'line-width': scaled(0.55, 0.2), 'line-opacity': 0.82 }, ['==', ['get', 'r'], 1]),
      { id: 'aqueducts', type: 'line', source: 'overlay', filter: ['==', ['get', 'kind'], 'aqueduct'], layout: { 'line-join': 'round' }, paint: {
        'line-color': '#b7c7d8', 'line-dasharray': [3, 1.6], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.1, 9, 2, 12, 3], 'line-opacity': 0.85 } },
      river('trace-glow', { 'line-color': color, 'line-width': scaled(5, 3), 'line-blur': scaled(4, 3), 'line-opacity': 0.4 }, ['literal', false]),
      river('trace', { 'line-color': color, 'line-width': scaled(1.35, 0.35) }, ['literal', false]),
      river('trace-hot', { 'line-color': '#ffffff', 'line-width': scaled(0.6), 'line-opacity': byOrder([0.15, 0.3, 0.5, 0.7, 0.8, 0.85, 0.9]) }, ['literal', false]),
      river('trace-pick', { 'line-color': '#ffffff', 'line-width': scaled(1.2, 1) }, ['literal', false]),
      river('hit', { 'line-color': '#000', 'line-width': 14, 'line-opacity': 0 }),
      { id: 'aqueduct-lit-glow', type: 'line', source: 'overlay', filter: ['literal', false], layout: { 'line-join': 'round' },
        paint: { 'line-color': '#dcebfa', 'line-width': 12, 'line-blur': 10, 'line-opacity': 0.4 } },
      { id: 'aqueduct-lit', type: 'line', source: 'overlay', filter: ['literal', false], layout: { 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-dasharray': [2.4, 1.3], 'line-width': 3 } },
      { id: 'lake-labels', type: 'symbol', source: 'overlay', filter: ['all', ['==', ['get', 'kind'], 'lake'], ['<=', ['get', 'z'], ['zoom']]],
        layout: { ...label, 'text-size': ['interpolate', ['linear'], ['zoom'], 5, 11, 10, 14], 'symbol-sort-key': ['get', 'z'], 'text-padding': 6 },
        paint: { 'text-color': '#a9d2f5', 'text-halo-color': '#04060c', 'text-halo-width': 1.8 } },
      { id: 'aqueduct-labels', type: 'symbol', source: 'overlay', filter: ['all', ['==', ['get', 'kind'], 'aqueduct-label'], ['<=', ['get', 'z'], ['zoom']]],
        layout: { ...label, 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 9, 14], 'text-anchor': ['get', 'anchor'], 'text-offset': [0.6, 0.2], 'text-max-width': 14, 'symbol-sort-key': ['get', 'z'] },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#04060c', 'text-halo-width': 2.2 } },
      { id: 'dam', type: 'circle', source: 'dam', paint: { 'circle-radius': 5, 'circle-color': '#04060c', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } },
      { id: 'dam-label', type: 'symbol', source: 'dam', layout: { ...label, 'text-size': 13, 'text-offset': [0, 1.1], 'text-anchor': 'top' },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#04060c', 'text-halo-width': 2 } },
    ],
  };
}

// ---------------------------------------------------------------- filters
function applyFilters(map: MapLibre): void {
  const parts: ExpressionSpecification[] = [];
  if (state.origin >= 0) parts.push(['==', ['get', 'o'], state.origin]);
  if (state.dams) parts.push(['==', ['get', 'r'], 1]);
  const own: Record<string, ExpressionSpecification[]> = {
    'rivers-glow': [['>=', ['get', 's'], 2]], 'rivers-reg-glow': [['==', ['get', 'r'], 1]], rivers: [], 'rivers-hot': [['>=', ['get', 's'], 3]],
    'rivers-reg': [['==', ['get', 'r'], 1]], hit: [],
  };
  for (const [id, base] of Object.entries(own)) map.setFilter(id, ['all', ...base, ...parts] as unknown as FilterSpecification);
  const show = (ids: string[], on: boolean) => ids.forEach((id) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'));
  show(['canals', 'aqueducts', 'aqueduct-labels'], state.canals);
  show(['lakes', 'lake-labels'], state.lakes);
  // In 3D the relief is lit from the terrain's own DEM; on the flat map it is a small static image.
  const image = state.relief && !state.terrain;
  if (state.terrain) show(RELIEF_3D, state.relief3d);
  if (image && !map.getSource('relief')) {
    void fetch(`${DATA}hillshade.json`).then((r) => r.json()).then((coordinates) => {
      if (map.getSource('relief')) return;
      map.addSource('relief', { type: 'image', url: `${DATA}hillshade.webp`, coordinates });
      map.addLayer({ id: 'relief', type: 'raster', source: 'relief', paint: { 'raster-opacity': 0.95 } }, 'lakes');
      show(['relief'], state.relief && !state.terrain);
    });
  } else if (map.getLayer('relief')) show(['relief'], image);
}

const inRanges = (ranges: Range[]): FilterSpecification =>
  ['any', ...ranges.map(([a, b]) => ['all', ['>=', ['id'], a + 1], ['<', ['id'], b + 1]])] as unknown as FilterSpecification;

function showTrace(map: MapLibre, trace: Highlight | null): void {
  flow?.trace(trace ? trace.ranges : null);
  const none = ['literal', false] as unknown as FilterSpecification;
  for (const id of ['trace-glow', 'trace', 'trace-hot']) map.setFilter(id, trace ? inRanges(trace.ranges) : none);
  map.setFilter('trace-pick', trace ? inRanges(trace.picks.map((id) => [id, id + 1])) : none);
  const lit = trace?.aqueduct ? (['all', ['==', ['get', 'kind'], 'aqueduct'], ['==', ['get', 'name'], trace.aqueduct]] as unknown as FilterSpecification) : none;
  for (const id of ['aqueduct-lit-glow', 'aqueduct-lit']) map.setFilter(id, lit);
  map.setPaintProperty('aqueducts', 'line-opacity', trace?.aqueduct ? 0.25 : 0.85);
  const dim = trace ? 0.16 : 1;
  map.setPaintProperty('rivers', 'line-opacity', trace ? dim : CORE_OPACITY);
  map.setPaintProperty('rivers-glow', 'line-opacity', trace ? 0.02 : byOrder([0, 0.05, 0.12, 0.22, 0.3, 0.36, 0.4]));
  map.setPaintProperty('rivers-hot', 'line-opacity', trace ? 0 : byOrder([0, 0, 0.1, 0.35, 0.5, 0.6, 0.65]));
  map.setPaintProperty('rivers-reg', 'line-opacity', trace ? 0.08 : 0.82);
  map.setPaintProperty('rivers-reg-glow', 'line-opacity', trace ? 0.02 : 0.26);
  (map.getSource('dam') as GeoJSONSource).setData({
    type: 'FeatureCollection',
    features: (trace?.dams ?? []).map((d) => ({ type: 'Feature', properties: { name: d[0] }, geometry: { type: 'Point', coordinates: [d[5], d[6]] } })),
  });
}

// ---------------------------------------------------------------- card
const damLine = (d: Dam): string => {
  const parts = [d[1] && d[1] !== d[0] ? d[1] : null, d[2] ? `${num(d[2])} ft high` : null, d[3] ? `${num(d[3])} acre-ft` : null, d[4] ? `built ${d[4]}` : null];
  return parts.filter(Boolean).join(', ');
};

function renderCard(t: TraceTable, r: Reach, up: Upstream, close: () => void): void {
  const card = $('#card');
  const main = t.meta.origins[r.origins[0].index];
  const top = el('div', 'card-top');
  const title = el('h2', '', r.name ?? 'Unnamed stream');
  const x = el('button', 'close', '×') as HTMLButtonElement;
  x.type = 'button';
  x.setAttribute('aria-label', 'Close and clear the trace');
  x.onclick = close;
  top.append(title, x);

  const lead = el('p', 'lead');
  const strong = el('strong', '', main.name);
  strong.style.color = main.color;
  lead.append(r.mixed ? 'Mixed water, mostly ' : 'Water from the ', strong);

  const bar = el('div', 'bar');
  bar.setAttribute('aria-hidden', 'true');
  const list = el('ul', 'shares');
  for (const { index, pct } of r.origins) {
    const o = t.meta.origins[index];
    const seg = el('i');
    seg.style.cssText = `width:${pct}%;background:${o.color}`;
    bar.append(seg);
    if (list.childElementCount < 4) {
      const li = el('li', '', `${num(pct)}% ${o.name}`);
      li.style.color = o.color;
      list.append(li);
    }
  }

  const dl = el('dl');
  const row = (k: string, v: string, note = '') => {
    const dd = el('dd', '', v);
    if (note) dd.append(el('small', '', note));
    dl.append(el('dt', '', k), dd);
  };
  if (r.dam) {
    row('Controlling dam', r.dam[0], damLine(r.dam));
    if (r.nearDam) row('Nearest dam', r.nearDam[0], damLine(r.nearDam));
    row('Regulated', `${r.controlled}% of drainage area is above major dams`);
  } else row('Controlling dam', r.controlled > 0 ? `None (${r.controlled}% of drainage is above major dams)` : 'None upstream');
  row('Flows to', r.destination);
  if (up.rivers.length) row('Fed by', up.rivers.map((v) => v.name).join(', '));
  row('Upstream', r.onNetwork ? `${num(up.km)} km of streams in California` : 'Isolated stream, not linked in NHDPlus');
  row('Stream order', String(r.order));
  if (r.areaKm2 !== null) row('Drainage area', `${num(r.areaKm2, r.areaKm2 < 10 ? 1 : 0)} km² (${num(r.areaKm2 / 2.58999, r.areaKm2 < 26 ? 1 : 0)} sq mi)`);
  card.replaceChildren(top, lead, bar, list, dl);
  card.hidden = false;
  card.scrollTop = 0;
}

// ---------------------------------------------------------------- ui
const ranked = (t: TraceTable) => [...t.meta.origins].sort((a, b) => b.share - a.share).filter((o) => o.share >= 1);
const drawnLine = (t: TraceTable) => `${num(t.meta.km)} km drawn, ${num((100 * t.meta.regulatedKm) / t.meta.km, 1)}% of it dam-regulated.`;
/** The stat line with each region in its own color, for the end of the tour. */
function statLine(t: TraceTable): HTMLElement {
  const out = el('span');
  ranked(t).forEach((o) => {
    const s = el('span', 'stat-item', `${num(o.share)}% ${o.name}`);
    s.style.color = o.color;
    out.append(s, ' ');
  });
  out.append(drawnLine(t));
  return out;
}

function buildPanel(t: TraceTable, map: MapLibre): { refresh: () => void; setSheet: (open: boolean) => void } {
  const { origins, originOrder } = t.meta;
  const legend = $('#legend');
  const toggles = $('#toggles');
  const pct = (v: number) => (v < 1 ? '<1' : num(v));
  const keyOf = (layer: string) => (layer === 'relief' && state.terrain ? 'relief3d' : layer) as 'dams';
  const refresh = () => {
    toggles.querySelectorAll<HTMLElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(state[keyOf(b.dataset.layer!)])));
    legend.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.origin) === state.origin)));
    const o = origins[state.origin >= 0 ? state.origin : 0];
    const strong = $('#callout strong');
    strong.textContent = `${pct(o.share)}% ${o.name.replace(' (out of state)', '')}`;
    strong.style.color = o.color;
    $('#callout span').textContent = 'of river length drawn';
    $('#drawer-label').textContent = state.origin >= 0 ? `Showing ${o.name}` : 'Origins and layers';
    applyFilters(map);
  };
  const add = (index: number, name: string, color: string, share: string) => {
    const b = el('button', 'origin') as HTMLButtonElement;
    b.type = 'button';
    b.dataset.origin = String(index);
    b.style.color = color;
    b.append(el('span', '', name), el('em', '', share));
    b.onclick = () => { state.origin = state.origin === index ? -1 : index; refresh(); };
    legend.append(b);
  };
  add(-1, 'All origins', '#f3f6fa', '');
  for (const i of originOrder) add(i, origins[i].name, origins[i].color, `${pct(origins[i].share)}%`);

  const layers: [keyof typeof state & ('dams' | 'canals' | 'lakes' | 'relief'), string][] = [
    ['dams', 'Dam-regulated only'], ['canals', 'Canals & Aqueducts'], ['lakes', 'Reservoirs'], ['relief', 'Hillshade']];
  for (const [key, name] of layers) {
    const b = el('button', 'toggle', name) as HTMLButtonElement;
    b.type = 'button';
    b.dataset.layer = key;
    b.onclick = () => { const k = keyOf(key); state[k] = !state[k]; refresh(); };
    toggles.append(b);
  }
  $('#stat').textContent = `By length: ${ranked(t).map((o) => `${num(o.share)}% ${o.name}`).join(' · ')}. ${drawnLine(t)}`;
  const drawer = $<HTMLButtonElement>('#drawer');
  const setSheet = (open: boolean) => {
    $('#panel').classList.toggle('open', open);
    document.body.classList.toggle('sheet-open', open);
    drawer.setAttribute('aria-expanded', String(open));
  };
  drawer.onclick = () => setSheet(!$('#panel').classList.contains('open'));
  // The tour card sits on top of the sheet, so it needs the sheet's current height.
  new ResizeObserver(() => document.body.style.setProperty('--sheet', `${$('#panel').offsetHeight}px`)).observe($('#panel'));
  refresh();
  return { refresh, setSheet };
}

/** Pixel distance from a point to a line feature on screen, and the place on the line that is closest. */
function nearestOnLine(map: MapLibre, p: { x: number; y: number }, geometry: Geometry): { px: number; at: [number, number] } {
  const parts = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
  let px = Infinity;
  let at: [number, number] = [0, 0];
  for (const part of parts) {
    const pts = part.map((c: Position) => map.project([c[0], c[1]]));
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy);
      if (d < px) { px = d; at = [part[i - 1][0] + u * (part[i][0] - part[i - 1][0]), part[i - 1][1] + u * (part[i][1] - part[i - 1][1])]; }
    }
  }
  return { px, at };
}

/** In 3D a river can lie behind a ridge: then the ground drawn at its screen position is somewhere else. */
function isHidden(map: MapLibre, at: [number, number]): boolean {
  const metersPerPixel = (78271.5 * Math.cos((at[1] * Math.PI) / 180)) / 2 ** map.getZoom();
  return map.unproject(map.project(at)).distanceTo(new LngLat(at[0], at[1])) > 15 * metersPerPixel;
}

function fitView(): { bounds: [number, number, number, number]; padding: { top: number; bottom: number; left: number; right: number } } {
  return { bounds: BOUNDS, padding: mobile.matches ? { top: 150, bottom: 84, left: 10, right: 10 } : { top: 28, bottom: 28, left: 330, right: 60 } };
}

async function start(): Promise<void> {
  const t = await TraceTable.load(DATA);
  const view = fitView();
  const map = new MapLibre({
    container: 'map', style: buildStyle(t), bounds: view.bounds, fitBoundsOptions: { padding: view.padding }, attributionControl: false,
    minZoom: 4, maxZoom: 14, maxBounds: [-140, 24, -99, 50], maxPitch: 80, fadeDuration: 150,
  });
  // A link into the tour goes straight there, without the intro.
  const touring = new URLSearchParams(location.search).get('tour') === '1';
  flow = createFlow({
    map, table: t, intro: !touring, filter: () => ({ origin: state.origin, dams: state.dams }),
    load: async (z, x, y) => (await protocol.tile({ url: `pmtiles://${DATA}ca-rivers.pmtiles/${z}/${x}/${y}`, type: 'arrayBuffer' }, new AbortController())).data as ArrayBuffer | null,
  });
  map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
  let terrain: ReturnType<typeof createTerrain> | null = null;
  map.on('error', (e) => {
    if (terrain?.onError((e as { sourceId?: string }).sourceId)) return;
    console.error(e.error?.message ?? e);
  });
  await map.once('load');

  const clear = () => { state.selected = null; $('#card').hidden = true; document.body.classList.remove('has-card'); showTrace(map, null); };
  const select = (id: number) => {
    const reach = t.reach(id);
    const up = t.upstream(id);
    state.selected = id;
    showTrace(map, { ranges: up.ranges, picks: [id], dams: reach.dam ? [reach.dam] : [], aqueduct: null });
    renderCard(t, reach, up, clear);
    document.body.classList.add('has-card');
  };
  const pick = (e: MapMouseEvent): number | null => {
    const r = mobile.matches ? 14 : 8;
    const found = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['hit'] });
    // Larger rivers win near-ties, so a stem is easy to hit among its tributaries.
    const ranked = found.map((f) => {
      const { px, at } = nearestOnLine(map, e.point, f.geometry);
      return { id: Number(f.id) - 1, at, score: px - 1.5 * Number(f.properties.s) };
    }).sort((a, b) => a.score - b.score);
    const seen = state.terrain ? ranked.find((c) => !isHidden(map, c.at)) : null;
    return (seen ?? ranked[0])?.id ?? null;
  };
  map.on('click', (e) => { if (tour.active) return; const id = pick(e); if (id === null) clear(); else select(id); });
  map.on('mouseenter', 'hit', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'hit', () => { map.getCanvas().style.cursor = ''; });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') clear(); });

  const { refresh, setSheet } = buildPanel(t, map);
  const overlay = await (map.getSource('overlay') as GeoJSONSource).getData() as FeatureCollection;
  const aqueductKm = Object.fromEntries(overlay.features.filter((f) => f.properties?.kind === 'aqueduct').map((f) => [f.properties!.name as string, f.properties!.km as number]));

  // ---- 3D
  const toggle = new TerrainToggle(() => (terrain!.on ? lower() : raise()));
  map.addControl(toggle, 'bottom-right');
  map.addControl(new FlowToggle(flow), 'bottom-right');
  const note = (text: string) => { const s = $('#status'); s.textContent = text; s.hidden = false; setTimeout(() => { s.hidden = true; }, 5000); };
  terrain = createTerrain({
    map, mobile: mobile.matches, state: overlay.features.find((f) => f.properties?.kind === 'ca') as Feature<Polygon | MultiPolygon>,
    onChange: () => { state.terrain = terrain!.on; document.body.classList.toggle('is-3d', terrain!.on); toggle.update(terrain!.on, terrain!.failed); refresh(); },
    onFail: () => { note('3D terrain did not load. Showing the flat map.'); if (tour.active) tour.setFlat(true); else map.easeTo({ pitch: 0, bearing: 0, duration: 400 }); },
  });
  let fromHome = false;   // 3D flew here from the statewide view, and the user has not moved since
  const raise = () => {
    flow!.skip();
    terrain!.show();
    if (tour.active) { tour.setFlat(false); return; }
    // Statewide, the mountains are only a few pixels high, so the first look goes to the Sierra from the Central Valley.
    fromHome = map.getZoom() < 7 && state.origin < 0 && state.selected === null;
    if (fromHome) map.flyTo({ ...SIERRA, zoom: SIERRA.zoom - (mobile.matches ? 0.9 : 0), duration: 2600 });
    else map.easeTo({ pitch: 62, duration: 900 });
  };
  const lower = () => {
    if (tour.active) { tour.setFlat(true); return; }
    if (fromHome) map.fitBounds(fitView().bounds, { padding: fitView().padding, pitch: 0, bearing: 0, duration: 1800 });
    else map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
  };
  map.on('movestart', (e) => { if (e.originalEvent) fromHome = false; });
  map.on('pitch', (e) => { if (e.originalEvent && !terrain!.isFlat()) terrain!.show(); });   // tilting reveals the terrain
  map.on('moveend', () => { if (!tour.active && terrain!.isFlat()) terrain!.hide(); });

  let before = { ...state };
  const tour = createTour({
    map, table: t, aqueductKm, statLine: () => statLine(t), show: (h) => showTrace(map, h), closeSheet: () => { if (mobile.matches) setSheet(false); }, terrain,
    // The tour shows the whole network. The user's own filters come back on exit.
    onStart: () => { flow!.skip(); clear(); setSheet(false); before = { ...state }; Object.assign(state, { origin: -1, dams: false, canals: true, lakes: true }); refresh(); },
    onExit: () => { const { origin, dams, canals, lakes } = before; Object.assign(state, { origin, dams, canals, lakes }); refresh(); },
  });
  $('#drawer').addEventListener('click', () => { if (tour.active) tour.pause(); });
  $('#tour-start').onclick = () => tour.start();
  Object.assign(window, { riverMap: { map, table: t, state, select, clear, tour, terrain, flow } });   // used by scripts/verify.mjs
  await map.once('idle');
  $('#status').hidden = true;
  $('#tour-start').hidden = false;
  document.body.dataset.ready = 'true';
  tour.fromUrl();
}

start().catch((err: unknown) => {
  console.error(err);
  $('#status').textContent = 'The river data did not load. Check your connection and reload the page.';
});
