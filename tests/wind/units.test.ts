import { describe, expect, it } from 'vitest';
import {
  CS,
  checkLatticeUnits,
  latticeToPhysicalVelocity,
  nuFromTau,
  physicalToLatticeVelocity,
  stepsToSeconds,
  tauFromNu,
  toLatticeUnits,
} from '@/wind/units';

describe('wind/units', () => {
  it('maps uRef to uLattice and keeps Re invariant', () => {
    const u = toLatticeUnits({ dx: 2, uRef: 5, lRef: 30, uLattice: 0.05 });
    expect(u.dt).toBeCloseTo((0.05 * 2) / 5, 12);
    expect(u.reynolds).toBeCloseTo((5 * 30) / 1.5e-5, 6);
    // Lattice Re must equal physical Re: uLat * (lRef/dx) / nuLat
    const reLattice = (u.uLattice * (30 / u.dx)) / u.nuLattice;
    expect(reLattice / u.reynolds).toBeCloseTo(1, 9);
    expect(u.mach).toBeCloseTo(0.05 / CS, 12);
  });

  it('round-trips velocities and time', () => {
    const u = toLatticeUnits({ dx: 1, uRef: 3, lRef: 10 });
    expect(latticeToPhysicalVelocity(physicalToLatticeVelocity(7.5, u), u)).toBeCloseTo(7.5, 10);
    expect(stepsToSeconds(100, u)).toBeCloseTo(100 * u.dt, 12);
  });

  it('tau <-> nu are inverses', () => {
    expect(nuFromTau(tauFromNu(0.1))).toBeCloseTo(0.1, 12);
    expect(tauFromNu(0)).toBe(0.5);
  });

  it('warns about unstable or inaccurate regimes', () => {
    // Real air at 2 m cells: nuLattice is tiny, tau ~ 0.5000x -> needs LES.
    const air = toLatticeUnits({ dx: 2, uRef: 5, lRef: 30 });
    expect(checkLatticeUnits(air).some((w) => w.includes('close to 0.5'))).toBe(true);

    const fast = toLatticeUnits({ dx: 1, uRef: 1, lRef: 1, nu: 0.1, uLattice: 0.3 });
    expect(checkLatticeUnits(fast).some((w) => w.startsWith('Mach'))).toBe(true);

    const ok = toLatticeUnits({ dx: 1, uRef: 1, lRef: 1, nu: 0.1, uLattice: 0.05 });
    expect(checkLatticeUnits(ok)).toEqual([]);
  });

  it('rejects non-positive inputs', () => {
    expect(() => toLatticeUnits({ dx: 0, uRef: 1, lRef: 1 })).toThrow();
  });
});
