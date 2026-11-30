/**
 * 設計 tab: edit a massing made of rectangular volumes and get live feedback
 * against the regulations already computed in the other tabs:
 *   - envelope overflow (red), 建蔽率, 容積率 (法52/53条 limits from the envelope),
 *   - 日影規制 with the shadow tab's settings, and the change in shadow on
 *     the neighbours compared with the buildings standing on the site today.
 * Schemes can be saved and compared side by side.
 */

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshStandardMaterial } from 'three';
import type { SiteScene } from '@/scene/site-scene';
import { type MassingResult, type Volume, buildMassing, newVolumeId, overflow } from '@/design/massing';
import { checkShadow, isShadowTarget } from '@/sun/nichiei';
import { type PlaneGrid, gridAround, shadowHoursCpu } from '@/sun/shadow-hours';
import { shadowHoursGpu } from '@/sun/shadow-gpu';
import { WINTER_SOLSTICE_DECLINATION, solarSamples } from '@/sun/solar';
import { regulationHours } from '@/sun/nichiei';
import { packLocalToLonLat } from '@/scene/site-frame';
import { requestGpuDevice } from '@/wind/gpu-device';
import type { ShadowPanel } from './shadow-panel';
import { ghostEnvelope } from './zoning-panel';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const BUTTON = 'rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';
const NUM = 'w-full rounded bg-neutral-800 px-1.5 py-0.5 text-xs text-neutral-100';
const SHADOW_STEP_MINUTES = 10;

interface Metrics {
  gfa: number;
  far: number;
  coverage: number;
  height: number;
  storeys: number;
  overflow: number | null;
  shadowPass: boolean | null;
  shadowMax: [number, number] | null;
  /** Neighbour area with at least 1 h more / less shadow than today (m^2). */
  shadowMore: number | null;
  shadowLess: number | null;
}

interface Scheme {
  name: string;
  volumes: Volume[];
  metrics: Metrics;
}

function flatGeometry(positions: Float32Array): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return g;
}

export class DesignPanel {
  private readonly scene: SiteScene;
  private readonly shadow: ShadowPanel;
  private readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly metricsBox: HTMLElement;
  private readonly schemesBox: HTMLElement;
  private readonly storey: HTMLInputElement;
  private readonly liveShadow: HTMLInputElement;
  private volumes: Volume[] = [];
  private schemes: Scheme[] = [];
  private mesh: Mesh | null = null;
  private overflowMesh: Mesh | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private token = 0;
  private last: Metrics | null = null;
  private baseline: { key: string; grid: PlaneGrid; hours: Float32Array } | null = null;

  constructor(scene: SiteScene, host: HTMLElement, shadow: ShadowPanel) {
    this.scene = scene;
    this.shadow = shadow;
    this.root = el('div', 'flex flex-col gap-2 text-xs text-neutral-200');
    this.storey = el('input', NUM);
    this.storey.type = 'number';
    this.storey.step = '0.1';
    this.storey.value = '3';
    const storeyRow = el('label', 'flex items-center gap-2');
    storeyRow.append(el('span', 'shrink-0 text-neutral-400', '樓層高 m'), this.storey);
    const live = el('label', 'flex items-center gap-2');
    this.liveShadow = el('input');
    this.liveShadow.type = 'checkbox';
    this.liveShadow.checked = true;
    live.append(this.liveShadow, el('span', '', '修改時即時檢核日影（用日影分頁的設定）'));
    const actions = el('div', 'flex gap-2');
    const add = el('button', BUTTON, '新增量體');
    add.type = 'button';
    const save = el('button', BUTTON, '存為方案');
    save.type = 'button';
    actions.append(add, save);
    this.list = el('div', 'flex flex-col gap-2');
    this.metricsBox = el('div', 'flex flex-col gap-0.5');
    this.schemesBox = el('div', 'flex flex-col gap-1');
    this.root.append(
      el('p', 'text-sm font-semibold text-neutral-100', '設計量體'),
      el('p', 'text-neutral-400', '矩形量體可疊層、旋轉。座標為相對基地中心的東、北距離（m）。'),
      storeyRow,
      live,
      this.list,
      actions,
      this.metricsBox,
      el('p', 'mt-1 font-medium text-neutral-300', '方案比較'),
      this.schemesBox,
      el('p', 'text-neutral-500', '容積率以延床面積直接計算，未扣除不算入部分（共用廊下、車庫等）。風場請到「行人風」分頁選「設計方案」。'),
    );
    host.append(this.root);

    add.addEventListener('click', () => {
      const base = this.volumes[this.volumes.length - 1] ?? this.defaultVolume();
      this.volumes.push({ ...base, id: newVolumeId(), name: `量體 ${this.volumes.length + 1}`, baseFloor: base.baseFloor + base.floors, floors: 1, width: base.width * 0.6, depth: base.depth * 0.6 });
      this.renderList();
      this.schedule();
    });
    save.addEventListener('click', () => this.saveScheme());
    this.storey.addEventListener('input', () => this.schedule());
    this.liveShadow.addEventListener('change', () => this.schedule());
    scene.root.addEventListener('envelope', () => this.schedule());
    scene.onDispose(() => this.dispose());

    this.volumes = [this.defaultVolume()];
    this.renderList();
    this.renderSchemes();
    this.schedule();
  }

  /** A volume aligned with the site's longest edge, ~70% of its size. */
  private defaultVolume(): Volume {
    const ring = this.scene.siteLocal.map(([x, z]) => [x, -z] as [number, number]);
    let best = 0;
    let angle = 0;
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > best) {
        best = len;
        angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      }
    }
    // Extent of the site along the chosen axes.
    const t = (angle * Math.PI) / 180;
    const ux = [Math.cos(t), Math.sin(t)];
    const uy = [-Math.sin(t), Math.cos(t)];
    const [cx, cz] = this.scene.siteCenter;
    const c = [cx, -cz];
    let w0 = Infinity, w1 = -Infinity, d0 = Infinity, d1 = -Infinity;
    for (const [x, y] of ring) {
      const a = (x - c[0]) * ux[0] + (y - c[1]) * ux[1];
      const b = (x - c[0]) * uy[0] + (y - c[1]) * uy[1];
      w0 = Math.min(w0, a); w1 = Math.max(w1, a);
      d0 = Math.min(d0, b); d1 = Math.max(d1, b);
    }
    const storey = Number(this.storey.value) || 3;
    const maxFloors = this.scene.envelope ? Math.max(1, Math.floor(this.scene.envelope.maxHeight / storey)) : 3;
    return {
      id: newVolumeId(),
      name: '量體 1',
      cx: c[0] + ((w0 + w1) / 2) * ux[0] + ((d0 + d1) / 2) * uy[0],
      cy: c[1] + ((w0 + w1) / 2) * ux[1] + ((d0 + d1) / 2) * uy[1],
      width: Math.round((w1 - w0) * 0.7 * 10) / 10,
      depth: Math.round((d1 - d0) * 0.7 * 10) / 10,
      rotationDeg: Math.round(angle * 10) / 10,
      baseFloor: 0,
      floors: Math.min(3, maxFloors),
    };
  }

  private renderList(): void {
    this.list.replaceChildren();
    const [cx, cz] = this.scene.siteCenter;
    this.volumes.forEach((v, idx) => {
      const card = el('div', 'rounded border border-neutral-700 p-2 flex flex-col gap-1');
      const head = el('div', 'flex items-center gap-2');
      head.append(el('span', 'font-medium text-neutral-200', v.name));
      const dup = el('button', BUTTON, '複製');
      dup.type = 'button';
      const del = el('button', BUTTON, '刪除');
      del.type = 'button';
      del.disabled = this.volumes.length === 1;
      head.append(dup, del);
      const grid = el('div', 'grid grid-cols-4 gap-1');
      const field = (label: string, get: () => number, set: (n: number) => void, step: number, min = -Infinity) => {
        const w = el('label', 'flex flex-col');
        w.append(el('span', 'text-[10px] text-neutral-500', label));
        const i = el('input', NUM);
        i.type = 'number';
        i.step = String(step);
        i.value = String(Math.round(get() * 100) / 100);
        i.addEventListener('input', () => {
          const n = Number(i.value);
          if (!Number.isFinite(n)) return;
          set(Math.max(min, n));
          this.schedule();
        });
        w.append(i);
        grid.append(w);
      };
      field('東 m', () => v.cx - cx, (n) => (v.cx = cx + n), 0.5);
      field('北 m', () => v.cy + cz, (n) => (v.cy = n - cz), 0.5);
      field('寬 m', () => v.width, (n) => (v.width = n), 0.5, 0.5);
      field('深 m', () => v.depth, (n) => (v.depth = n), 0.5, 0.5);
      field('轉角 °', () => v.rotationDeg, (n) => (v.rotationDeg = n), 1);
      field('起始層', () => v.baseFloor, (n) => (v.baseFloor = Math.round(n)), 1, 0);
      field('層數', () => v.floors, (n) => (v.floors = Math.round(n)), 1, 1);
      dup.addEventListener('click', () => {
        this.volumes.splice(idx + 1, 0, { ...v, id: newVolumeId(), name: `${v.name}′`, cx: v.cx + 2, cy: v.cy - 2 });
        this.renderList();
        this.schedule();
      });
      del.addEventListener('click', () => {
        this.volumes.splice(idx, 1);
        this.renderList();
        this.schedule();
      });
      card.append(head, grid);
      this.list.append(card);
    });
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), 150);
  }

  private setMesh(kind: 'mesh' | 'overflowMesh', positions: Float32Array | null, color: number, opts: { opacity?: number; offset?: boolean } = {}): void {
    const old = this[kind];
    if (old) {
      this.scene.scene.remove(old);
      old.geometry.dispose();
      (old.material as MeshStandardMaterial).dispose();
      this[kind] = null;
    }
    if (!positions || positions.length === 0) return;
    const mat = new MeshStandardMaterial({
      color,
      roughness: 0.8,
      transparent: (opts.opacity ?? 1) < 1,
      opacity: opts.opacity ?? 1,
      side: DoubleSide,
      ...(opts.offset ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } : {}),
    });
    const m = new Mesh(flatGeometry(positions), mat);
    m.renderOrder = opts.offset ? 9 : 5;
    this.scene.scene.add(m);
    this[kind] = m;
  }

  private async update(): Promise<void> {
    const token = ++this.token;
    const storey = Number(this.storey.value) || 3;
    let massing: MassingResult;
    try {
      massing = await buildMassing(this.volumes, storey);
    } catch (e) {
      this.metricsBox.replaceChildren(el('p', 'text-rose-400', `量體錯誤：${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    if (token !== this.token) return;
    this.scene.setOnSiteVisible(false);
    this.scene.massing = { positions: massing.positions };
    if (this.scene.envelopeMesh) ghostEnvelope(this.scene.envelopeMesh);
    this.setMesh('mesh', massing.positions, 0xf1e9da);

    const env = this.scene.envelope;
    const siteArea = env?.siteArea ?? this.siteArea();
    const metrics: Metrics = {
      gfa: massing.grossFloorArea,
      far: (massing.grossFloorArea / siteArea) * 100,
      coverage: (massing.buildingArea / siteArea) * 100,
      height: massing.maxHeight,
      storeys: massing.storeys,
      overflow: null,
      shadowPass: null,
      shadowMax: null,
      shadowMore: null,
      shadowLess: null,
    };
    if (env) {
      const o = await overflow(massing.meshEN, env.meshEN);
      if (token !== this.token) return;
      metrics.overflow = o.volume;
      this.setMesh('overflowMesh', o.positions, 0xef4444, { opacity: 0.85, offset: true });
    } else {
      this.setMesh('overflowMesh', null, 0);
    }
    this.renderMetrics(metrics, massing, false);

    const settings = this.shadow.settings();
    if (this.liveShadow.checked && settings && massing.positions.length) {
      const res = await this.shadowCheck(massing.positions, settings.plane, settings.limits);
      if (token !== this.token) return;
      metrics.shadowPass = res.pass;
      metrics.shadowMax = [res.maxNear, res.maxFar];
      metrics.shadowMore = res.more;
      metrics.shadowLess = res.less;
      const target = settings.target ? isShadowTarget(settings.target, massing.maxHeight, massing.storeys) : true;
      if (!target) metrics.shadowPass = true;
    }
    this.last = metrics;
    this.renderMetrics(metrics, massing, true);
  }

  private siteArea(): number {
    const r = this.scene.siteLocal;
    let s = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    return Math.abs(s) / 2;
  }

  /** Shadow hours of the massing and of today's buildings on the same grid. */
  private async shadowCheck(tris: Float32Array, plane: number, limits: { near: number; far: number }) {
    const ring = this.scene.siteLocal;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of ring) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const { pack } = this.scene.loaded;
    const [, lat] = packLocalToLonLat(pack, ...this.scene.siteCenter);
    const [from, to] = regulationHours(lat);
    const suns = solarSamples(lat, WINTER_SOLSTICE_DECLINATION, from, to, SHADOW_STEP_MINUTES);
    const per = SHADOW_STEP_MINUTES / 60;
    const gpu = await requestGpuDevice();
    const run = (t: Float32Array, g: PlaneGrid) => (gpu ? shadowHoursGpu(gpu.device, t, g, suns, per) : Promise.resolve(shadowHoursCpu(t, g, suns, per)));
    // One fixed grid per plane height so schemes are comparable.
    const key = `${plane}`;
    if (!this.baseline || this.baseline.key !== key) {
      const grid = gridAround(minX, minZ, maxX, maxZ, 90, 1.5, plane);
      const existing = this.scene.trianglesOf(this.scene.onSite);
      this.baseline = { key, grid, hours: existing.length ? await run(existing, grid) : new Float32Array(grid.nx * grid.nz) };
    }
    const { grid, hours: before } = this.baseline;
    const hours = await run(tris, grid);
    const check = checkShadow(hours, grid, ring, limits);
    let more = 0;
    let less = 0;
    const cell = grid.spacing * grid.spacing;
    for (let k = 0; k < hours.length; k++) {
      if (check.band[k] === 0) continue; // inside the site or within 5 m: not a neighbour effect we report
      const d = hours[k] - before[k];
      if (d >= 1) more += cell;
      else if (d <= -1) less += cell;
    }
    return { pass: check.pass, maxNear: check.maxNear, maxFar: check.maxFar, more, less };
  }

  private renderMetrics(m: Metrics, massing: MassingResult, done: boolean): void {
    const env = this.scene.envelope;
    const fmt = (v: number) => Math.round(v).toLocaleString('en-US');
    const ok = (good: boolean) => (good ? 'text-emerald-300' : 'text-rose-400');
    const out: HTMLElement[] = [];
    out.push(el('p', 'font-medium text-neutral-200', `延床 ${fmt(m.gfa)} m²・${m.storeys} 層・最高 ${m.height.toFixed(1)} m`));
    if (env) {
      const coverLimit = (env.coverageArea / env.siteArea) * 100;
      const farLimit = (env.farArea / env.siteArea) * 100;
      out.push(el('p', ok(m.coverage <= coverLimit + 1e-6), `建蔽率 ${m.coverage.toFixed(1)}%（上限 ${coverLimit.toFixed(0)}%）`));
      out.push(el('p', ok(m.far <= farLimit + 1e-6), `容積率 ${m.far.toFixed(1)}%（上限 ${farLimit.toFixed(0)}%，剩餘 ${fmt(Math.max(0, env.farArea - m.gfa))} m²）`));
      out.push(el('p', ok((m.overflow ?? 0) < 0.5), m.overflow && m.overflow >= 0.5 ? `超出法規量體 ${fmt(m.overflow)} m³（紅色部分）` : '在法規量體內'));
    } else {
      out.push(el('p', 'text-amber-300', '尚未生成法規量體：建蔽率、容積率、斜線無從比較。'));
    }
    if (m.shadowPass !== null && m.shadowMax) {
      out.push(el('p', ok(m.shadowPass), `日影規制：${m.shadowPass ? '符合' : '不符合'}（5–10 m 最長 ${m.shadowMax[0].toFixed(2)} h，10 m 以上 ${m.shadowMax[1].toFixed(2)} h）`));
      out.push(el('p', 'text-neutral-400', `與現況相比，鄰地日影多 1 h 以上：${fmt(m.shadowMore ?? 0)} m²，少 1 h 以上：${fmt(m.shadowLess ?? 0)} m²`));
    } else if (done && this.liveShadow.checked) {
      out.push(el('p', 'text-neutral-500', '日影：此用途地域不適用，或日影分頁尚未設定。'));
    } else if (!done) {
      out.push(el('p', 'text-neutral-500', '日影計算中…'));
    }
    const plates = el('p', 'font-mono text-[11px] text-neutral-500');
    plates.textContent = massing.floorAreas.map((a, k) => `${k + 1}F ${fmt(a)}`).join('  ');
    out.push(plates);
    this.metricsBox.replaceChildren(...out);
  }

  private saveScheme(): void {
    if (!this.last) return;
    const letter = String.fromCharCode(65 + this.schemes.length);
    this.schemes.push({ name: `方案 ${letter}`, volumes: this.volumes.map((v) => ({ ...v })), metrics: { ...this.last } });
    this.renderSchemes();
  }

  private renderSchemes(): void {
    this.schemesBox.replaceChildren();
    if (this.schemes.length === 0) {
      this.schemesBox.append(el('p', 'text-neutral-500', '還沒有存下的方案。'));
      return;
    }
    const table = el('table', 'w-full text-[11px]');
    const head = el('tr', 'text-left text-neutral-500');
    for (const h of ['', '延床', '容積', '建蔽', '高', '超出', '日影', '鄰地+1h', '']) head.append(el('th', 'pr-1 font-normal', h));
    table.append(head);
    const fmt = (v: number) => Math.round(v).toLocaleString('en-US');
    this.schemes.forEach((s, idx) => {
      const m = s.metrics;
      const tr = el('tr', 'border-t border-neutral-800');
      const cells = [
        s.name,
        fmt(m.gfa),
        `${m.far.toFixed(0)}%`,
        `${m.coverage.toFixed(0)}%`,
        `${m.height.toFixed(1)}`,
        m.overflow === null ? '–' : fmt(m.overflow),
        m.shadowPass === null ? '–' : m.shadowPass ? '○' : '×',
        m.shadowMore === null ? '–' : fmt(m.shadowMore),
      ];
      for (const c of cells) tr.append(el('td', 'pr-1', c));
      const td = el('td', '');
      const load = el('button', 'underline', '載入');
      load.type = 'button';
      load.addEventListener('click', () => {
        this.volumes = s.volumes.map((v) => ({ ...v, id: newVolumeId() }));
        this.renderList();
        this.schedule();
      });
      const del = el('button', 'ml-1 underline text-neutral-500', '刪');
      del.type = 'button';
      del.addEventListener('click', () => {
        this.schemes.splice(idx, 1);
        this.renderSchemes();
      });
      td.append(load, del);
      tr.append(td);
      table.append(tr);
    });
    this.schemesBox.append(table);
  }

  private dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.token++;
    this.setMesh('mesh', null, 0);
    this.setMesh('overflowMesh', null, 0);
    this.scene.massing = null;
  }
}
