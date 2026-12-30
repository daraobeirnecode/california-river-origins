/** River line widths in px, for zoom levels and stream orders 1 to 7. The map style and the flow animation share them. */
export const CORE_WIDTH: [zoom: number, byOrder: number[]][] = [
  [4.2, [0.35, 0.42, 0.55, 0.75, 1, 1.3, 1.6]], [5.4, [0.45, 0.6, 0.85, 1.2, 1.7, 2.3, 2.9]], [8, [0.8, 1.05, 1.5, 2.1, 2.9, 3.8, 4.6]], [12, [1.5, 2.1, 3, 4.2, 5.6, 7.2, 8.6]],
];
export const WIDTH_BASE = 1.35;   // of the exponential interpolation between zoom levels

/** The same width that MapLibre draws, as numbers for stream orders 0 to 10. */
export function coreWidths(zoom: number): Float32Array {
  const i = Math.max(0, Math.min(CORE_WIDTH.length - 2, CORE_WIDTH.findIndex(([z]) => z > zoom) === -1 ? Infinity : CORE_WIDTH.findIndex(([z]) => z > zoom) - 1));
  const [[z0, a], [z1, b]] = [CORE_WIDTH[i], CORE_WIDTH[i + 1]];
  const u = Math.max(0, Math.min(1, (WIDTH_BASE ** (zoom - z0) - 1) / (WIDTH_BASE ** (z1 - z0) - 1)));
  return Float32Array.from({ length: 11 }, (_, s) => { const k = Math.max(0, Math.min(6, s - 1)); return a[k] + u * (b[k] - a[k]); });
}
