/**
 * Site-selection geometry. Rings are stored in lon/lat (open: first vertex is
 * not repeated) because that is what the map and GeoJSON speak; every metric
 * computation projects into a site frame via src/data/crs.ts first.
 */

import { type SiteFrame, createSiteFrame, localToLonLat, lonLatToLocal } from '@/data/crs';

export type LonLat = [number, number];
/** Local [x (east), z (south)] in metres. */
export type LocalXZ = [number, number];

/** Vertex average. Good enough as a frame origin for site-sized rings. */
export function ringCenter(ring: readonly LonLat[]): LonLat {
  if (ring.length === 0) throw new Error('ringCenter: empty ring');
  let lon = 0;
  let lat = 0;
  for (const [x, y] of ring) {
    lon += x;
    lat += y;
  }
  return [lon / ring.length, lat / ring.length];
}

export function bboxOf(ring: readonly LonLat[]): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of ring) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

export function ringToLocal(frame: SiteFrame, ring: readonly LonLat[]): LocalXZ[] {
  return ring.map(([lon, lat]) => lonLatToLocal(frame, lon, lat));
}

export function localToRing(frame: SiteFrame, pts: readonly LocalXZ[]): LonLat[] {
  return pts.map(([x, z]) => localToLonLat(frame, x, z));
}

/** Absolute polygon area by the shoelace formula, m². */
export function polygonArea(pts: readonly LocalXZ[]): number {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    s += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return Math.abs(s) / 2;
}

export function polygonPerimeter(pts: readonly LocalXZ[]): number {
  let p = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    p += Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
  }
  return p;
}

/** Drop a repeated closing vertex and consecutive duplicates. */
export function normalizeRing(ring: readonly LonLat[]): LonLat[] {
  const out: LonLat[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) continue;
    out.push([p[0], p[1]]);
  }
  if (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) out.pop();
  }
  return out;
}

/** North-aligned rectangle spanned by two opposite corners. */
export function rectFromCorners(a: LonLat, b: LonLat): LonLat[] {
  const frame = createSiteFrame((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  const [ax, az] = lonLatToLocal(frame, a[0], a[1]);
  const [bx, bz] = lonLatToLocal(frame, b[0], b[1]);
  const x0 = Math.min(ax, bx);
  const x1 = Math.max(ax, bx);
  const z0 = Math.min(az, bz);
  const z1 = Math.max(az, bz);
  // Counter-clockwise when viewed on a north-up map: SW, SE, NE, NW.
  return localToRing(frame, [
    [x0, z1],
    [x1, z1],
    [x1, z0],
    [x0, z0],
  ]);
}

/** Circle approximated by a regular polygon in the local frame of its centre. */
export function circleRing(center: LonLat, radiusM: number, segments = 64): LonLat[] {
  if (!(radiusM > 0)) throw new Error('circleRing: radius must be positive');
  const frame = createSiteFrame(center[0], center[1]);
  const pts: LocalXZ[] = [];
  for (let k = 0; k < segments; k++) {
    const t = (2 * Math.PI * k) / segments;
    pts.push([radiusM * Math.cos(t), -radiusM * Math.sin(t)]);
  }
  return localToRing(frame, pts);
}

/** Metric distance between two lon/lat points (site scale). */
export function distanceM(a: LonLat, b: LonLat): number {
  const frame = createSiteFrame(a[0], a[1]);
  const [x, z] = lonLatToLocal(frame, b[0], b[1]);
  return Math.hypot(x, z);
}

function segmentsCross(p1: LocalXZ, p2: LocalXZ, p3: LocalXZ, p4: LocalXZ): boolean {
  const d = (a: LocalXZ, b: LocalXZ, c: LocalXZ) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True if any two non-adjacent edges properly cross. O(n²), fine for hand-drawn sites. */
export function isSelfIntersecting(pts: readonly LocalXZ[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // edges sharing vertex 0
      if (segmentsCross(a1, a2, pts[j], pts[(j + 1) % n])) return true;
    }
  }
  return false;
}
