/**
 * Moving water: the intro in which the network grows from its sources, and the pulses that then run downstream.
 *
 * MapLibre keeps drawing the rivers themselves. A custom WebGL layer draws only the light that moves along them, from
 * the same vector tiles, so it lies exactly on the lines.
 *
 * 2D: redrawing every river for every pulse is slow. The layer keeps the finished picture below it (`base`) and the labels
 * above it (`labels`), and while the map rests each frame is just base + light + labels. During the intro it also has the
 * picture without rivers (`empty`) and shows that wherever the water has not arrived, so what appears is the real map.
 *
 * 3D: the picture is cheap, because MapLibre caches it per terrain tile. The light is drawn onto the terrain mesh, with the
 * heights of the same elevation tiles and the depth buffer that the mesh has just filled. `renderToTerrainTile` would
 * drape it without knowing the mesh, but took three times as long. The price is that `terrainTiles` reads MapLibre internals.
 */
import type { CustomLayerInterface, CustomRenderMethodInput, IControl, Map as MapLibre } from 'maplibre-gl';
import type { Range, TraceTable } from './trace';
import type { TileMesh, ToWorker } from './flow-worker';
import { coreWidths } from './widths';

const [MIN_Z, MAX_Z] = [4, 11];          // of the river tiles
const CACHE_TILES = 140;
const INTRO_MS = 5600;                   // sources to the end of the longest river
const OPEN_MS = 700;                     // then canals, labels and the faint outer glow fade in
const SKIP_MS = 300;
const CATCH_UP_MS = 1400;                // a tile that arrives late grows its rivers this fast
const START_ANYWAY_MS = 1800;            // after the first tile, even when others are still on the way
const GIVE_UP_MS = 9000;
const BASE_Z = 5;                        // zoom at which the wavelengths below hold
const WAVE_PX = [80, 80, 86, 96, 112, 132, 154, 176, 190, 190, 190];   // distance between pulses by stream order
const PULSES_PER_S = 0.34;               // the same everywhere, so longer waves are faster: 27 px/s for order 1, 60 for order 7
const KM_PER_PX = (40075.017 * Math.cos((37.5 * Math.PI) / 180)) / (512 * 2 ** BASE_Z);
/** Steps of the fallback for slow devices: frames per second, and the smallest stream order that moves when zoomed out. */
const LEVELS = [{ fps: 30, order: 1 }, { fps: 30, order: 2 }, { fps: 24, order: 3 }, { fps: 15, order: 4 }];
const SLOW_FRAME_MS = 26;

const VERTEX = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
layout(location = 0) in ivec2 a_xy;     // whole numbers: Direct3D has no short-to-float format, so WebGL on Windows would convert every buffer on the CPU
layout(location = 1) in vec2 a_normal;
layout(location = 2) in float a_along;
layout(location = 3) in uint a_bits;
uniform mat4 u_matrix;
uniform vec3 u_place;                       // scale and offset from this tile's units to those of the drawn (terrain) tile
uniform int u_terrain;
uniform sampler2D u_dem;
uniform mat4 u_dem_matrix;
uniform vec4 u_dem_unpack;
uniform vec3 u_dem_size;                    // width in samples, exaggeration, lift in metres
uniform sampler2D u_reach, u_lit;
uniform float u_core[11];
uniform float u_unit, u_wave, u_mask, u_trace, u_near;
uniform int u_origin, u_dams;
uniform vec3 u_colors[10];
out vec2 v_pos;
out vec3 v_line;      // px from the middle, half core width, half full width
out vec3 v_flow;      // km from the source, phase at this zoom level and at the next
out vec4 v_color;
out vec2 v_parts;     // draw the line, draw the glow
out float v_calm;     // how far the line falls back to its own color between two pulses
float sampleDem(ivec2 p) { return dot(texelFetch(u_dem, clamp(p, ivec2(0), textureSize(u_dem, 0) - 1), 0) * 255.0, vec4(u_dem_unpack.rgb, 0.0)) - u_dem_unpack.a; }
float dem(vec2 p) {   // as in MapLibre's terrain shader
  vec2 at = (u_dem_matrix * vec4(p, 0.0, 1.0)).xy * u_dem_size.x + 1.5;
  ivec2 c = ivec2(floor(at));
  vec2 f = fract(at);
  return mix(mix(sampleDem(c), sampleDem(c + ivec2(1, 0)), f.x), mix(sampleDem(c + ivec2(0, 1)), sampleDem(c + ivec2(1, 1)), f.x), f.y) * u_dem_size.y;
}
/** Height of the terrain mesh, not of the elevation data: the mesh has 128 x 128 cells of two flat triangles. */
float ground(vec2 p) {
  vec2 g = clamp(p / 64.0, vec2(0.0), vec2(127.999));
  vec2 c = floor(g) * 64.0;
  vec2 f = fract(g);
  float a = dem(c), b = dem(c + 64.0);
  return f.y > f.x ? a * (1.0 - f.y) + dem(c + vec2(0.0, 64.0)) * (f.y - f.x) + b * f.x : a * (1.0 - f.x) + dem(c + vec2(64.0, 0.0)) * (f.x - f.y) + b * f.y;
}
void main() {
  vec2 a_pos = vec2(a_xy);
  int id = int(a_bits & 0x3ffffu), origin = int((a_bits >> 18) & 15u), order = int((a_bits >> 22) & 15u);
  bool regulated = ((a_bits >> 26) & 1u) == 1u;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (u_mask < 0.5 && ((u_origin >= 0 && origin != u_origin) || (u_dams == 1 && !regulated))) return;
  ivec2 at = ivec2(id & 511, id >> 9);
  float lit = texelFetch(u_lit, at, 0).r;
  vec4 reach = texelFetch(u_reach, at, 0);
  float core = u_core[order] * (u_trace > 0.5 && lit > 0.5 ? 1.35 : 1.0);
  float rest = float(order) / 7.0;
  // Small streams are a pixel or less from afar. There they only shimmer; close up they flow like the rest.
  float gain = mix(mix(0.5, 1.0, smoothstep(0.1, 0.65, rest)), 1.0, u_near);
  if (u_trace > 0.5) gain *= lit > 0.5 ? 1.35 : 0.13;
  uint kind = (a_bits >> 28) & 3u, end = a_bits >> 30;
  float side = ((a_bits >> 27) & 1u) == 1u ? 1.0 : -1.0;
  float wide = u_mask > 0.5 ? core * 2.5 + 2.2 : kind == 1u ? core * 0.5 + 1.0 : core * 2.2 + 1.6;
  v_line = vec3(side * wide, core * 0.5, wide);
  v_parts = vec2(kind == 2u ? 0.0 : 1.0, kind == 1u ? 0.0 : 1.0);
  v_flow = vec3(mix(reach.x, reach.y, a_along), mix(reach.z, reach.w, a_along) * vec2(u_wave, u_wave * 2.0));
  v_color = vec4(u_colors[origin], gain);
  // Large and dam-regulated rivers have a white middle. A light on white would not show, so between pulses they take their color.
  v_calm = mix(0.4, 0.55, u_near) * max(smoothstep(2.5, 5.0, float(order)), regulated ? 0.8 : 0.0) * (u_trace > 0.5 && lit < 0.5 ? 0.0 : 1.0);
  vec2 offset = a_normal * wide;
  // The mask reaches past both ends of a line, so that it has no gaps where two reaches meet at an angle.
  if (u_mask > 0.5 && end > 0u) offset += vec2(a_normal.y, -a_normal.x) * side * (end == 1u ? -0.8 : 0.8) * wide;
  v_pos = a_pos + offset * u_unit;
  vec2 p = v_pos * u_place.x + u_place.yz;
  if (u_terrain == 0) { gl_Position = u_matrix * vec4(p, 0.0, 1.0); return; }
  float height = ground(p);
  gl_Position = u_matrix * vec4(p, height, 1.0);
  // Between two points a line can dip into the mesh, so it is tested against the depth buffer as if it lay a little higher.
  vec4 lifted = u_matrix * vec4(p, height + u_dem_size.z, 1.0);
  gl_Position.z = lifted.z / lifted.w * gl_Position.w;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_pos;
in vec3 v_line, v_flow;
in vec4 v_color;
in float v_calm;
in vec2 v_parts;
uniform vec4 u_clip;
uniform float u_mask, u_time, u_blend, u_front, u_longest, u_strength;
out vec4 color;
float comet(float phase) {
  float q = fract(phase - u_time);              // grows downstream: a sharp head with a tail behind it
  return q * q * q * smoothstep(1.0, 0.95, q);
}
void main() {
  if (v_pos.x < u_clip.x || v_pos.y < u_clip.y || v_pos.x > u_clip.z || v_pos.y > u_clip.w) discard;
  float off = abs(v_line.x);
  // The scale is logarithmic: most streams are short, and the few long rivers must not take the whole intro.
  float age = u_front - log(1.0 + max(v_flow.x, 0.0) / 0.5) / log(1.0 + u_longest / 0.5);
  if (u_mask > 0.5) {
    float here = smoothstep(v_line.z, v_line.z * 0.55, off), come = smoothstep(0.0, 0.05, age);
    color = vec4(u_mask < 1.5 ? come * here : 1.0 - here * (1.0 - come));   // uncover, or keep covered until the water comes
    return;
  }
  if (age < 0.0) discard;
  float pulse = mix(comet(v_flow.y), comet(v_flow.z), u_blend) * smoothstep(0.04, 0.3, age);
  float front = u_front < 1.2 ? exp(-age * 34.0) * (1.0 - smoothstep(1.0, 1.2, u_front)) : 0.0;
  float light = (pulse + front * 0.8) * v_color.a * u_strength;
  float core = v_parts.x * clamp(v_line.y + 0.75 - off, 0.0, 1.0);
  float glow = v_parts.y * max(exp(-5.0 * off * off / (v_line.z * v_line.z)) - 0.0067, 0.0);
  vec3 bright = mix(v_color.rgb, vec3(1.0), 0.42 * min(light, 1.0));
  float shine = min(core * light, 1.0);
  float calm = v_calm * u_strength * smoothstep(0.1, 0.3, age) * core * (1.0 - shine);
  color = vec4(bright * shine + v_color.rgb * (glow * light * 0.35 + calm * 0.85), shine * 0.85 + calm);
}`;

const SCREEN_VERTEX = `#version 300 es
out vec2 v_uv;
void main() { v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0); }`;
const SCREEN_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_image, u_seen;
uniform float u_alpha;
uniform int u_veil;
out vec4 color;
void main() { color = texture(u_image, v_uv) * u_alpha * (u_veil == 1 ? 1.0 - texture(u_seen, v_uv).r : 1.0); }`;

type GL = WebGL2RenderingContext;
type Coord = { z: number; x: number; y: number };
interface Tile extends Coord { mesh: TileMesh | null; vao: WebGLVertexArrayObject | null; buffers: WebGLBuffer[]; count: number[]; extent: number; born: number; used: number }
interface Program { program: WebGLProgram; at: Record<string, WebGLUniformLocation | null> }
/** Part of a tile to draw, in 0 to 1 of that tile. */
interface Piece { tile: Tile; clip: [number, number, number, number] }
const keyOf = ({ z, x, y }: Coord) => `${z}/${x}/${y}`;

function compile(gl: GL, vertex: string, fragment: string): Program {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Flow shader: ${gl.getAttachedShaders(program)!.map((s) => gl.getShaderInfoLog(s)).join(' ')} ${gl.getProgramInfoLog(program)}`);
  }
  const at: Program['at'] = {};
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const name = gl.getActiveUniform(program, i)!.name.replace('[0]', '');
    at[name] = gl.getUniformLocation(program, name);
  }
  return { program, at };
}

export interface FlowDeps {
  map: MapLibre; table: TraceTable; intro: boolean;
  /** Loads one tile the way MapLibre does. Only used for tiles that MapLibre had before the animation was on. */
  load: (z: number, x: number, y: number) => Promise<ArrayBuffer | null>;
  filter: () => { origin: number; dams: boolean };
}

export function createFlow({ map, table, intro, load, filter }: FlowDeps) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const reach = table.flow((order) => 1 / (WAVE_PX[Math.min(order, 10)] * KM_PER_PX));
  const rows = Math.ceil(reach.count / 512);
  const tiles = new Map<string, Tile>();
  const pending = new Set<string>();
  const lit = new Uint8Array(512 * rows);
  let tracing = false;
  let litDirty = true;
  let playing = !reduced.matches;
  let strength = 0;                 // fades the pulses in and out
  let time = 0;                     // in pulses
  let level = 0;
  let frozen = false;               // the tests set the time themselves
  let phase: 'waiting' | 'running' | 'opening' | 'done' = intro && playing ? 'waiting' : 'done';
  let front = phase === 'done' ? 9 : 0;
  let open = phase === 'done' ? 1 : 0;
  let openMs = OPEN_MS;
  let introStart = 0;
  let introEnd = 0;
  let firstTile = 0;
  let drawnFrames = 0;
  let late = 0;                     // ticks skipped because the GPU was still busy
  let fence: WebGLSync | null = null;
  const created = performance.now();

  // ---- tiles
  const worker = new Worker(new URL('./flow-worker.ts', import.meta.url), { type: 'module' });
  const send = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  send({ km: reach.km });
  worker.onmessage = ({ data }: MessageEvent<TileMesh>) => {
    const [z, x, y] = data.key.split('/').map(Number);
    pending.delete(data.key);
    const now = performance.now();
    firstTile ||= now;
    tiles.set(data.key, { z, x, y, mesh: data, vao: null, buffers: [], count: data.indicesFrom, extent: data.extent, born: now, used: now });
  };
  // Without the worker there is no animation, but the map must still show.
  worker.onerror = () => { playing = false; finish(0); };
  /** Takes a copy of a tile that MapLibre has just received. */
  const offer = (z: number, x: number, y: number, data: ArrayBuffer | Uint8Array | null) => {
    const key = `${z}/${x}/${y}`;
    if (!playing || tiles.has(key) || pending.has(key)) return;
    pending.add(key);
    const copy = data ? (data instanceof Uint8Array ? data.slice().buffer : data.slice(0)) as ArrayBuffer : new ArrayBuffer(0);
    send({ key, z, y, data: copy }, [copy]);
  };
  const request = (c: Coord) => {
    const key = keyOf(c);
    if (tiles.has(key) || pending.has(key)) return;
    pending.add(key);
    load(c.z, c.x, c.y).then((data) => { pending.delete(key); offer(c.z, c.x, c.y, data); }, () => setTimeout(() => pending.delete(key), 3000));
  };
  /** The loaded tiles that cover one tile: itself, else its children, else its closest parent. */
  const cover = (c: Coord, now: number): Piece[] => {
    const use = (tile: Tile, clip: Piece['clip']): Piece => { tile.used = now; return { tile, clip }; };
    const own = tiles.get(keyOf(c));
    if (own) return [use(own, [0, 0, 1, 1])];
    const inside: Piece[] = [];
    let found = 0;
    for (let d = 1; d <= 2 && c.z + d <= MAX_Z && !inside.length; d++) {
      for (let i = 0; i < 4 ** d; i++) {
        const t = tiles.get(keyOf({ z: c.z + d, x: (c.x << d) + (i % 2 ** d), y: (c.y << d) + (i >> d) }));
        if (t) inside.push(use(t, [0, 0, 1, 1]));
      }
      found = inside.length / 4 ** d;
    }
    if (found === 1) return inside;
    for (let d = 1; c.z - d >= MIN_Z; d++) {
      const t = tiles.get(keyOf({ z: c.z - d, x: c.x >> d, y: c.y >> d }));
      if (!t) continue;
      const s = 1 / 2 ** d;
      const [x, y] = [(c.x - ((c.x >> d) << d)) * s, (c.y - ((c.y >> d) << d)) * s];
      return [use(t, [x, y, x + s, y + s])];
    }
    return inside;
  };
  const wanted = (): Coord[] => map.coveringTiles({ tileSize: 512, minzoom: MIN_Z, maxzoom: MAX_Z }).map((t) => t.canonical);

  // ---- drawing
  let gl!: GL;
  let flow!: Program;
  let screen: Program;
  let reachTexture: WebGLTexture;
  let litTexture: WebGLTexture;
  type Picture = 'empty' | 'base' | 'labels' | 'seen';
  let pictures: Partial<Record<Picture, WebGLTexture>> = {};
  let seenBuffer: WebGLFramebuffer | null = null;
  let seenAge = 0;
  let size = [0, 0];
  /** What the last picture of the map was drawn with. The camera may already have moved on. */
  let taken: { zoom: number; coords: Coord[]; matrix: (tile: Tile) => Float32Array | number[] } | null = null;
  let taking = false;

  const texture = () => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const plainUploads = () => { gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); };
  const setup = (context: GL) => {
    gl = context;
    flow = compile(gl, VERTEX, FRAGMENT);
    screen = compile(gl, SCREEN_VERTEX, SCREEN_FRAGMENT);
    const data = new Float32Array(512 * rows * 4);
    for (let i = 0; i < reach.count; i++) data.set([reach.startKm[i], reach.endKm[i], reach.startPhase[i], reach.endPhase[i]], i * 4);
    plainUploads();
    reachTexture = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, rows, 0, gl.RGBA, gl.FLOAT, data);
    litTexture = texture();
    litDirty = true;
  };
  const upload = (tile: Tile) => {
    const { mesh } = tile;
    if (!mesh) return;
    tile.mesh = null;
    tile.vao = gl.createVertexArray();
    tile.buffers = [gl.createBuffer()!, gl.createBuffer()!];
    gl.bindVertexArray(tile.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, tile.buffers[0]);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, tile.buffers[1]);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    gl.vertexAttribIPointer(0, 2, gl.SHORT, 12, 0);
    gl.vertexAttribPointer(1, 2, gl.BYTE, true, 12, 4);
    gl.vertexAttribPointer(2, 1, gl.UNSIGNED_SHORT, true, 12, 6);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 12, 8);
    for (let i = 0; i < 4; i++) gl.enableVertexAttribArray(i);
  };
  const prune = () => {
    if (tiles.size <= CACHE_TILES) return;
    const old = [...tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - CACHE_TILES);
    for (const [key, tile] of old) { gl.deleteVertexArray(tile.vao); tile.buffers.forEach((b) => gl.deleteBuffer(b)); tiles.delete(key); }
  };
  /** Sets up the shader for all the tiles of a frame. */
  const begin = (zoom: number, mask: 0 | 1 | 2) => {
    const { program, at } = flow;
    const wave = Math.floor(zoom);
    const { origin, dams } = filter();
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, litTexture);
    if (litDirty) { plainUploads(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 512, rows, 0, gl.RED, gl.UNSIGNED_BYTE, lit); litDirty = false; }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, reachTexture);
    gl.uniform1i(at.u_reach, 0);
    gl.uniform1i(at.u_lit, 1);
    gl.uniform1i(at.u_dem, 2);
    gl.uniform1i(at.u_terrain, 0);
    gl.uniform3f(at.u_place, 1, 0, 0);
    gl.uniform1fv(at.u_core, coreWidths(zoom));
    gl.uniform3fv(at.u_colors, colors);
    gl.uniform1f(at.u_mask, mask);
    gl.uniform1f(at.u_trace, tracing ? 1 : 0);
    gl.uniform1i(at.u_origin, origin);
    gl.uniform1i(at.u_dams, dams ? 1 : 0);
    gl.uniform1f(at.u_near, Math.max(0, Math.min(1, (zoom - 6) / 2.5)));
    // The spacing of the pulses doubles with each zoom level. Between levels one pattern fades into the next.
    gl.uniform1f(at.u_wave, 2 ** (wave - BASE_Z));
    const f = Math.max(0, Math.min(1, (zoom - wave - 0.3) / 0.4));
    gl.uniform1f(at.u_blend, f * f * (3 - 2 * f));
    gl.uniform1f(at.u_time, time % 1);
    gl.uniform1f(at.u_longest, reach.longestKm);
    gl.uniform1f(at.u_strength, strength);
  };
  const draw = (pieces: Piece[], zoom: number, mask: 0 | 1 | 2, before: (tile: Tile) => void) => {
    const { at } = flow;
    // Far out, the smallest streams stand still while the map moves: MapLibre then needs the time for the map itself.
    const from = tracing || zoom >= 8.5 ? 1 : Math.max(LEVELS[level].order, map.isMoving() && zoom < 7 ? 3 : 1);
    const now = performance.now();
    for (const { tile, clip } of pieces) {
      upload(tile);
      const count = tile.count[[from, 1, 4][mask]];
      if (!count) continue;
      const behind = phase !== 'done' && introStart > 0 && tile.born > introStart + 60;
      gl.uniform1f(at.u_front, behind ? Math.min(front, (now - tile.born) / CATCH_UP_MS) : front);
      gl.uniform4fv(at.u_clip, clip.map((v) => v * tile.extent));
      gl.uniform1f(at.u_unit, tile.extent / (512 * 2 ** (zoom - tile.z)));
      before(tile);
      gl.bindVertexArray(tile.vao);
      gl.drawElements(gl.TRIANGLE_STRIP, count, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);
  };
  const colors = new Float32Array(table.meta.origins.flatMap(({ color }) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255)));
  const onScreen = (args: CustomRenderMethodInput) => (tile: Tile) => {
    const m = Float32Array.from(args.getProjectionData({ tileID: { wrap: 0, canonical: tile } }).mainMatrix as ArrayLike<number>);
    const s = 8192 / tile.extent;   // MapLibre's tile units
    for (let i = 0; i < 8; i++) m[i] *= s;
    return m;
  };
  const resize = () => {
    const now = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    if (pictures.base && size[0] === now[0] && size[1] === now[1]) return;
    drop();
    size = now;
    gl.activeTexture(gl.TEXTURE0);
    for (const name of ['empty', 'base', 'labels', 'seen'] as const) {
      if (phase === 'done' && (name === 'empty' || name === 'seen')) continue;
      pictures[name] = texture();
      const [inside, format] = name === 'seen' ? [gl.R8, gl.RED] : [gl.RGBA8, gl.RGBA];
      gl.texImage2D(gl.TEXTURE_2D, 0, inside, size[0], size[1], 0, format, gl.UNSIGNED_BYTE, null);
    }
    if (!pictures.seen) return;
    seenBuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, seenBuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, pictures.seen, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    seenAge = 0;
  };
  const drop = () => { for (const t of Object.values(pictures)) gl.deleteTexture(t); pictures = {}; if (seenBuffer) gl.deleteFramebuffer(seenBuffer); seenBuffer = null; };
  /** Copies what is on the canvas now. */
  const take = (name: Picture) => {
    if (!pictures[name]) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pictures[name]!);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, size[0], size[1]);
  };
  const plainState = () => {
    for (const cap of [gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE]) gl.disable(cap);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, size[0], size[1]);
  };
  const put = (name: Picture, alpha: number, veil = false) => {
    gl.useProgram(screen.program);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, pictures.seen ?? null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pictures[name]!);
    gl.uniform1i(screen.at.u_image, 0);
    gl.uniform1i(screen.at.u_seen, 1);
    gl.uniform1i(screen.at.u_veil, veil ? 1 : 0);
    gl.uniform1f(screen.at.u_alpha, alpha);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  /** Puts a frame of the flat map together. MapLibre allows drawing on its canvas between its own frames. */
  const compose = () => {
    if (!taken) return;
    const { zoom, coords, matrix } = taken;
    const now = performance.now();
    const pieces = coords.flatMap((c) => cover(c, now));
    const place = (tile: Tile) => gl.uniformMatrix4fv(flow.at.u_matrix, false, matrix(tile));
    plainState();
    if (pictures.seen && phase !== 'waiting' && seenAge++ % 2 === 0) {   // where the water has been, every other frame
      gl.bindFramebuffer(gl.FRAMEBUFFER, seenBuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendEquation(gl.MAX);
      begin(zoom, 1);
      draw(pieces, zoom, 1, place);
      // A small stream next to a large river would uncover a piece of the river's glow too early.
      gl.blendEquation(gl.MIN);
      begin(zoom, 2);
      draw(pieces, zoom, 2, place);
      gl.blendEquation(gl.FUNC_ADD);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    put('base', 1);
    if (phase !== 'done') put('empty', 1 - open, phase !== 'waiting');
    begin(zoom, 0);
    draw(pieces, zoom, 0, place);
    put('labels', phase === 'done' ? 1 : open);
    prune();
    drawn();
  };
  const drawn = () => { drawnFrames++; if (fence) gl.deleteSync(fence); fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); };
  const gpuBusy = () => fence !== null && !gl.isContextLost() && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED;

  // ---- 3D
  interface Dem { u_terrain_dim: number; u_terrain_matrix: ArrayLike<number>; u_terrain_unpack: number[]; u_terrain_exaggeration: number; texture: WebGLTexture }
  interface TerrainInternals { tileManager: { getRenderableTiles(): { tileID: { canonical: Coord; wrap: number } }[] }; getTerrainData(id: unknown): Dem }
  const drawOnTerrain = (args: CustomRenderMethodInput) => {
    const terrain = map.terrain as unknown as TerrainInternals;
    const zoom = map.getZoom();
    const now = performance.now();
    gl.depthMask(false);
    begin(zoom, 0);
    const { at } = flow;
    gl.uniform1i(at.u_terrain, 1);
    for (const { tileID } of terrain.tileManager.getRenderableTiles()) {
      const { canonical, wrap } = tileID;
      const d = Math.max(0, canonical.z - MAX_Z);   // the river tiles stop at zoom 11, the terrain goes on
      if (canonical.z < MIN_Z - 1) continue;
      const pieces = cover({ z: canonical.z - d, x: canonical.x >> d, y: canonical.y >> d }, now);
      if (!pieces.length) continue;
      const dem = terrain.getTerrainData(tileID);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, dem.texture);
      gl.useProgram(flow.program);
      gl.uniformMatrix4fv(at.u_dem_matrix, false, Float32Array.from(dem.u_terrain_matrix));
      gl.uniform4fv(at.u_dem_unpack, dem.u_terrain_unpack);
      gl.uniform3f(at.u_dem_size, dem.u_terrain_dim, dem.u_terrain_exaggeration, 60 * 2 ** (10 - zoom));
      gl.uniformMatrix4fv(at.u_matrix, false, Float32Array.from(args.getProjectionData({ tileID: { wrap, canonical } }).mainMatrix as ArrayLike<number>));
      const inTile = pieces.map(({ tile, clip }): Piece => {
        const n = 2 ** (canonical.z - tile.z);      // this terrain tile covers 1 / n of the river tile
        if (n <= 1) return { tile, clip };
        const [x, y] = [canonical.x / n - tile.x, canonical.y / n - tile.y];
        return { tile, clip: [x, y, x + 1 / n, y + 1 / n] };
      });
      draw(inTile, zoom, 0, (tile) => {
        const n = 2 ** (canonical.z - tile.z);
        gl.uniform3f(at.u_place, (8192 * n) / tile.extent, 8192 * (tile.x * n - canonical.x), 8192 * (tile.y * n - canonical.y));
      });
    }
    gl.depthMask(true);
    prune();
  };

  // ---- layers
  const layer: CustomLayerInterface = {
    id: 'flow', type: 'custom', renderingMode: '3d',
    onAdd: (_map, context) => setup(context),
    render: (_gl, args) => {
      taken = null;
      if (map.terrain) { if (strength > 0) drawOnTerrain(args); return; }
      if (strength <= 0 && phase === 'done') return;
      resize();
      take('base');
      // From here on MapLibre draws the labels. On an empty canvas they come out by themselves, with their exact edges.
      gl.disable(gl.SCISSOR_TEST);
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      taken = { zoom: map.getZoom(), coords: wanted(), matrix: onScreen(args) };
      taking = true;
    },
  };
  // It stays in the style after the intro and does nothing then, so the end of the intro changes no layers.
  const emptyLayer: CustomLayerInterface = { id: 'intro-empty', type: 'custom', render: () => { if (phase !== 'done' && !map.terrain) { resize(); take('empty'); } } };
  map.on('render', () => {
    if (map.terrain) { drawn(); return; }
    if (!taking) return;
    taking = false;
    take('labels');
    compose();
  });

  /** Ends the intro: `ms` is how long the rest of the map takes to appear. */
  function finish(ms: number): void {
    if (phase === 'done' || (phase === 'opening' && openMs <= ms)) return;
    phase = 'opening';
    openMs = ms;
    if (!ms) endIntro();
  }
  function endIntro(): void {
    phase = 'done';
    introEnd = performance.now();
    front = 9;
    open = 1;
    removeSkip();
    if (gl) drop();
    taken = null;
    map.triggerRepaint();
  }
  const skip = () => finish(SKIP_MS);
  const SKIP_ON = ['pointerdown', 'wheel', 'keydown'] as const;
  const removeSkip = () => { for (const e of SKIP_ON) removeEventListener(e, skip, true); };
  const addLayers = () => {
    if (map.getLayer('flow')) return;
    map.addLayer(layer, 'lake-labels');
    if (phase !== 'done') map.addLayer(emptyLayer, 'canals');
  };
  if (phase !== 'done') for (const e of SKIP_ON) addEventListener(e, skip, { capture: true, passive: true });
  map.on('style.load', addLayers);
  // A lost context takes the layers and buffers with it. MapLibre loads the style and its tiles again, which brings them back.
  let lost = false;
  map.on('webglcontextlost', () => { lost = true; tiles.clear(); pending.clear(); pictures = {}; seenBuffer = null; taken = null; fence = null; phase = 'done'; front = 9; open = 1; removeSkip(); });
  map.on('webglcontextrestored', () => { lost = false; });

  // ---- clock
  let request0 = 0;
  let last = performance.now();
  let lastDraw = 0;
  let paces: number[] = [];
  const tick = (now: number) => {
    request0 = requestAnimationFrame(tick);
    const dt = Math.min(Math.max(now - last, 0), phase === 'done' ? 100 : 1000);   // the intro keeps its length on a slow device
    last = now;
    if (lost) return;
    if (phase === 'waiting') {
      const ready = map.getLayer('flow') !== undefined && firstTile > 0 && (now - firstTile > START_ANYWAY_MS || (map.areTilesLoaded() && wanted().every((c) => tiles.has(keyOf(c)))));
      if (ready) { phase = 'running'; introStart = performance.now(); } else if (now - created > GIVE_UP_MS && map.areTilesLoaded()) finish(OPEN_MS);
    } else if (phase === 'running') {
      front += dt / INTRO_MS;
      if (front >= 1) finish(OPEN_MS);
    } else if (phase === 'opening') {
      front += dt / INTRO_MS;
      open = Math.min(1, open + dt / openMs);
      if (openMs === SKIP_MS) front = Math.max(front, open * 1.3);
      if (open >= 1) endIntro();
    }
    const goal = playing ? 1 : 0;
    if (strength !== goal) strength = goal ? Math.min(1, strength + dt / 500) : Math.max(0, strength - dt / 350);
    if (phase === 'done' && strength === 0 && !playing) { cancelAnimationFrame(request0); request0 = 0; map.triggerRepaint(); return; }
    if (!frozen) time += (dt / 1000) * PULSES_PER_S;
    // The intro runs at the full frame rate, the slow pulses after it do not need to. No new frame before the GPU has finished
    // the last one: a queue of frames would later freeze the page.
    if (phase === 'done' && now - lastDraw < 1000 / LEVELS[level].fps - 4) return;
    const busy = gpuBusy();
    if (busy) late++; else { lastDraw = now; redraw(); }
    // Fall back one step when the device cannot keep up although nothing else is going on.
    if (phase === 'done' && !map.isMoving() && map.areTilesLoaded()) {
      paces.push(busy || dt > SLOW_FRAME_MS ? 1 : 0);
      if (paces.length >= 60) {
        if (paces.reduce((a, b) => a + b) > 30 && level < LEVELS.length - 1) level++;
        paces = [];
      }
    } else paces = [];
  };
  const redraw = () => {
    if (map.isMoving()) return;   // MapLibre draws every frame then
    if (taken && !map.terrain && size[0] === gl.drawingBufferWidth && size[1] === gl.drawingBufferHeight) compose(); else map.triggerRepaint();
  };
  const run = () => { if (!request0 && !document.hidden) { last = performance.now(); request0 = requestAnimationFrame(tick); } };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(request0); request0 = 0; } else if (playing || phase !== 'done') run(); });
  const setPlaying = (on: boolean) => {
    playing = on;
    if (on) { for (const c of map.isStyleLoaded() ? wanted() : []) request(c); run(); }
    listeners.forEach((f) => f());
  };
  const listeners: (() => void)[] = [];
  reduced.addEventListener('change', () => { if (reduced.matches) { finish(0); setPlaying(false); } });
  // Tiles that were already on the map when the animation was off.
  map.on('moveend', () => { if (playing) for (const c of wanted()) request(c); });
  run();

  return {
    offer, skip, setPlaying,
    /** Dims everything outside these ranges, like the map does during a trace. */
    trace: (ranges: Range[] | null) => { lit.fill(0); for (const [a, b] of ranges ?? []) lit.fill(255, a, b); tracing = ranges !== null; litDirty = true; },
    onChange: (f: () => void) => { listeners.push(f); },
    /** Stops the clock at a time in pulses, or lets it run again. For the tests. */
    freeze: (at: number | null) => { frozen = at !== null; if (at !== null) time = at; redraw(); },
    get playing() { return playing; },
    get status() { return { phase, front, open, introMs: introEnd - introStart, playing, strength, level, fps: LEVELS[level].fps, frames: drawnFrames, late, tiles: tiles.size, time, pulsesPerSecond: PULSES_PER_S, hidden: document.hidden, ticking: request0 !== 0 }; },
    reach,   // used by scripts/verify-flow.mjs
  };
}
export type Flow = ReturnType<typeof createFlow>;

/** Pause and play for the moving water. */
export class FlowToggle implements IControl {
  readonly button = document.createElement('button');
  private readonly box = document.createElement('div');
  constructor(private readonly flow: Flow) {
    this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group flow-toggle';
    this.button.type = 'button';
    this.button.id = 'flow-toggle';
    this.button.onclick = () => flow.setPlaying(!flow.playing);
    this.box.append(this.button);
    flow.onChange(() => this.update());
    this.update();
  }
  private update(): void {
    const { playing } = this.flow;
    this.button.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">${playing ? '<path d="M9 6v12M15 6v12"/>' : '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke-linejoin="round"/>'}</svg>`;
    this.button.setAttribute('aria-label', playing ? 'Pause the moving water' : 'Play the moving water');
    this.button.title = playing ? 'Pause the moving water' : 'Play the moving water';
  }
  onAdd(): HTMLElement { return this.box; }
  onRemove(): void { this.box.remove(); }
}
