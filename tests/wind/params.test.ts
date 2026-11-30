import { describe, expect, it } from 'vitest';
import {
  D2Q9_FLAG_INLET,
  D2Q9_FLAG_PERIODIC_X,
  D2Q9_FLAG_PERIODIC_Y,
  D2Q9_PARAMS_BYTES,
  kernelParamsFromOptions,
  packD2Q9Params,
  packFlags,
} from '@/wind/lbm2d/params';
import { aosToSoa, maxAbsDiff, soaToAos } from '@/wind/lbm2d/layout';
import { D2Q9, Q } from '@/wind/lbm2d/d2q9';

describe('D2Q9 kernel params', () => {
  it('derives kernel params from solver options', () => {
    const p = kernelParamsFromOptions({
      nx: 10,
      ny: 5,
      tau: 0.8,
      force: [1e-4, 0],
      periodicY: true,
      inletVelocity: [0.1, 0],
    });
    expect(p.omega).toBeCloseTo(1.25, 12);
    expect(p.periodicX).toBe(false);
    expect(p.periodicY).toBe(true);
    expect(p.inletVelocity).toEqual([0.1, 0]);
    expect(packFlags(p)).toBe(D2Q9_FLAG_PERIODIC_Y | D2Q9_FLAG_INLET);
  });

  it('rejects inconsistent options the same way the CPU solver does', () => {
    expect(() =>
      kernelParamsFromOptions({ nx: 8, ny: 8, tau: 0.8, periodicX: true, inletVelocity: [0.1, 0] }),
    ).toThrow();
    expect(() => kernelParamsFromOptions({ nx: 8, ny: 8, tau: 0.5 })).toThrow();
    expect(() => new D2Q9({ nx: 8, ny: 8, tau: 0.5 })).toThrow();
  });

  it('packs the uniform layout documented in params.ts', () => {
    const buf = packD2Q9Params({
      nx: 320,
      ny: 120,
      omega: 1.6,
      forceX: 2e-4,
      forceY: -1e-4,
      periodicX: true,
      periodicY: false,
      inletVelocity: null,
    });
    expect(buf.byteLength).toBe(D2Q9_PARAMS_BYTES);
    const u32 = new Uint32Array(buf);
    const f32 = new Float32Array(buf);
    expect(u32[0]).toBe(320);
    expect(u32[1]).toBe(120);
    expect(u32[2]).toBe(D2Q9_FLAG_PERIODIC_X);
    expect(u32[3]).toBe(0);
    expect(f32[4]).toBeCloseTo(1.6, 6);
    expect(f32[5]).toBeCloseTo(2e-4, 9);
    expect(f32[6]).toBeCloseTo(-1e-4, 9);
    expect(f32[7]).toBe(0);
    expect(f32[8]).toBe(0);
  });

  it('writes inlet velocity when present', () => {
    const f32 = new Float32Array(
      packD2Q9Params({
        nx: 4,
        ny: 4,
        omega: 1,
        forceX: 0,
        forceY: 0,
        periodicX: false,
        periodicY: true,
        inletVelocity: [0.08, 0.01],
      }),
    );
    expect(f32[7]).toBeCloseTo(0.08, 6);
    expect(f32[8]).toBeCloseTo(0.01, 6);
  });
});

describe('population layouts', () => {
  it('aos <-> soa round-trips and places directions contiguously', () => {
    const n = 7;
    const aos = new Float32Array(n * Q);
    for (let k = 0; k < aos.length; k++) aos[k] = k;
    const soa = aosToSoa(aos, n);
    // direction 2 of cell 5 lives at 2*n + 5 in SoA
    expect(soa[2 * n + 5]).toBe(aos[5 * Q + 2]);
    expect(maxAbsDiff(soaToAos(soa, n), aos)).toBe(0);
  });

  it('maxAbsDiff reports NaN as infinite', () => {
    expect(maxAbsDiff([1, NaN], [1, 2])).toBe(Infinity);
    expect(maxAbsDiff([1, 2], [1, 2.5])).toBe(0.5);
  });
});
