import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SURF_GROUND,
  SURF_ROOF,
  SURF_WALL,
  buildingRings,
  displayHeight,
  parseBuildingPack,
  signedAreaEN,
} from '@/data/plateau/pack';
import { fromProjected, toProjected } from '@/data/crs';

// Written by scripts/plateau/tests/make_fixture.py; the Python tests assert it
// matches the current writer byte for byte.
const fixtureDir = fileURLToPath(new URL('../fixtures/plateau/pack/', import.meta.url));

function loadFixture() {
  const bytes = readFileSync(`${fixtureDir}buildings.bin`);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return parseBuildingPack(buf);
}

describe('building pack reader', () => {
  const pack = loadFixture();
  const idx = (id: string) => [...Array(pack.count).keys()].find((i) => pack.id(i) === id)!;

  it('reads the header', () => {
    expect(pack.count).toBe(4);
    expect(pack.crs).toBe('EPSG:6677');
    expect(pack.origin.lon).toBeCloseTo(139.6531, 9);
    expect(pack.origin.lat).toBeCloseTo(35.6464, 9);
    expect(pack.origin.elevation).toBeCloseTo(36.0, 5);
    expect([0, 1, 2, 3].map((i) => pack.id(i))).toEqual(['bldg_A', 'bldg_B', 'bldg_C_p1', 'bldg_C_p2']);
  });

  it('agrees with crs.ts on the origin projection (Python pyproj vs TS proj4)', () => {
    const [e, n] = toProjected(pack.crs, pack.origin.lon, pack.origin.lat);
    expect(Math.abs(e - pack.origin.easting)).toBeLessThan(1e-3);
    expect(Math.abs(n - pack.origin.northing)).toBeLessThan(1e-3);
  });

  it('reads attributes and missing values', () => {
    const a = idx('bldg_A');
    const b = idx('bldg_B');
    expect(pack.heightLod1[a]).toBeCloseTo(6.5, 4);
    expect(pack.measuredHeight[a]).toBeCloseTo(7.1, 5);
    expect(pack.base[a]).toBeCloseTo(0.134, 4);
    expect(pack.storeysAbove[a]).toBe(3);
    expect(pack.usage[a]).toBe(411);
    expect(Number.isNaN(pack.measuredHeight[b])).toBe(true);
    expect(pack.storeysAbove[b]).toBe(-1);
    expect(pack.year[b]).toBe(1998);
    expect(displayHeight(pack, b)).toBeCloseTo(6, 4);
  });

  it('reads footprints with holes, counter-clockwise exteriors', () => {
    const a = buildingRings(pack, idx('bldg_A'));
    expect(a).toHaveLength(1);
    expect(signedAreaEN(a[0].xz)).toBeCloseTo(200, 1);
    const c = buildingRings(pack, idx('bldg_C_p1'));
    expect(c.map((r) => r.hole)).toEqual([false, true]);
    expect(signedAreaEN(c[0].xz)).toBeCloseTo(400, 1);
    expect(signedAreaEN(c[1].xz)).toBeCloseTo(-16, 1);
  });

  it('places footprints where the GML put them (local frame round trip)', () => {
    // bldg_A's south-west corner is 0 m east, 0 m north of the fixture origin.
    const ring = buildingRings(pack, idx('bldg_A'))[0].xz;
    let best = Infinity;
    for (let k = 0; k < ring.length; k += 2) best = Math.min(best, Math.hypot(ring[k], ring[k + 1]));
    expect(best).toBeLessThan(2e-3);
    // Its north-east corner (10 m E, 20 m N) back to lon/lat and forward again.
    const [lon, lat] = fromProjected(pack.crs, pack.origin.easting + 10, pack.origin.northing + 20);
    const [e, n] = toProjected(pack.crs, lon, lat);
    expect(e - pack.origin.easting).toBeCloseTo(10, 6);
    expect(n - pack.origin.northing).toBeCloseTo(20, 6);
  });

  it('reads LOD2 triangles with surface types', () => {
    const b = idx('bldg_B');
    const t0 = pack.trng[b];
    const t1 = pack.trng[b + 1];
    expect(t1 - t0).toBe(16);
    const kinds = pack.tsrf.subarray(t0, t1);
    expect(kinds.filter((k) => k === SURF_ROOF).length).toBe(4);
    expect(kinds.filter((k) => k === SURF_WALL).length).toBe(10);
    expect(kinds.filter((k) => k === SURF_GROUND).length).toBe(2);
    expect(pack.trng[idx('bldg_A') + 1] - pack.trng[idx('bldg_A')]).toBe(0);
  });

  it('rejects corrupt files', () => {
    expect(() => parseBuildingPack(new ArrayBuffer(8))).toThrow(/short/);
    const bytes = readFileSync(`${fixtureDir}buildings.bin`);
    const bad = new Uint8Array(bytes);
    bad[0] = 0x58;
    expect(() => parseBuildingPack(bad.buffer.slice(bad.byteOffset, bad.byteOffset + bad.byteLength) as ArrayBuffer)).toThrow(/magic/);
    const truncated = new Uint8Array(bytes).slice(0, 200);
    expect(() => parseBuildingPack(truncated.buffer)).toThrow();
  });
});
