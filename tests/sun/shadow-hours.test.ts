import { describe, expect, it } from 'vitest';
import { gridAround, gridPoint, rayHitsTriangle, shadowHoursCpu } from '@/sun/shadow-hours';
import { solarSamples, sunVector } from '@/sun/solar';
import { boxTris } from './helpers';

describe('ray-triangle', () => {
  const tri = new Float32Array([0, 1, 0, 1, 1, 0, 0, 1, 1]);
  it('hits from below, misses outside and behind', () => {
    expect(rayHitsTriangle(tri, 0, 0.2, 0, 0.2, 0, 1, 0)).toBe(true);
    expect(rayHitsTriangle(tri, 0, 0.9, 0, 0.9, 0, 1, 0)).toBe(false); // outside u + v > 1
    expect(rayHitsTriangle(tri, 0, 0.2, 2, 0.2, 0, 1, 0)).toBe(false); // triangle behind the origin
  });
});

describe('shadow hours (CPU)', () => {
  it('a 10 m cube under a 45° southern sun shades 8.5 m beyond its north face at 1.5 m', () => {
    // Cube x 0..10, z -10..0 (north face at z = -10).
    const tris = boxTris(0, 10, -10, 0, 10);
    const sun = { hours: 12, dir: sunVector({ elevation: 45, azimuth: 180 }), elevation: 45, azimuth: 180 };
    const grid = { origin: [5, -18] as [number, number], nx: 1, nz: 1, spacing: 1, height: 1.5 };
    const at = (z: number) => shadowHoursCpu(tris, { ...grid, origin: [5, z] }, [sun], 1)[0];
    expect(at(-10.5)).toBe(1); // just north of the face
    expect(at(-18.4)).toBe(1); // (10 - 1.5) / tan 45 = 8.5 m
    expect(at(-18.6)).toBe(0);
    expect(at(1)).toBe(0); // south side is sunny
  });

  it('winter-solstice day: hours fall off with distance north of a block', () => {
    const tris = boxTris(-5, 5, -5, 5, 12);
    const suns = solarSamples(35.68, -23.44, 8, 16, 10);
    const grid = gridAround(-5, -5, 5, 5, 30, 1, 1.5);
    const h = shadowHoursCpu(tris, grid, suns, 1 / 6);
    const sample = (x: number, z: number) => {
      const i = Math.round((x - grid.origin[0]) / grid.spacing);
      const k = Math.round((z - grid.origin[1]) / grid.spacing);
      return h[i + grid.nx * k];
    };
    expect(sample(0, -7)).toBeGreaterThan(sample(0, -20));
    expect(sample(0, -7)).toBeLessThanOrEqual(8);
    expect(sample(0, 15)).toBe(0); // south of the block never in shadow
    // Symmetric about the meridian (true solar time samples are symmetric).
    expect(sample(-8.5, -10.5)).toBeCloseTo(sample(8.5, -10.5), 6); // grid points sit on half metres
    const [x0, z0] = gridPoint(grid, 0, 0);
    expect(x0).toBeCloseTo(-34.5, 9);
    expect(z0).toBeCloseTo(-34.5, 9);
  });

  it('ignores triangles below the measurement plane', () => {
    const low = boxTris(0, 10, -10, 0, 1); // 1 m tall, plane at 1.5 m
    const sun = { hours: 12, dir: sunVector({ elevation: 20, azimuth: 180 }), elevation: 20, azimuth: 180 };
    const grid = { origin: [5, -12] as [number, number], nx: 1, nz: 1, spacing: 1, height: 1.5 };
    expect(shadowHoursCpu(low, grid, [sun], 1)[0]).toBe(0);
  });
});
