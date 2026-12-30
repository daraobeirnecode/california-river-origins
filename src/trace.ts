/** Offline lookup: reach attributes and upstream tracing without any server. */

export interface Origin { key: string; name: string; color: string; share: number }
export type Dam = [name: string, reservoir: string | null, heightFt: number | null, storageAf: number | null, year: number | null, lon: number, lat: number, state: string, river: string | null];
/** `mix` is the exact share of drainage area per origin, in percent; for two reaches it is their combined area. `outline` is the convex hull the camera fits: the natural trace plus the aqueduct, or the framed part of it. */
export interface TourStop { key: string; reaches: number[]; aqueduct: string | null; mix: number[]; outline: [number, number][];
  /** 3D hull of the lit lines: lon, lat, metres. */
  frame: [number, number, number][] }
export interface Meta {
  count: number; km: number; regulatedKm: number;
  columns: [string, string][];
  origins: Origin[]; originOrder: number[]; destinations: string[]; names: string[]; dams: Dam[];
  /** [side-channel id, first upstream id, end of upstream range] */
  links: [number, number, number][];
  tour: TourStop[]; outline: [number, number][];
  /** For the flow animation, see pipeline/flow.py. */
  flow: { inflow: [id: number, km: number][]; uphill: number[] };
}
export type Range = [start: number, end: number];

export interface Reach {
  id: number; comid: number; name: string | null; order: number; areaKm2: number | null;
  origins: { index: number; pct: number }[]; mixed: boolean; regulated: boolean; controlled: number;
  dam: Dam | null; nearDam: Dam | null; destination: string; onNetwork: boolean;
}
/** Per reach, in the direction it is digitized: distance from the farthest source, and pulse phase, at both ends. */
export interface FlowTable { count: number; km: Float32Array; order: Uint8Array; startKm: Float32Array; endKm: Float32Array; startPhase: Float32Array; endPhase: Float32Array; longestKm: number }
export interface Upstream { ranges: Range[]; reaches: number; km: number; rivers: { name: string; areaKm2: number }[] }

type Column = Uint32Array | Float32Array | Uint16Array | Int16Array | Uint8Array;
const TYPES = { u4: Uint32Array, f4: Float32Array, u2: Uint16Array, i2: Int16Array, u1: Uint8Array } as const;

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const head = new Uint8Array(buf, 0, 2);
  // Some hosts decompress on the fly, so check the gzip magic bytes first.
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export class TraceTable {
  private readonly col: Record<string, Column> = {};

  private constructor(readonly meta: Meta, buf: ArrayBuffer) {
    let offset = 0;
    for (const [name, type] of meta.columns) {
      const Type = TYPES[type as keyof typeof TYPES];
      this.col[name] = new Type(buf, offset, meta.count);
      offset += meta.count * Type.BYTES_PER_ELEMENT;
    }
    if (offset !== buf.byteLength) throw new Error('trace.bin does not match meta.json');
    meta.links.sort((a, b) => a[0] - b[0]);
  }

  static async load(base: string): Promise<TraceTable> {
    const get = async (file: string) => {
      const res = await fetch(base + file);
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
      return res;
    };
    const [meta, bin] = await Promise.all([get('meta.json').then((r) => r.json() as Promise<Meta>), get('trace.bin').then((r) => r.arrayBuffer())]);
    return new TraceTable(meta, await gunzip(bin));
  }

  reach(id: number): Reach {
    const { col, meta } = this;
    const flags = col.flags[id];
    const area = col.area[id];
    const dam = col.dam[id];
    const near = col.near[id];
    let destination = meta.destinations[col.dest[id]];
    if (flags & 32) destination += ', through San Francisco Bay';
    if (flags & 4) destination += '; intercepted by the LA Aqueduct';
    return {
      id, comid: col.comid[id], order: col.order[id], areaKm2: area < 0 ? null : area,
      name: col.name[id] ? meta.names[col.name[id] - 1] : null,
      origins: meta.origins.map((_, index) => ({ index, pct: col[`p${index}`][id] / 2 })).filter((o) => o.pct >= 0.5).sort((a, b) => b.pct - a.pct),
      mixed: (flags & 2) > 0, regulated: (flags & 1) > 0, onNetwork: (flags & 8) > 0, controlled: col.controlled[id],
      dam: dam < 0 ? null : meta.dams[dam], nearDam: near < 0 || near === dam ? null : meta.dams[near], destination,
    };
  }

  /**
   * What the flow animation needs, from the network links. Reaches are numbered depth-first, so the reach that a
   * stream runs into is the last one before it whose id range still holds it.
   * @param waves pulses per km for each stream order. The phase grows downstream and is continuous along a river;
   * every tributary gets its own offset, so that pulses do not march through the whole state in step.
   */
  flow(waves: (order: number) => number): FlowTable {
    const { col, meta } = this;
    const n = meta.count;
    const order = col.order as Uint8Array;
    const km = Float32Array.from(col.km, (v) => v / 100);
    const into = new Int32Array(n).fill(-1);
    const open: number[] = [];
    for (let i = 0; i < n; i++) {
      while (open.length && open[open.length - 1] + col.size[open[open.length - 1]] <= i) open.pop();
      if (open.length) into[i] = open[open.length - 1];
      open.push(i);
    }
    const above = new Float32Array(n);
    for (const [id, dist] of meta.flow.inflow) above[id] = dist;
    // A side channel starts where its main channel starts. That can lie anywhere in the numbering, so repeat until (almost) nothing changes.
    for (let changed = true, pass = 0; changed && pass < 12; pass++) {
      changed = false;
      for (const [side, first, end] of meta.links) {
        let start = 0;
        // Usually the reach before the range is the main channel. Where that is not drawn, look at the reaches that lead into the node.
        if (first - 1 + col.size[first - 1] === end) start = above[first - 1]; else for (let r = first; r < end; r += col.size[r]) start = Math.max(start, above[r] + km[r]);
        if (start > above[side]) { above[side] = start; changed = true; }
      }
      for (let i = n - 1; i >= 0; i--) {
        const to = into[i];
        if (to >= 0 && above[i] + km[i] > above[to]) { above[to] = above[i] + km[i]; changed = true; }
      }
    }
    const longest = new Int32Array(n).fill(-1);   // the tributary that carries the pulse on
    for (let i = 0; i < n; i++) {
      const to = into[i];
      if (to >= 0 && (longest[to] < 0 || above[i] + km[i] > above[longest[to]] + km[longest[to]])) longest[to] = i;
    }
    const [startKm, endKm, startPhase, endPhase] = [above, new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    let longestKm = 0;
    for (let i = 0; i < n; i++) {
      const to = into[i];
      endKm[i] = startKm[i] + km[i];
      longestKm = Math.max(longestKm, endKm[i]);
      endPhase[i] = to >= 0 && longest[to] === i ? startPhase[to] : (i * 0.618034) % 1;
      startPhase[i] = endPhase[i] - km[i] * waves(order[i]);
    }
    for (const i of meta.flow.uphill) {
      [startKm[i], endKm[i]] = [endKm[i], startKm[i]];
      [startPhase[i], endPhase[i]] = [endPhase[i], startPhase[i]];
    }
    return { count: n, km, order, startKm, endKm, startPhase, endPhase, longestKm };
  }

  /** Trace id of an NHDPlus COMID. */
  find(comid: number): number {
    const id = this.col.comid.indexOf(comid);
    if (id < 0) throw new Error(`COMID ${comid} is not in trace.bin`);
    return id;
  }

  /** Controlling dams named on any reach in the ranges, largest storage first. */
  damsIn(ranges: Range[]): Dam[] {
    const ids = new Set<number>();
    for (const [a, b] of ranges) for (let i = a; i < b; i++) if (this.col.dam[i] >= 0) ids.add(this.col.dam[i]);
    return [...ids].map((i) => this.meta.dams[i]).sort((a, b) => (b[3] ?? 0) - (a[3] ?? 0));
  }

  /**
   * Everything upstream of one or more reaches. The main-path tree is one contiguous id
   * range; side channels inside it pull in the range that feeds them.
   */
  upstream(...ids: number[]): Upstream {
    const { col, meta } = this;
    const { links } = meta;
    const ranges: Range[] = [];
    const queue: Range[] = ids.map((id) => [id, id + col.size[id]]);
    const inside = (a: number, b: number) => ranges.some(([s, e]) => a >= s && b <= e);
    while (queue.length) {
      const [a, b] = queue.pop()!;
      if (inside(a, b)) continue;
      ranges.push([a, b]);
      let lo = 0;
      let hi = links.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (links[mid][0] < a) lo = mid + 1; else hi = mid; }
      for (; lo < links.length && links[lo][0] < b; lo++) queue.push([links[lo][1], links[lo][2]]);
    }
    ranges.sort((p, q) => p[0] - q[0]);
    const merged: Range[] = [];
    for (const [a, b] of ranges) {
      const last = merged[merged.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else merged.push([a, b]);
    }
    const best = new Map<number, number>();
    let km = 0;
    let reaches = 0;
    for (const [a, b] of merged) {
      reaches += b - a;
      for (let i = a; i < b; i++) {
        km += col.km[i] / 100;
        const n = col.name[i];
        if (n && col.area[i] > (best.get(n) ?? 0)) best.set(n, col.area[i]);
      }
    }
    for (const id of ids) best.delete(col.name[id]);
    const rivers = [...best].sort((p, q) => q[1] - p[1]).slice(0, 5).map(([n, areaKm2]) => ({ name: meta.names[n - 1], areaKm2 }));
    return { ranges: merged, reaches, km, rivers };
  }
}
