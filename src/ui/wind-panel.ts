/**
 * Wind panel inside the 3D site view: run the D3Q19 solver for one wind
 * direction and show the pedestrian-level speed ratio or Lawson classes.
 *
 * Wording on the panel states the limits (single direction, time mean, flat
 * terrain, LOD1 roofs) so the result is not mistaken for a full wind
 * comfort assessment.
 */

import { LAWSON, speedColor, summarizeRatios } from '@/wind/comfort';
import { cellBudget, requestGpuDevice } from '@/wind/gpu-device';
import { ROUGHNESS, roughnessById } from '@/wind/inflow';
import { columnCenter } from '@/wind/voxelize/domain';
import { PEDESTRIAN_HEIGHT_M, type WindFrame, WindRun } from '@/wind/wind-run';
import { RATIO_SCALE_MAX, type WindDisplay, WindOverlay } from '@/scene/wind-overlay';
import { pointInRing } from '@/scene/site-frame';
import type { SiteScene } from '@/scene/site-scene';

export const DIRECTIONS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CONTROL = 'w-full rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-100';
const BUTTON = 'rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';

export class WindPanel {
  private readonly scene: SiteScene;
  private readonly root: HTMLElement;
  private readonly direction: HTMLSelectElement;
  private readonly speed: HTMLInputElement;
  private readonly roughness: HTMLSelectElement;
  private readonly exclude: HTMLInputElement;
  private readonly source: HTMLSelectElement;
  private readonly updateButton: HTMLButtonElement;
  private readonly mode: HTMLSelectElement;
  private readonly runButton: HTMLButtonElement;
  private readonly pauseButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly warnings: HTMLElement;
  private readonly siteStats: HTMLElement;
  private readonly legend: HTMLElement;
  private run: WindRun | null = null;
  private overlay: WindOverlay | null = null;
  private lastFrame: WindFrame | null = null;
  private siteMask: Uint8Array | null = null;
  private starting = false;

  /** `host`: container to render into (the scene tab panel); defaults to a floating panel. */
  constructor(scene: SiteScene, host?: HTMLElement) {
    this.scene = scene;
    this.root = host
      ? el('div', 'flex flex-col gap-2 text-xs text-neutral-200')
      : el('div', 'absolute right-3 top-16 w-72 max-h-[calc(100%-5rem)] overflow-y-auto rounded bg-neutral-900/90 p-3 text-xs text-neutral-200 flex flex-col gap-2');
    this.root.append(el('p', 'text-sm font-semibold text-neutral-100', 'Pedestrian wind (1.5 m)'));

    const row = (label: string, control: HTMLElement) => {
      const r = el('label', 'flex flex-col gap-0.5');
      r.append(el('span', 'text-neutral-400', label), control);
      return r;
    };
    this.direction = el('select', CONTROL);
    DIRECTIONS_16.forEach((d, k) => this.direction.append(new Option(`${d} (${k * 22.5}°)`, String(k * 22.5))));
    this.speed = el('input', CONTROL);
    this.speed.type = 'number';
    this.speed.min = '1';
    this.speed.max = '30';
    this.speed.step = '0.5';
    this.speed.value = '5';
    this.roughness = el('select', CONTROL);
    for (const r of ROUGHNESS) this.roughness.append(new Option(`${r.id}: ${r.label}`, r.id));
    this.roughness.value = 'IV';
    this.exclude = el('input');
    this.exclude.type = 'checkbox';
    const excludeRow = el('label', 'flex items-center gap-2');
    excludeRow.append(this.exclude, el('span', '', 'Remove existing buildings on site (empty lot)'));
    this.source = el('select', CONTROL);
    this.source.append(new Option('Existing buildings', 'existing'), new Option('Design scheme (replaces existing buildings on site)', 'design'));
    this.updateButton = el('button', BUTTON, 'Update massing (keep flow field)');
    this.updateButton.type = 'button';
    this.updateButton.disabled = true;
    this.updateButton.title = 'Swaps the buildings but keeps the current flow field; re-averaging takes only about 1/3 of a flow-through time';
    this.mode = el('select', CONTROL);
    this.mode.append(new Option('Wind speed ratio U/U10', 'ratio'), new Option('Lawson comfort classes', 'comfort'));

    const buttons = el('div', 'flex gap-2');
    this.runButton = el('button', BUTTON, 'Run wind simulation');
    this.runButton.type = 'button';
    this.pauseButton = el('button', BUTTON, 'Pause');
    this.pauseButton.type = 'button';
    this.pauseButton.disabled = true;
    buttons.append(this.runButton, this.pauseButton);

    this.status = el('p', 'font-mono text-[11px] leading-snug text-neutral-400 whitespace-pre-line');
    this.warnings = el('div', 'flex flex-col gap-1 text-amber-300');
    this.siteStats = el('div', 'flex flex-col gap-0.5');
    this.legend = el('div', 'flex flex-col gap-1');

    this.root.append(
      row('Wind direction (blowing from)', this.direction),
      row('Reference wind speed U10 (m/s at 10 m)', this.speed),
      row('Terrain roughness category (AIJ)', this.roughness),
      row('On site', this.source),
      excludeRow,
      buttons,
      this.updateButton,
      row('Display', this.mode),
      this.legend,
      this.siteStats,
      this.status,
      this.warnings,
      el('p', 'text-neutral-500', 'Time-averaged pedestrian-level wind speed ratio for a single wind direction. The Lawson class assumes the reference wind blows at U10 all the time; it is not an annual frequency assessment. Terrain is flattened; buildings follow LOD1/LOD2.'),
    );
    (host ?? scene.root).append(this.root);

    this.runButton.addEventListener('click', () => void this.startRun());
    this.updateButton.addEventListener('click', () => this.updateSolids());
    this.pauseButton.addEventListener('click', () => void this.togglePause());
    this.mode.addEventListener('change', () => this.redraw());
    // U10 does not change the lattice solution (fixed lattice Mach, Reynolds-independent
    // regime), only the physical scale, so it recolours without rerunning.
    this.speed.addEventListener('input', () => this.redraw());
    this.renderLegend();
    scene.onDispose(() => void this.dispose());
  }

  private get u10(): number {
    const v = Number(this.speed.value);
    return Number.isFinite(v) && v > 0 ? v : 5;
  }

  private async startRun(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.runButton.disabled = true;
    this.status.textContent = 'Preparing domain and voxels...';
    try {
      await this.run?.dispose();
      this.run = null;
      if (this.overlay) {
        this.scene.scene.remove(this.overlay.mesh);
        this.overlay.dispose();
        this.overlay = null;
      }
      const gpu = await requestGpuDevice();
      if (!gpu) throw new Error('This browser has no WebGPU, so the wind field cannot be computed (the WebGL2 solver is not implemented yet)');
      const { pack } = this.scene.loaded;
      const run = await WindRun.create({
        device: gpu.device,
        pack,
        center: this.scene.siteCenter,
        siteRadius: this.scene.siteRadius,
        directionDeg: Number(this.direction.value),
        u10: this.u10,
        roughness: roughnessById(this.roughness.value),
        cellBudget: cellBudget(gpu.device),
        ...this.solidOptions(),
      });
      this.run = run;
      const { domain } = run.setup;
      this.overlay = new WindOverlay(domain, PEDESTRIAN_HEIGHT_M);
      this.scene.scene.add(this.overlay.mesh);
      this.siteMask = new Uint8Array(domain.nx * domain.nz);
      for (let k = 0; k < domain.nz; k++) {
        for (let i = 0; i < domain.nx; i++) {
          const [x, z] = columnCenter(domain, i, k);
          if (pointInRing(x, z, this.scene.siteLocal)) this.siteMask[i + domain.nx * k] = 1;
        }
      }
      this.renderWarnings();
      run.start(
        (f) => {
          this.lastFrame = f;
          this.redraw();
        },
        (e) => {
          this.status.textContent = `Simulation failed: ${e instanceof Error ? e.message : String(e)}`;
          this.pauseButton.disabled = true;
        },
      );
      this.pauseButton.disabled = false;
      this.pauseButton.textContent = 'Pause';
      this.runButton.textContent = 'Run again';
      this.updateButton.disabled = false;
    } catch (e) {
      this.status.textContent = `Could not start: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.starting = false;
      this.runButton.disabled = false;
    }
  }

  /** Existing buildings, empty site, or the design massing in place of the site's buildings. */
  private solidOptions(): { exclude?: ReadonlySet<number>; extraTriangles?: Float32Array } {
    if (this.source.value === 'design') {
      const m = this.scene.massing;
      if (!m || m.positions.length === 0) throw new Error('The Design tab has no massing yet');
      return { exclude: this.scene.onSite, extraTriangles: m.positions };
    }
    return this.exclude.checked ? { exclude: this.scene.onSite } : {};
  }

  private updateSolids(): void {
    if (!this.run) return;
    try {
      this.run.updateSolids(this.solidOptions());
      this.renderWarnings();
      this.status.textContent = 'Massing updated; continuing from the current flow field. Re-averaging starts after about 1/3 of a flow-through time.';
    } catch (e) {
      this.status.textContent = `Could not update: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private async togglePause(): Promise<void> {
    if (!this.run) return;
    if (this.run.isRunning) {
      await this.run.pause();
      this.pauseButton.textContent = 'Resume';
    } else {
      this.run.start(
        (f) => {
          this.lastFrame = f;
          this.redraw();
        },
        (e) => {
          this.status.textContent = `Simulation failed: ${e instanceof Error ? e.message : String(e)}`;
        },
      );
      this.pauseButton.textContent = 'Pause';
    }
  }

  private renderWarnings(): void {
    this.warnings.replaceChildren();
    if (!this.run) return;
    const { domain, voxels } = this.run.setup;
    const add = (t: string) => this.warnings.append(el('p', '', `⚠ ${t}`));
    if (domain.dx > 3) add(`Grid cell ${domain.dx} m is coarse: low-rise houses are only 1-2 cells tall and alley winds get smoothed out.`);
    if (voxels.stats.lostTooLow) add(`${voxels.stats.lostTooLow} buildings are lower than half a grid cell and are left out of the simulation.`);
    if (voxels.stats.lod2Buildings === 0) add('No LOD2 buildings in range: all roofs are treated as flat.');
  }

  private redraw(): void {
    this.renderLegend();
    const f = this.lastFrame;
    if (!f || !this.overlay || !this.run) return;
    const mode = this.mode.value as WindDisplay;
    this.overlay.update(f.ratio, mode, this.u10);
    const { domain } = this.run.setup;
    this.scene.results.wind = { domain, ratio: f.ratio, u10: this.u10, averaged: f.averaged, directionDeg: domain.directionDeg };
    const cells = domain.nx * domain.ny * domain.nz;
    this.status.textContent =
      `Grid ${domain.nx}×${domain.ny}×${domain.nz} (dx ${domain.dx} m, ${(cells / 1e6).toFixed(2)} M cells)\n` +
      `${f.mlups.toFixed(0)} MLUPS, ${f.steps.toLocaleString('en-US')} steps, ${f.seconds.toFixed(0)} s simulated\n` +
      `${f.averaged ? `Time-averaging: ${f.samples} samples` : `${f.resumed ? 'Warm-up after massing update' : 'Warm-up'}: ${(f.warmup * 100).toFixed(0)}%, showing instantaneous values`}`;
    const mask = this.siteMask;
    const s = summarizeRatios(f.ratio, this.u10, mask ? (k) => mask[k] === 1 : undefined);
    this.siteStats.replaceChildren(el('p', 'text-neutral-400', `On site (${s.count} cells): mean wind speed ratio ${s.meanRatio.toFixed(2)}, 95th percentile ${s.p95Ratio.toFixed(2)}`));
    if (mode === 'comfort') {
      for (const c of LAWSON) {
        const share = s.shares[c.id] ?? 0;
        if (share > 0) this.siteStats.append(el('p', '', `${c.label}: ${(share * 100).toFixed(0)}%`));
      }
    }
  }

  private renderLegend(): void {
    this.legend.replaceChildren();
    if (this.mode.value === 'comfort') {
      const u10 = this.u10;
      for (const c of LAWSON) {
        const item = el('div', 'flex items-center gap-2');
        const sw = el('span', 'inline-block h-3 w-3 rounded-sm');
        sw.style.background = `rgb(${c.color.join(',')})`;
        const range = Number.isFinite(c.maxSpeed) ? `≤ ${c.maxSpeed} m/s (ratio ≤ ${(c.maxSpeed / u10).toFixed(2)})` : `> ${LAWSON[LAWSON.length - 2].maxSpeed} m/s`;
        item.append(sw, el('span', '', `${c.label} ${range}`));
        this.legend.append(item);
      }
      return;
    }
    const bar = el('div', 'h-2 w-full rounded-sm');
    const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => `rgb(${speedColor(t).map(Math.round).join(',')}) ${t * 100}%`);
    bar.style.background = `linear-gradient(to right, ${stops.join(',')})`;
    const ticks = el('div', 'flex justify-between text-neutral-400');
    for (const t of [0, 0.3, 0.6, 0.9, RATIO_SCALE_MAX]) ticks.append(el('span', '', t.toFixed(1)));
    this.legend.append(bar, ticks);
  }

  async dispose(): Promise<void> {
    const run = this.run;
    this.run = null;
    await run?.dispose();
    if (this.overlay) {
      this.scene.scene.remove(this.overlay.mesh);
      this.overlay.dispose();
      this.overlay = null;
    }
    this.root.remove();
  }
}
