/**
 * Development demo: D2Q9 cylinder flow on a canvas, CPU or WebGPU backend.
 *
 * Exists so `pnpm dev` shows the solvers running and the MLUPS numbers have a
 * visible home. The CPU simulation runs in its own setTimeout loop with a
 * time budget; the GPU loop is driven by buffer readback completion.
 * Rendering happens in requestAnimationFrame (CLAUDE.md: the wind loop must
 * not block the UI).
 */

import { D2Q9 } from '@/wind/lbm2d/d2q9';
import { D2Q9Gpu, type MacroFields } from '@/wind/lbm2d/d2q9-gpu';

export type Backend = 'cpu' | 'gpu';

export interface Lbm2dDemoOptions {
  nx?: number;
  ny?: number;
  /** Cylinder diameter in cells. */
  diameter?: number;
  /** Inlet velocity, lattice units. */
  uIn?: number;
  reynolds?: number;
  /** Canvas pixel size per lattice cell. */
  scale?: number;
  /** Milliseconds of simulation per CPU loop tick / target per GPU batch. */
  budgetMs?: number;
  /** WebGPU device; null or omitted disables the GPU backend. */
  device?: GPUDevice | null;
  backend?: Backend;
}

type Resolved = Required<Omit<Lbm2dDemoOptions, 'device' | 'backend'>>;

export class Lbm2dDemo {
  readonly canvas: HTMLCanvasElement;
  private readonly status: HTMLElement;
  private readonly backendButton: HTMLButtonElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly opts: Resolved;
  private readonly device: GPUDevice | null;

  private backend: Backend;
  private cpu: D2Q9 | null = null;
  private gpu: D2Q9Gpu | null = null;
  /** Fields the renderer reads; CPU aliases the solver's arrays, GPU is a readback target. */
  private fields: MacroFields;
  private cellType: Uint8Array;
  private tau = 0;
  private steps = 0;

  private running = false;
  private disposed = false;
  private generation = 0;
  private mlups = 0;
  private cellUpdates = 0;
  private windowStart = performance.now();
  private gpuBatch = 20;
  /** Resolves when the current GPU loop has exited (so buffers can be destroyed safely). */
  private gpuLoopDone: Promise<void> = Promise.resolve();

  constructor(root: HTMLElement, options: Lbm2dDemoOptions = {}) {
    const { device = null, backend, ...rest } = options;
    this.opts = {
      nx: 320,
      ny: 120,
      diameter: 16,
      uIn: 0.1,
      reynolds: 150,
      scale: 3,
      budgetMs: 10,
      ...rest,
    };
    this.device = device;
    this.backend = backend ?? (device ? 'gpu' : 'cpu');
    const { nx, ny, reynolds, scale } = this.opts;
    const n = nx * ny;
    this.fields = { rho: new Float32Array(n), ux: new Float32Array(n), uy: new Float32Array(n) };
    this.cellType = new Uint8Array(n);

    root.innerHTML = `
      <div class="flex flex-col gap-3 p-4 max-w-fit">
        <div class="flex items-baseline gap-3">
          <h1 class="text-lg font-semibold tracking-tight">massing</h1>
          <span class="text-sm text-neutral-400">D2Q9 solver — cylinder at Re ${reynolds}</span>
        </div>
        <canvas class="rounded border border-neutral-800"></canvas>
        <div class="flex items-center gap-3 text-sm text-neutral-300">
          <button data-action="toggle" class="px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700">Pause</button>
          <button data-action="reset" class="px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700">Reset</button>
          <button data-action="backend" class="px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700"></button>
          <span data-role="status" class="font-mono text-xs text-neutral-400"></span>
        </div>
        <p class="text-xs text-neutral-500 max-w-prose">
          Vorticity, blue = clockwise, red = counter-clockwise. The CPU TypeScript solver is the
          ground truth; the WebGPU kernels are checked against it pass by pass
          (<a class="underline" href="?verify">run verification</a>, <a class="underline" href="./">back to map</a>).
        </p>
      </div>`;
    this.canvas = root.querySelector('canvas') as HTMLCanvasElement;
    this.status = root.querySelector('[data-role="status"]') as HTMLElement;
    this.toggleButton = root.querySelector('[data-action="toggle"]') as HTMLButtonElement;
    this.backendButton = root.querySelector('[data-action="backend"]') as HTMLButtonElement;
    this.canvas.width = nx;
    this.canvas.height = ny;
    this.canvas.style.width = `${nx * scale}px`;
    this.canvas.style.height = `${ny * scale}px`;
    this.canvas.style.imageRendering = 'pixelated';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.image = ctx.createImageData(nx, ny);

    this.toggleButton.addEventListener('click', () => {
      if (this.running) this.pause();
      else this.start();
    });
    (root.querySelector('[data-action="reset"]') as HTMLButtonElement).addEventListener(
      'click',
      () => this.reset(),
    );
    this.backendButton.addEventListener('click', () => {
      void this.setBackend(this.backend === 'cpu' ? 'gpu' : 'cpu');
    });
    if (!device) {
      this.backendButton.disabled = true;
      this.backendButton.title = 'WebGPU not available in this browser';
    }

    void this.setBackend(this.backend);
    requestAnimationFrame(this.renderFrame);
  }

  /** Tear down the current solver and build the requested backend. */
  async setBackend(kind: Backend): Promise<void> {
    if (kind === 'gpu' && !this.device) kind = 'cpu';
    this.pause();
    this.generation++;
    // A readback may still be in flight; destroying its buffer would reject mapAsync.
    await this.gpuLoopDone;
    this.gpu?.destroy();
    this.gpu = null;
    this.cpu = null;

    const { nx, ny, diameter, uIn, reynolds } = this.opts;
    const nu = (uIn * diameter) / reynolds;
    const opts = { nx, ny, tau: 3 * nu + 0.5, inletVelocity: [uIn, 0] as [number, number], periodicY: true };
    this.tau = opts.tau;
    this.backend = kind;
    if (kind === 'gpu' && this.device) {
      this.gpu = await D2Q9Gpu.create(this.device, opts);
      this.cellType = this.gpu.cellType;
    } else {
      this.cpu = new D2Q9(opts);
      this.cellType = this.cpu.cellType;
      this.fields = { rho: this.cpu.rho, ux: this.cpu.ux, uy: this.cpu.uy };
    }
    if (kind === 'gpu') {
      const n = nx * ny;
      this.fields = { rho: new Float32Array(n), ux: new Float32Array(n), uy: new Float32Array(n) };
    }
    this.backendButton.textContent = kind === 'gpu' ? 'GPU (WebGPU)' : 'CPU (TypeScript)';
    this.reset();
    this.start();
  }

  reset(): void {
    const { nx, ny, diameter, uIn } = this.opts;
    const solver = this.gpu ?? this.cpu;
    if (!solver) return;
    this.cellType.fill(0);
    if (this.gpu) this.gpu.setCellTypes(this.cellType);
    solver.addCylinder(nx / 4, ny / 2 + 0.5, diameter / 2);
    // Small transverse velocity breaks the mirror symmetry so shedding starts.
    solver.initialize(1, uIn, 0.1 * uIn);
    this.steps = 0;
    this.mlups = 0;
  }

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.toggleButton.textContent = 'Pause';
    this.windowStart = performance.now();
    this.cellUpdates = 0;
    const gen = this.generation;
    if (this.gpu) this.gpuLoopDone = this.gpuLoop(gen);
    else setTimeout(() => this.cpuTick(gen), 0);
  }

  pause(): void {
    this.running = false;
    this.toggleButton.textContent = 'Run';
  }

  dispose(): void {
    this.pause();
    this.disposed = true;
    this.generation++;
    const gpu = this.gpu;
    this.gpu = null;
    void this.gpuLoopDone.then(() => gpu?.destroy());
  }

  private accountUpdates(steps: number): void {
    const { nx, ny } = this.opts;
    this.cellUpdates += steps * nx * ny;
    const elapsed = performance.now() - this.windowStart;
    if (elapsed > 1000) {
      this.mlups = this.cellUpdates / elapsed / 1000;
      this.cellUpdates = 0;
      this.windowStart = performance.now();
    }
  }

  /** CPU: run as many steps as fit in the time budget, then yield to the event loop. */
  private cpuTick(gen: number): void {
    if (!this.running || this.disposed || gen !== this.generation || !this.cpu) return;
    const t0 = performance.now();
    let steps = 0;
    do {
      this.cpu.step();
      steps++;
    } while (performance.now() - t0 < this.opts.budgetMs);
    this.steps = this.cpu.steps;
    this.accountUpdates(steps);
    setTimeout(() => this.cpuTick(gen), 0);
  }

  /** GPU: submit a batch, read the macro fields back, adapt the batch size to the budget. */
  private async gpuLoop(gen: number): Promise<void> {
    while (this.running && !this.disposed && gen === this.generation && this.gpu) {
      const gpu = this.gpu;
      const t0 = performance.now();
      gpu.run(this.gpuBatch);
      try {
        await gpu.readMacro(this.fields);
      } catch (err) {
        // Expected when the solver was torn down mid-readback; anything else is real.
        if (gen === this.generation) throw err;
        return;
      }
      if (gen !== this.generation) return;
      const dt = performance.now() - t0;
      this.steps = gpu.steps;
      this.accountUpdates(this.gpuBatch);
      // Aim for ~1.6x the CPU budget per batch so the frame rate stays smooth.
      const target = this.opts.budgetMs * 1.6;
      this.gpuBatch = Math.max(1, Math.min(5000, Math.round((this.gpuBatch * target) / Math.max(dt, 0.5))));
    }
  }

  private renderFrame = (): void => {
    if (this.disposed) return;
    this.draw();
    const label = this.backend === 'gpu' ? 'GPU' : 'CPU';
    this.status.textContent =
      `step ${this.steps}  tau ${this.tau.toFixed(3)}  ${this.mlups.toFixed(1)} MLUPS (${label})` +
      (this.backend === 'gpu' ? `  batch ${this.gpuBatch}` : '');
    requestAnimationFrame(this.renderFrame);
  };

  private draw(): void {
    const { nx, ny, uIn, diameter } = this.opts;
    const data = this.image.data;
    const { ux, uy } = this.fields;
    const cellType = this.cellType;
    // Normalise vorticity by the shear scale uIn / D.
    const scale = (0.25 * diameter) / uIn;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = y * nx + x;
        // Canvas y grows downward; lattice y grows upward.
        const p = ((ny - 1 - y) * nx + x) * 4;
        if (cellType[c]) {
          data[p] = 30;
          data[p + 1] = 30;
          data[p + 2] = 30;
          data[p + 3] = 255;
          continue;
        }
        let w = 0;
        if (x > 0 && y > 0 && x < nx - 1 && y < ny - 1) {
          const dvdx = 0.5 * (uy[c + 1] - uy[c - 1]);
          const dudy = 0.5 * (ux[c + nx] - ux[c - nx]);
          w = Math.max(-1, Math.min(1, (dvdx - dudy) * scale));
        }
        // Diverging map: blue (w<0) -> near-black -> red (w>0).
        const a = Math.abs(w);
        data[p] = w > 0 ? 20 + 235 * a : 20;
        data[p + 1] = 20 + 60 * a;
        data[p + 2] = w < 0 ? 20 + 235 * a : 20;
        data[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
  }
}
