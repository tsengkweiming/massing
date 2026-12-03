/**
 * `?verify` page: runs the GPU-vs-CPU checks for D2Q9 (wind/lbm2d/gpu-verify.ts)
 * and D3Q19 (wind/lbm3d/gpu-verify3d.ts) plus throughput benchmarks, and
 * renders a table. Results are also exposed on window.__d2q9Verify for
 * scripted runs. `?verify&skip2d` runs only the 3D part.
 */

import { requestGpuDevice } from '@/wind/gpu-device';
import { type BenchmarkResult, type VerifyResult, benchmarkD2Q9Gpu, verifyD2Q9Gpu } from '@/wind/lbm2d/gpu-verify';
import { benchmarkD3Q19Gpu, verifyD3Q19Gpu } from '@/wind/lbm3d/gpu-verify3d';
import { verifyShadowGpu } from '@/sun/shadow-verify';

declare global {
  interface Window {
    __d2q9Verify?: {
      done: boolean;
      adapter: string;
      results: VerifyResult[];
      benchmark: BenchmarkResult | null;
      benchmark3d: (BenchmarkResult & { nz: number }) | null;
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
        <span class="text-sm text-neutral-400">LBM WebGPU verification (D2Q9, D3Q19)</span>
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
  const skip2d = new URLSearchParams(location.search).has('skip2d');

  const state: NonNullable<Window['__d2q9Verify']> = {
    done: false,
    adapter: '',
    results: [],
    benchmark: null,
    benchmark3d: null,
    error: null,
  };
  window.__d2q9Verify = state;

  const addRows = (results: VerifyResult[]) => {
    for (const r of results) {
      const tr = document.createElement('tr');
      tr.className = 'border-t border-neutral-800';
      tr.innerHTML = `
        <td class="py-1 pr-4"></td>
        <td class="py-1 pr-4 font-mono text-xs">${fmt(r.error)}</td>
        <td class="py-1 pr-4 font-mono text-xs">${fmt(r.tolerance)}</td>
        <td class="py-1 font-semibold ${r.pass ? 'text-emerald-400' : 'text-rose-400'}">${r.pass ? 'PASS' : 'FAIL'}</td>`;
      const cell = tr.firstElementChild as HTMLElement;
      cell.textContent = r.name;
      if (r.detail) {
        const d = document.createElement('div');
        d.className = 'text-xs text-neutral-500';
        d.textContent = r.detail;
        cell.append(d);
      }
      rows.appendChild(tr);
    }
  };

  try {
    const gpu = await requestGpuDevice();
    if (!gpu) throw new Error('WebGPU is not available in this browser');
    const info = gpu.adapter.info;
    state.adapter = `${info.vendor} ${info.architecture} ${info.description}`.trim();
    adapterEl.textContent = `adapter: ${state.adapter} - max storage binding ${(gpu.device.limits.maxStorageBufferBindingSize / 1e6).toFixed(0)} MB`;
    gpu.device.addEventListener('uncapturederror', (e) => {
      state.error = (e as GPUUncapturedErrorEvent).error.message;
      summary.textContent = `GPU error: ${state.error}`;
    });

    if (!skip2d) {
      const r2 = await verifyD2Q9Gpu(gpu.device);
      state.results.push(...r2);
      addRows(r2);
    }
    const r3 = await verifyD3Q19Gpu(gpu.device);
    state.results.push(...r3);
    addRows(r3);
    const rs = await verifyShadowGpu(gpu.device);
    state.results.push(...rs);
    addRows(rs);

    const allPass = state.results.every((r) => r.pass);
    summary.textContent = allPass
      ? `${state.results.length} checks passed`
      : `${state.results.filter((r) => !r.pass).length} of ${state.results.length} checks FAILED`;
    summary.className = `text-sm font-semibold ${allPass ? 'text-emerald-400' : 'text-rose-400'}`;

    benchEl.textContent = 'benchmarking…';
    const lines: string[] = [];
    if (!skip2d) {
      state.benchmark = await benchmarkD2Q9Gpu(gpu.device);
      const b = state.benchmark;
      lines.push(`D2Q9 ${b.nx}x${b.ny}, ${b.steps} steps in ${b.seconds.toFixed(2)} s → ${b.mlups.toFixed(0)} MLUPS`);
    }
    state.benchmark3d = await benchmarkD3Q19Gpu(gpu.device);
    const b3 = state.benchmark3d;
    lines.push(`D3Q19 ${b3.nx}x${b3.ny}x${b3.nz} (regularized + LES, urban BCs), ${b3.steps} steps in ${b3.seconds.toFixed(2)} s → ${b3.mlups.toFixed(0)} MLUPS`);
    benchEl.textContent = lines.join('  |  ') + '  (no readback)';
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    summary.textContent = state.error;
    summary.className = 'text-sm font-semibold text-rose-400';
  } finally {
    state.done = true;
    root.dataset['verifyDone'] = '1';
  }
}
