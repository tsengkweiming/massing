/**
 * Kernel parameters shared by every D2Q9 backend (CPU reference, WebGPU,
 * later WebGL2). CLAUDE.md: the GPU shader variants must consume the same
 * TypeScript parameter definition so they cannot drift apart.
 *
 * The packed layout matches `struct Params` in shaders/d2q9.wgsl:
 *
 *   offset  type  field
 *        0  u32   nx
 *        4  u32   ny
 *        8  u32   flags       (bit 0 periodicX, bit 1 periodicY, bit 2 inlet)
 *       12  u32   padding
 *       16  f32   omega       (1 / tau)
 *       20  f32   forceX
 *       24  f32   forceY
 *       28  f32   inletUx
 *       32  f32   inletUy
 *       36  f32   padding x3
 *       48  end
 */

import type { D2Q9Options } from './d2q9';

export const D2Q9_FLAG_PERIODIC_X = 1;
export const D2Q9_FLAG_PERIODIC_Y = 2;
export const D2Q9_FLAG_INLET = 4;

export const D2Q9_PARAMS_BYTES = 48;

/** Compute workgroup edge for the 2D collide / stream kernels. */
export const D2Q9_WORKGROUP_2D = 8;
/** Compute workgroup size for the 1D boundary kernel (one thread per row). */
export const D2Q9_WORKGROUP_1D = 64;

export interface D2Q9KernelParams {
  nx: number;
  ny: number;
  omega: number;
  forceX: number;
  forceY: number;
  periodicX: boolean;
  periodicY: boolean;
  inletVelocity: [number, number] | null;
}

export function kernelParamsFromOptions(opts: D2Q9Options): D2Q9KernelParams {
  if (opts.inletVelocity && opts.periodicX) {
    throw new Error('D2Q9: inletVelocity requires periodicX = false');
  }
  if (!(opts.tau > 0.5)) throw new Error('D2Q9: tau must be > 0.5');
  if (!Number.isInteger(opts.nx) || !Number.isInteger(opts.ny) || opts.nx < 3 || opts.ny < 1) {
    throw new Error('D2Q9: nx must be >= 3 and ny >= 1 (integers)');
  }
  return {
    nx: opts.nx,
    ny: opts.ny,
    omega: 1 / opts.tau,
    forceX: opts.force?.[0] ?? 0,
    forceY: opts.force?.[1] ?? 0,
    periodicX: opts.periodicX ?? false,
    periodicY: opts.periodicY ?? false,
    inletVelocity: opts.inletVelocity ?? null,
  };
}

export function packFlags(p: Pick<D2Q9KernelParams, 'periodicX' | 'periodicY' | 'inletVelocity'>): number {
  return (
    (p.periodicX ? D2Q9_FLAG_PERIODIC_X : 0) |
    (p.periodicY ? D2Q9_FLAG_PERIODIC_Y : 0) |
    (p.inletVelocity ? D2Q9_FLAG_INLET : 0)
  );
}

/** Pack parameters into the uniform buffer layout described above. */
export function packD2Q9Params(p: D2Q9KernelParams, target?: ArrayBuffer): ArrayBuffer {
  const buf = target ?? new ArrayBuffer(D2Q9_PARAMS_BYTES);
  if (buf.byteLength < D2Q9_PARAMS_BYTES) {
    throw new Error(`packD2Q9Params: target needs ${D2Q9_PARAMS_BYTES} bytes`);
  }
  const u32 = new Uint32Array(buf, 0, 4);
  const f32 = new Float32Array(buf, 16, 8);
  u32[0] = p.nx;
  u32[1] = p.ny;
  u32[2] = packFlags(p);
  u32[3] = 0;
  f32[0] = p.omega;
  f32[1] = p.forceX;
  f32[2] = p.forceY;
  f32[3] = p.inletVelocity?.[0] ?? 0;
  f32[4] = p.inletVelocity?.[1] ?? 0;
  f32[5] = 0;
  f32[6] = 0;
  f32[7] = 0;
  return buf;
}
