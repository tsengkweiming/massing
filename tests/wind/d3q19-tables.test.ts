import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CX, CY, CZ, MIRROR_X, MIRROR_Y, MIRROR_Z, OPP, W } from '@/wind/lbm3d/d3q19';
import { D3Q19_PARAMS_BYTES, dispatchGrid, kernelParams3d, packParams3d, sliceForHeight } from '@/wind/lbm3d/params';
import { BC_FREESLIP, BC_NOSLIP, BC_OPEN } from '@/wind/lbm3d/d3q19';

const wgsl = readFileSync(fileURLToPath(new URL('../../src/wind/shaders/d3q19.wgsl', import.meta.url)), 'utf8');

/** Values of `var<private> NAME: array<T, 19> = array<T, 19>(...)` in the shader. */
function table(name: string): number[] {
  const m = new RegExp(`var<private> ${name}: array<\\w+, 19> = array<\\w+, 19>\\(([^;]*)\\);`, 's').exec(wgsl);
  if (!m) throw new Error(`table ${name} not found in d3q19.wgsl`);
  return m[1]
    .split(',')
    .map((s) => s.trim().replace(/u$/, ''))
    .filter(Boolean)
    .map((s) => {
      const frac = /^([\d.]+)\s*\/\s*([\d.]+)$/.exec(s);
      return frac ? Number(frac[1]) / Number(frac[2]) : Number(s);
    });
}

describe('D3Q19 tables shared by TypeScript and WGSL', () => {
  it.each([
    ['CX', CX],
    ['CY', CY],
    ['CZ', CZ],
    ['OPP', OPP],
    ['MIR_X', MIRROR_X],
    ['MIR_Y', MIRROR_Y],
    ['MIR_Z', MIRROR_Z],
  ] as const)('%s matches', (name, ts) => {
    expect(table(name)).toEqual([...ts]);
  });

  it('W matches', () => {
    const w = table('W');
    for (let i = 0; i < 19; i++) expect(w[i]).toBeCloseTo(W[i], 12);
  });
});

describe('D3Q19 kernel params', () => {
  it('packs the 80-byte uniform', () => {
    const p = kernelParams3d({
      nx: 10, ny: 6, nz: 8, tau: 0.5001,
      faces: [BC_OPEN, BC_OPEN, BC_NOSLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP],
      regularized: true, smagorinsky: 0.17, inletProfile: new Float32Array(6),
    });
    const buf = packParams3d(p, 1280, { y0: 2, w: 0.25, accumulate: true });
    expect(buf.byteLength).toBe(D3Q19_PARAMS_BYTES);
    const u = new Uint32Array(buf);
    const f = new Float32Array(buf);
    expect([...u.slice(0, 4)]).toEqual([10, 6, 8, 480]);
    expect([...u.slice(4, 10)]).toEqual([3, 3, 1, 2, 2, 2]);
    expect(u[10]).toBe(1); // regularized, no force
    expect(u[11]).toBe(1280);
    expect(f[12]).toBeCloseTo(0.5001, 6);
    expect(f[13]).toBeCloseTo(0.17 * 0.17, 7);
    expect(u[17]).toBe(2);
    expect(f[18]).toBeCloseTo(0.25, 7);
    expect(u[19]).toBe(1);
  });

  it('splits large dispatches across two dimensions', () => {
    const g = dispatchGrid(256 * 64 * 256);
    expect(g.x).toBeLessThanOrEqual(65535);
    expect(g.x * g.y * 128).toBeGreaterThanOrEqual(256 * 64 * 256);
    expect(g.rowThreads).toBe(g.x * 128);
    expect(dispatchGrid(1000)).toEqual({ x: 8, y: 1, rowThreads: 1024 });
  });

  it('picks the pedestrian slice layers', () => {
    // 2 m cells: centres at 1, 3, 5 m; 1.5 m is a quarter of the way from layer 0 to 1.
    expect(sliceForHeight(1.5, 2, 30)).toEqual({ y0: 0, w: 0.25 });
    expect(sliceForHeight(0.5, 2, 30)).toEqual({ y0: 0, w: 0 });
    const s = sliceForHeight(1.5, 1, 30);
    expect(s.y0).toBe(1);
    expect(s.w).toBeCloseTo(0, 12);
  });
});
