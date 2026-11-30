/**
 * GPU vs CPU verification for the D2Q9 kernels.
 *
 * Vitest runs in Node without WebGPU, so these checks run in the browser
 * (open the dev server with `?verify`). Each pass is compared on its own
 * against the CPU reference, then a full multi-step run and an analytic case.
 * Everything is deterministic; results are reported as numbers so they can be
 * copied into docs/benchmarks.md.
 */

import { D2Q9, poiseuilleProfile } from './d2q9';
import { D2Q9Gpu } from './d2q9-gpu';
import { maxAbsDiff } from './layout';
import { nuFromTau } from '@/wind/units';

export interface VerifyResult {
  name: string;
  /** Measured error (max abs diff, or relative L2 for analytic cases). */
  error: number;
  tolerance: number;
  pass: boolean;
  detail?: string;
}

/** Smooth, asymmetric field so every direction carries a distinct value. */
function wavyField(nx: number, ny: number) {
  return (x: number, y: number): [number, number, number] => {
    const sx = (2 * Math.PI * x) / nx;
    const sy = (2 * Math.PI * y) / ny;
    return [
      1 + 0.05 * Math.sin(sx + 0.3) * Math.cos(2 * sy),
      0.04 * Math.cos(sx) + 0.02 * Math.sin(3 * sy + 0.7),
      0.03 * Math.sin(2 * sx + sy) - 0.01,
    ];
  };
}

function cellMask(lbm: D2Q9): (arr: Float32Array) => Float32Array {
  // Zero out solid cells so stale solid values never count as differences.
  return (arr) => {
    const out = new Float32Array(arr.length);
    const perCell = arr.length / lbm.cellType.length;
    for (let c = 0; c < lbm.cellType.length; c++) {
      if (lbm.cellType[c]) continue;
      for (let k = 0; k < perCell; k++) out[c * perCell + k] = arr[c * perCell + k];
    }
    return out;
  };
}

async function checkPass(
  device: GPUDevice,
  name: string,
  opts: ConstructorParameters<typeof D2Q9>[0],
  setup: (cpu: D2Q9) => void,
  cpuPass: (cpu: D2Q9) => void,
  gpuPass: (gpu: D2Q9Gpu) => void,
  tolerance: number,
): Promise<VerifyResult> {
  const cpu = new D2Q9(opts);
  setup(cpu);
  cpu.initializeField(wavyField(opts.nx, opts.ny));
  const gpu = await D2Q9Gpu.create(device, opts);
  gpu.setCellTypes(cpu.cellType);
  gpu.uploadPopulations(cpu.f);

  cpuPass(cpu);
  gpuPass(gpu);
  const mask = cellMask(cpu);
  const diff = maxAbsDiff(mask(cpu.f), mask(await gpu.readPopulations()));
  gpu.destroy();
  return { name, error: diff, tolerance, pass: diff <= tolerance };
}

export async function verifyD2Q9Gpu(device: GPUDevice): Promise<VerifyResult[]> {
  const results: VerifyResult[] = [];
  const small = { nx: 37, ny: 23, tau: 0.8 }; // odd sizes exercise partial workgroups
  const withCylinder = (lbm: D2Q9) => lbm.addCylinder(14, 11.5, 5);

  results.push(
    await checkPass(
      device,
      'collide pass (BGK + Guo forcing)',
      { ...small, force: [1e-4, -3e-5], periodicX: true, periodicY: true },
      withCylinder,
      (c) => c.collide(),
      (g) => g.collideOnly(),
      1e-5,
    ),
  );

  // Collide also writes the macroscopic fields; compare those too.
  {
    const opts = { ...small, force: [1e-4, -3e-5] as [number, number], periodicX: true };
    const cpu = new D2Q9(opts);
    withCylinder(cpu);
    cpu.initializeField(wavyField(opts.nx, opts.ny));
    const gpu = await D2Q9Gpu.create(device, opts);
    gpu.setCellTypes(cpu.cellType);
    gpu.uploadPopulations(cpu.f);
    cpu.collide();
    gpu.collideOnly();
    const m = await gpu.readMacro();
    const mask = cellMask(cpu);
    const err = Math.max(
      maxAbsDiff(mask(cpu.rho), mask(m.rho)),
      maxAbsDiff(mask(cpu.ux), mask(m.ux)),
      maxAbsDiff(mask(cpu.uy), mask(m.uy)),
    );
    gpu.destroy();
    results.push({ name: 'collide macro fields (rho, ux, uy)', error: err, tolerance: 1e-5, pass: err <= 1e-5 });
  }

  results.push(
    await checkPass(
      device,
      'stream pass, periodic X and Y, bounce-back on cylinder',
      { ...small, periodicX: true, periodicY: true },
      withCylinder,
      (c) => c.stream(),
      (g) => g.streamOnly(),
      0, // pure data movement: must be bit-exact
    ),
  );

  results.push(
    await checkPass(
      device,
      'stream pass, closed box (bounce-back on all edges)',
      { ...small },
      withCylinder,
      (c) => c.stream(),
      (g) => g.streamOnly(),
      0,
    ),
  );

  results.push(
    await checkPass(
      device,
      'boundary pass (equilibrium inlet / pressure outlet)',
      { ...small, inletVelocity: [0.08, 0.01], periodicY: true },
      withCylinder,
      (c) => c.applyBoundaries(),
      (g) => g.boundaryOnly(),
      1e-5,
    ),
  );

  // Full steps: differences come only from f32 vs f64 intermediate rounding.
  {
    const nx = 160;
    const ny = 60;
    const uIn = 0.1;
    const nu = (uIn * 10) / 100;
    const opts = { nx, ny, tau: 3 * nu + 0.5, inletVelocity: [uIn, 0] as [number, number], periodicY: true };
    const steps = 300;
    const cpu = new D2Q9(opts);
    cpu.addCylinder(nx / 4, ny / 2 + 0.5, 5);
    cpu.initialize(1, uIn, 0.1 * uIn);
    const gpu = await D2Q9Gpu.create(device, opts);
    gpu.setCellTypes(cpu.cellType);
    gpu.uploadPopulations(cpu.f);
    cpu.run(steps);
    await gpu.runAndWait(steps);
    const mask = cellMask(cpu);
    const err = maxAbsDiff(mask(cpu.f), mask(await gpu.readPopulations()));
    gpu.destroy();
    results.push({
      name: `${steps} full steps, cylinder Re 100 (${nx}x${ny})`,
      error: err,
      tolerance: 1e-4,
      pass: err <= 1e-4,
      detail: 'f32 rounding accumulates; pre-shedding so the flow is still deterministic',
    });
  }

  // Analytic: Poiseuille on the GPU alone.
  {
    const ny = 34;
    const nx = 4;
    const tau = 0.8;
    const nu = nuFromTau(tau);
    const H = ny - 2;
    const uMax = 0.05;
    const g = (8 * nu * uMax) / (H * H);
    const gpu = await D2Q9Gpu.create(device, { nx, ny, tau, force: [g, 0], periodicX: true });
    for (let x = 0; x < nx; x++) {
      gpu.setSolid(x, 0);
      gpu.setSolid(x, ny - 1);
    }
    gpu.initialize(1, 0, 0);
    const total = Math.ceil((3 * H * H) / nu);
    const chunk = 2000;
    for (let done = 0; done < total; done += chunk) gpu.run(Math.min(chunk, total - done));
    // One more collide so the macro buffer reflects the final state.
    gpu.collideOnly();
    const m = await gpu.readMacro();
    let num = 0;
    let den = 0;
    for (let y = 1; y <= ny - 2; y++) {
      const ua = poiseuilleProfile(y, g, nu, 1, ny - 2);
      const un = m.ux[gpu.idx(1, y)];
      num += (un - ua) ** 2;
      den += ua ** 2;
    }
    const relL2 = Math.sqrt(num / den);
    gpu.destroy();
    results.push({
      name: `Poiseuille on GPU vs analytic (${total} steps)`,
      error: relL2,
      tolerance: 0.01,
      pass: relL2 <= 0.01,
      detail: 'relative L2 error of the velocity profile',
    });
  }

  return results;
}

export interface BenchmarkResult {
  nx: number;
  ny: number;
  steps: number;
  seconds: number;
  mlups: number;
}

/** Time a pure compute run (no readback) on a grid typical of a 2D slice. */
export async function benchmarkD2Q9Gpu(
  device: GPUDevice,
  nx = 1024,
  ny = 512,
  steps = 2000,
): Promise<BenchmarkResult> {
  const uIn = 0.05;
  const gpu = await D2Q9Gpu.create(device, {
    nx,
    ny,
    tau: 0.52,
    inletVelocity: [uIn, 0],
    periodicY: true,
  });
  gpu.addCylinder(nx / 4, ny / 2 + 0.5, ny / 12);
  gpu.initialize(1, uIn, 0.1 * uIn);
  await gpu.runAndWait(50); // warm up pipelines
  const t0 = performance.now();
  const chunk = 200;
  for (let done = 0; done < steps; done += chunk) gpu.run(Math.min(chunk, steps - done));
  await device.queue.onSubmittedWorkDone();
  const seconds = (performance.now() - t0) / 1000;
  gpu.destroy();
  return { nx, ny, steps, seconds, mlups: (nx * ny * steps) / seconds / 1e6 };
}
