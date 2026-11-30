/**
 * One WebGPU device for the wind solvers, with the storage limits raised to
 * what the adapter allows. The WebGPU defaults (128 MB per storage binding,
 * 256 MB per buffer) are far below a 256 x 64 x 256 D3Q19 grid (318 MB per
 * population buffer).
 */

import { Q } from './lbm3d/d3q19';

export interface GpuContext {
  device: GPUDevice;
  adapter: GPUAdapter;
}

let shared: Promise<GpuContext | null> | null = null;

/** Request (once) a high-performance device with raised buffer limits. Null without WebGPU. */
export function requestGpuDevice(): Promise<GpuContext | null> {
  if (!shared) shared = create();
  return shared;
}

async function create(): Promise<GpuContext | null> {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const device = await adapter.requestDevice({
    label: 'massing',
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  device.lost.then((info) => {
    console.error(`WebGPU device lost: ${info.reason} ${info.message}`);
    shared = null;
  });
  return { device, adapter };
}

/** CLAUDE.md baseline grid: 256 x 256 x 64 cells. */
export const DEFAULT_CELL_BUDGET = 256 * 256 * 64;

/**
 * Largest D3Q19 grid this device can hold: one population buffer must fit a
 * single storage binding. Capped at the baseline by default because total
 * VRAM is not exposed to the page.
 */
export function cellBudget(device: GPUDevice, cap = DEFAULT_CELL_BUDGET): number {
  const perBuffer = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
  return Math.min(cap, Math.floor(perBuffer / (Q * 4)));
}
