/**
 * D3Q19 kernel parameters shared by the CPU reference and the WGSL kernels.
 * Packed layout matches `struct Params` in shaders/d3q19.wgsl (80 bytes):
 *
 *   0  nx  ny  nz  n                      u32 x4
 *  16  face0 .. face3                      u32 x4   (x-, x+, y-, y+)
 *  32  face4 face5 flags rowThreads        u32 x4   (z-, z+, bit0 regularized, bit1 force)
 *  48  tau0 csSq forceX forceY             f32 x4
 *  64  forceZ sliceY0(u32) sliceW accumulate(u32)
 */

import { type D3Q19Options, type FaceBCs, validateOptions } from './d3q19';

export const D3Q19_PARAMS_BYTES = 80;
export const D3Q19_WORKGROUP = 128;
export const FLAG_REGULARIZED = 1;
export const FLAG_FORCE = 2;

export interface D3Q19KernelParams {
  nx: number;
  ny: number;
  nz: number;
  faces: FaceBCs;
  tau0: number;
  /** Smagorinsky constant squared (Cs^2). */
  csSq: number;
  regularized: boolean;
  force: [number, number, number];
}

export function kernelParams3d(opts: D3Q19Options): D3Q19KernelParams {
  validateOptions(opts);
  const cs = opts.smagorinsky ?? 0;
  return {
    nx: opts.nx,
    ny: opts.ny,
    nz: opts.nz,
    faces: [...opts.faces],
    tau0: opts.tau,
    csSq: cs * cs,
    regularized: opts.regularized ?? false,
    force: opts.force ?? [0, 0, 0],
  };
}

/** 2D dispatch over `count` threads so no dimension exceeds the 65535 workgroup limit. */
export function dispatchGrid(count: number, workgroup = D3Q19_WORKGROUP, maxPerDim = 65535): { x: number; y: number; rowThreads: number } {
  const groups = Math.max(1, Math.ceil(count / workgroup));
  const x = Math.min(groups, maxPerDim);
  const y = Math.ceil(groups / x);
  return { x, y, rowThreads: x * workgroup };
}

export interface SliceParams {
  y0: number;
  /** Interpolation weight toward y0 + 1. */
  w: number;
  accumulate: boolean;
}

export function packParams3d(p: D3Q19KernelParams, rowThreads: number, slice: SliceParams = { y0: 0, w: 0, accumulate: false }, target?: ArrayBuffer): ArrayBuffer {
  const buf = target ?? new ArrayBuffer(D3Q19_PARAMS_BYTES);
  const u = new Uint32Array(buf);
  const f = new Float32Array(buf);
  u[0] = p.nx;
  u[1] = p.ny;
  u[2] = p.nz;
  u[3] = p.nx * p.ny * p.nz;
  for (let k = 0; k < 6; k++) u[4 + k] = p.faces[k];
  u[10] = (p.regularized ? FLAG_REGULARIZED : 0) | (p.force.some((v) => v !== 0) ? FLAG_FORCE : 0);
  u[11] = rowThreads;
  f[12] = p.tau0;
  f[13] = p.csSq;
  f[14] = p.force[0];
  f[15] = p.force[1];
  f[16] = p.force[2];
  u[17] = slice.y0;
  f[18] = slice.w;
  u[19] = slice.accumulate ? 1 : 0;
  return buf;
}

/**
 * Pedestrian-level slice: the layer index below `height` and the linear
 * weight toward the next layer, for cell centres at (j + 0.5) dx.
 */
export function sliceForHeight(height: number, dx: number, ny: number): { y0: number; w: number } {
  const t = height / dx - 0.5;
  if (t <= 0) return { y0: 0, w: 0 };
  const y0 = Math.min(ny - 2, Math.floor(t));
  return { y0, w: Math.min(1, t - y0) };
}
