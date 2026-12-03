import { PbfWriter } from 'pbf';
import { describe, expect, it } from 'vitest';
import { createSiteFrame, lonLatToLocal } from '@/data/crs';
import { HEIGHT_FROM_GEOMETRY, HEIGHT_GUESSED, packFromBuildings } from '@/data/global/memory-pack';
import {
  buildingsFromLayer,
  clipRingToSquare,
  decodeBuildingLayer,
  lonLatToTile,
  tileToLonLat,
  tilesAround,
} from '@/data/global/omt-buildings';
import { buildingRings, signedAreaEN } from '@/data/plateau/pack';

/** Minimal MVT writer (spec 2.1): one `building` layer of polygon features. */
interface Feat {
  rings: [number, number][][]; // closed implicitly; exterior clockwise in tile coords (y down)
  props: Record<string, number | boolean>;
}

function zz(n: number): number {
  return (n << 1) ^ (n >> 31);
}

function encodeTile(features: Feat[], extent = 4096): Uint8Array {
  const keys: string[] = [];
  const values: (number | boolean)[] = [];
  const keyIndex = (k: string) => (keys.includes(k) ? keys.indexOf(k) : keys.push(k) - 1);
  const valueIndex = (v: number | boolean) => (values.includes(v) ? values.indexOf(v) : values.push(v) - 1);
  const encoded = features.map((f) => {
    const tags: number[] = [];
    for (const [k, v] of Object.entries(f.props)) tags.push(keyIndex(k), valueIndex(v));
    const geom: number[] = [];
    let cx = 0;
    let cy = 0;
    for (const ring of f.rings) {
      const [x0, y0] = ring[0]!;
      geom.push((1 & 0x7) | (1 << 3), zz(x0 - cx), zz(y0 - cy));
      cx = x0;
      cy = y0;
      geom.push((2 & 0x7) | ((ring.length - 1) << 3));
      for (const [x, y] of ring.slice(1)) {
        geom.push(zz(x - cx), zz(y - cy));
        cx = x;
        cy = y;
      }
      geom.push(7 | (1 << 3));
    }
    return { tags, geom };
  });
  const pbf = new PbfWriter();
  pbf.writeMessage(3, (_: unknown, p: PbfWriter) => {
    p.writeVarintField(15, 2);
    p.writeStringField(1, 'building');
    for (const f of encoded) {
      p.writeMessage(2, (_: unknown, q: PbfWriter) => {
        q.writePackedVarint(2, f.tags);
        q.writeVarintField(3, 3);
        q.writePackedVarint(4, f.geom);
      }, null);
    }
    for (const k of keys) p.writeStringField(3, k);
    for (const v of values) {
      p.writeMessage(4, (_: unknown, q: PbfWriter) => {
        if (typeof v === 'boolean') q.writeBooleanField(7, v);
        else if (Number.isInteger(v)) q.writeSVarintField(6, v);
        else q.writeDoubleField(3, v);
      }, null);
    }
    p.writeVarintField(5, extent);
  }, null);
  return pbf.finish();
}

/** Square in tile units, clockwise in tile coords (= counter-clockwise in east-north). */
function square(x: number, y: number, s: number): [number, number][] {
  return [
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
  ];
}

describe('tile math', () => {
  it('round-trips lon/lat through tile coordinates', () => {
    const [tx, ty] = lonLatToTile(139.6793, 35.6736, 14);
    const [lon, lat] = tileToLonLat(tx, ty, 14);
    expect(lon).toBeCloseTo(139.6793, 9);
    expect(lat).toBeCloseTo(35.6736, 9);
    expect(Math.floor(tx)).toBe(14548);
    expect(Math.floor(ty)).toBe(6452);
  });

  it('covers a 500 m circle with the tiles it touches', () => {
    const tiles = tilesAround(139.6793, 35.6736, 500);
    expect(tiles.length).toBeGreaterThanOrEqual(1);
    expect(tiles.length).toBeLessThanOrEqual(4);
    expect(tiles).toContainEqual({ z: 14, x: 14548, y: 6452 });
  });
});

describe('clipRingToSquare', () => {
  it('keeps a ring that is inside', () => {
    expect(clipRingToSquare(square(10, 10, 20), 4096)).toEqual(square(10, 10, 20));
  });

  it('cuts a ring that crosses the tile edge to the tile', () => {
    const clipped = clipRingToSquare(square(-40, 100, 80), 4096);
    const xs = clipped.map((p) => p[0]);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(40);
  });

  it('drops a ring that lies in the buffer only', () => {
    expect(clipRingToSquare(square(-60, 100, 30), 4096)).toEqual([]);
  });
});

describe('buildingsFromLayer', () => {
  // Tile containing the Nishihara demo centre; put buildings near the point.
  const lon = 139.6793;
  const lat = 35.6736;
  const z = 14;
  const [fx, fy] = lonLatToTile(lon, lat, z);
  const tile = { z, x: Math.floor(fx), y: Math.floor(fy) };
  const cx = Math.round((fx - tile.x) * 4096);
  const cy = Math.round((fy - tile.y) * 4096);
  const frame = createSiteFrame(lon, lat);

  const bytes = encodeTile([
    // Two buildings merged in one MultiPolygon feature, 20 m tall.
    { rings: [square(cx, cy, 20), square(cx + 40, cy, 20)], props: { render_height: 20, render_min_height: 0 } },
    // Default height: flagged as guessed.
    { rings: [square(cx - 40, cy, 20)], props: { render_height: 5, render_min_height: 0 } },
    // Elevated part: base 6 m, top 12 m.
    { rings: [square(cx, cy + 40, 20)], props: { render_height: 12, render_min_height: 6 } },
    // Outline replaced by its parts.
    { rings: [square(cx, cy - 40, 20)], props: { render_height: 30, render_min_height: 0, hide_3d: true } },
    // Far away (> 500 m): dropped.
    { rings: [square(cx < 2048 ? cx + 1500 : cx - 1500, cy, 20)], props: { render_height: 9, render_min_height: 0 } },
  ]);
  const layer = decodeBuildingLayer(bytes)!;

  it('splits merged features into buildings and reads heights', () => {
    const stats = { polygons: 0, skippedHide3d: 0, guessed: 0 };
    const out = buildingsFromLayer(layer, tile, frame, 500, stats);
    expect(stats.skippedHide3d).toBe(1);
    expect(out.map((b) => [b.base, b.height, b.heightSource])).toEqual([
      [0, 20, HEIGHT_FROM_GEOMETRY],
      [0, 20, HEIGHT_FROM_GEOMETRY],
      [0, 5, HEIGHT_GUESSED],
      [6, 6, HEIGHT_FROM_GEOMETRY],
    ]);
    expect(stats.guessed).toBe(1);
  });

  it('places footprints in the site frame at the right size', () => {
    const [b] = buildingsFromLayer(layer, tile, frame, 500);
    const xz = b!.rings[0]!.xz;
    const [ex, ez] = lonLatToLocal(frame, ...tileToLonLat(tile.x + cx / 4096, tile.y + cy / 4096, z));
    expect(xz[0]).toBeCloseTo(ex, 6);
    expect(xz[1]).toBeCloseTo(ez, 6);
    // 20 tile units at z14 and 35.7°N ≈ 20 × 0.497 m.
    const width = Math.max(...xz.filter((_, k) => k % 2 === 0)) - Math.min(...xz.filter((_, k) => k % 2 === 0));
    expect(width).toBeCloseTo((20 * 40_075_016.7 * Math.cos((lat * Math.PI) / 180)) / 2 ** z / 4096, 1);
  });

  it('packs them with exteriors counter-clockwise in east-north', () => {
    const buildings = buildingsFromLayer(layer, tile, frame, 500);
    const pack = packFromBuildings(buildings, frame.crs, { easting: 0, northing: 0, lon, lat, elevation: 0 });
    expect(pack.count).toBe(4);
    expect(Array.from(pack.heightSource)).toEqual([0, 0, 2, 0]);
    for (let i = 0; i < pack.count; i++) {
      for (const r of buildingRings(pack, i)) expect(signedAreaEN(r.xz) > 0).toBe(!r.hole);
    }
  });
});

describe('packFromBuildings', () => {
  it('reorients rings, keeps holes and drops slivers', () => {
    const cw = [0, 0, 0, -10, 10, -10, 10, 0].map((v, k) => (k % 2 === 1 ? -v : v)); // clockwise in east-north
    const hole = [2, -2, 8, -2, 8, -8, 2, -8].map((v, k) => (k % 2 === 1 ? -v : v));
    const sliver = [0, 0, 10, 0, 10, 0.01];
    const pack = packFromBuildings(
      [
        { id: 'a', rings: [{ xz: cw, hole: false }, { xz: hole, hole: true }], base: 0, height: 9, heightSource: 0 },
        { id: 'b', rings: [{ xz: sliver, hole: false }], base: 0, height: 9, heightSource: 0 },
      ],
      'EPSG:6677',
      { easting: 0, northing: 0, lon: 0, lat: 0, elevation: 0 },
    );
    expect(pack.count).toBe(1);
    expect(pack.id(0)).toBe('a');
    const rings = buildingRings(pack, 0);
    expect(rings.map((r) => r.hole)).toEqual([false, true]);
    expect(signedAreaEN(rings[0]!.xz)).toBeCloseTo(100, 6);
    expect(signedAreaEN(rings[1]!.xz)).toBeCloseTo(-36, 6);
  });
});
