import { describe, expect, it } from 'vitest';
import { CX, CY, D2Q9, OPP, Q, W, equilibrium, poiseuilleProfile } from '@/wind/lbm2d/d2q9';
import { nuFromTau } from '@/wind/units';

describe('D2Q9 lattice constants', () => {
  it('weights sum to 1 and velocities are isotropic to 4th order', () => {
    let sw = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let sxxxx = 0;
    let sxxyy = 0;
    for (let i = 0; i < Q; i++) {
      sw += W[i];
      sxx += W[i] * CX[i] * CX[i];
      syy += W[i] * CY[i] * CY[i];
      sxy += W[i] * CX[i] * CY[i];
      sxxxx += W[i] * CX[i] ** 4;
      sxxyy += W[i] * CX[i] ** 2 * CY[i] ** 2;
    }
    expect(sw).toBeCloseTo(1, 12);
    expect(sxx).toBeCloseTo(1 / 3, 12); // cs^2
    expect(syy).toBeCloseTo(1 / 3, 12);
    expect(sxy).toBeCloseTo(0, 12);
    expect(sxxxx).toBeCloseTo(1 / 3, 12); // 3 cs^4
    expect(sxxyy).toBeCloseTo(1 / 9, 12); // cs^4
  });

  it('OPP reverses every velocity', () => {
    for (let i = 0; i < Q; i++) {
      expect(CX[OPP[i]] + CX[i]).toBe(0);
      expect(CY[OPP[i]] + CY[i]).toBe(0);
    }
  });

  it('equilibrium recovers rho and u', () => {
    const rho = 1.02;
    const ux = 0.07;
    const uy = -0.03;
    let r = 0;
    let mx = 0;
    let my = 0;
    for (let i = 0; i < Q; i++) {
      const fe = equilibrium(i, rho, ux, uy);
      r += fe;
      mx += fe * CX[i];
      my += fe * CY[i];
    }
    expect(r).toBeCloseTo(rho, 12);
    expect(mx / r).toBeCloseTo(ux, 12);
    expect(my / r).toBeCloseTo(uy, 12);
  });
});

describe('D2Q9 solver', () => {
  it('conserves mass in a fully periodic box with an obstacle', () => {
    const lbm = new D2Q9({ nx: 32, ny: 32, tau: 0.8, periodicX: true, periodicY: true });
    lbm.addCylinder(16, 16, 5);
    // Perturb the initial state so streaming actually moves things around.
    for (let c = 0; c < 32 * 32; c++) {
      for (let i = 0; i < Q; i++) lbm.f[c * Q + i] *= 1 + 0.05 * Math.sin(c * 0.37 + i);
    }
    const m0 = lbm.totalMass();
    lbm.run(200);
    expect(lbm.totalMass()).toBeCloseTo(m0, 3);
  });

  it('stays at rest when uniform and unforced', () => {
    const lbm = new D2Q9({ nx: 16, ny: 16, tau: 1.0, periodicX: true, periodicY: true });
    lbm.initialize(1, 0, 0);
    lbm.run(50);
    for (let c = 0; c < 16 * 16; c++) {
      expect(Math.abs(lbm.ux[c])).toBeLessThan(1e-7);
      expect(Math.abs(lbm.uy[c])).toBeLessThan(1e-7);
      expect(lbm.rho[c]).toBeCloseTo(1, 6);
    }
  });

  it('reproduces the analytic Poiseuille profile (body-force driven, bounce-back walls)', () => {
    // Fluid rows 1..ny-2, solid rows 0 and ny-1 -> walls at y = 0.5 and y = ny-1.5.
    const ny = 34;
    const nx = 4;
    const tau = 0.8;
    const nu = nuFromTau(tau);
    const H = ny - 2; // channel height in lattice units
    const uMax = 0.05;
    // u_max = g H^2 / (8 nu)
    const g = (8 * nu * uMax) / (H * H);

    const lbm = new D2Q9({ nx, ny, tau, force: [g, 0], periodicX: true });
    for (let x = 0; x < nx; x++) {
      lbm.setSolid(x, 0);
      lbm.setSolid(x, ny - 1);
    }
    // Diffusive time scale H^2 / nu ~ 10k steps; run 3x to converge.
    lbm.run(Math.ceil((3 * H * H) / nu));

    let num = 0;
    let den = 0;
    let centre = 0;
    for (let y = 1; y <= ny - 2; y++) {
      const ua = poiseuilleProfile(y, g, nu, 1, ny - 2);
      const un = lbm.ux[lbm.idx(1, y)];
      num += (un - ua) ** 2;
      den += ua ** 2;
      if (y === ny / 2) centre = un;
      // Profile must be symmetric about the channel centre line.
      expect(un).toBeCloseTo(lbm.ux[lbm.idx(1, ny - 1 - y)], 6);
      // No cross-flow.
      expect(Math.abs(lbm.uy[lbm.idx(1, y)])).toBeLessThan(1e-6);
    }
    const relL2 = Math.sqrt(num / den);
    // BGK + half-way bounce-back has a tau-dependent slip error; at tau = 0.8
    // with 32 cells across it is well under 1%.
    expect(relL2).toBeLessThan(0.01);
    expect(centre / uMax).toBeCloseTo(1, 1);
  });

  it('sheds a Karman vortex street behind a cylinder at Re ~ 100', () => {
    // Small domain so the test runs in a few seconds. Blockage (D/ny = 1/6) and
    // a coarse cylinder shift St upward relative to the textbook ~0.165.
    const nx = 160;
    const ny = 60;
    const D = 10;
    const uIn = 0.1;
    const Re = 100;
    const nu = (uIn * D) / Re;
    const tau = 3 * nu + 0.5;

    const lbm = new D2Q9({ nx, ny, tau, inletVelocity: [uIn, 0], periodicY: true });
    lbm.addCylinder(nx / 4, ny / 2 + 0.5, D / 2);
    // The grid, cylinder and periodic domain are mirror-symmetric about the
    // centre line, so a perfectly symmetric start never sheds. A small uniform
    // transverse velocity breaks the symmetry; the inlet washes it out.
    lbm.initialize(1, uIn, 0.1 * uIn);

    // Probe transverse velocity 2D downstream of the cylinder centre.
    const px = Math.round(nx / 4 + 2 * D);
    const py = ny / 2;
    const warmup = 4000;
    const sample = 5000;
    lbm.run(warmup);

    const signal = new Float64Array(sample);
    for (let s = 0; s < sample; s++) {
      lbm.step();
      signal[s] = lbm.uy[lbm.idx(px, py)];
    }

    // Blew up?
    for (let c = 0; c < nx * ny; c++) expect(Number.isFinite(lbm.ux[c])).toBe(true);

    // Shedding present: amplitude well above numerical noise.
    let min = Infinity;
    let max = -Infinity;
    for (const v of signal) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    expect(max - min).toBeGreaterThan(0.1 * uIn);

    // Strouhal number from zero crossings of the de-meaned signal.
    let mean = 0;
    for (const v of signal) mean += v;
    mean /= sample;
    let crossings = 0;
    let first = -1;
    let last = -1;
    for (let s = 1; s < sample; s++) {
      const a = signal[s - 1] - mean;
      const b = signal[s] - mean;
      if (a < 0 && b >= 0) {
        crossings++;
        if (first < 0) first = s;
        last = s;
      }
    }
    expect(crossings).toBeGreaterThanOrEqual(4);
    const period = (last - first) / (crossings - 1);
    const strouhal = D / (period * uIn);
    expect(strouhal).toBeGreaterThan(0.13);
    expect(strouhal).toBeLessThan(0.25);
  });
});
