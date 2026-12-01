/**
 * One wind simulation for a site: domain sizing, voxelization, GPU solver,
 * and a run loop outside requestAnimationFrame (CLAUDE.md: the wind loop
 * must not block the UI).
 *
 * Output is the pedestrian-level (1.5 m) speed ratio U / U10: live values
 * during warm-up, then the time mean after one flow-through time.
 */

import type { BuildingPack } from '@/data/plateau/pack';
import { BC_FREESLIP, BC_NOSLIP, BC_OPEN } from './lbm3d/d3q19';
import { D3Q19Gpu } from './lbm3d/d3q19-gpu';
import { sliceForHeight } from './lbm3d/params';
import { type RoughnessCategory, windUnits, type WindUnits } from './inflow';
import { type WindDomain, computeWindDomain } from './voxelize/domain';
import { type VoxelGrid, voxelizeBuildings } from './voxelize/voxelize';

export const PEDESTRIAN_HEIGHT_M = 1.5;
/** Smagorinsky constant; 0.17 is the common choice for LBM-LES of urban flow. */
export const SMAGORINSKY_CS = 0.17;

export interface WindRunOptions {
  device: GPUDevice;
  pack: BuildingPack;
  /** Site centre and radius in the pack frame. */
  center: [number, number];
  siteRadius: number;
  directionDeg: number;
  /** Reference wind speed at 10 m (m/s). */
  u10: number;
  roughness: RoughnessCategory;
  cellBudget: number;
  /** Buildings to leave out (e.g. existing buildings on the site). */
  exclude?: ReadonlySet<number>;
  /** Design massing triangles (scene frame) to add as solids. */
  extraTriangles?: Float32Array;
}

export interface WindFrame {
  /** U(1.5 m) / U10 per column (index i + nx * k); -1 where the column is solid. */
  ratio: Float32Array;
  averaged: boolean;
  samples: number;
  steps: number;
  /** Simulated physical time (s). */
  seconds: number;
  /** Simulated time in flow-through times of the domain. */
  flowThroughs: number;
  /** Progress of the current warm-up (0..1); 1 once averaging. */
  warmup: number;
  /** True when the warm-up follows a solids update rather than a cold start. */
  resumed: boolean;
  mlups: number;
}

export interface WindSetup {
  domain: WindDomain;
  voxels: VoxelGrid;
  units: WindUnits;
  /** Lattice steps for one flow-through at the reference speed. */
  flowThroughSteps: number;
}

/** Everything the GPU run needs, computed on the CPU (exported for tests). */
export function prepareWind(opts: Omit<WindRunOptions, 'device'>): WindSetup {
  const domain = computeWindDomain({
    pack: opts.pack,
    center: opts.center,
    siteRadius: opts.siteRadius,
    directionDeg: opts.directionDeg,
    cellBudget: opts.cellBudget,
  });
  const voxels = voxelizeBuildings(opts.pack, domain, opts.center, {
    ...(opts.exclude ? { exclude: opts.exclude } : {}),
    ...(opts.extraTriangles ? { extraTriangles: opts.extraTriangles } : {}),
  });
  const units = windUnits({ dx: domain.dx, ny: domain.ny, u10: opts.u10, category: opts.roughness });
  // Use the mean inflow speed over the height for the flow-through time.
  let mean = 0;
  for (const v of units.profile) mean += v / units.profile.length;
  const flowThroughSteps = Math.ceil(domain.nx / mean);
  return { domain, voxels, units, flowThroughSteps };
}

export class WindRun {
  setup: WindSetup;
  private readonly pack: BuildingPack;
  private readonly center: [number, number];
  /** Averaging starts once the step count passes this. */
  private warmupUntil: number;
  private warmupFrom = 0;
  private readonly gpu: D3Q19Gpu;
  private readonly device: GPUDevice;
  private running = false;
  private disposed = false;
  private loop: Promise<void> = Promise.resolve();
  private batch = 20;
  private averaging = false;
  private mlups = 0;
  /** Steps between slice samples while averaging. */
  private readonly sampleEvery = 10;

  private constructor(device: GPUDevice, setup: WindSetup, gpu: D3Q19Gpu, pack: BuildingPack, center: [number, number]) {
    this.device = device;
    this.setup = setup;
    this.gpu = gpu;
    this.pack = pack;
    this.center = center;
    this.warmupUntil = setup.flowThroughSteps;
  }

  /**
   * Swap the solids (design change) and keep the current flow field: the LBM
   * state is a good initial guess, so a third of a flow-through is enough to
   * settle before averaging again, instead of a full warm-up.
   */
  updateSolids(opts: { exclude?: ReadonlySet<number>; extraTriangles?: Float32Array }): void {
    const voxels = voxelizeBuildings(this.pack, this.setup.domain, this.center, {
      ...(opts.exclude ? { exclude: opts.exclude } : {}),
      ...(opts.extraTriangles ? { extraTriangles: opts.extraTriangles } : {}),
    });
    this.setup = { ...this.setup, voxels };
    this.gpu.setCellTypes(voxels.solid);
    this.averaging = false;
    this.warmupFrom = this.gpu.steps;
    this.warmupUntil = this.gpu.steps + Math.ceil(this.setup.flowThroughSteps / 3);
    this.gpu.resetMean();
  }

  static async create(opts: WindRunOptions): Promise<WindRun> {
    const setup = prepareWind(opts);
    const { domain, voxels, units } = setup;
    const gpu = await D3Q19Gpu.create(opts.device, {
      nx: domain.nx,
      ny: domain.ny,
      nz: domain.nz,
      tau: units.tau0,
      faces: [BC_OPEN, BC_OPEN, BC_NOSLIP, BC_FREESLIP, BC_FREESLIP, BC_FREESLIP],
      regularized: true,
      smagorinsky: SMAGORINSKY_CS,
      inletProfile: units.profile,
    });
    gpu.setCellTypes(voxels.solid);
    const s = sliceForHeight(PEDESTRIAN_HEIGHT_M, domain.dx, domain.ny);
    gpu.setSlice(s.y0, s.w);
    gpu.initializeFromInlet();
    return new WindRun(opts.device, setup, gpu, opts.pack, opts.center);
  }

  get steps(): number {
    return this.gpu.steps;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Start (or resume) the loop; `onFrame` receives a slice about twice a second. */
  start(onFrame: (f: WindFrame) => void, onError: (e: unknown) => void): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.loop = this.run(onFrame).catch((e) => {
      this.running = false;
      if (!this.disposed) onError(e);
    });
  }

  pause(): Promise<void> {
    this.running = false;
    return this.loop;
  }

  private async run(onFrame: (f: WindFrame) => void): Promise<void> {
    const { flowThroughSteps } = this.setup;
    const cells = this.setup.domain.nx * this.setup.domain.ny * this.setup.domain.nz;
    let lastEmit = 0;
    while (this.running && !this.disposed) {
      const t0 = performance.now();
      if (!this.averaging && this.gpu.steps >= this.warmupUntil) {
        // Warm-up done: start the time average from a clean slate.
        this.averaging = true;
        this.gpu.resetMean();
      }
      // Keep the sample cadence aligned to whole batches.
      const steps = this.averaging ? Math.max(this.sampleEvery, Math.round(this.batch / this.sampleEvery) * this.sampleEvery) : this.batch;
      this.gpu.run(steps, this.averaging ? this.sampleEvery : 0);
      await this.device.queue.onSubmittedWorkDone();
      const dt = performance.now() - t0;
      this.mlups = (cells * steps) / (dt * 1000);
      // Aim for ~60 ms of GPU work per batch so the page stays responsive.
      this.batch = Math.max(1, Math.min(2000, Math.round((this.batch * 60) / Math.max(dt, 1))));

      if (performance.now() - lastEmit > 500 || !this.running) {
        lastEmit = performance.now();
        const slice = this.averaging && this.gpu.meanSampleCount > 0 ? await this.gpu.readSliceMean() : await this.gpu.readSlice();
        if (this.disposed) return;
        const { domain, units } = this.setup;
        const ratio = new Float32Array(domain.nx * domain.nz);
        for (let k = 0; k < ratio.length; k++) {
          const speed = slice.data[4 * k + 3];
          ratio[k] = speed < 0 ? -1 : speed / units.uLatticeRef;
        }
        onFrame({
          ratio,
          averaged: this.averaging && this.gpu.meanSampleCount > 0,
          samples: this.gpu.meanSampleCount,
          steps: this.gpu.steps,
          seconds: this.gpu.steps * this.setup.units.dt,
          flowThroughs: this.gpu.steps / flowThroughSteps,
          warmup: this.averaging ? 1 : Math.min(1, (this.gpu.steps - this.warmupFrom) / Math.max(1, this.warmupUntil - this.warmupFrom)),
          resumed: this.warmupFrom > 0,
          mlups: this.mlups,
        });
      }
      // Yield to the event loop between batches.
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.running = false;
    await this.loop;
    this.gpu.destroy();
  }
}
