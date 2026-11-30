/**
 * D3Q19 GPU vs CPU checks, run from the `?verify` page (Vitest has no WebGPU).
 * Each pass is compared separately, then full steps and an analytic case.
 */

import { BC_FREESLIP, BC_NOSLIP, BC_OPEN, BC_PERIODIC, D3Q19, type D3Q19Options, Q, planePoiseuille } from './d3q19';
import { D3Q19Gpu } from './d3q19-gpu';
import { maxAbsDiff } from '@/wind/lbm2d/layout';
import { nuFromTau } from '@/wind/units';
import type { BenchmarkResult, VerifyResult } from '@/wind/lbm2d/gpu-verify';

function wavy(x: number, y: number, z: number): [number, number, number, number] {
  return [
    1 + 0.03 * Math.sin(0.7 * x + 0.3 * y) * Math.cos(0.5 * z),
    0.04 * Math.cos(0.4 * x) + 0.01 * Math.sin(1.3 * z),
    0.02 * Math.sin(0.9 * y + 0.2 * x),
    -0.015 + 0.01 * Math.cos(0.6 * z + y),
  ];
}

/** Zero solid cells so stale values in them never count as differences. */
function maskSolids(f: Float32Array, cellType: Uint8Array): Float32Array {
  const out = Float32Array.from(f);
  const n = cellType.length;
  for (let c = 0; c < n; c++) if (cellType[c]) for (let i = 0; i < Q; i++) out[i * n + c] = 0;
  return out;
}

const SMALL = { nx: 21, ny: 13, nz: 11 }; // odd sizes exercise partial workgroups

function profileFor(ny: number): Float32Array {
  return new Float32Array(ny).map((_, y) => 0.05 * Math.min(1, ((y + 0.5) / 5) ** 0.27));
}

async function compare(
  device: GPUDevice,
  name: string,
  opts: D3Q19Options,
  cpuPass: (c: D3Q19) => void,
  gpuPass: (g: D3Q19Gpu) => void | Promise<void>,
  tolerance: number,
  withBlock = true,
): Promise<VerifyResult> {
  const cpu = new D3Q19(opts);
  if (withBlock) cpu.addBox(6, 0, 3, 10, 5, 7);
  cpu.initialize(wavy);
  const gpu = await D3Q19Gpu.create(device, opts);
  gpu.setCellTypes(cpu.cellType);
  gpu.uploadPopulations(cpu.f);
  cpuPass(cpu);
  await gpuPass(gpu);
  const err = maxAbsDiff(maskSolids(cpu.f, cpu.cellType), maskSolids(await gpu.readPopulations(), cpu.cellType));
  gpu.destroy();
  return { name, error: err, tolerance, pass: err <= tolerance };
}

export async function verifyD3Q19Gpu(device: GPUDevice): Promise<VerifyResult[]> {
  const r: VerifyResult[] = [];
  const periodic = [BC_PERIODIC, BC_PERIODIC, BC_PERIODIC, BC_PERIODIC, BC_PERIODIC, BC_PERIODIC] as D3Q19Options['faces'];
  const urban = [BC_OPEN, BC_OPEN, BC_NOSLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP] as D3Q19Options['faces'];
  const walls = [BC_PERIODIC, BC_PERIODIC, BC_NOSLIP, BC_FREESLIP, BC_NOSLIP, BC_FREESLIP] as D3Q19Options['faces'];

  r.push(await compare(device, '3D collide: BGK + Guo force', { ...SMALL, tau: 0.7, faces: periodic, force: [2e-5, -1e-5, 3e-6] }, (c) => c.collide(), (g) => g.collideOnly(), 1e-6));
  r.push(await compare(device, '3D collide: regularized + Smagorinsky', { ...SMALL, tau: 0.50003, faces: periodic, regularized: true, smagorinsky: 0.17 }, (c) => c.collide(), (g) => g.collideOnly(), 1e-6));
  r.push(await compare(device, '3D stream: periodic, block bounce-back', { ...SMALL, tau: 0.7, faces: periodic }, (c) => c.stream(), (g) => g.streamOnly(), 0));
  r.push(await compare(device, '3D stream: no-slip + free-slip walls', { ...SMALL, tau: 0.7, faces: walls }, (c) => c.stream(), (g) => g.streamOnly(), 0));
  r.push(await compare(device, '3D stream: open x, ground, free-slip top and sides', { ...SMALL, tau: 0.7, faces: urban, inletProfile: profileFor(SMALL.ny) }, (c) => c.stream(), (g) => g.streamOnly(), 0));
  r.push(await compare(device, '3D boundary: inlet profile / pressure outlet', { ...SMALL, tau: 0.7, faces: urban, inletProfile: profileFor(SMALL.ny) }, (c) => c.applyBoundaries(), (g) => g.boundaryOnly(), 1e-6));
  r.push(
    await compare(
      device,
      '3D: 200 full steps, urban boundaries, LES',
      { ...SMALL, tau: 0.5005, faces: urban, regularized: true, smagorinsky: 0.17, inletProfile: profileFor(SMALL.ny) },
      (c) => c.run(200),
      (g) => g.runAndWait(200),
      2e-4,
    ),
  );

  // Slice extraction vs CPU velocities.
  {
    const opts: D3Q19Options = { ...SMALL, tau: 0.6, faces: periodic };
    const cpu = new D3Q19(opts);
    cpu.addBox(6, 0, 3, 10, 5, 7);
    cpu.initialize(wavy);
    const gpu = await D3Q19Gpu.create(device, opts);
    gpu.setCellTypes(cpu.cellType);
    gpu.uploadPopulations(cpu.f);
    gpu.setSlice(1, 0.25);
    const s = await gpu.readSlice();
    cpu.collide(); // fills cpu.ux/uy/uz from the same populations (no force: no shift)
    let err = 0;
    for (let z = 0; z < cpu.nz; z++) {
      for (let x = 0; x < cpu.nx; x++) {
        const t = x + cpu.nx * z;
        const c0 = cpu.idx(x, 1, z);
        const c1 = cpu.idx(x, 2, z);
        if (cpu.cellType[c0]) {
          err = Math.max(err, Math.abs(s.data[4 * t + 3] + 1));
          continue;
        }
        const w = cpu.cellType[c1] ? 0 : 0.25;
        const ux = (1 - w) * cpu.ux[c0] + w * cpu.ux[c1];
        err = Math.max(err, Math.abs(s.data[4 * t] - ux));
      }
    }
    gpu.destroy();
    r.push({ name: '3D slice: interpolated pedestrian-level velocity', error: err, tolerance: 1e-6, pass: err <= 1e-6 });
  }

  // Time-mean slice: solids must read -1 and a steady uniform stream must average to itself.
  {
    const opts: D3Q19Options = { ...SMALL, tau: 0.6, faces: periodic };
    const cpu = new D3Q19(opts);
    cpu.addBox(6, 0, 3, 10, 5, 7);
    cpu.initialize(() => [1, 0.03, 0, 0]);
    const gpu = await D3Q19Gpu.create(device, opts);
    gpu.setCellTypes(cpu.cellType);
    gpu.uploadPopulations(cpu.f);
    gpu.setSlice(1, 0);
    await gpu.runAndWait(1, 1); // one step, one sample: mean == that sample
    const mean = await gpu.readSliceMean();
    const cur = await gpu.readSlice();
    let err = 0;
    let solidOk = true;
    for (let z = 0; z < cpu.nz; z++) {
      for (let x = 0; x < cpu.nx; x++) {
        const t = x + cpu.nx * z;
        if (cpu.cellType[cpu.idx(x, 1, z)]) {
          if (mean.data[4 * t + 3] !== -1) solidOk = false;
        } else {
          err = Math.max(err, Math.abs(mean.data[4 * t + 3] - cur.data[4 * t + 3]));
        }
      }
    }
    gpu.destroy();
    const e = solidOk ? err : Infinity;
    r.push({ name: '3D slice mean: solids marked, one sample equals the live slice', error: e, tolerance: 1e-6, pass: e <= 1e-6 });
  }

  // Analytic: plane Poiseuille on the GPU (regularized, body force).
  {
    const ny = 18;
    const tau = 0.8;
    const nu = nuFromTau(tau);
    const g = (8 * nu * 0.04) / (ny * ny);
    const opts: D3Q19Options = { nx: 3, ny, nz: 3, tau, faces: [BC_PERIODIC, BC_PERIODIC, BC_NOSLIP, BC_NOSLIP, BC_PERIODIC, BC_PERIODIC], force: [g, 0, 0], regularized: true };
    const gpu = await D3Q19Gpu.create(device, opts);
    const cpu = new D3Q19(opts); // only for the initial state
    gpu.uploadPopulations(cpu.f);
    const total = Math.ceil((3 * ny * ny) / nu);
    for (let done = 0; done < total; done += 2000) gpu.run(Math.min(2000, total - done));
    const f = await gpu.readPopulations();
    const n = gpu.n;
    let num = 0;
    let den = 0;
    for (let y = 0; y < ny; y++) {
      const c = gpu.idx(1, y, 1);
      let rho = 0;
      let mx = 0;
      for (let i = 0; i < Q; i++) {
        rho += f[i * n + c];
        mx += f[i * n + c] * (i === 1 || i === 7 || i === 9 || i === 13 || i === 15 ? 1 : i === 2 || i === 8 || i === 10 || i === 14 || i === 16 ? -1 : 0);
      }
      const ux = (mx + 0.5 * g * rho) / rho;
      const ua = planePoiseuille(y, g, nu, ny);
      num += (ux - ua) ** 2;
      den += ua ** 2;
    }
    gpu.destroy();
    const rel = Math.sqrt(num / den);
    r.push({ name: `3D Poiseuille on GPU vs analytic (${total} steps)`, error: rel, tolerance: 0.01, pass: rel <= 0.01, detail: 'relative L2, regularized collision with Guo forcing' });
  }
  return r;
}

/** Throughput on the CLAUDE.md baseline grid with the urban configuration. */
export async function benchmarkD3Q19Gpu(device: GPUDevice, nx = 256, ny = 64, nz = 256, steps = 200): Promise<BenchmarkResult & { nz: number }> {
  const profile = new Float32Array(ny).map((_, y) => 0.05 * ((y + 0.5) / ny) ** 0.27);
  const gpu = await D3Q19Gpu.create(device, {
    nx, ny, nz, tau: 0.50002,
    faces: [BC_OPEN, BC_OPEN, BC_NOSLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP],
    regularized: true, smagorinsky: 0.17, inletProfile: profile,
  });
  const types = new Uint8Array(nx * ny * nz);
  for (let z = nz / 2 - 10; z < nz / 2 + 10; z++) for (let y = 0; y < 20; y++) for (let x = 60; x < 80; x++) types[x + nx * (y + ny * z)] = 1;
  gpu.setCellTypes(types);
  gpu.initializeFromInlet();
  await gpu.runAndWait(10); // warm up
  const t0 = performance.now();
  for (let done = 0; done < steps; done += 20) gpu.run(Math.min(20, steps - done));
  await device.queue.onSubmittedWorkDone();
  const seconds = (performance.now() - t0) / 1000;
  gpu.destroy();
  return { nx, ny, nz, steps, seconds, mlups: (nx * ny * nz * steps) / seconds / 1e6 };
}
