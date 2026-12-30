/** Turns the `rivers` layer of a vector tile into triangle strips that know where along its reach every point lies. */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { coreWidths } from './widths';

export interface TileMesh { key: string; vertices: ArrayBuffer; indices: ArrayBuffer; extent: number; /** indicesFrom[s]: how many indices to draw for streams of order s and up. */ indicesFrom: number[] }
export type ToWorker = { km: Float32Array } | { key: string; z: number; y: number; data: ArrayBuffer };

export const STRIDE = 12;
const BUFFER = 64;       // tippecanoe --buffer=4, in tile units
const RESTART = 0xffffffff;
const MESH = 40;         // about one cell of the terrain mesh, in tile units
const GLOW_FROM = 3;     // streams of this order and up get a ribbon of their own for the wide glow
let km = new Float32Array();

/** Adds points to long straight pieces, so that the line can follow the terrain mesh in 3D. */
function follow(line: { x: number; y: number }[]): { x: number; y: number }[] {
  const out = [line[0]];
  for (let j = 1; j < line.length; j++) {
    const [a, b] = [line[j - 1], line[j]];
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / MESH);
    for (let i = 1; i < n; i++) out.push({ x: Math.round(a.x + ((b.x - a.x) * i) / n), y: Math.round(a.y + ((b.y - a.y) * i) / n) });
    out.push(b);
  }
  return out;
}

/**
 * Directions across a line, one per point. Each is averaged over a stretch of `reach` on both sides: a ribbon wider than
 * the bends of its river would otherwise fold over itself at every bend, and the folds would shine as spikes.
 */
function across(line: { x: number; y: number }[], reach: number): [number, number][] {
  const n = line.length;
  const at = new Float64Array(n);
  for (let j = 1; j < n; j++) at[j] = at[j - 1] + Math.hypot(line[j].x - line[j - 1].x, line[j].y - line[j - 1].y);
  let [a, b] = [0, 0];
  return line.map((_, j) => {
    while (a < j && at[j] - at[a + 1] >= reach) a++;
    while (b < n - 1 && (b <= j || at[b] - at[j] < reach)) b++;
    const [from, to] = [line[Math.min(a, Math.max(j - 1, 0))], line[Math.max(b, Math.min(j + 1, n - 1))]];
    let [tx, ty] = [to.x - from.x, to.y - from.y];
    let d = Math.hypot(tx, ty);
    if (d < 1e-6) { [tx, ty] = [line[n - 1].x - line[0].x, line[n - 1].y - line[0].y]; d = Math.hypot(tx, ty) || 1; if (!tx && !ty) tx = 1; }
    return [-ty / d, tx / d];
  });
}

function build({ key, z, y, data }: { key: string; z: number; y: number; data: ArrayBuffer }): TileMesh {
  const layer = data.byteLength ? new VectorTile(new PbfReader(new Uint8Array(data))).layers.rivers : undefined;
  const extent = layer?.extent ?? 4096;
  const features = Array.from({ length: layer?.length ?? 0 }, (_, i) => layer!.feature(i)).sort((a, b) => Number(b.properties.s) - Number(a.properties.s));
  const shapes = features.map((f) => f.loadGeometry().filter((line) => line.length > 1).map((line) => (z < 7 ? line : follow(line))));
  let points = 0;
  let lines = 0;
  shapes.forEach((s, i) => { const ribbons = Number(features[i].properties.s) >= GLOW_FROM ? 2 : 1; for (const line of s) { points += line.length * ribbons; lines += ribbons; } });
  const core = coreWidths(z + 0.5);
  const vertices = new ArrayBuffer(points * 2 * STRIDE);
  const out = new DataView(vertices);
  const indices = new Uint32Array(points * 2 + lines);
  const indicesFrom = new Array<number>(12).fill(0);
  const cut = (p: { x: number; y: number }) => p.x <= 1 - BUFFER || p.y <= 1 - BUFFER || p.x >= extent + BUFFER - 1 || p.y >= extent + BUFFER - 1;
  let v = 0;
  let n = 0;
  features.forEach((f, k) => {
    const shape = shapes[k];
    if (!shape.length) return;
    const id = f.id! - 1;
    const order = Number(f.properties.s);
    // A tile holds only part of a reach that crosses its edge. An end that is not cut is a real end of the reach, so its
    // position is known; the rest follows from the length of the pieces and the full length in the table.
    const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + shape[0][0].y / extent)) / 2 ** z)));
    const unitKm = (40075.017 * Math.cos(lat)) / (2 ** z * extent);
    let span = 0;
    const starts = shape.map((line, i) => {
      if (i) { const [a, b] = [shape[i - 1].at(-1)!, line[0]]; span += Math.hypot(b.x - a.x, b.y - a.y); }
      const at = span;
      for (let j = 1; j < line.length; j++) span += Math.hypot(line[j].x - line[j - 1].x, line[j].y - line[j - 1].y);
      return at;
    });
    const total = Math.max(km[id] / unitKm, 1e-6);
    const [whole, tail] = [!cut(shape[0][0]) && !cut(shape.at(-1)!.at(-1)!), cut(shape[0][0])];
    const scale = whole && span > 0 ? 1 / span : 1 / total;
    const base = whole || !tail ? 0 : cut(shape.at(-1)!.at(-1)!) ? (1 - span / total) / 2 : 1 - span / total;
    const bits = id | (Number(f.properties.o) << 18) | (Math.min(order, 10) << 22) | (Number(f.properties.r) << 26);
    // Kinds of ribbon: 0 all in one, 1 the line itself, 2 its glow.
    const unitsPerPx = extent / 512;
    const kinds = order >= GLOW_FROM ? [[1, core[Math.min(order, 10)] * 0.5], [2, core[Math.min(order, 10)] * 2.2 + 1.6]] : [[0, 1]];
    for (const [kind, px] of kinds) shape.forEach((line, i) => {
      const normals = across(line, px * unitsPerPx);
      let along = starts[i];
      line.forEach((p, j) => {
        if (j) along += Math.hypot(p.x - line[j - 1].x, p.y - line[j - 1].y);
        const at = Math.max(0, Math.min(65535, Math.round((base + along * scale) * 65535)));
        const end = j === 0 ? 1 : j === line.length - 1 ? 2 : 0;
        for (const side of [1, -1]) {
          const o = v * STRIDE;
          out.setInt16(o, p.x, true);
          out.setInt16(o + 2, p.y, true);
          out.setInt8(o + 4, Math.round(normals[j][0] * side * 127));
          out.setInt8(o + 5, Math.round(normals[j][1] * side * 127));
          out.setUint16(o + 6, at, true);
          out.setUint32(o + 8, (bits | (side > 0 ? 1 << 27 : 0) | (kind << 28) | (end << 30)) >>> 0, true);
          indices[n++] = v++;
        }
      });
      indices[n++] = RESTART;
    });
    for (let s = 0; s <= order && s < 12; s++) indicesFrom[s] = n;
  });
  return { key, vertices, indices: indices.buffer, extent, indicesFrom };
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if ('km' in data) { km = data.km as Float32Array<ArrayBuffer>; return; }
  let mesh: TileMesh;
  try { mesh = build(data); } catch { mesh = { key: data.key, vertices: new ArrayBuffer(0), indices: new ArrayBuffer(0), extent: 4096, indicesFrom: new Array<number>(12).fill(0) }; }
  (self as unknown as Worker).postMessage(mesh, [mesh.vertices, mesh.indices]);
};
