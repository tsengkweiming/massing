/** GPU vs CPU shadow hours, run from the `?verify` page. */

import type { VerifyResult } from '@/wind/lbm2d/gpu-verify';
import { gridAround, shadowHoursCpu } from './shadow-hours';
import { shadowHoursGpu } from './shadow-gpu';
import { solarSamples } from './solar';

function box(x0: number, x1: number, z0: number, z1: number, h: number): Float32Array {
  const p = [
    [x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1],
    [x0, h, z0], [x1, h, z0], [x1, h, z1], [x0, h, z1],
  ];
  const q = (a: number, b: number, c: number, d: number) => [...p[a], ...p[b], ...p[c], ...p[a], ...p[c], ...p[d]];
  return new Float32Array([...q(0, 1, 2, 3), ...q(4, 7, 6, 5), ...q(0, 4, 5, 1), ...q(1, 5, 6, 2), ...q(2, 6, 7, 3), ...q(3, 7, 4, 0)]);
}

export async function verifyShadowGpu(device: GPUDevice): Promise<VerifyResult[]> {
  // Two blocks, one rotated by construction order, on the 35.7N winter solstice.
  const tris = new Float32Array([...box(-5, 5, -5, 5, 12), ...box(12, 20, -8, 0, 20)]);
  const grid = gridAround(-5, -8, 20, 5, 60, 1, 1.5);
  const suns = solarSamples(35.68, -23.44, 8, 16, 10);
  const cpu = shadowHoursCpu(tris, grid, suns, 1 / 6);
  const t0 = performance.now();
  const gpu = await shadowHoursGpu(device, tris, grid, suns, 1 / 6);
  const ms = performance.now() - t0;
  let maxDiff = 0;
  let mismatched = 0;
  for (let k = 0; k < cpu.length; k++) {
    const d = Math.abs(cpu[k] - gpu[k]);
    if (d > 1e-6) mismatched++;
    maxDiff = Math.max(maxDiff, d);
  }
  const share = mismatched / cpu.length;
  // Rays grazing an edge may flip between f64 (CPU) and f32 (GPU): allow one sample on <0.5% of points.
  const pass = maxDiff <= 1 / 6 + 1e-6 && share < 0.005;
  return [
    {
      name: `shadow hours GPU vs CPU (${cpu.length.toLocaleString('en-US')} points, 48 suns, ${tris.length / 9} triangles, ${ms.toFixed(0)} ms)`,
      error: share,
      tolerance: 0.005,
      pass,
      detail: `share of points that differ; largest difference ${maxDiff.toFixed(3)} h (one sample = 0.167 h)`,
    },
  ];
}
