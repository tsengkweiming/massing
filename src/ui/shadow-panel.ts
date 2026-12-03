/**
 * Shadow (日影) panel inside the 3D view: shadow hours of the envelope (or of the
 * existing buildings on the site) on the winter solstice, checked against
 * 日影規制 (建築基準法第56条の2・別表第4).
 */

import { BufferAttribute, BufferGeometry, DataTexture, DoubleSide, LinearFilter, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, NearestFilter, RGBAFormat, SRGBColorSpace, UnsignedByteType, type Object3D } from 'three';
import type { FeatureCollection } from 'geojson';
import { packFileUrl } from '@/data/coverage';
import { packLocalToLonLat } from '@/scene/site-frame';
import type { SiteScene } from '@/scene/site-scene';
import { BAND_NONE, type ShadowCheck, type ShadowClass, checkShadow, isShadowTarget, regulationHours, shadowGroupFor, SHADOW_DISTANCES } from '@/sun/nichiei';
import { type PlaneGrid, gridAround, shadowHoursCpu } from '@/sun/shadow-hours';
import { shadowHoursGpu } from '@/sun/shadow-gpu';
import { WINTER_SOLSTICE_DECLINATION, solarSamples } from '@/sun/solar';
import { getManifold } from '@/zoning/envelope';
import { zoneAt } from '@/zoning/jp/lookup';
import { zoneInfo } from '@/zoning/jp/rules';
import { requestGpuDevice } from '@/wind/gpu-device';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CONTROL = 'w-full rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-100';
const BUTTON = 'rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';
const STEP_MINUTES = 10;
const MAX_HOURS_COLOR = 6;

/** Shadow-hour colour: transparent at 0, then light violet to deep indigo. */
function hourColor(h: number): [number, number, number, number] {
  if (h <= 0) return [0, 0, 0, 0];
  const t = Math.min(1, h / MAX_HOURS_COLOR);
  return [Math.round(200 - 140 * t), Math.round(190 - 150 * t), Math.round(240 - 90 * t), Math.round(90 + 130 * t)];
}

export class ShadowPanel {
  private readonly scene: SiteScene;
  private readonly root: HTMLElement;
  private readonly source: HTMLSelectElement;
  private readonly zone: HTMLSelectElement;
  private readonly klass: HTMLSelectElement;
  private readonly plane: HTMLSelectElement;
  private readonly runButton: HTMLButtonElement;
  private readonly result: HTMLElement;
  private objects: Object3D[] = [];
  private busy = false;

  constructor(scene: SiteScene, host: HTMLElement) {
    this.scene = scene;
    this.root = el('div', 'flex flex-col gap-2 text-xs text-neutral-200');
    const row = (label: string, control: HTMLElement) => {
      const r = el('label', 'flex flex-col gap-0.5');
      r.append(el('span', 'text-neutral-400', label), control);
      return r;
    };
    this.source = el('select', CONTROL);
    this.source.append(new Option('Zoning envelope (after generating it in the Zoning tab)', 'envelope'), new Option('Existing buildings on site', 'existing'));
    this.zone = el('select', CONTROL);
    for (let c = 1; c <= 13; c++) {
      if (c === 10 || c === 12 || c === 13) continue; // 日影規制なし
      this.zone.append(new Option(`${c}: ${zoneInfo(c).name}`, String(c)));
    }
    this.klass = el('select', CONTROL);
    this.plane = el('select', CONTROL);
    this.runButton = el('button', BUTTON, 'Compute winter solstice shadow');
    this.runButton.type = 'button';
    this.result = el('div', 'flex flex-col gap-1');
    this.root.append(
      el('p', 'text-sm font-semibold text-neutral-100', 'Shadow regulation (winter solstice)'),
      row('Subject', this.source),
      row('Use district (selects the row of Appended Table 4)', this.zone),
      row('Limits (class set by local ordinance)', this.klass),
      row('Measurement plane height', this.plane),
      this.runButton,
      this.result,
      el('p', 'text-neutral-500', 'True solar time, sampled every 10 minutes. The class and the measurement plane are set by each local government\'s ordinance and are not in PLATEAU data; choose them per the ordinance. Not handled: relaxations under BSA Enforcement Order Art. 135-12 (roads, water, ground level differences).'),
    );
    host.append(this.root);
    this.zone.addEventListener('change', () => this.renderOptions());
    this.runButton.addEventListener('click', () => void this.run());
    scene.root.addEventListener('envelope', () => {
      if (scene.envelope) this.zone.value = String(scene.envelope.zoneCode);
      this.renderOptions();
      this.source.value = 'envelope';
    });
    scene.onDispose(() => this.clear());
    this.renderOptions();
    void this.loadZone();
  }

  private async loadZone(): Promise<void> {
    const { entry, pack } = this.scene.loaded;
    const url = entry.layers.zoning ? packFileUrl(entry, 'zoning.geojson') : null;
    if (!url) return;
    try {
      const fc = (await (await fetch(url)).json()) as FeatureCollection;
      const [lon, lat] = packLocalToLonLat(pack, ...this.scene.siteCenter);
      const z = zoneAt(fc, lon, lat);
      if (z.use && [...this.zone.options].some((o) => o.value === String(z.use!.code))) {
        this.zone.value = String(z.use.code);
        this.renderOptions();
      }
    } catch {
      // Manual selection still works.
    }
  }

  /** Current regulation settings, for the design tab's live check. */
  settings(): { zoneCode: number; limits: { near: number; far: number }; plane: number; target: ReturnType<typeof shadowGroupFor> } | null {
    const group = shadowGroupFor(Number(this.zone.value));
    const limits = group?.classes[this.klass.value as ShadowClass];
    if (!group || !limits) return null;
    return { zoneCode: Number(this.zone.value), limits, plane: Number(this.plane.value), target: group };
  }

  private renderOptions(): void {
    const g = shadowGroupFor(Number(this.zone.value));
    this.klass.replaceChildren();
    this.plane.replaceChildren();
    if (!g) return;
    for (const [k, v] of Object.entries(g.classes)) {
      // 号 (一)(二)(三) -> class (1)(2)(3)
      this.klass.append(new Option(`Class (${k}) 5-10 m: ${v.near} h / beyond 10 m: ${v.far} h`, k));
    }
    for (const h of g.measureHeights) this.plane.append(new Option(`${h} m`, String(h)));
  }

  private clear(): void {
    for (const o of this.objects) {
      this.scene.scene.remove(o);
      const m = o as Mesh;
      m.geometry?.dispose();
      const mat = m.material as MeshBasicMaterial | undefined;
      mat?.map?.dispose();
      mat?.dispose?.();
    }
    this.objects = [];
  }

  private async run(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.runButton.disabled = true;
    this.result.replaceChildren(el('p', 'text-neutral-400', 'Computing...'));
    try {
      const group = shadowGroupFor(Number(this.zone.value));
      if (!group) throw new Error('This use district has no shadow regulation');
      const limits = group.classes[this.klass.value as ShadowClass]!;
      const height = Number(this.plane.value);
      let tris: Float32Array;
      let subjectHeight: number;
      let storeys: number;
      if (this.source.value === 'envelope') {
        const env = this.scene.envelope;
        if (!env) throw new Error('Generate the envelope in the Zoning tab first');
        tris = env.positions;
        subjectHeight = env.maxHeight;
        storeys = env.storeys;
      } else {
        tris = this.scene.trianglesOf(this.scene.onSite);
        subjectHeight = 0;
        for (let k = 1; k < tris.length; k += 3) subjectHeight = Math.max(subjectHeight, tris[k]);
        storeys = Math.max(1, Math.round(subjectHeight / 3));
        if (tris.length === 0) throw new Error('There are no existing buildings on the site');
      }

      const { pack } = this.scene.loaded;
      const [, lat] = packLocalToLonLat(pack, ...this.scene.siteCenter);
      const [from, to] = regulationHours(lat);
      const suns = solarSamples(lat, WINTER_SOLSTICE_DECLINATION, from, to, STEP_MINUTES);
      const ring = this.scene.siteLocal;
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (const [x, z] of ring) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      // Low winter sun: shadows reach ~6.5 h in the early morning.
      const margin = Math.min(160, Math.max(30, 6.5 * (subjectHeight - height)));
      let spacing = 1;
      const grid0 = (s: number): PlaneGrid => gridAround(minX, minZ, maxX, maxZ, margin, s, height);
      while (grid0(spacing).nx * grid0(spacing).nz > 120_000) spacing *= 1.5;
      const grid = grid0(spacing);

      const t0 = performance.now();
      const gpu = await requestGpuDevice();
      const hours = gpu ? await shadowHoursGpu(gpu.device, tris, grid, suns, STEP_MINUTES / 60) : shadowHoursCpu(tris, grid, suns, STEP_MINUTES / 60);
      const ms = performance.now() - t0;
      const check = checkShadow(hours, grid, ring, limits);
      this.scene.results.shadow = { grid, hours, over: check.over, band: check.band };
      this.clear();
      await this.draw(grid, hours, check);
      this.renderResult(check, group.target, isShadowTarget(group, subjectHeight, storeys), subjectHeight, { from, to, ms, gpu: !!gpu, points: grid.nx * grid.nz, spacing, tris: tris.length / 9 });
    } catch (e) {
      this.result.replaceChildren(el('p', 'text-rose-400', `Shadow computation failed: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      this.busy = false;
      this.runButton.disabled = false;
    }
  }

  private async draw(grid: PlaneGrid, hours: Float32Array, check: ShadowCheck): Promise<void> {
    const { nx, nz, spacing, origin, height } = grid;
    const px = new Uint8Array(nx * nz * 4);
    for (let k = 0; k < nx * nz; k++) {
      const over = check.over[k] === 1;
      const c = over ? [220, 38, 38, 230] : hourColor(hours[k]);
      // Inside the 5 m line the regulation does not apply: fade it.
      const fade = check.band[k] === BAND_NONE && !over ? 0.45 : 1;
      px.set([c[0], c[1], c[2], Math.round(c[3] * fade)], 4 * k);
    }
    const tex = new DataTexture(px, nx, nz, RGBAFormat, UnsignedByteType);
    tex.colorSpace = SRGBColorSpace;
    tex.magFilter = NearestFilter;
    tex.minFilter = LinearFilter;
    tex.needsUpdate = true;
    const x0 = origin[0] - spacing / 2;
    const z0 = origin[1] - spacing / 2;
    const x1 = x0 + nx * spacing;
    const z1 = z0 + nz * spacing;
    const g = new BufferGeometry();
    const y = height + 0.02;
    g.setAttribute('position', new BufferAttribute(new Float32Array([x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1]), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 2, 1, 0, 3, 2]);
    const plane = new Mesh(g, new MeshBasicMaterial({ map: tex, transparent: true, side: DoubleSide, depthWrite: false }));
    plane.renderOrder = 7;
    this.scene.scene.add(plane);
    this.objects.push(plane);

    // 5 m and 10 m lines: the site boundary offset with round joins.
    const M = await getManifold();
    const cs = new M.CrossSection([this.scene.siteLocal.map(([x, z]) => [x, -z] as [number, number])]);
    for (const [d, color] of [[SHADOW_DISTANCES.near, 0xf59e0b], [SHADOW_DISTANCES.far, 0xdc2626]] as const) {
      const off = cs.offset(d, 'Round');
      for (const poly of off.toPolygons()) {
        const pts = [...poly, poly[0]].flatMap(([x, n]) => [x, y + 0.05, -n]);
        const lg = new BufferGeometry();
        lg.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
        const line = new Line(lg, new LineBasicMaterial({ color, depthTest: false, transparent: true }));
        line.renderOrder = 12;
        this.scene.scene.add(line);
        this.objects.push(line);
      }
      off.delete();
    }
    cs.delete();
  }

  private renderResult(c: ShadowCheck, target: string, isTarget: boolean, height: number, info: { from: number; to: number; ms: number; gpu: boolean; points: number; spacing: number; tris: number }): void {
    const fmt = (h: number) => `${h.toFixed(2)} h`;
    const out: HTMLElement[] = [];
    out.push(el('p', isTarget ? 'text-neutral-300' : 'text-amber-300', isTarget ? `Subject to the shadow regulation (${target}): yes, max height ${height.toFixed(1)} m` : `Not subject to the shadow regulation (${target}). Results below are for reference only.`));
    out.push(el('p', c.maxNear > c.limits.near ? 'text-rose-400' : 'text-emerald-300', `5-10 m band: max ${fmt(c.maxNear)} / limit ${c.limits.near} h${c.overNearArea ? `, ${Math.round(c.overNearArea)} m² over` : ''}`));
    out.push(el('p', c.maxFar > c.limits.far ? 'text-rose-400' : 'text-emerald-300', `Beyond 10 m: max ${fmt(c.maxFar)} / limit ${c.limits.far} h${c.overFarArea ? `, ${Math.round(c.overFarArea)} m² over` : ''}`));
    out.push(el('p', `font-medium ${c.pass ? 'text-emerald-300' : 'text-rose-400'}`, c.pass ? '→ Complies with the shadow regulation' : '→ Does not comply: red cells exceed the limit; lower or set back the massing'));
    out.push(
      el('p', 'font-mono text-[11px] text-neutral-500', `True solar time ${info.from}:00-${info.to}:00, ${info.points.toLocaleString('en-US')} points (${info.spacing.toFixed(1)} m), ${info.tris} triangles, ${info.gpu ? 'WebGPU' : 'CPU'} ${info.ms.toFixed(0)} ms`),
    );
    const legend = el('div', 'flex items-center gap-2 text-neutral-400');
    const bar = el('span', 'inline-block h-2 w-24 rounded-sm');
    bar.style.background = `linear-gradient(to right, rgba(${hourColor(0.2).slice(0, 3).join(',')},0.5), rgb(${hourColor(MAX_HOURS_COLOR).slice(0, 3).join(',')}))`;
    legend.append(el('span', '', '0 h'), bar, el('span', '', `${MAX_HOURS_COLOR} h`), el('span', 'ml-2 text-amber-400', '— 5 m'), el('span', 'text-red-500', '— 10 m'));
    out.push(legend);
    this.result.replaceChildren(...out);
  }
}
