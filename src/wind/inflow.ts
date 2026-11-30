/**
 * Inflow wind profile and the physical <-> lattice scaling for the urban
 * wind solver. Shared by the CPU reference and the WebGPU path so both use
 * identical numbers (CLAUDE.md: unit conversion lives in one place; this
 * builds on ./units.ts).
 */

import roughness from './terrain-roughness.json';
import { MAX_MACH, NU_AIR, CS } from './units';

export interface RoughnessCategory {
  id: string;
  label: string;
  alpha: number;
  /** Below this height the profile is held constant (m). */
  zb: number;
  /** Gradient height (m). */
  zg: number;
}

export const ROUGHNESS: readonly RoughnessCategory[] = roughness.categories;

export function roughnessById(id: string): RoughnessCategory {
  const c = ROUGHNESS.find((r) => r.id === id);
  if (!c) throw new Error(`unknown roughness category ${id}`);
  return c;
}

/** Reference height for the user-facing wind speed (m). */
export const Z_REF = 10;

/**
 * Power-law mean wind speed U(z) = U10 (max(z, Zb) / 10)^alpha, capped at the
 * gradient height ZG.
 */
export function powerLawSpeed(z: number, u10: number, cat: RoughnessCategory): number {
  const zz = Math.min(Math.max(z, cat.zb), cat.zg);
  return u10 * (zz / Z_REF) ** cat.alpha;
}

export interface WindUnitsInput {
  /** Grid spacing (m). */
  dx: number;
  /** Number of vertical cells. */
  ny: number;
  /** Reference speed at 10 m (m/s). */
  u10: number;
  category: RoughnessCategory;
  /**
   * Lattice speed at the domain top, the fastest point of the inflow. Default
   * 0.05 keeps the lattice Mach number below 0.1 (CLAUDE.md).
   */
  uLatticeTop?: number;
  nu?: number;
}

export interface WindUnits {
  dx: number;
  /** Seconds per time step. */
  dt: number;
  /** Molecular relaxation time; ~0.5 for air, so LES is mandatory. */
  tau0: number;
  /** Lattice inlet x-velocity per vertical cell (cell centres at (j + 0.5) dx). */
  profile: Float32Array;
  /** Lattice speed corresponding to u10. */
  uLatticeRef: number;
  mach: number;
  /** Physical speed (m/s) of one lattice velocity unit. */
  velocityScale: number;
}

export function windUnits(input: WindUnitsInput): WindUnits {
  const { dx, ny, u10, category } = input;
  const uTopLat = input.uLatticeTop ?? 0.05;
  const nu = input.nu ?? NU_AIR;
  if (!(dx > 0) || !(u10 > 0) || ny < 2) throw new Error('windUnits: dx, u10 must be positive and ny >= 2');
  const uTop = powerLawSpeed((ny - 0.5) * dx, u10, category);
  const velocityScale = uTop / uTopLat; // m/s per lattice unit
  const dt = dx / velocityScale;
  const tau0 = 3 * ((nu * dt) / (dx * dx)) + 0.5;
  const profile = new Float32Array(ny);
  for (let j = 0; j < ny; j++) profile[j] = powerLawSpeed((j + 0.5) * dx, u10, category) / velocityScale;
  const mach = uTopLat / CS;
  if (mach > MAX_MACH + 1e-12) throw new Error(`windUnits: Mach ${mach.toFixed(3)} exceeds ${MAX_MACH}`);
  return { dx, dt, tau0, profile, uLatticeRef: u10 / velocityScale, mach, velocityScale };
}
