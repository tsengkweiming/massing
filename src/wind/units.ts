/**
 * Lattice <-> physical unit conversion for the LBM solvers.
 *
 * All shaders and solver kernels work in lattice units (dx = dt = 1). This is
 * the single place where dx, dt and nu are converted, so the WebGPU and
 * WebGL2 paths cannot drift apart (see CLAUDE.md, "LBM / 單位").
 *
 * Lattice speed of sound: cs^2 = 1/3 for D2Q9 and D3Q19.
 */

export const CS2 = 1 / 3;
export const CS = Math.sqrt(CS2);

/** Kinematic viscosity of air at about 20 degC, m^2/s. */
export const NU_AIR = 1.5e-5;

/** Upper bound on the lattice Mach number we accept (CLAUDE.md: keep < 0.1). */
export const MAX_MACH = 0.1;

export interface PhysicalSetup {
  /** Grid spacing in metres. */
  dx: number;
  /** Reference wind speed in m/s (e.g. inflow at reference height). */
  uRef: number;
  /** Reference length in metres (building width, channel height...) for Re. */
  lRef: number;
  /** Physical kinematic viscosity, m^2/s. Defaults to air. */
  nu?: number;
  /**
   * Lattice velocity that uRef maps to. Smaller is more accurate but needs
   * more time steps. Default 0.05 gives Ma = 0.087.
   */
  uLattice?: number;
}

export interface LatticeUnits {
  dx: number;
  /** Physical seconds per lattice time step. */
  dt: number;
  /** Lattice kinematic viscosity. */
  nuLattice: number;
  /** BGK relaxation time, tau = 3 nu + 0.5. */
  tau: number;
  /** Relaxation rate omega = 1 / tau. */
  omega: number;
  /** Lattice velocity corresponding to uRef. */
  uLattice: number;
  /** Lattice Mach number uLattice / cs. */
  mach: number;
  /** Reynolds number uRef * lRef / nu (same in both unit systems). */
  reynolds: number;
}

/**
 * Derive lattice units from a physical setup.
 *
 * dt follows from fixing the velocity scale: uLattice = uRef * dt / dx.
 * Viscosity then scales as nuLattice = nu * dt / dx^2.
 */
export function toLatticeUnits(setup: PhysicalSetup): LatticeUnits {
  const nu = setup.nu ?? NU_AIR;
  const uLattice = setup.uLattice ?? 0.05;
  if (!(setup.dx > 0) || !(setup.uRef > 0) || !(setup.lRef > 0) || !(nu > 0)) {
    throw new Error('toLatticeUnits: dx, uRef, lRef and nu must be positive');
  }
  const dt = (uLattice * setup.dx) / setup.uRef;
  const nuLattice = (nu * dt) / (setup.dx * setup.dx);
  const tau = 3 * nuLattice + 0.5;
  return {
    dx: setup.dx,
    dt,
    nuLattice,
    tau,
    omega: 1 / tau,
    uLattice,
    mach: uLattice / CS,
    reynolds: (setup.uRef * setup.lRef) / nu,
  };
}

/** Convert a lattice velocity to m/s. */
export function latticeToPhysicalVelocity(uLat: number, units: LatticeUnits): number {
  return (uLat * units.dx) / units.dt;
}

/** Convert m/s to lattice velocity. */
export function physicalToLatticeVelocity(uPhys: number, units: LatticeUnits): number {
  return (uPhys * units.dt) / units.dx;
}

/** Convert a lattice time step count to physical seconds. */
export function stepsToSeconds(steps: number, units: LatticeUnits): number {
  return steps * units.dt;
}

/** tau for a given lattice viscosity. */
export function tauFromNu(nuLattice: number): number {
  return 3 * nuLattice + 0.5;
}

/** Lattice viscosity for a given tau. */
export function nuFromTau(tau: number): number {
  return (tau - 0.5) / 3;
}

/**
 * Sanity checks that catch most "it blew up" cases before running a kernel.
 * Returns human-readable warnings; empty means OK.
 */
export function checkLatticeUnits(units: LatticeUnits): string[] {
  const warnings: string[] = [];
  if (units.mach > MAX_MACH) {
    warnings.push(
      `Mach ${units.mach.toFixed(3)} > ${MAX_MACH}: lower uLattice or accept compressibility error`,
    );
  }
  if (units.tau <= 0.5) {
    warnings.push(`tau ${units.tau} <= 0.5: negative viscosity, unstable`);
  } else if (units.tau < 0.505) {
    warnings.push(`tau ${units.tau.toFixed(4)} is very close to 0.5: BGK is unstable without LES`);
  }
  if (units.tau > 2) {
    warnings.push(`tau ${units.tau.toFixed(3)} > 2: over-relaxed, accuracy degrades`);
  }
  return warnings;
}
