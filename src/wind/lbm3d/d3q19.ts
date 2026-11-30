/**
 * D3Q19 lattice Boltzmann reference solver (CPU, TypeScript).
 *
 * The ground truth for the WebGPU kernels in shaders/d3q19.wgsl: every GPU
 * pass is compared against the matching method here (CLAUDE.md: each compute
 * pass must be testable on its own against a CPU reference). Lattice units
 * throughout (dx = dt = 1); see ../units.ts and ../inflow.ts for conversion.
 *
 * Axes: x streamwise, y up, z lateral. Cell index c = x + nx * (y + ny * z).
 * Populations are struct-of-arrays, f[i * n + c], the same layout as the GPU.
 *
 * Collision
 * - BGK, optionally regularized: the non-equilibrium part is projected onto
 *   its first- and second-order Hermite moments before relaxing (Latt &
 *   Chopard 2006), which removes the ghost modes that make plain BGK blow up
 *   near tau = 0.5. The first-order part is the Guo half-force shift; dropping
 *   it under-applies a body force (found by the Poiseuille test).
 * - Smagorinsky LES (Hou et al. 1996): the local relaxation time is solved
 *   from the non-equilibrium momentum flux, nu_t = (Cs dx)^2 |S|.
 * - Guo forcing for a uniform body force (validation cases only).
 *
 * Boundaries, per face: periodic, no-slip (half-way bounce-back), free-slip
 * (half-way specular reflection), or open (x faces only: equilibrium velocity
 * inlet at x = 0, equilibrium pressure outlet at x = nx - 1). Solid cells use
 * half-way bounce-back.
 */

import { CS2 } from '../units';

export const Q = 19;

// Rest, 6 faces, 12 edges; opposite directions are adjacent (1<->2, 3<->4, ...).
export const CX = new Int8Array([0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 0, 0, 1, -1, 1, -1, 0, 0]);
export const CY = new Int8Array([0, 0, 0, 1, -1, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 1, -1]);
export const CZ = new Int8Array([0, 0, 0, 0, 0, 1, -1, 0, 0, 1, -1, 1, -1, 0, 0, -1, 1, -1, 1]);
export const W = new Float64Array([
  1 / 3,
  1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 18,
  1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36,
]);

function findDir(cx: number, cy: number, cz: number): number {
  for (let i = 0; i < Q; i++) if (CX[i] === cx && CY[i] === cy && CZ[i] === cz) return i;
  throw new Error('no such direction');
}

export const OPP = Uint8Array.from({ length: Q }, (_, i) => findDir(-CX[i], -CY[i], -CZ[i]));
/** Direction with the component along an axis flipped (specular reflection). */
export const MIRROR_X = Uint8Array.from({ length: Q }, (_, i) => findDir(-CX[i], CY[i], CZ[i]));
export const MIRROR_Y = Uint8Array.from({ length: Q }, (_, i) => findDir(CX[i], -CY[i], CZ[i]));
export const MIRROR_Z = Uint8Array.from({ length: Q }, (_, i) => findDir(CX[i], CY[i], -CZ[i]));

export const FLUID = 0;
export const SOLID = 1;

/** Face boundary codes, shared with the WGSL kernels. */
export const BC_PERIODIC = 0;
export const BC_NOSLIP = 1;
export const BC_FREESLIP = 2;
export const BC_OPEN = 3;
export type FaceBC = typeof BC_PERIODIC | typeof BC_NOSLIP | typeof BC_FREESLIP | typeof BC_OPEN;

/** Faces in order x-, x+, y-, y+, z-, z+. */
export type FaceBCs = [FaceBC, FaceBC, FaceBC, FaceBC, FaceBC, FaceBC];

export interface D3Q19Options {
  nx: number;
  ny: number;
  nz: number;
  /** Molecular relaxation time tau0 = 3 nu + 0.5. */
  tau: number;
  faces: FaceBCs;
  /** Smagorinsky constant Cs; 0 disables LES. */
  smagorinsky?: number;
  /** Regularized collision (recommended for tau close to 0.5). */
  regularized?: boolean;
  /** Uniform body force per unit density. */
  force?: [number, number, number];
  /**
   * Inlet x-velocity for each y index (length ny). Required when the x faces
   * are open. Lateral and vertical inlet velocity are zero.
   */
  inletProfile?: Float32Array;
}

/** f_i^eq = w_i rho (1 + 3 c.u + 4.5 (c.u)^2 - 1.5 u.u) */
export function equilibrium(i: number, rho: number, ux: number, uy: number, uz: number): number {
  const cu = CX[i] * ux + CY[i] * uy + CZ[i] * uz;
  const uu = ux * ux + uy * uy + uz * uz;
  return W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * uu);
}

/**
 * Smagorinsky relaxation time from the non-equilibrium momentum flux.
 *
 * With Pi_neq = -2 rho cs^2 tau S and nu_t = Cs^2 |S|, |S| = sqrt(2 S:S),
 * tau = tau0 + 3 nu_t has the closed form
 *   tau = (tau0 + sqrt(tau0^2 + 18 sqrt(2) Cs^2 sqrt(Pi:Pi) / rho)) / 2.
 */
export function smagorinskyTau(tau0: number, piNorm: number, rho: number, cs: number): number {
  if (cs <= 0) return tau0;
  return 0.5 * (tau0 + Math.sqrt(tau0 * tau0 + (18 * Math.SQRT2 * cs * cs * piNorm) / rho));
}

const INV_CS2 = 1 / CS2;

export class D3Q19 {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly n: number;
  readonly tau0: number;
  readonly faces: FaceBCs;
  readonly cs: number;
  readonly regularized: boolean;
  readonly force: [number, number, number];
  readonly inletProfile: Float32Array | null;

  f: Float32Array;
  private fNext: Float32Array;
  readonly cellType: Uint8Array;
  readonly rho: Float32Array;
  readonly ux: Float32Array;
  readonly uy: Float32Array;
  readonly uz: Float32Array;
  private stepCount = 0;
  private readonly feq = new Float64Array(Q);
  /** Linear index offset of the neighbour along each velocity. */
  private readonly offsets: Int32Array;

  constructor(opts: D3Q19Options) {
    validateOptions(opts);
    this.nx = opts.nx;
    this.ny = opts.ny;
    this.nz = opts.nz;
    this.n = opts.nx * opts.ny * opts.nz;
    this.tau0 = opts.tau;
    this.faces = [...opts.faces];
    this.cs = opts.smagorinsky ?? 0;
    this.regularized = opts.regularized ?? false;
    this.force = opts.force ?? [0, 0, 0];
    this.inletProfile = opts.inletProfile ?? null;
    this.offsets = Int32Array.from({ length: Q }, (_, i) => CX[i] + this.nx * (CY[i] + this.ny * CZ[i]));
    this.f = new Float32Array(this.n * Q);
    this.fNext = new Float32Array(this.n * Q);
    this.cellType = new Uint8Array(this.n);
    this.rho = new Float32Array(this.n);
    this.ux = new Float32Array(this.n);
    this.uy = new Float32Array(this.n);
    this.uz = new Float32Array(this.n);
    this.initialize(() => [1, 0, 0, 0]);
  }

  get steps(): number {
    return this.stepCount;
  }

  idx(x: number, y: number, z: number): number {
    return x + this.nx * (y + this.ny * z);
  }

  initialize(field: (x: number, y: number, z: number) => [number, number, number, number]): void {
    const { nx, ny, nz, n, f } = this;
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const c = this.idx(x, y, z);
          const [rho, ux, uy, uz] = field(x, y, z);
          for (let i = 0; i < Q; i++) f[i * n + c] = equilibrium(i, rho, ux, uy, uz);
          this.rho[c] = rho;
          this.ux[c] = ux;
          this.uy[c] = uy;
          this.uz[c] = uz;
        }
      }
    }
    this.stepCount = 0;
  }

  setSolid(x: number, y: number, z: number, solid = true): void {
    this.cellType[this.idx(x, y, z)] = solid ? SOLID : FLUID;
  }

  addBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) this.setSolid(x, y, z);
  }

  totalMass(): number {
    let m = 0;
    for (let c = 0; c < this.n; c++) {
      if (this.cellType[c] === SOLID) continue;
      for (let i = 0; i < Q; i++) m += this.f[i * this.n + c];
    }
    return m;
  }

  step(): void {
    this.collide();
    this.stream();
    this.applyBoundaries();
    this.stepCount++;
  }

  run(steps: number): void {
    for (let s = 0; s < steps; s++) this.step();
  }

  /** Collision in place; also writes rho and u (pre-collision, Guo-shifted). */
  collide(): void {
    const { f, n, feq, cellType, tau0, cs, regularized } = this;
    const [Fx, Fy, Fz] = this.force;
    const hasForce = Fx !== 0 || Fy !== 0 || Fz !== 0;
    for (let c = 0; c < n; c++) {
      if (cellType[c] === SOLID) continue;
      let rho = 0;
      let mx = 0;
      let my = 0;
      let mz = 0;
      for (let i = 0; i < Q; i++) {
        const fi = f[i * n + c];
        rho += fi;
        mx += fi * CX[i];
        my += fi * CY[i];
        mz += fi * CZ[i];
      }
      const ux = (mx + 0.5 * Fx * rho) / rho;
      const uy = (my + 0.5 * Fy * rho) / rho;
      const uz = (mz + 0.5 * Fz * rho) / rho;
      this.rho[c] = rho;
      this.ux[c] = ux;
      this.uy[c] = uy;
      this.uz[c] = uz;

      // Non-equilibrium momentum flux Pi_ab = sum c_a c_b (f - feq).
      let pxx = 0, pyy = 0, pzz = 0, pxy = 0, pxz = 0, pyz = 0;
      // First-order non-equilibrium moment j = m - rho u = -rho F / 2 (Guo).
      const jx = mx - rho * ux;
      const jy = my - rho * uy;
      const jz = mz - rho * uz;
      for (let i = 0; i < Q; i++) {
        const e = equilibrium(i, rho, ux, uy, uz);
        feq[i] = e;
        const d = f[i * n + c] - e;
        pxx += CX[i] * CX[i] * d;
        pyy += CY[i] * CY[i] * d;
        pzz += CZ[i] * CZ[i] * d;
        pxy += CX[i] * CY[i] * d;
        pxz += CX[i] * CZ[i] * d;
        pyz += CY[i] * CZ[i] * d;
      }
      const piNorm = Math.sqrt(pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pxz * pxz + pyz * pyz));
      const tau = smagorinskyTau(tau0, piNorm, rho, cs);
      const omega = 1 / tau;
      const forceScale = 1 - 0.5 * omega;

      for (let i = 0; i < Q; i++) {
        let post: number;
        if (regularized) {
          // f_neq,reg = w_i / (2 cs^4) (c_a c_b - cs^2 delta_ab) Pi_ab
          const cx = CX[i], cy = CY[i], cz = CZ[i];
          const qPi =
            (cx * cx - CS2) * pxx + (cy * cy - CS2) * pyy + (cz * cz - CS2) * pzz +
            2 * (cx * cy * pxy + cx * cz * pxz + cy * cz * pyz);
          const cj = cx * jx + cy * jy + cz * jz;
          post = feq[i] + (1 - omega) * W[i] * (3 * cj + 4.5 * qPi);
        } else {
          post = f[i * n + c] - omega * (f[i * n + c] - feq[i]);
        }
        if (hasForce) {
          const cu = CX[i] * ux + CY[i] * uy + CZ[i] * uz;
          const gx = (CX[i] - ux) * INV_CS2 + cu * CX[i] * INV_CS2 * INV_CS2;
          const gy = (CY[i] - uy) * INV_CS2 + cu * CY[i] * INV_CS2 * INV_CS2;
          const gz = (CZ[i] - uz) * INV_CS2 + cu * CZ[i] * INV_CS2 * INV_CS2;
          post += forceScale * W[i] * (gx * Fx + gy * Fy + gz * Fz) * rho;
        }
        f[i * n + c] = post;
      }
    }
  }

  /**
   * Pull streaming with boundary handling (see the file header). Exposed for
   * per-pass GPU comparison.
   */
  stream(): void {
    const { nx, ny, nz, n, f, fNext, cellType, faces } = this;
    const dims = [nx, ny, nz];
    const offset = this.offsets;
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const c = x + nx * (y + ny * z);
          if (cellType[c] === SOLID) {
            for (let i = 0; i < Q; i++) fNext[i * n + c] = f[i * n + c];
            continue;
          }
          if (x > 0 && x < nx - 1 && y > 0 && y < ny - 1 && z > 0 && z < nz - 1) {
            // Interior: all neighbours exist, only solids need bounce-back.
            for (let i = 0; i < Q; i++) {
              const sc = c - offset[i];
              fNext[i * n + c] = cellType[sc] === SOLID ? f[OPP[i] * n + c] : f[i * n + sc];
            }
            continue;
          }
          for (let i = 0; i < Q; i++) {
            fNext[i * n + c] = this.pull(i, x, y, z, c, dims, faces, cellType);
          }
        }
      }
    }
    this.f = fNext;
    this.fNext = f;
  }

  private pull(
    i: number,
    x: number,
    y: number,
    z: number,
    c: number,
    dims: number[],
    faces: FaceBCs,
    cellType: Uint8Array,
  ): number {
    const { f, n } = this;
    const p = [x, y, z];
    const ci = [CX[i], CY[i], CZ[i]];
    const s = [x - ci[0], y - ci[1], z - ci[2]];
    let noslip = false;
    let open = false;
    const reflect = [false, false, false];
    for (let a = 0; a < 3; a++) {
      if (s[a] >= 0 && s[a] < dims[a]) continue;
      const face = faces[2 * a + (s[a] < 0 ? 0 : 1)];
      if (face === BC_PERIODIC) s[a] = (s[a] + dims[a]) % dims[a];
      else if (face === BC_NOSLIP) noslip = true;
      else if (face === BC_OPEN) open = true;
      else reflect[a] = true;
    }
    if (noslip) return f[OPP[i] * n + c];
    if (open) return f[i * n + c]; // overwritten by applyBoundaries()
    if (reflect[0] || reflect[1] || reflect[2]) {
      // Half-way specular reflection: the population left a neighbour along
      // the wall-parallel axes with the normal component(s) flipped.
      let j = i;
      if (reflect[0]) j = MIRROR_X[j];
      if (reflect[1]) j = MIRROR_Y[j];
      if (reflect[2]) j = MIRROR_Z[j];
      for (let a = 0; a < 3; a++) if (reflect[a]) s[a] = p[a];
      // Wall-parallel source may itself be outside (periodic was already wrapped) or solid.
      let ok = true;
      for (let a = 0; a < 3; a++) if (s[a] < 0 || s[a] >= dims[a]) ok = false;
      const sc = ok ? s[0] + dims[0] * (s[1] + dims[1] * s[2]) : -1;
      if (!ok || cellType[sc] === SOLID) return f[j * n + c];
      return f[j * n + sc];
    }
    const sc = s[0] + dims[0] * (s[1] + dims[1] * s[2]);
    if (cellType[sc] === SOLID) return f[OPP[i] * n + c];
    return f[i * n + sc];
  }

  /**
   * Open x faces: equilibrium velocity inlet at x = 0 (density from x = 1,
   * velocity from inletProfile[y]) and equilibrium pressure outlet at
   * x = nx - 1 (rho = 1, velocity from x = nx - 2). Same scheme as the 2D
   * solver, which was the stable choice there (docs/benchmarks.md).
   */
  applyBoundaries(): void {
    const { nx, ny, nz, n, f, cellType, faces } = this;
    if (faces[0] !== BC_OPEN && faces[1] !== BC_OPEN) return;
    const profile = this.inletProfile;
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny; y++) {
        if (faces[0] === BC_OPEN && profile) {
          const c = this.idx(0, y, z);
          const cn = c + 1;
          if (cellType[c] === FLUID && cellType[cn] === FLUID) {
            let rho = 0;
            for (let i = 0; i < Q; i++) rho += f[i * n + cn];
            for (let i = 0; i < Q; i++) f[i * n + c] = equilibrium(i, rho, profile[y], 0, 0);
          }
        }
        if (faces[1] === BC_OPEN) {
          const c = this.idx(nx - 1, y, z);
          const cn = c - 1;
          if (cellType[c] === FLUID && cellType[cn] === FLUID) {
            let rho = 0, mx = 0, my = 0, mz = 0;
            for (let i = 0; i < Q; i++) {
              const v = f[i * n + cn];
              rho += v;
              mx += v * CX[i];
              my += v * CY[i];
              mz += v * CZ[i];
            }
            for (let i = 0; i < Q; i++) f[i * n + c] = equilibrium(i, 1, mx / rho, my / rho, mz / rho);
          }
        }
      }
    }
  }
}

export function validateOptions(opts: D3Q19Options): void {
  const { nx, ny, nz, faces } = opts;
  for (const v of [nx, ny, nz]) if (!Number.isInteger(v) || v < 3) throw new Error('D3Q19: grid dims must be integers >= 3');
  if (!(opts.tau > 0.5)) throw new Error('D3Q19: tau must be > 0.5');
  for (let a = 0; a < 3; a++) {
    const lo = faces[2 * a];
    const hi = faces[2 * a + 1];
    if ((lo === BC_PERIODIC) !== (hi === BC_PERIODIC)) throw new Error('D3Q19: periodic faces must come in pairs');
    if (a > 0 && (lo === BC_OPEN || hi === BC_OPEN)) throw new Error('D3Q19: open faces are only supported on x');
  }
  if (faces[0] === BC_OPEN) {
    if (!opts.inletProfile || opts.inletProfile.length !== ny) throw new Error('D3Q19: open x- face needs inletProfile of length ny');
  }
}

/** Analytic plane Poiseuille profile between no-slip walls at y = -0.5 and y = ny - 0.5. */
export function planePoiseuille(y: number, g: number, nu: number, ny: number): number {
  const h0 = -0.5;
  const h1 = ny - 0.5;
  return (g / (2 * nu)) * (y - h0) * (h1 - y);
}
