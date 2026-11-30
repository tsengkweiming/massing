/**
 * Population buffer layouts.
 *
 * CPU reference: array-of-structs, f[c * Q + i] (all 9 directions of a cell
 * adjacent; friendly to the scalar collide loop).
 * GPU kernels: struct-of-arrays, f[i * n + c] (adjacent threads read adjacent
 * addresses for each direction; coalesced).
 */

import { Q } from './d2q9';

export function aosToSoa(
  aos: Float32Array,
  cellCount: number,
  out?: Float32Array<ArrayBuffer>,
): Float32Array<ArrayBuffer> {
  if (aos.length !== cellCount * Q) throw new Error('aosToSoa: length mismatch');
  const soa = out ?? new Float32Array(cellCount * Q);
  for (let c = 0; c < cellCount; c++) {
    for (let i = 0; i < Q; i++) soa[i * cellCount + c] = aos[c * Q + i];
  }
  return soa;
}

export function soaToAos(
  soa: Float32Array,
  cellCount: number,
  out?: Float32Array<ArrayBuffer>,
): Float32Array<ArrayBuffer> {
  if (soa.length !== cellCount * Q) throw new Error('soaToAos: length mismatch');
  const aos = out ?? new Float32Array(cellCount * Q);
  for (let c = 0; c < cellCount; c++) {
    for (let i = 0; i < Q; i++) aos[c * Q + i] = soa[i * cellCount + c];
  }
  return aos;
}

/** Largest absolute difference between two arrays of equal length. */
export function maxAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) throw new Error('maxAbsDiff: length mismatch');
  let m = 0;
  for (let k = 0; k < a.length; k++) {
    const d = Math.abs(a[k] - b[k]);
    if (d > m || Number.isNaN(d)) m = Number.isNaN(d) ? Infinity : d;
  }
  return m;
}
