import { describe, expect, it } from 'vitest';
import {
  BC_FREESLIP,
  BC_NOSLIP,
  BC_OPEN,
  BC_PERIODIC,
  CX,
  CY,
  CZ,
  D3Q19,
  MIRROR_X,
  MIRROR_Y,
  MIRROR_Z,
  OPP,
  Q,
  W,
  equilibrium,
  planePoiseuille,
  smagorinskyTau,
} from '@/wind/lbm3d/d3q19';
import { nuFromTau } from '@/wind/units';

describe('D3Q19 lattice', () => {
  it('weights and isotropy up to 4th order', () => {
    const m = (fn: (i: number) => number) => [...Array(Q).keys()].reduce((s, i) => s + W[i] * fn(i), 0);
    expect(m(() => 1)).toBeCloseTo(1, 12);
    expect(m((i) => CX[i] * CX[i])).toBeCloseTo(1 / 3, 12);
    expect(m((i) => CY[i] * CY[i])).toBeCloseTo(1 / 3, 12);
    expect(m((i) => CX[i] * CY[i])).toBeCloseTo(0, 12);
    expect(m((i) => CX[i] ** 4)).toBeCloseTo(1 / 3, 12);
    expect(m((i) => CX[i] ** 2 * CZ[i] ** 2)).toBeCloseTo(1 / 9, 12);
    expect(m((i) => CX[i] ** 3)).toBeCloseTo(0, 12);
  });

  it('has 19 distinct velocities with consistent opposite and mirror tables', () => {
    const keys = new Set([...Array(Q).keys()].map((i) => `${CX[i]},${CY[i]},${CZ[i]}`));
    expect(keys.size).toBe(19);
    for (let i = 0; i < Q; i++) {
      expect(CX[OPP[i]] + CX[i] + CY[OPP[i]] + CY[i] + CZ[OPP[i]] + CZ[i]).toBe(0);
      expect(CX[MIRROR_X[i]] + CX[i]).toBe(0);
      expect(CY[MIRROR_X[i]] - CY[i]).toBe(0);
      expect(CY[MIRROR_Y[i]] + CY[i]).toBe(0);
      expect(CZ[MIRROR_Z[i]] + CZ[i]).toBe(0);
    }
  });

  it('equilibrium recovers moments', () => {
    let r = 0, mx = 0, my = 0, mz = 0;
    for (let i = 0; i < Q; i++) {
      const e = equilibrium(i, 1.03, 0.04, -0.02, 0.01);
      r += e;
      mx += e * CX[i];
      my += e * CY[i];
      mz += e * CZ[i];
    }
    expect(r).toBeCloseTo(1.03, 12);
    expect(mx / r).toBeCloseTo(0.04, 12);
    expect(my / r).toBeCloseTo(-0.02, 12);
    expect(mz / r).toBeCloseTo(0.01, 12);
  });
});

describe('Smagorinsky relaxation', () => {
  it('reduces to tau0 without strain or with Cs = 0', () => {
    expect(smagorinskyTau(0.6, 0, 1, 0.17)).toBeCloseTo(0.6, 12);
    expect(smagorinskyTau(0.6, 1e-3, 1, 0)).toBe(0.6);
  });

  it('satisfies tau = tau0 + 3 Cs^2 |S| with |S| recovered from Pi', () => {
    const tau0 = 0.5001;
    const cs = 0.17;
    for (const pi of [1e-6, 1e-4, 1e-2]) {
      const rho = 1.01;
      const tau = smagorinskyTau(tau0, pi, rho, cs);
      // |Pi| = sqrt(2) rho cs^2_lattice tau |S|  ->  |S| = |Pi| / (sqrt(2) rho tau / 3)
      const S = pi / ((Math.SQRT2 * rho * tau) / 3);
      expect(tau - tau0).toBeCloseTo(3 * cs * cs * S, 10);
    }
  });
});

describe('D3Q19 solver', () => {
  const periodic = [BC_PERIODIC, BC_PERIODIC, BC_PERIODIC, BC_PERIODIC, BC_PERIODIC, BC_PERIODIC] as const;

  it('conserves mass in a periodic box with an obstacle, for every collision variant', () => {
    for (const variant of [{}, { regularized: true }, { regularized: true, smagorinsky: 0.17 }]) {
      const lbm = new D3Q19({ nx: 12, ny: 10, nz: 8, tau: 0.6, faces: [...periodic], ...variant });
      lbm.addBox(4, 3, 3, 7, 6, 5);
      lbm.initialize((x, y, z) => [1 + 0.02 * Math.sin(x + 2 * y), 0.03 * Math.cos(z), 0.01 * Math.sin(x), -0.02]);
      const m0 = lbm.totalMass();
      lbm.run(60);
      expect(lbm.totalMass() / m0).toBeCloseTo(1, 5);
    }
  });

  it('stays at rest when uniform', () => {
    const lbm = new D3Q19({ nx: 6, ny: 6, nz: 6, tau: 0.55, faces: [BC_PERIODIC, BC_PERIODIC, BC_NOSLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP], regularized: true, smagorinsky: 0.17 });
    lbm.run(30);
    for (let c = 0; c < lbm.n; c++) {
      expect(Math.abs(lbm.ux[c]) + Math.abs(lbm.uy[c]) + Math.abs(lbm.uz[c])).toBeLessThan(1e-6);
    }
  });

  it.each([
    ['BGK', false],
    ['regularized', true],
  ])('reproduces plane Poiseuille flow (%s)', (_name, regularized) => {
    const ny = 18;
    const tau = 0.8;
    const nu = nuFromTau(tau);
    const uMax = 0.04;
    const H = ny; // walls at -0.5 and ny - 0.5
    const g = (8 * nu * uMax) / (H * H);
    const lbm = new D3Q19({
      nx: 3,
      ny,
      nz: 3,
      tau,
      faces: [BC_PERIODIC, BC_PERIODIC, BC_NOSLIP, BC_NOSLIP, BC_PERIODIC, BC_PERIODIC],
      force: [g, 0, 0],
      regularized,
    });
    lbm.run(Math.ceil((3 * H * H) / nu));
    let num = 0;
    let den = 0;
    for (let y = 0; y < ny; y++) {
      const ua = planePoiseuille(y, g, nu, ny);
      const un = lbm.ux[lbm.idx(1, y, 1)];
      num += (un - ua) ** 2;
      den += ua ** 2;
      expect(Math.abs(lbm.uy[lbm.idx(1, y, 1)])).toBeLessThan(1e-6); // float32 noise
    }
    expect(Math.sqrt(num / den)).toBeLessThan(0.01);
  });

  it('free-slip walls do not slow a uniform stream', () => {
    // Uniform flow along x between free-slip walls in y and z stays uniform.
    const lbm = new D3Q19({
      nx: 4, ny: 6, nz: 5, tau: 0.7,
      faces: [BC_PERIODIC, BC_PERIODIC, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP],
      regularized: true,
    });
    lbm.initialize(() => [1, 0.05, 0, 0]);
    lbm.run(80);
    for (let c = 0; c < lbm.n; c++) {
      expect(lbm.ux[c]).toBeCloseTo(0.05, 5);
      expect(Math.abs(lbm.uy[c])).toBeLessThan(1e-6);
    }
  });

  it('develops a recirculating wake behind a wall-mounted cube with inlet and outlet', () => {
    const nx = 32, ny = 12, nz = 12;
    const u0 = 0.06;
    const profile = new Float32Array(ny).map((_, y) => u0 * Math.min(1, ((y + 0.5) / 6) ** 0.25));
    const lbm = new D3Q19({
      nx, ny, nz, tau: 0.53,
      faces: [BC_OPEN, BC_OPEN, BC_NOSLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP],
      regularized: true,
      smagorinsky: 0.17,
      inletProfile: profile,
    });
    lbm.addBox(8, 0, 4, 13, 5, 8); // 5 x 5 x 4 block on the ground
    lbm.initialize((_x, y) => [1, profile[y], 0, 0]);
    lbm.run(700);
    for (let c = 0; c < lbm.n; c++) expect(Number.isFinite(lbm.ux[c])).toBe(true);
    // Reversed flow near the ground just behind the cube, faster flow above it.
    expect(lbm.ux[lbm.idx(14, 1, 6)]).toBeLessThan(0);
    expect(lbm.ux[lbm.idx(10, 8, 6)]).toBeGreaterThan(u0 * 0.9);
  });

  it('rejects invalid configurations', () => {
    expect(() => new D3Q19({ nx: 4, ny: 4, nz: 4, tau: 0.6, faces: [BC_PERIODIC, BC_NOSLIP, 0, 0, 0, 0] })).toThrow(/pairs/);
    expect(() => new D3Q19({ nx: 4, ny: 4, nz: 4, tau: 0.6, faces: [BC_OPEN, BC_OPEN, 0, 0, 0, 0] })).toThrow(/inletProfile/);
    expect(() => new D3Q19({ nx: 4, ny: 4, nz: 4, tau: 0.6, faces: [0, 0, BC_OPEN, BC_OPEN, 0, 0] })).toThrow(/open/);
  });
});
