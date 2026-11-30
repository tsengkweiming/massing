/**
 * Bridge between the map (lon/lat site rings) and a building pack's local
 * frame. All conversion goes through src/data/crs.ts.
 */

import { fromProjected, toProjected } from '@/data/crs';
import type { BuildingPack } from '@/data/plateau/pack';
import { buildingRings } from '@/data/plateau/pack';
import type { LonLat } from '@/map/geometry';

/** lon/lat -> pack local [x (east), z (south)]. */
export function lonLatToPackLocal(pack: BuildingPack, lon: number, lat: number): [number, number] {
  const [e, n] = toProjected(pack.crs, lon, lat);
  return [e - pack.origin.easting, -(n - pack.origin.northing)];
}

/** Pack local [x, z] -> lon/lat. */
export function packLocalToLonLat(pack: BuildingPack, x: number, z: number): LonLat {
  return fromProjected(pack.crs, pack.origin.easting + x, pack.origin.northing - z);
}

export function ringToPackLocal(pack: BuildingPack, ring: readonly LonLat[]): [number, number][] {
  return ring.map(([lon, lat]) => lonLatToPackLocal(pack, lon, lat));
}

/** Even-odd point-in-polygon test in the (x, z) plane. */
export function pointInRing(x: number, z: number, ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Footprint centroid (vertex average of the exterior rings) of building i in the pack frame. */
export function buildingCentroid(pack: BuildingPack, i: number): [number, number] {
  let sx = 0;
  let sz = 0;
  let n = 0;
  for (const ring of buildingRings(pack, i)) {
    if (ring.hole) continue;
    for (let k = 0; k < ring.xz.length; k += 2) {
      sx += ring.xz[k];
      sz += ring.xz[k + 1];
      n++;
    }
  }
  return n ? [sx / n, sz / n] : [Number.NaN, Number.NaN];
}

/** Buildings whose footprint centroid lies inside the site ring (lon/lat). */
export function buildingsOnSite(pack: BuildingPack, siteRing: readonly LonLat[]): Set<number> {
  const local = ringToPackLocal(pack, siteRing);
  const out = new Set<number>();
  for (let i = 0; i < pack.count; i++) {
    const [x, z] = buildingCentroid(pack, i);
    if (Number.isFinite(x) && pointInRing(x, z, local)) out.add(i);
  }
  return out;
}
