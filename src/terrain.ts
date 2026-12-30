/** 3D terrain: a keyless public DEM, relief lit from the same DEM, sky, and a fallback to 2D when the DEM does not load. */
import type { IControl, Map as MapLibre, SkySpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from 'geojson';

/** AWS Open Data "Terrain Tiles" (Terrarium encoding). No key, `Access-Control-Allow-Origin: *`. */
export const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const DEM_BOUNDS: [number, number, number, number] = [-142, 22, -97, 52];
const SKY: SkySpecification = {
  'sky-color': '#050a15', 'horizon-color': '#2a3f5e', 'fog-color': '#0d1726', 'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.45, 'atmosphere-blend': 0,
};
/** Phones get a coarser DEM and a slightly lower exaggeration. */
export const PROFILE = {
  desktop: { exaggeration: 2, maxzoom: 12 },
  mobile: { exaggeration: 1.8, maxzoom: 11 },
};
export const RELIEF_3D = ['terrain-tint', 'terrain-shade'];
const FLAT_BELOW = 1;       // degrees of pitch that still count as a 2D view
const FAILED_TILES = 3;     // this many failed tiles with none loaded means that the DEM is unreachable

/** The whole world except California, to dim the relief of the neighbouring states and the sea floor. */
function outsideOf(state: Feature<Polygon | MultiPolygon>): FeatureCollection {
  const polygons = state.geometry.type === 'Polygon' ? [state.geometry.coordinates] : state.geometry.coordinates;
  const world = [[-180, -80], [180, -80], [180, 80], [-180, 80], [-180, -80]];
  return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [world, ...polygons.map((p) => p[0])] } }] };
}

export interface TerrainDeps { map: MapLibre; mobile: boolean; state: Feature<Polygon | MultiPolygon>; onChange: () => void; onFail: () => void }

export function createTerrain({ map, mobile, state, onChange, onFail }: TerrainDeps) {
  const profile = mobile ? PROFILE.mobile : PROFILE.desktop;
  let on = false;
  let failed = false;
  let loaded = 0;
  let errors = 0;

  const show = (): void => {
    if (on) return;
    on = true;
    failed = false;
    loaded = errors = 0;
    if (!map.getSource('dem')) {
      const dem = { type: 'raster-dem' as const, tiles: [DEM_URL], encoding: 'terrarium' as const, bounds: DEM_BOUNDS, maxzoom: profile.maxzoom, tileSize: 256 };
      map.addSource('dem', dem);
      // MapLibre asks for a second source for the relief: terrain and relief use different zoom levels.
      map.addSource('dem-shade', dem);
      map.addSource('outside', { type: 'geojson', data: outsideOf(state) });
      map.addLayer({ id: 'terrain-tint', type: 'color-relief', source: 'dem-shade', paint: { 'color-relief-opacity': 1,
        'color-relief-color': ['interpolate', ['linear'], ['elevation'], -100, '#0f131b', 300, '#141a24', 1500, '#1f2836', 2800, '#364154', 4000, '#5a687e'] } }, 'lakes');
      map.addLayer({ id: 'terrain-shade', type: 'hillshade', source: 'dem-shade', paint: { 'hillshade-illumination-anchor': 'map', 'hillshade-illumination-direction': 315,
        'hillshade-exaggeration': 0.7, 'hillshade-shadow-color': '#010307', 'hillshade-highlight-color': '#8fa0b8', 'hillshade-accent-color': '#05080f' } }, 'lakes');
      map.addLayer({ id: 'terrain-outside', type: 'fill', source: 'outside', paint: { 'fill-color': '#04060c', 'fill-opacity': 0.8, 'fill-antialias': false } }, 'lakes');
    }
    map.setTerrain({ source: 'dem', exaggeration: profile.exaggeration });
    map.setSky(SKY);
    map.setLayoutProperty('terrain-outside', 'visibility', 'visible');
    onChange();
  };
  const hide = (): void => {
    if (!on) return;
    on = false;
    map.setTerrain(null);
    for (const id of [...RELIEF_3D, 'terrain-outside']) map.setLayoutProperty(id, 'visibility', 'none');
    onChange();
  };
  const fail = (): void => {
    if (!on) return;
    failed = true;
    hide();
    // Drop the sources so that the next try starts clean.
    for (const id of [...RELIEF_3D, 'terrain-outside']) map.removeLayer(id);
    for (const id of ['dem', 'dem-shade', 'outside']) map.removeSource(id);
    onFail();
  };

  map.on('data', (e) => { if (e.dataType === 'source' && 'tile' in e && e.tile && e.sourceId?.startsWith('dem')) loaded++; });
  return {
    show, hide,
    /** Takes a map error. Returns true when it was about the DEM and is dealt with. */
    onError: (sourceId: string | undefined): boolean => {
      if (!sourceId?.startsWith('dem')) return false;
      errors++;
      // Not inside the event: MapLibre is still working through its tiles.
      if (on && !loaded && errors >= FAILED_TILES) setTimeout(() => { if (!loaded) fail(); });
      return true;
    },
    isFlat: () => map.getPitch() < FLAT_BELOW,
    get on() { return on; },
    get failed() { return failed; },
    get loaded() { return loaded; },
    get exaggeration() { return profile.exaggeration; },
  };
}
export type Terrain = ReturnType<typeof createTerrain>;

/** The 2D/3D button. Pressed means that the map is in 3D. */
export class TerrainToggle implements IControl {
  readonly button = document.createElement('button');
  private readonly box = document.createElement('div');
  constructor(act: () => void) {
    this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group terrain-toggle';
    this.button.type = 'button';
    this.button.id = 'terrain-toggle';
    this.button.textContent = '3D';
    this.button.onclick = act;
    this.box.append(this.button);
    this.update(false, false);
  }
  update(on: boolean, failed: boolean): void {
    this.button.setAttribute('aria-pressed', String(on));
    this.button.setAttribute('aria-label', '3D terrain');
    this.button.title = failed ? '3D terrain did not load. Try again' : on ? 'Back to the flat map' : 'Show the mountains in 3D';
  }
  onAdd(): HTMLElement { return this.box; }
  onRemove(): void { this.box.remove(); }
}
