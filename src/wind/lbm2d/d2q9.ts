/**
 * D2Q9 lattice Boltzmann reference solver (CPU, TypeScript).
 *
 * Purpose: establish that the maths is right before anything goes on the GPU
 * (CLAUDE.md: "先做 2D D2Q9，用 Poiseuille 流與圓柱繞流驗證"). Every GPU pass
 * will be checked against this implementation, so it favours clarity over
 * speed. Everything is in lattice units (dx = dt = 1); see ../units.ts.
 *
 * Scheme
 * - BGK single-relaxation-time collision.
 * - Guo forcing (Guo, Zheng & Shi 2002) for body forces, second-order accurate.
 * - Pull streaming into a second buffer (ping-pong).
 * - Half-way bounce-back on cells flagged solid (walls sit half a cell outside
 *   the last fluid node).
 * - Optional periodic wrap in x and/or y.
 * - Equilibrium velocity inlet on the west edge and equilibrium pressure
 *   outlet on the east edge (both optional, see applyInletOutlet).
 *
 * Velocity set, indexed as in most GPU implementations:
 *
 *      6   2   5
 *        \ | /
 *      3 - 0 - 1
 *        / | \
 *      7   4   8
 */

import { CS2 } from '../units';

export const Q = 9;

/** Discrete velocities c_i. */
export const CX = new Int8Array([0, 1, 0, -1, 0, 1, -1, -1, 1]);
export const CY = new Int8Array([0, 0, 1, 0, -1, 1, 1, -1, -1]);
/** Lattice weights w_i. */
export const W = new Float64Array([
  4 / 9,
  1 / 9,
  1 / 9,
  1 / 9,
  1 / 9,
  1 / 36,
  1 / 36,
  1 / 36,
  1 / 36,
]);
/** Index of the opposite direction, used by bounce-back. */
export const OPP = new Uint8Array([0, 3, 4, 1, 2, 7, 8, 5, 6]);

export const FLUID = 0;
export const SOLID = 1;

export interface D2Q9Options {
  nx: number;
  ny: number;
  /** BGK relaxation time. tau = 3 nu + 0.5. */
  tau: number;
  /** Uniform body force per unit density (lattice units). */
  force?: [number, number];
  periodicX?: boolean;
  periodicY?: boolean;
  /**
   * If set, the west column (x = 0) is a velocity inlet with this velocity
   * and the east column (x = nx-1) is a pressure outlet at rho = 1.
   * Requires periodicX = false.
   */
  inletVelocity?: [number, number];
}

/**
 * Equilibrium distribution for a single direction.
 * f_i^eq = w_i rho (1 + c.u/cs^2 + (c.u)^2/(2cs^4) - u.u/(2cs^2))
 */
export function equilibrium(i: number, rho: number, ux: number, uy: number): number {
  const cu = CX[i] * ux + CY[i] * uy;
  const uu = ux * ux + uy * uy;
  return W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * uu);
}

export class D2Q9 {
  readonly nx: number;
  readonly ny: number;
  readonly tau: number;
  readonly omega: number;
  readonly forceX: number;
  readonly forceY: number;
  readonly periodicX: boolean;
  readonly periodicY: boolean;
  readonly inlet: [number, number] | null;

  /** Current populations, layout f[(y*nx + x)*Q + i]. */
  f: Float32Array;
  /** Scratch buffer for streaming. */
  private fNext: Float32Array;
  /** Cell types, FLUID or SOLID. */
  readonly cellType: Uint8Array;

  /** Macroscopic fields, updated by collide(). */
  readonly rho: Float32Array;
  readonly ux: Float32Array;
  readonly uy: Float32Array;

  private stepCount = 0;
  /** Scratch equilibrium values for one cell (avoids per-cell allocation). */
  private readonly feq = new Float64Array(Q);
  /** Linear index offset of the upstream neighbour for each direction. */
  private readonly srcOffset: Int32Array;

  constructor(opts: D2Q9Options) {
    if (opts.inletVelocity && opts.periodicX) {
      throw new Error('D2Q9: inletVelocity requires periodicX = false');
    }
    if (opts.tau <= 0.5) throw new Error('D2Q9: tau must be > 0.5');
    this.nx = opts.nx;
    this.ny = opts.ny;
    this.tau = opts.tau;
    this.omega = 1 / opts.tau;
    this.forceX = opts.force?.[0] ?? 0;
    this.forceY = opts.force?.[1] ?? 0;
    this.periodicX = opts.periodicX ?? false;
    this.periodicY = opts.periodicY ?? false;
    this.inlet = opts.inletVelocity ?? null;

    this.srcOffset = new Int32Array(Q);
    for (let i = 0; i < Q; i++) this.srcOffset[i] = CY[i] * this.nx + CX[i];

    const n = this.nx * this.ny;
    this.f = new Float32Array(n * Q);
    this.fNext = new Float32Array(n * Q);
    this.cellType = new Uint8Array(n);
    this.rho = new Float32Array(n);
    this.ux = new Float32Array(n);
    this.uy = new Float32Array(n);
    this.initialize(1, 0, 0);
  }

  get steps(): number {
    return this.stepCount;
  }

  idx(x: number, y: number): number {
    return y * this.nx + x;
  }

  /** Set every cell to equilibrium at (rho, ux, uy). */
  initialize(rho: number, ux: number, uy: number): void {
    this.initializeField(() => [rho, ux, uy]);
  }

  /** Set every cell to equilibrium at the (rho, ux, uy) returned for (x, y). */
  initializeField(field: (x: number, y: number) => [number, number, number]): void {
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const c = this.idx(x, y);
        const [rho, ux, uy] = field(x, y);
        for (let i = 0; i < Q; i++) this.f[c * Q + i] = equilibrium(i, rho, ux, uy);
        this.rho[c] = rho;
        this.ux[c] = ux;
        this.uy[c] = uy;
      }
    }
    this.stepCount = 0;
  }

  setSolid(x: number, y: number, solid = true): void {
    this.cellType[this.idx(x, y)] = solid ? SOLID : FLUID;
  }

  isSolid(x: number, y: number): boolean {
    return this.cellType[this.idx(x, y)] === SOLID;
  }

  /** Mark cells inside a circle as solid. */
  addCylinder(cx: number, cy: number, radius: number): void {
    const r2 = radius * radius;
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) this.setSolid(x, y);
      }
    }
  }

  /** Total mass over fluid cells (conserved in closed / periodic domains). */
  totalMass(): number {
    let m = 0;
    const n = this.nx * this.ny;
    for (let c = 0; c < n; c++) {
      if (this.cellType[c] === SOLID) continue;
      for (let i = 0; i < Q; i++) m += this.f[c * Q + i];
    }
    return m;
  }

  /** Advance one time step: collide, stream, apply boundaries. */
  step(): void {
    this.collide();
    this.stream();
    if (this.inlet) this.applyInletOutlet();
    this.stepCount++;
  }

  run(steps: number): void {
    for (let s = 0; s < steps; s++) this.step();
  }

  /**
   * BGK collision with Guo forcing, in place.
   *
   * rho = sum f_i
   * u   = (sum f_i c_i + F/2) / rho
   * f_i <- f_i - omega (f_i - f_i^eq) + (1 - omega/2) F_i
   * F_i = w_i [ (c_i - u)/cs^2 + (c_i.u) c_i / cs^4 ] . F
   */
  collide(): void {
    const { f, omega, forceX, forceY, cellType, feq } = this;
    const n = this.nx * this.ny;
    const hasForce = forceX !== 0 || forceY !== 0;
    const forceScale = 1 - 0.5 * omega;
    const invCs2 = 1 / CS2;
    const invCs4 = invCs2 * invCs2;

    for (let c = 0; c < n; c++) {
      if (cellType[c] === SOLID) continue;
      const o = c * Q;
      const f0 = f[o];
      const f1 = f[o + 1];
      const f2 = f[o + 2];
      const f3 = f[o + 3];
      const f4 = f[o + 4];
      const f5 = f[o + 5];
      const f6 = f[o + 6];
      const f7 = f[o + 7];
      const f8 = f[o + 8];
      const rho = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8;
      const mx = f1 - f3 + f5 - f6 - f7 + f8;
      const my = f2 - f4 + f5 + f6 - f7 - f8;
      // Guo: shift momentum by half the force before computing u.
      const ux = (mx + 0.5 * forceX * rho) / rho;
      const uy = (my + 0.5 * forceY * rho) / rho;
      this.rho[c] = rho;
      this.ux[c] = ux;
      this.uy[c] = uy;

      // Equilibrium, unrolled (same formula as equilibrium()).
      const uu = 1.5 * (ux * ux + uy * uy);
      const w0r = (4 / 9) * rho;
      const w1r = rho / 9;
      const w2r = rho / 36;
      const ux3 = 3 * ux;
      const uy3 = 3 * uy;
      const uxx = 4.5 * ux * ux;
      const uyy = 4.5 * uy * uy;
      const upp = ux + uy; // c = (1,1) / (-1,-1)
      const upm = ux - uy; // c = (1,-1) / (-1,1)
      const uppp = 4.5 * upp * upp;
      const upmm = 4.5 * upm * upm;
      feq[0] = w0r * (1 - uu);
      feq[1] = w1r * (1 + ux3 + uxx - uu);
      feq[3] = w1r * (1 - ux3 + uxx - uu);
      feq[2] = w1r * (1 + uy3 + uyy - uu);
      feq[4] = w1r * (1 - uy3 + uyy - uu);
      feq[5] = w2r * (1 + 3 * upp + uppp - uu);
      feq[7] = w2r * (1 - 3 * upp + uppp - uu);
      feq[8] = w2r * (1 + 3 * upm + upmm - uu);
      feq[6] = w2r * (1 - 3 * upm + upmm - uu);

      if (hasForce) {
        for (let i = 0; i < Q; i++) {
          const cu = CX[i] * ux + CY[i] * uy;
          const Fx = (CX[i] - ux) * invCs2 + cu * CX[i] * invCs4;
          const Fy = (CY[i] - uy) * invCs2 + cu * CY[i] * invCs4;
          // Force per unit volume is rho * force (force is given per unit density).
          const Fi = forceScale * W[i] * (Fx * forceX + Fy * forceY) * rho;
          f[o + i] = f[o + i] - omega * (f[o + i] - feq[i]) + Fi;
        }
      } else {
        for (let i = 0; i < Q; i++) {
          f[o + i] = f[o + i] - omega * (f[o + i] - feq[i]);
        }
      }
    }
  }

  /**
   * Pull streaming with half-way bounce-back.
   * f_next[x][i] = f[x - c_i][i], or f[x][opp(i)] when x - c_i is solid or
   * outside a non-periodic boundary.
   */
  stream(): void {
    const { nx, ny, f, fNext, cellType, periodicX, periodicY, srcOffset } = this;
    for (let y = 0; y < ny; y++) {
      const interiorY = y > 0 && y < ny - 1;
      for (let x = 0; x < nx; x++) {
        const c = y * nx + x;
        const o = c * Q;
        if (cellType[c] === SOLID) {
          // Solid populations are never read; keep them stable for debugging.
          for (let i = 0; i < Q; i++) fNext[o + i] = f[o + i];
          continue;
        }
        if (interiorY && x > 0 && x < nx - 1) {
          // Fast path: all 8 neighbours exist, only the solid check remains.
          for (let i = 0; i < Q; i++) {
            const s = c - srcOffset[i];
            fNext[o + i] = cellType[s] === SOLID ? f[o + OPP[i]] : f[s * Q + i];
          }
          continue;
        }
        for (let i = 0; i < Q; i++) {
          let sx = x - CX[i];
          let sy = y - CY[i];
          let outside = false;
          if (sx < 0 || sx >= nx) {
            if (periodicX) sx = (sx + nx) % nx;
            else outside = true;
          }
          if (sy < 0 || sy >= ny) {
            if (periodicY) sy = (sy + ny) % ny;
            else outside = true;
          }
          if (outside || cellType[sy * nx + sx] === SOLID) {
            // Half-way bounce-back: the population that would have left towards
            // the wall comes back reversed.
            fNext[o + i] = f[o + OPP[i]];
          } else {
            fNext[o + i] = f[(sy * nx + sx) * Q + i];
          }
        }
      }
    }
    this.f = fNext;
    this.fNext = f;
  }

  /**
   * West column: equilibrium velocity inlet. Populations are set to
   * f_eq(rho_neighbour, u_in), so the inlet prescribes velocity while density
   * (pressure) floats with the interior.
   * East column: equilibrium pressure outlet, f_eq(rho = 1, u_neighbour).
   *
   * This velocity-in / pressure-out pair is well posed for the weakly
   * compressible LBM and does not reflect pressure waves the way a Zou-He
   * inlet plus zero-gradient outlet does. We tried Zou-He first: at tau = 0.53
   * the cylinder case blew up at the inlet once the wake reached the outlet.
   * Equilibrium boundaries are first-order accurate at the boundary, which is
   * acceptable for an inflow far upstream of the geometry of interest.
   */
  private applyInletOutlet(): void {
    const { nx, ny, f, cellType } = this;
    const inlet = this.inlet;
    if (!inlet) return;
    const [uxIn, uyIn] = inlet;
    for (let y = 0; y < ny; y++) {
      const c = y * nx;
      if (cellType[c] === FLUID && cellType[c + 1] === FLUID) {
        const o = c * Q;
        const on = (c + 1) * Q;
        let rho = 0;
        for (let i = 0; i < Q; i++) rho += f[on + i];
        for (let i = 0; i < Q; i++) f[o + i] = equilibrium(i, rho, uxIn, uyIn);
      }
      const ce = c + nx - 1;
      if (cellType[ce] === FLUID && cellType[ce - 1] === FLUID) {
        const oe = ce * Q;
        const on = (ce - 1) * Q;
        let rho = 0;
        let mx = 0;
        let my = 0;
        for (let i = 0; i < Q; i++) {
          rho += f[on + i];
          mx += f[on + i] * CX[i];
          my += f[on + i] * CY[i];
        }
        const ux = mx / rho;
        const uy = my / rho;
        for (let i = 0; i < Q; i++) f[oe + i] = equilibrium(i, 1, ux, uy);
      }
    }
  }

  /** Vorticity (dv/dx - du/dy) at a cell by central differences; 0 at edges/solids. */
  vorticity(x: number, y: number): number {
    if (x < 1 || y < 1 || x >= this.nx - 1 || y >= this.ny - 1) return 0;
    if (this.isSolid(x, y)) return 0;
    const dvdx = 0.5 * (this.uy[this.idx(x + 1, y)] - this.uy[this.idx(x - 1, y)]);
    const dudy = 0.5 * (this.ux[this.idx(x, y + 1)] - this.ux[this.idx(x, y - 1)]);
    return dvdx - dudy;
  }
}

/**
 * Analytic Poiseuille profile for a channel driven by body force g along x,
 * with half-way bounce-back walls. Fluid rows run from yFluid0 to yFluid1
 * inclusive, so the walls sit at yFluid0 - 0.5 and yFluid1 + 0.5.
 */
export function poiseuilleProfile(
  y: number,
  g: number,
  nu: number,
  yFluid0: number,
  yFluid1: number,
): number {
  const yw0 = yFluid0 - 0.5;
  const yw1 = yFluid1 + 0.5;
  return (g / (2 * nu)) * (y - yw0) * (yw1 - y);
}
