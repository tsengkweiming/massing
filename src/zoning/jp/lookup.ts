/**
 * Zoning attributes at a point, from a pack's zoning.geojson (PLATEAU urf,
 * converted by scripts/plateau/urf.py).
 */

import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';

export interface ZoneAtPoint {
  use: {
    code: number;
    name: string;
    floorAreaRate?: number | undefined;
    buildingCoverageRate?: number | undefined;
    heightLimit?: number | undefined;
    minimumSiteArea?: number | undefined;
    location?: string | undefined;
    notification?: string | undefined;
  } | null;
  heightDistrict: { maxHeight?: number | undefined; minHeight?: number | undefined; location?: string | undefined } | null;
  fire: { code: number; name: string } | null;
}

function inRing(lon: number, lat: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(lon: number, lat: number, rings: Position[][]): boolean {
  if (!rings[0] || !inRing(lon, lat, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(lon, lat, rings[k])) return false;
  return true;
}

export function featureContains(f: Feature, lon: number, lat: number): boolean {
  const g = f.geometry as Polygon | MultiPolygon | null;
  if (!g) return false;
  if (g.type === 'Polygon') return inPolygon(lon, lat, g.coordinates);
  if (g.type === 'MultiPolygon') return g.coordinates.some((p) => inPolygon(lon, lat, p));
  return false;
}

export function zoneAt(fc: FeatureCollection, lon: number, lat: number): ZoneAtPoint {
  const out: ZoneAtPoint = { use: null, heightDistrict: null, fire: null };
  for (const f of fc.features) {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    if (!featureContains(f, lon, lat)) continue;
    const num = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined);
    const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
    if (p['kind'] === 'use' && !out.use) {
      out.use = {
        code: num('code') ?? 0,
        name: str('name') ?? '',
        floorAreaRate: num('floorAreaRate'),
        buildingCoverageRate: num('buildingCoverageRate'),
        heightLimit: num('heightLimit'),
        minimumSiteArea: num('minimumSiteArea'),
        location: str('location'),
        notification: str('finalNotification') ?? str('notification'),
      };
    } else if (p['kind'] === 'height' && !out.heightDistrict) {
      out.heightDistrict = { maxHeight: num('maxHeight'), minHeight: num('minHeight'), location: str('location') };
    } else if (p['kind'] === 'fire' && !out.fire) {
      out.fire = { code: num('code') ?? 0, name: str('name') ?? '' };
    }
  }
  return out;
}
