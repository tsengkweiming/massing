import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseBuildingPack } from '@/data/plateau/pack';
import {
  FALLBACK_HEIGHT_M,
  SOURCE_LOD1,
  SOURCE_LOD2,
  buildBuildingGeometry,
  extrusionOf,
} from '@/scene/building-geometry';
import { buildingCentroid, buildingsOnSite, lonLatToPackLocal, packLocalToLonLat, pointInRing } from '@/scene/site-frame';
import type { LonLat } from '@/map/geometry';

const fixture = fileURLToPath(new URL('../fixtures/plateau/pack/buildings.bin', import.meta.url));

function loadPack() {
  const b = readFileSync(fixture);
  return parseBuildingPack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
}

type V3 = [number, number, number];

function triangles(pos: Float32Array, start: number, end: number): [V3, V3, V3][] {
  const out: [V3, V3, V3][] = [];
  for (let t = start; t < end; t++) {
    const o = 9 * t;
    out.push([
      [pos[o], pos[o + 1], pos[o + 2]],
      [pos[o + 3], pos[o + 4], pos[o + 5]],
      [pos[o + 6], pos[o + 7], pos[o + 8]],
    ]);
  }
  return out;
}

function normal([a, b, c]: [V3, V3, V3]): V3 {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

const area = (t: [V3, V3, V3]) => Math.hypot(...normal(t)) / 2;

describe('building geometry', () => {
  const pack = loadPack();
  const idx = (id: string) => [...Array(pack.count).keys()].find((i) => pack.id(i) === id)!;
  const result = buildBuildingGeometry(pack);
  const pos = result.geometry.getAttribute('position').array as Float32Array;
  const nrm = result.geometry.getAttribute('normal').array as Float32Array;
  const range = (i: number) => [result.buildingTriangleStart[i], result.buildingTriangleStart[i + 1]] as const;

  it('uses LOD2 where available and LOD1 otherwise', () => {
    expect(result.source[idx('bldg_B')]).toBe(SOURCE_LOD2);
    expect(result.source[idx('bldg_A')]).toBe(SOURCE_LOD1);
    expect(result.stats).toMatchObject({ lod2: 1, lod1: 3, skipped: 0 });
    const [b0, b1] = range(idx('bldg_B'));
    expect(b1 - b0).toBe(16);
  });

  it('extrudes a box: 8 wall + 2 roof triangles, roof area 200 m², height 6.5 m', () => {
    const a = idx('bldg_A');
    const [t0, t1] = range(a);
    const tris = triangles(pos, t0, t1);
    expect(tris).toHaveLength(10);
    const roofs = tris.filter((t) => normal(t)[1] > 0.5 * Math.hypot(...normal(t)));
    expect(roofs.reduce((s, t) => s + area(t), 0)).toBeCloseTo(200, 1);
    const ys = tris.flat().map((v) => v[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(6.5, 3);
    expect(Math.min(...ys)).toBeCloseTo(pack.base[a], 4);
  });

  it('orients every LOD1 face outward (roofs up, walls away from the centroid)', () => {
    for (const id of ['bldg_A', 'bldg_C_p2']) {
      const i = idx(id);
      const [cx, cz] = buildingCentroid(pack, i);
      const [t0, t1] = range(i);
      for (const t of triangles(pos, t0, t1)) {
        const n = normal(t);
        if (Math.abs(n[1]) > 1e-6) {
          expect(n[1]).toBeGreaterThan(0);
        } else {
          const mx = (t[0][0] + t[1][0] + t[2][0]) / 3 - cx;
          const mz = (t[0][2] + t[1][2] + t[2][2]) / 3 - cz;
          expect(n[0] * mx + n[2] * mz).toBeGreaterThan(0);
        }
      }
    }
  });

  it('caps a courtyard building with its hole and faces inner walls into the courtyard', () => {
    const i = idx('bldg_C_p1');
    const [t0, t1] = range(i);
    const tris = triangles(pos, t0, t1);
    const roofs = tris.filter((t) => Math.abs(normal(t)[1]) > 1e-6);
    const walls = tris.filter((t) => Math.abs(normal(t)[1]) <= 1e-6);
    expect(walls).toHaveLength(16); // 4 outer + 4 inner edges, 2 triangles each
    expect(roofs.reduce((s, t) => s + area(t), 0)).toBeCloseTo(400 - 16, 1);
    // Courtyard centre: 10 m east, 50 m north of the origin -> z = -50.
    const inner = walls.filter((t) => {
      const mx = (t[0][0] + t[1][0] + t[2][0]) / 3 - 10;
      const mz = (t[0][2] + t[1][2] + t[2][2]) / 3 + 50;
      return Math.hypot(mx, mz) < 3;
    });
    expect(inner).toHaveLength(8);
    for (const t of inner) {
      const n = normal(t);
      const mx = (t[0][0] + t[1][0] + t[2][0]) / 3 - 10;
      const mz = (t[0][2] + t[1][2] + t[2][2]) / 3 + 50;
      expect(n[0] * mx + n[2] * mz).toBeLessThan(0); // points into the courtyard, away from the material
    }
  });

  it('stores unit normals matching the winding', () => {
    for (let t = 0; t < result.stats.triangles; t += 7) {
      const n = normal(triangles(pos, t, t + 1)[0]);
      const len = Math.hypot(...n);
      expect(nrm[9 * t] * n[0] / len + nrm[9 * t + 1] * n[1] / len + nrm[9 * t + 2] * n[2] / len).toBeCloseTo(1, 5);
    }
  });

  it('maps triangles back to buildings', () => {
    const b = idx('bldg_B');
    const [t0, t1] = range(b);
    expect([...result.triangleBuilding.subarray(t0, t1)].every((v) => v === b)).toBe(true);
    expect(result.triangleBuilding.length).toBe(result.stats.triangles);
  });

  it('falls back to measuredHeight, then to a default height', () => {
    expect(extrusionOf(pack, idx('bldg_A')).height).toBeCloseTo(6.5, 4);
    const fake = { ...pack, heightLod1: new Float32Array(pack.count).fill(Number.NaN), measuredHeight: new Float32Array(pack.count).fill(Number.NaN) };
    expect(extrusionOf(fake, 0)).toMatchObject({ height: FALLBACK_HEIGHT_M, guessed: true });
    const g = buildBuildingGeometry(fake, { preferLod2: false });
    expect(g.stats.guessedHeight).toBe(pack.count);
  });
});

describe('site frame', () => {
  const pack = loadPack();

  it('round-trips lon/lat through the pack frame', () => {
    const [lon, lat] = packLocalToLonLat(pack, 12.5, -40);
    const [x, z] = lonLatToPackLocal(pack, lon, lat);
    expect(x).toBeCloseTo(12.5, 6);
    expect(z).toBeCloseTo(-40, 6);
    const [x0, z0] = lonLatToPackLocal(pack, pack.origin.lon, pack.origin.lat);
    expect(Math.hypot(x0, z0)).toBeLessThan(1e-6);
  });

  it('point in ring', () => {
    const sq: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(pointInRing(5, 5, sq)).toBe(true);
    expect(pointInRing(15, 5, sq)).toBe(false);
  });

  it('finds buildings on a site drawn around bldg_A', () => {
    // Local square from (-5, 5) to (15, -25) covers A (x 0..10, z 0..-20) only.
    const ring: LonLat[] = [
      [-5, 5],
      [15, 5],
      [15, -25],
      [-5, -25],
    ].map(([x, z]) => packLocalToLonLat(pack, x, z));
    const on = buildingsOnSite(pack, ring);
    expect([...on].map((i) => pack.id(i))).toEqual(['bldg_A']);
  });
});
