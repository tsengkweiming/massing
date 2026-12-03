/**
 * 日影規制の検討 (建築基準法第56条の2・別表第4).
 *
 * Shadow is a check, not a limit surface (CLAUDE.md): build the massing
 * first, then compute shadow hours on the measurement plane and compare them
 * with the limits in the two bands outside the site boundary
 * (5 m < d <= 10 m, and d > 10 m). Distances are horizontal distances to the
 * site boundary, which equals offsetting the boundary with round joins.
 *
 * TODO(legal-review): 令135条の12 の緩和（敷地が道路・水面・線路敷に接する場合、
 * 隣地の地盤面が 1 m 以上高い場合）は未対応。
 * TODO(legal-review): 対象区域外にある建築物でも、対象区域内に日影を落とす場合は
 * 規制を受ける（法56条の2第4項）。ここでは基地の区域の規制だけを使う。
 */

import table from '@/zoning/jp/shadow-regulation.json';
import type { PlaneGrid } from './shadow-hours';
import { gridPoint } from './shadow-hours';

export type ShadowClass = '1' | '2' | '3';

export interface ShadowGroup {
  id: string;
  /** English description of the buildings the regulation applies to (shown in the UI). */
  target: string;
  /** Original 別表第4 wording, kept for legal review. */
  targetJa?: string;
  targetEaveHeight?: number;
  targetStoreys?: number;
  targetHeight?: number;
  measureHeights: number[];
  classes: Partial<Record<ShadowClass, { near: number; far: number }>>;
}

export const SHADOW_DISTANCES = table.distances;

/** 別表第4 group for a 用途地域 code; null when the zone has no 日影規制 (商業・工業・工業専用). */
export function shadowGroupFor(zoneCode: number): ShadowGroup | null {
  for (const [id, g] of Object.entries(table.groups)) {
    if ((g.zones as number[]).includes(zoneCode)) return { id, ...(g as Omit<ShadowGroup, 'id'>) };
  }
  return null;
}

/** 8-16 h, or 9-15 h in Hokkaido (latitude test is coarse; Hokkaido starts near 41.4N). */
export function regulationHours(latDeg: number, prefectureCode?: number): [number, number] {
  const hokkaido = prefectureCode !== undefined ? prefectureCode === 1 : latDeg > 41.4;
  return (hokkaido ? table.hours.hokkaido : table.hours.default) as [number, number];
}

/** Shortest distance from point p to the polygon boundary (ring in the same 2D frame). */
export function distanceToRing(px: number, py: number, ring: [number, number][]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j];
    const [bx, by] = ring[i];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

export function insideRing(px: number, py: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Band per grid point: 0 inside or within 5 m, 1 for 5–10 m, 2 beyond 10 m. */
export const BAND_NONE = 0;
export const BAND_NEAR = 1;
export const BAND_FAR = 2;

export interface ShadowCheck {
  band: Uint8Array;
  /** 1 where the hours exceed the band's limit. */
  over: Uint8Array;
  maxNear: number;
  maxFar: number;
  overNearArea: number;
  overFarArea: number;
  limits: { near: number; far: number };
  pass: boolean;
}

/**
 * Compare shadow hours with the limits. `siteRing` is in the scene's (x, z)
 * plane, the same frame as the grid.
 */
export function checkShadow(hours: Float32Array, grid: PlaneGrid, siteRing: [number, number][], limits: { near: number; far: number }): ShadowCheck {
  const n = grid.nx * grid.nz;
  const band = new Uint8Array(n);
  const over = new Uint8Array(n);
  let maxNear = 0;
  let maxFar = 0;
  let overNear = 0;
  let overFar = 0;
  const cell = grid.spacing * grid.spacing;
  for (let k = 0; k < grid.nz; k++) {
    for (let i = 0; i < grid.nx; i++) {
      const idx = i + grid.nx * k;
      const [x, z] = gridPoint(grid, i, k);
      if (insideRing(x, z, siteRing)) continue;
      const d = distanceToRing(x, z, siteRing);
      if (d <= SHADOW_DISTANCES.near) continue;
      const h = hours[idx];
      if (d <= SHADOW_DISTANCES.far) {
        band[idx] = BAND_NEAR;
        maxNear = Math.max(maxNear, h);
        if (h > limits.near + 1e-6) {
          over[idx] = 1;
          overNear += cell;
        }
      } else {
        band[idx] = BAND_FAR;
        maxFar = Math.max(maxFar, h);
        if (h > limits.far + 1e-6) {
          over[idx] = 1;
          overFar += cell;
        }
      }
    }
  }
  return { band, over, maxNear, maxFar, overNearArea: overNear, overFarArea: overFar, limits, pass: overNear === 0 && overFar === 0 };
}

/** Whether a building is a 日影規制の対象建築物 for its group. */
export function isShadowTarget(group: ShadowGroup, height: number, storeys: number): boolean {
  if (group.targetHeight !== undefined) return height > group.targetHeight;
  return (group.targetEaveHeight !== undefined && height > group.targetEaveHeight) || (group.targetStoreys !== undefined && storeys >= group.targetStoreys);
}
