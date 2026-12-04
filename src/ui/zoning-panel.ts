/**
 * Zoning envelope (法規量體) panel inside the 3D site view (Japan).
 *
 * Reads the zone at the site centre from the pack's zoning.geojson (PLATEAU
 * urf), lets the user mark road edges and override every parameter, then
 * builds the maximum envelope (src/zoning/envelope.ts) and shows how much
 * each rule group removes.
 *
 * All text that may come from data (place names, notification numbers) is
 * written with textContent.
 */

import { BufferAttribute, BufferGeometry, DoubleSide, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D } from 'three';
import type { FeatureCollection } from 'geojson';
import { packFileUrl } from '@/data/coverage';
import { packLocalToLonLat } from '@/scene/site-frame';
import type { SiteScene } from '@/scene/site-scene';
import { ccw, computeEnvelope, type EnvelopeResult } from '@/zoning/envelope';
import { type EdgeSpec, type JpZoningInput, type RuleGroup, type Vec2, jpRules, zoneInfo } from '@/zoning/jp/rules';
import { type ZoneAtPoint, zoneAt } from '@/zoning/jp/lookup';
import table from '@/zoning/jp/zoning-table.json';
import { DIRECTIONS_16 } from './wind-panel';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CONTROL = 'w-full rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-100';
const SMALL = 'w-14 rounded bg-neutral-800 px-1.5 py-0.5 text-xs text-neutral-100';
const BUTTON = 'rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';
const MAX_EDGES = 16;

/** English use-district name for a PLATEAU code (zoning-table.json), not the Japanese name in the data. */
function useDistrictName(code: number): string {
  return (table.zones as Record<string, { name: string } | undefined>)[String(code)]?.name ?? `Use district code ${code}`;
}

/** PLATEAU urf fire district codes: 24 防火地域, 25 準防火地域. */
function fireDistrictName(code: number): string {
  if (code === 24) return 'Fire prevention district';
  if (code === 25) return 'Quasi-fire prevention district';
  return 'Fire district';
}

const GROUP_COLORS: Record<RuleGroup, number> = {
  absolute: 0x8b5cf6,
  heightDistrict: 0xa855f7,
  road: 0xef4444,
  adjacent: 0xf59e0b,
  north: 0x3b82f6,
  tokyoHeight: 0x06b6d4,
};

/** Faint shell so a design massing inside the envelope stays visible. */
export function ghostEnvelope(mesh: Mesh): void {
  const m = mesh.material as MeshStandardMaterial;
  m.opacity = 0.15;
  m.depthWrite = false;
  m.needsUpdate = true;
}

function flatGeometry(positions: Float32Array): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  const n = new Float32Array(positions.length);
  for (let o = 0; o < positions.length; o += 9) {
    const ux = positions[o + 3] - positions[o], uy = positions[o + 4] - positions[o + 1], uz = positions[o + 5] - positions[o + 2];
    const vx = positions[o + 6] - positions[o], vy = positions[o + 7] - positions[o + 1], vz = positions[o + 8] - positions[o + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (let k = 0; k < 3; k++) { n[o + 3 * k] = nx; n[o + 3 * k + 1] = ny; n[o + 3 * k + 2] = nz; }
  }
  g.setAttribute('normal', new BufferAttribute(n, 3));
  return g;
}

/** Outward bearing of edge a->b of a counter-clockwise (east, north) ring, degrees clockwise from north. */
function outwardBearing(a: Vec2, b: Vec2): number {
  const tx = b[0] - a[0];
  const ty = b[1] - a[1];
  const deg = (Math.atan2(ty, -tx) * 180) / Math.PI; // outward (ty, -tx): atan2(east, north)
  return (deg + 360) % 360;
}

export class ZoningPanel {
  private readonly scene: SiteScene;
  private readonly root: HTMLElement;
  /** Site ring in (east, north), counter-clockwise. */
  private readonly ring: Vec2[];
  private edges: EdgeSpec[];
  private zone: ZoneAtPoint | null = null;

  private readonly zoneSelect: HTMLSelectElement;
  private readonly far: HTMLInputElement;
  private readonly bcr: HTMLInputElement;
  private readonly absHeight: HTMLInputElement;
  private readonly hdMax: HTMLInputElement;
  private readonly tokyoHd: HTMLSelectElement;
  private readonly shadow: HTMLInputElement;
  private readonly corner: HTMLInputElement;
  private readonly fireproof: HTMLInputElement;
  private readonly floorHeight: HTMLInputElement;
  private readonly hideExisting: HTMLInputElement;
  private readonly sourceNote: HTMLElement;
  private readonly edgeList: HTMLElement;
  private readonly result: HTMLElement;
  private readonly runButton: HTMLButtonElement;
  private objects: Object3D[] = [];
  private removedMeshes = new Map<RuleGroup, Mesh>();
  private edgeLines: Line[] = [];
  private busy = false;
  /** Resolves once the zone at the site centre has been read (or failed). */
  readonly ready: Promise<void>;

  /** Called whenever the edge settings change, so the caller can keep them for this site. */
  private readonly onEdgesChange: ((edges: EdgeSpec[]) => void) | undefined;

  /**
   * `opts.edges`: edge settings remembered from an earlier visit to the same
   * site (same ring, so the same edge order); ignored if the count differs.
   */
  constructor(scene: SiteScene, host: HTMLElement, opts: { edges?: readonly EdgeSpec[]; onEdgesChange?: (edges: EdgeSpec[]) => void } = {}) {
    this.scene = scene;
    this.onEdgesChange = opts.onEdgesChange;
    // Scene frame (x east, z south) -> (east, north).
    this.ring = ccw(scene.siteLocal.map(([x, z]) => [x, -z] as Vec2));
    this.edges =
      opts.edges && opts.edges.length === this.ring.length
        ? opts.edges.map((e) => ({ ...e }))
        : this.ring.map(() => ({ kind: 'adjacent' }));

    this.root = el('div', 'flex flex-col gap-2 text-xs text-neutral-200');
    this.root.append(el('p', 'text-sm font-semibold text-neutral-100', 'Maximum zoning envelope (Japan)'));
    this.sourceNote = el('p', 'text-neutral-400', 'Loading use district data...');

    const row = (label: string, control: HTMLElement) => {
      const r = el('label', 'flex flex-col gap-0.5');
      r.append(el('span', 'text-neutral-400', label), control);
      return r;
    };
    const num = (value: string, step = '1') => {
      const i = el('input', CONTROL);
      i.type = 'number';
      i.step = step;
      i.value = value;
      return i;
    };
    this.zoneSelect = el('select', CONTROL);
    for (const [code, z] of Object.entries(table.zones)) this.zoneSelect.append(new Option(`${code}: ${z.name}`, code));
    this.far = num('200', '10');
    this.bcr = num('60', '10');
    this.absHeight = num('', '1');
    this.absHeight.placeholder = 'None';
    this.hdMax = num('', '1');
    this.hdMax.placeholder = 'None';
    this.tokyoHd = el('select', CONTROL);
    const hds = table.tokyoHeightDistricts;
    this.tokyoHd.append(new Option('Not applied (category not in the data)', ''), new Option(hds['1'].name, '1'), new Option(hds['2'].name, '2'), new Option(hds['3'].name, '3'));
    const check = (label: string, checked = false) => {
      const wrap = el('label', 'flex items-center gap-2');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = checked;
      wrap.append(c, el('span', '', label));
      return { wrap, c };
    };
    const sh = check('Shadow regulation applies (exempts the north-side setback plane in medium-high zones)');
    this.shadow = sh.c;
    const co = check('Corner lot relaxation, BCR +10% (BSA Art. 53(3) item 2)');
    this.corner = co.c;
    const fp = check('Fire-resistant building in a fire / quasi-fire prevention district, BCR +10% (BSA Art. 53(3) item 1)');
    this.fireproof = fp.c;
    this.floorHeight = num('3', '0.1');
    const he = check('Hide existing buildings on site', true);
    this.hideExisting = he.c;

    const grid2 = el('div', 'grid grid-cols-2 gap-2');
    grid2.append(row('Designated FAR (%)', this.far), row('Designated BCR (%)', this.bcr), row('Absolute height limit (m, BSA Art. 55)', this.absHeight), row('Height control district max (m)', this.hdMax));

    this.edgeList = el('div', 'flex flex-col gap-1');
    this.runButton = el('button', BUTTON, 'Generate envelope');
    this.runButton.type = 'button';
    this.result = el('div', 'flex flex-col gap-1');

    this.root.append(
      this.sourceNote,
      row('Use district', this.zoneSelect),
      grid2,
      row('Height control district (slant-plane type, Tokyo)', this.tokyoHd),
      sh.wrap,
      co.wrap,
      fp.wrap,
      el('p', 'mt-1 font-medium text-neutral-300', 'Site boundary (BSA Art. 43: at least one edge must front a road)'),
      this.edgeList,
      row('Floor height (m, for the gross floor area estimate)', this.floorHeight),
      he.wrap,
      this.runButton,
      this.result,
      el('p', 'text-neutral-500', 'Legal interpretation not yet reviewed by an architect. Not handled: two or more front roads (BSA Enforcement Order Art. 132), sky factor, shadow regulation check, district plans.'),
    );
    host.append(this.root);

    this.renderEdges();
    this.runButton.addEventListener('click', () => void this.generate());
    this.hideExisting.addEventListener('change', () => scene.setOnSiteVisible(!this.hideExisting.checked || this.objects.length === 0));
    scene.onDispose(() => this.clear());
    this.ready = this.loadZone();
  }

  /** Mark road edges and build the envelope (used by the demo site). */
  async applyPreset(preset: { roads: { edge: number; width: number; setback?: number }[] }): Promise<void> {
    await this.ready;
    for (const r of preset.roads) {
      if (r.edge < this.edges.length) this.edges[r.edge] = { kind: 'road', roadWidth: r.width, setback: r.setback ?? 0 };
    }
    this.onEdgesChange?.(this.edges.map((e) => ({ ...e })));
    this.renderEdges();
    await this.generate();
  }

  private async loadZone(): Promise<void> {
    const { entry, pack } = this.scene.loaded;
    const [cx, cz] = this.scene.siteCenter;
    const [lon, lat] = packLocalToLonLat(pack, cx, cz);
    if (entry.country !== 'JP') {
      this.sourceNote.textContent = 'Site is not in Japan: only Japanese regulations are implemented so far (Taiwan is planned). The result below is a trial calculation under Japanese rules; enter the parameters manually.';
      return;
    }
    const url = entry.layers.zoning ? packFileUrl(entry, 'zoning.geojson') : null;
    if (!url) {
      this.sourceNote.textContent = 'This data pack has no use district data; enter the parameters manually.';
      return;
    }
    try {
      const fc = (await (await fetch(url)).json()) as FeatureCollection;
      this.zone = zoneAt(fc, lon, lat);
    } catch (e) {
      this.sourceNote.textContent = `Failed to load use district data: ${e instanceof Error ? e.message : String(e)}`;
      return;
    }
    const z = this.zone;
    if (!z.use) {
      this.sourceNote.textContent = 'The site centre is not inside any use district (outside the data coverage); enter the parameters manually.';
      return;
    }
    if (z.use.code >= 1 && z.use.code <= 13) this.zoneSelect.value = String(z.use.code);
    if (z.use.floorAreaRate) this.far.value = String(z.use.floorAreaRate);
    if (z.use.buildingCoverageRate) this.bcr.value = String(z.use.buildingCoverageRate);
    if (z.use.heightLimit) this.absHeight.value = String(z.use.heightLimit);
    if (z.heightDistrict?.maxHeight) this.hdMax.value = String(z.heightDistrict.maxHeight);
    const parts = [
      useDistrictName(z.use.code),
      `FAR ${z.use.floorAreaRate ?? '?'}%, BCR ${z.use.buildingCoverageRate ?? '?'}%`,
      z.use.heightLimit ? `Absolute height limit ${z.use.heightLimit} m` : '',
      z.heightDistrict ? (z.heightDistrict.maxHeight ? `Height control district, max ${z.heightDistrict.maxHeight} m` : 'Height control district (slant-plane type; choose the category manually)') : '',
      z.fire ? fireDistrictName(z.fire.code) : '',
    ].filter(Boolean);
    this.sourceNote.textContent = `PLATEAU city planning data: ${parts.join('; ')}`;
  }

  private renderEdges(): void {
    this.edgeList.replaceChildren();
    if (this.ring.length > MAX_EDGES) {
      this.edgeList.append(el('p', 'text-amber-300', `The site has ${this.ring.length} edges (a circle or a very finely divided polygon), which is not suitable for zoning analysis. Go back to the map and select a rectangle or polygon instead.`));
      this.runButton.disabled = true;
      return;
    }
    this.ring.forEach((a, k) => {
      const b = this.ring[(k + 1) % this.ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const bearing = outwardBearing(a, b);
      const dir = DIRECTIONS_16[Math.round(bearing / 22.5) % 16];
      const rowEl = el('div', 'flex items-center gap-1.5');
      const kind = el('select', 'rounded bg-neutral-800 px-1 py-0.5 text-xs text-neutral-100');
      kind.append(new Option('Adjacent lot', 'adjacent'), new Option('Road', 'road'));
      kind.value = this.edges[k].kind;
      const width = el('input', SMALL);
      width.type = 'number';
      width.step = '0.5';
      width.placeholder = 'Width';
      width.value = String(this.edges[k].roadWidth ?? 4);
      const setback = el('input', SMALL);
      setback.type = 'number';
      setback.step = '0.5';
      setback.placeholder = 'Setback';
      setback.value = String(this.edges[k].setback ?? 0);
      const sync = () => {
        const road = kind.value === 'road';
        width.disabled = !road;
        setback.disabled = !road;
        this.edges[k] = road ? { kind: 'road', roadWidth: Math.max(0, Number(width.value) || 0), setback: Math.max(0, Number(setback.value) || 0) } : { kind: 'adjacent' };
        this.onEdgesChange?.(this.edges.map((e) => ({ ...e })));
        this.drawEdges();
      };
      kind.addEventListener('change', sync);
      width.addEventListener('input', sync);
      setback.addEventListener('input', sync);
      rowEl.addEventListener('mouseenter', () => this.drawEdges(k));
      rowEl.addEventListener('mouseleave', () => this.drawEdges());
      rowEl.append(el('span', 'w-24 shrink-0 text-neutral-300', `Edge ${k + 1} ${dir} ${len.toFixed(1)} m`), kind, width, setback);
      this.edgeList.append(rowEl);
      sync();
    });
    this.edgeList.append(el('p', 'text-neutral-500', 'Columns: type, road width (m), setback (m, BSA Art. 56(2)). Hover a row to highlight that edge in 3D.'));
  }

  /** Road edges in blue with the road strip, the hovered edge in yellow. */
  private drawEdges(highlight = -1): void {
    for (const l of this.edgeLines) {
      this.scene.scene.remove(l);
      l.geometry.dispose();
      (l.material as LineBasicMaterial).dispose();
    }
    this.edgeLines = [];
    this.ring.forEach((a, k) => {
      const e = this.edges[k];
      if (e.kind !== 'road' && k !== highlight) return;
      const b = this.ring[(k + 1) % this.ring.length];
      const pts: number[] = [a[0], 0.4, -a[1], b[0], 0.4, -b[1]];
      if (e.kind === 'road' && e.roadWidth) {
        // Far side of the road: offset outward by the width.
        const tx = b[0] - a[0];
        const ty = b[1] - a[1];
        const len = Math.hypot(tx, ty);
        const ox = (ty / len) * e.roadWidth;
        const oy = (-tx / len) * e.roadWidth;
        pts.push(b[0] + ox, 0.4, -(b[1] + oy), a[0] + ox, 0.4, -(a[1] + oy), a[0], 0.4, -a[1]);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
      const line = new Line(g, new LineBasicMaterial({ color: k === highlight ? 0xfacc15 : 0x2563eb, depthTest: false, transparent: true }));
      line.renderOrder = 11;
      this.scene.scene.add(line);
      this.edgeLines.push(line);
    });
  }

  private input(): JpZoningInput {
    const opt = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const absoluteHeight = opt(this.absHeight.value);
    const heightDistrictMax = opt(this.hdMax.value);
    const hd = this.tokyoHd.value as '' | '1' | '2' | '3';
    return {
      ring: this.ring,
      edges: this.edges,
      zoneCode: Number(this.zoneSelect.value),
      floorAreaRate: Number(this.far.value) || 0,
      buildingCoverageRate: Number(this.bcr.value) || 0,
      ...(absoluteHeight ? { absoluteHeight } : {}),
      ...(heightDistrictMax ? { heightDistrictMax } : {}),
      ...(hd ? { tokyoHeightDistrict: hd } : {}),
      shadowRegulation: this.shadow.checked,
    };
  }

  private clear(): void {
    for (const o of [...this.objects, ...this.removedMeshes.values()]) {
      this.scene.scene.remove(o);
      const m = o as Mesh;
      m.geometry?.dispose();
      (m.material as MeshBasicMaterial | undefined)?.dispose?.();
    }
    this.objects = [];
    this.removedMeshes.clear();
  }

  async generate(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.runButton.disabled = true;
    this.result.replaceChildren(el('p', 'text-neutral-400', 'Computing...'));
    try {
      const input = this.input();
      if (!input.edges.some((e) => e.kind === 'road')) {
        this.result.replaceChildren(el('p', 'text-amber-300', 'Set at least one edge to Road in the site boundary list below, with its width (road frontage requirement, BSA Art. 43). The tool has no road data yet, so all edges start as adjacent lots.'));
        return;
      }
      const rules = jpRules(input);
      const bonus = (this.corner.checked ? 10 : 0) + (this.fireproof.checked ? 10 : 0);
      const env = await computeEnvelope(input, rules, { floorHeight: Number(this.floorHeight.value) || 3, coverageBonus: bonus, withRemovedMeshes: true });
      this.clear();
      const mesh = new Mesh(flatGeometry(env.positions), new MeshStandardMaterial({ color: 0x14b8a6, transparent: true, opacity: 0.7, roughness: 0.6, side: DoubleSide }));
      mesh.renderOrder = 4;
      this.scene.scene.add(mesh);
      this.objects.push(mesh);
      this.scene.envelopeMesh = mesh;
      if (this.scene.massing) ghostEnvelope(mesh);
      for (const g of env.groups) {
        if (!g.positions) continue;
        const m = new Mesh(flatGeometry(g.positions), new MeshBasicMaterial({ color: GROUP_COLORS[g.group], transparent: true, opacity: 0.25, depthWrite: false, side: DoubleSide }));
        m.visible = false;
        m.renderOrder = 6;
        this.scene.scene.add(m);
        this.removedMeshes.set(g.group, m);
      }
      this.scene.setOnSiteVisible(!this.hideExisting.checked);
      this.scene.envelope = {
        positions: env.positions,
        meshEN: env.meshEN,
        zoneCode: input.zoneCode,
        maxHeight: env.maxHeight,
        storeys: env.floors.length,
        farArea: env.farArea,
        coverageArea: env.coverageArea,
        siteArea: env.siteArea,
      };
      this.scene.results.envelopeParts = env.groups.filter((g) => g.positions).map((g) => ({ label: g.label, positions: g.positions! }));
      this.scene.results.roads = input.edges.flatMap((e, k) =>
        e.kind === 'road' ? [{ a: input.ring[k], b: input.ring[(k + 1) % input.ring.length], width: e.roadWidth ?? 0 }] : [],
      );
      this.scene.root.dispatchEvent(new CustomEvent('envelope'));
      this.renderResult(env, rules.length);
    } catch (e) {
      this.result.replaceChildren(el('p', 'text-rose-400', `Envelope computation failed: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      this.busy = false;
      this.runButton.disabled = this.ring.length > MAX_EDGES;
    }
  }

  private renderResult(env: EnvelopeResult, ruleCount: number): void {
    const zone = zoneInfo(Number(this.zoneSelect.value));
    const fmt = (v: number) => Math.round(v).toLocaleString('en-US');
    const out: HTMLElement[] = [];
    out.push(el('p', 'font-medium text-teal-300', `${zone.name}: volume ${fmt(env.volume)} m³, max height ${env.maxHeight.toFixed(1)} m (${ruleCount} limit surfaces)`));
    out.push(el('p', '', `Site ${fmt(env.siteArea)} m², BCR cap ${fmt(env.coverageArea)} m²`));
    out.push(
      el('p', '', `FAR ${env.farRate.toFixed(0)}%${env.farRoadLimited ? ' (limited by the front road width, BSA Art. 52(2))' : ''} → gross floor area cap ${fmt(env.farArea)} m²`),
    );
    out.push(el('p', '', `The envelope holds ${fmt(env.envelopeFloorArea)} m² of gross floor area within the BCR (${env.floors.length} floors)`));
    out.push(
      el(
        'p',
        env.governing === 'far' ? 'text-emerald-300' : 'text-amber-300',
        env.governing === 'far' ? '→ FAR governs the total; the envelope shape has room to adjust.' : '→ Setback planes and height limits govern the total; the FAR cannot be fully used.',
      ),
    );
    const floors = el('p', 'font-mono text-[11px] text-neutral-400');
    floors.textContent = env.floors.map((f) => `${f.level}F ${fmt(f.usable)}${f.usable < f.envelopeArea ? '*' : ''}`).join('  ') + (env.floors.some((f) => f.usable < f.envelopeArea) ? '  (* limited by BCR)' : '');
    out.push(floors);
    out.push(el('p', 'mt-1 font-medium text-neutral-300', 'Volume removed by each rule (check to show)'));
    for (const g of env.groups) {
      const wrap = el('label', 'flex items-start gap-2');
      const c = el('input');
      c.type = 'checkbox';
      c.disabled = !this.removedMeshes.has(g.group);
      c.addEventListener('change', () => {
        const m = this.removedMeshes.get(g.group);
        if (m) m.visible = c.checked;
      });
      const sw = el('span', 'mt-0.5 inline-block h-3 w-3 shrink-0 rounded-sm');
      sw.style.background = `#${GROUP_COLORS[g.group].toString(16).padStart(6, '0')}`;
      const text = el('span', '');
      text.textContent = `${g.label}: ${fmt(g.removed)} m³ (${g.laws.join('; ')})`;
      wrap.append(c, sw, text);
      out.push(wrap);
    }
    this.result.replaceChildren(...out);
  }
}
