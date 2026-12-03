/**
 * Global building layer: OpenStreetMap buildings decoded from the same
 * OpenFreeMap vector tiles the base map uses (OpenMapTiles schema,
 * `building` layer, z14). Works anywhere on Earth without preprocessing.
 *
 * What the tiles give and what they do not:
 * - Footprints at z14: 4096 units per tile, about 0.4-0.5 m per unit at
 *   mid latitudes. Buildings sharing the same attributes are merged into one
 *   MultiPolygon feature, so each polygon (exterior + holes) is treated as
 *   one building. Buildings crossing a tile edge appear in both tiles clipped
 *   to tile + buffer; we clip to the exact tile square, so they become two
 *   adjacent prisms instead of overlapping ones.
 * - `render_height` / `render_min_height`, whole metres: OSM `height`, else
 *   `building:levels` x 3.66 m, else 5 m (OpenMapTiles building layer).
 *   The source is not stored, so exactly 5 m with no min height is treated as
 *   the default guess. TODO(verify): some real 5 m buildings are flagged too.
 * - `hide_3d`: outlines whose `building:part`s are drawn separately; skipped.
 *
 * Licence: © OpenStreetMap contributors (ODbL), tiles by OpenFreeMap.
 */

import { classifyRings, VectorTile, type VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { BuildingPack } from '@/data/plateau/pack';
import { type SiteFrame, lonLatToLocal } from '@/data/crs';
import { HEIGHT_FROM_GEOMETRY, HEIGHT_GUESSED, type MemoryBuilding, packFromBuildings } from './memory-pack';

export const OMT_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const OMT_ZOOM = 14;
export const OMT_DEFAULT_HEIGHT = 5;
export const OMT_LICENSE = '© OpenStreetMap contributors (ODbL), tiles by OpenFreeMap';

export interface TileId {
  z: number;
  x: number;
  y: number;
}

/** Fractional Web Mercator tile coordinates of a point. */
export function lonLatToTile(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
}

export function tileToLonLat(tx: number, ty: number, z: number): [number, number] {
  const n = 2 ** z;
  const lon = (tx / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  return [lon, lat];
}

/** Tiles covering a circle of `radius` metres around a point. */
export function tilesAround(lon: number, lat: number, radius: number, z = OMT_ZOOM): TileId[] {
  const dLat = radius / 111_320;
  const dLon = radius / (111_320 * Math.cos((lat * Math.PI) / 180));
  const [x0, y0] = lonLatToTile(lon - dLon, lat + dLat, z);
  const [x1, y1] = lonLatToTile(lon + dLon, lat - dLat, z);
  const out: TileId[] = [];
  for (let y = Math.floor(y0); y <= Math.floor(y1); y++) {
    for (let x = Math.floor(x0); x <= Math.floor(x1); x++) out.push({ z, x, y });
  }
  return out;
}

type Pt = [number, number];

/** Sutherland-Hodgman clip of a closed ring (open form) to [0, e] x [0, e]. */
export function clipRingToSquare(ring: readonly Pt[], e: number): Pt[] {
  let pts: Pt[] = ring.slice();
  const edges: [(p: Pt) => boolean, (a: Pt, b: Pt) => Pt][] = [
    [(p) => p[0] >= 0, (a, b) => lerpAt(a, b, 0, (a[0] - 0) / (a[0] - b[0]))],
    [(p) => p[0] <= e, (a, b) => lerpAt(a, b, 0, (a[0] - e) / (a[0] - b[0]))],
    [(p) => p[1] >= 0, (a, b) => lerpAt(a, b, 1, (a[1] - 0) / (a[1] - b[1]))],
    [(p) => p[1] <= e, (a, b) => lerpAt(a, b, 1, (a[1] - e) / (a[1] - b[1]))],
  ];
  for (const [inside, cross] of edges) {
    if (pts.length === 0) break;
    const out: Pt[] = [];
    for (let k = 0; k < pts.length; k++) {
      const a = pts[(k + pts.length - 1) % pts.length]!;
      const b = pts[k]!;
      const ia = inside(a);
      const ib = inside(b);
      if (ib) {
        if (!ia) out.push(cross(a, b));
        out.push(b);
      } else if (ia) {
        out.push(cross(a, b));
      }
    }
    pts = out;
  }
  return pts;
}

function lerpAt(a: Pt, b: Pt, axis: 0 | 1, t: number): Pt {
  const p: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  // Snap the clipped axis exactly onto the boundary.
  p[axis] = Math.round(p[axis]);
  return p;
}

export interface TileBuildingStats {
  polygons: number;
  skippedHide3d: number;
  guessed: number;
}

/**
 * Buildings of one decoded tile, in the site frame, keeping only those with a
 * vertex within `radius` m of the frame origin.
 */
export function buildingsFromLayer(
  layer: VectorTileLayer,
  tile: TileId,
  frame: SiteFrame,
  radius: number,
  stats: TileBuildingStats = { polygons: 0, skippedHide3d: 0, guessed: 0 },
): MemoryBuilding[] {
  const e = layer.extent;
  const out: MemoryBuilding[] = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    if (f.type !== 3) continue;
    const props = f.properties;
    if (props['hide_3d'] === true || props['hide_3d'] === 'true') {
      stats.skippedHide3d++;
      continue;
    }
    const top = Number(props['render_height']);
    const min = Number(props['render_min_height']) || 0;
    const height = Number.isFinite(top) && top > min ? top - min : OMT_DEFAULT_HEIGHT;
    const guessed = !(Number.isFinite(top) && top > 0) || (top === OMT_DEFAULT_HEIGHT && min === 0);
    const polygons = classifyRings(f.loadGeometry());
    polygons.forEach((poly, j) => {
      stats.polygons++;
      const rings: MemoryBuilding['rings'] = [];
      let near = false;
      poly.forEach((ring, k) => {
        const open: Pt[] = ring.map((p) => [p.x, p.y]);
        const last = open[open.length - 1];
        if (last && open.length > 1 && last[0] === open[0]![0] && last[1] === open[0]![1]) open.pop();
        const clipped = clipRingToSquare(open, e);
        if (clipped.length < 3) return;
        const xz: number[] = [];
        for (const [px, py] of clipped) {
          const [lon, lat] = tileToLonLat(tile.x + px / e, tile.y + py / e, tile.z);
          const [x, z] = lonLatToLocal(frame, lon, lat);
          if (x * x + z * z <= radius * radius) near = true;
          xz.push(x, z);
        }
        rings.push({ xz, hole: k > 0 });
      });
      if (!near || !rings.some((r) => !r.hole)) return;
      if (guessed) stats.guessed++;
      out.push({
        id: `osm-${tile.z}/${tile.x}/${tile.y}-${i}-${j}`,
        rings,
        base: min,
        height,
        heightSource: guessed ? HEIGHT_GUESSED : HEIGHT_FROM_GEOMETRY,
      });
    });
  }
  return out;
}

export function decodeBuildingLayer(bytes: Uint8Array): VectorTileLayer | null {
  const tile = new VectorTile(new PbfReader(bytes));
  return tile.layers['building'] ?? null;
}

let templatePromise: Promise<string> | null = null;

/** Tile URL template from the OpenFreeMap TileJSON (its path changes with every planet build). */
export function omtTileTemplate(): Promise<string> {
  if (!templatePromise) {
    templatePromise = fetch(OMT_TILEJSON_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`TileJSON HTTP ${r.status}`);
        return r.json() as Promise<{ tiles?: string[] }>;
      })
      .then((j) => {
        const t = j.tiles?.[0];
        if (!t) throw new Error('TileJSON has no tiles');
        return t;
      });
    templatePromise.catch(() => (templatePromise = null));
  }
  return templatePromise;
}

export interface GlobalBuildings {
  pack: BuildingPack;
  tiles: number;
  stats: TileBuildingStats;
}

/** Fetch and pack the OSM buildings within `radius` m of the frame origin. */
export async function loadGlobalBuildings(frame: SiteFrame, radius: number, signal?: AbortSignal): Promise<GlobalBuildings> {
  const [lon, lat] = frame.originLonLat;
  const template = await omtTileTemplate();
  const tiles = tilesAround(lon, lat, radius);
  const stats: TileBuildingStats = { polygons: 0, skippedHide3d: 0, guessed: 0 };
  const perTile = await Promise.all(
    tiles.map(async (t) => {
      const url = template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
      const res = await fetch(url, signal ? { signal } : {});
      if (res.status === 204 || res.status === 404) return []; // empty ocean tiles
      if (!res.ok) throw new Error(`tile ${t.z}/${t.x}/${t.y}: HTTP ${res.status}`);
      const layer = decodeBuildingLayer(new Uint8Array(await res.arrayBuffer()));
      return layer ? buildingsFromLayer(layer, t, frame, radius, stats) : [];
    }),
  );
  const pack = packFromBuildings(perTile.flat(), frame.crs, {
    easting: frame.originProjected[0],
    northing: frame.originProjected[1],
    lon,
    lat,
    elevation: 0,
  });
  return { pack, tiles: tiles.length, stats };
}
