/**
 * Development demo: D2Q9 cylinder flow on a canvas.
 *
 * Exists so `pnpm dev` shows the reference solver running and so the CPU
 * MLUPS number has a visible home. The simulation runs in its own setTimeout
 * loop with a time budget; rendering happens in requestAnimationFrame
 * (CLAUDE.md: the wind loop must not block the UI).
 */

import { D2Q9 } from '@/wind/lbm2d/d2q9';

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
  /** Milliseconds of simulation per loop tick. */
  budgetMs?: number;
}

export class Lbm2dDemo {
  readonly lbm: D2Q9;
  readonly canvas: HTMLCanvasElement;
  readonly status: HTMLElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly opts: Required<Lbm2dDemoOptions>;
  private running = false;
  private disposed = false;
  private mlups = 0;
  private cellUpdates = 0;
  private windowStart = performance.now();

  constructor(root: HTMLElement, options: Lbm2dDemoOptions = {}) {
    this.opts = {
      nx: 320,
      ny: 120,
      diameter: 16,
      uIn: 0.1,
      reynolds: 150,
      scale: 3,
      budgetMs: 10,
      ...options,
    };
    const { nx, ny, diameter, uIn, reynolds, scale } = this.opts;
    const nu = (uIn * diameter) / reynolds;
    this.lbm = new D2Q9({ nx, ny, tau: 3 * nu + 0.5, inletVelocity: [uIn, 0], periodicY: true });
    this.reset();

    root.innerHTML = `
      <div class="flex flex-col gap-3 p-4 max-w-fit">
        <div class="flex items-baseline gap-3">
          <h1 class="text-lg font-semibold tracking-tight">massing</h1>
          <span class="text-sm text-neutral-400">D2Q9 reference solver — cylinder at Re ${reynolds}</span>
        </div>
        <canvas class="rounded border border-neutral-800 image-rendering-pixelated"></canvas>
        <div class="flex items-center gap-3 text-sm text-neutral-300">
          <button data-action="toggle" class="px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700">Pause</button>
          <button data-action="reset" class="px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700">Reset</button>
          <span data-role="status" class="font-mono text-xs text-neutral-400"></span>
        </div>
        <p class="text-xs text-neutral-500 max-w-prose">
          Vorticity, blue = clockwise, red = counter-clockwise. CPU TypeScript implementation;
          this is the ground truth every GPU kernel is compared against.
        </p>
      </div>`;
    this.canvas = root.querySelector('canvas') as HTMLCanvasElement;
    this.status = root.querySelector('[data-role="status"]') as HTMLElement;
    this.canvas.width = nx;
    this.canvas.height = ny;
    this.canvas.style.width = `${nx * scale}px`;
    this.canvas.style.height = `${ny * scale}px`;
    this.canvas.style.imageRendering = 'pixelated';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.image = ctx.createImageData(nx, ny);

    const toggle = root.querySelector('[data-action="toggle"]') as HTMLButtonElement;
    toggle.addEventListener('click', () => {
      if (this.running) this.pause();
      else this.start();
      toggle.textContent = this.running ? 'Pause' : 'Run';
    });
    (root.querySelector('[data-action="reset"]') as HTMLButtonElement).addEventListener(
      'click',
      () => this.reset(),
    );

    this.start();
    requestAnimationFrame(this.renderFrame);
  }

  reset(): void {
    const { nx, ny, diameter, uIn } = this.opts;
    this.lbm.cellType.fill(0);
    this.lbm.addCylinder(nx / 4, ny / 2 + 0.5, diameter / 2);
    // Small transverse velocity breaks the mirror symmetry so shedding starts.
    this.lbm.initialize(1, uIn, 0.1 * uIn);
  }

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.windowStart = performance.now();
    this.cellUpdates = 0;
    setTimeout(this.simTick, 0);
  }

  pause(): void {
    this.running = false;
  }

  dispose(): void {
    this.pause();
    this.disposed = true;
  }

  /** Run as many steps as fit in the time budget, then yield to the event loop. */
  private simTick = (): void => {
    if (!this.running || this.disposed) return;
    const { budgetMs, nx, ny } = this.opts;
    const t0 = performance.now();
    let steps = 0;
    do {
      this.lbm.step();
      steps++;
    } while (performance.now() - t0 < budgetMs);
    this.cellUpdates += steps * nx * ny;
    const elapsed = performance.now() - this.windowStart;
    if (elapsed > 1000) {
      this.mlups = this.cellUpdates / elapsed / 1000;
      this.cellUpdates = 0;
      this.windowStart = performance.now();
    }
    setTimeout(this.simTick, 0);
  };

  private renderFrame = (): void => {
    if (this.disposed) return;
    this.draw();
    this.status.textContent =
      `step ${this.lbm.steps}  tau ${this.lbm.tau.toFixed(3)}  ` +
      `${this.mlups.toFixed(1)} MLUPS (CPU)`;
    requestAnimationFrame(this.renderFrame);
  };

  private draw(): void {
    const { nx, ny, uIn, diameter } = this.opts;
    const data = this.image.data;
    const lbm = this.lbm;
    // Normalise vorticity by the shear scale uIn / D.
    const scale = (0.25 * diameter) / uIn;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = lbm.idx(x, y);
        // Canvas y grows downward; lattice y grows upward.
        const p = ((ny - 1 - y) * nx + x) * 4;
        if (lbm.cellType[c]) {
          data[p] = 30;
          data[p + 1] = 30;
          data[p + 2] = 30;
          data[p + 3] = 255;
          continue;
        }
        const w = Math.max(-1, Math.min(1, lbm.vorticity(x, y) * scale));
        // Diverging map: blue (w<0) -> near-black -> red (w>0).
        const a = Math.abs(w);
        const r = w > 0 ? 20 + 235 * a : 20;
        const b = w < 0 ? 20 + 235 * a : 20;
        const g = 20 + 60 * a;
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
  }
}
