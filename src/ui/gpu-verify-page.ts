/**
 * `?verify` page: runs the GPU-vs-CPU checks from wind/lbm2d/gpu-verify.ts
 * and a throughput benchmark, and renders a table. Results are also exposed
 * on window.__d2q9Verify for scripted runs.
 */

import { requestGpuDevice } from '@/wind/lbm2d/d2q9-gpu';
import { type BenchmarkResult, type VerifyResult, benchmarkD2Q9Gpu, verifyD2Q9Gpu } from '@/wind/lbm2d/gpu-verify';

declare global {
  interface Window {
    __d2q9Verify?: {
      done: boolean;
      adapter: string;
      results: VerifyResult[];
      benchmark: BenchmarkResult | null;
      error: string | null;
    };
  }
}

function fmt(x: number): string {
  if (x === 0) return '0';
  if (!Number.isFinite(x)) return String(x);
  return x.toExponential(2);
}

export async function runGpuVerifyPage(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    <div class="flex flex-col gap-3 p-4 max-w-3xl">
      <div class="flex items-baseline gap-3">
        <h1 class="text-lg font-semibold tracking-tight">massing</h1>
        <span class="text-sm text-neutral-400">D2Q9 WebGPU verification</span>
        <a class="text-sm underline text-neutral-400 ml-auto" href="?lbm">back to demo</a>
      </div>
      <p data-role="adapter" class="font-mono text-xs text-neutral-400">requesting adapter…</p>
      <table class="text-sm border-collapse">
        <thead><tr class="text-left text-neutral-400">
          <th class="py-1 pr-4 font-normal">check</th>
          <th class="py-1 pr-4 font-normal">error</th>
          <th class="py-1 pr-4 font-normal">tolerance</th>
          <th class="py-1 font-normal">result</th>
        </tr></thead>
        <tbody data-role="rows"></tbody>
      </table>
      <p data-role="bench" class="font-mono text-xs text-neutral-400"></p>
      <p data-role="summary" class="text-sm"></p>
    </div>`;
  const adapterEl = root.querySelector('[data-role="adapter"]') as HTMLElement;
  const rows = root.querySelector('[data-role="rows"]') as HTMLElement;
  const benchEl = root.querySelector('[data-role="bench"]') as HTMLElement;
  const summary = root.querySelector('[data-role="summary"]') as HTMLElement;

  const state: NonNullable<Window['__d2q9Verify']> = {
    done: false,
    adapter: '',
    results: [],
    benchmark: null,
    error: null,
  };
  window.__d2q9Verify = state;

  try {
    const gpu = await requestGpuDevice();
    if (!gpu) throw new Error('WebGPU is not available in this browser');
    const info = gpu.adapter.info;
    state.adapter = `${info.vendor} ${info.architecture} ${info.description}`.trim();
    adapterEl.textContent = `adapter: ${state.adapter}`;
    gpu.device.addEventListener('uncapturederror', (e) => {
      state.error = (e as GPUUncapturedErrorEvent).error.message;
      summary.textContent = `GPU error: ${state.error}`;
    });

    state.results = await verifyD2Q9Gpu(gpu.device);
    for (const r of state.results) {
      const tr = document.createElement('tr');
      tr.className = 'border-t border-neutral-800';
      tr.innerHTML = `
        <td class="py-1 pr-4">${r.name}${r.detail ? `<div class="text-xs text-neutral-500">${r.detail}</div>` : ''}</td>
        <td class="py-1 pr-4 font-mono text-xs">${fmt(r.error)}</td>
        <td class="py-1 pr-4 font-mono text-xs">${fmt(r.tolerance)}</td>
        <td class="py-1 font-semibold ${r.pass ? 'text-emerald-400' : 'text-rose-400'}">${r.pass ? 'PASS' : 'FAIL'}</td>`;
      rows.appendChild(tr);
    }
    const allPass = state.results.every((r) => r.pass);
    summary.textContent = allPass
      ? `${state.results.length} checks passed`
      : `${state.results.filter((r) => !r.pass).length} of ${state.results.length} checks FAILED`;
    summary.className = `text-sm font-semibold ${allPass ? 'text-emerald-400' : 'text-rose-400'}`;

    benchEl.textContent = 'benchmarking…';
    state.benchmark = await benchmarkD2Q9Gpu(gpu.device);
    const b = state.benchmark;
    benchEl.textContent =
      `benchmark: ${b.nx}x${b.ny}, ${b.steps} steps in ${b.seconds.toFixed(2)} s → ${b.mlups.toFixed(0)} MLUPS (no readback)`;
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    summary.textContent = state.error;
    summary.className = 'text-sm font-semibold text-rose-400';
  } finally {
    state.done = true;
    root.dataset['verifyDone'] = '1';
  }
}
