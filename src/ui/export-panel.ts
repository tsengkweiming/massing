/** 匯出 tab: Rhino .3dm, glTF, DXF and CSV of whatever the other tabs have computed. */

import type { SiteScene } from '@/scene/site-scene';
import { collectExportModel } from '@/export/collect';
import { toCsv } from '@/export/csv';
import { toDxf } from '@/export/dxf';
import type { ExportModel } from '@/export/model';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const BUTTON = 'rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';

export function download(name: string, data: BlobPart, type: string): void {
  const blob = new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export class ExportPanel {
  private readonly scene: SiteScene;
  readonly root: HTMLElement;
  private readonly radius: HTMLInputElement;
  private readonly absolute: HTMLInputElement;
  private readonly status: HTMLElement;
  private readonly summary: HTMLElement;

  constructor(scene: SiteScene, host: HTMLElement) {
    this.scene = scene;
    this.root = el('div', 'flex flex-col gap-2 text-xs text-neutral-200');
    this.radius = el('input', 'w-20 rounded bg-neutral-800 px-1.5 py-0.5 text-xs text-neutral-100');
    this.radius.type = 'number';
    this.radius.value = '200';
    this.radius.step = '50';
    const rRow = el('label', 'flex items-center gap-2');
    rRow.append(el('span', 'text-neutral-400', 'Surrounding buildings radius m'), this.radius);
    this.absolute = el('input');
    this.absolute.type = 'checkbox';
    const aRow = el('label', 'flex items-center gap-2');
    aRow.append(this.absolute, el('span', '', 'Use absolute projected coordinates (default: local coordinates from the data pack origin)'));
    const buttons = el('div', 'grid grid-cols-2 gap-2');
    const mk = (label: string, fn: () => unknown) => {
      const b = el('button', BUTTON, label);
      b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        this.status.textContent = `${label}: generating...`;
        try {
          await fn();
        } catch (e) {
          this.status.textContent = `${label} failed: ${e instanceof Error ? e.message : String(e)}`;
        } finally {
          b.disabled = false;
        }
      });
      buttons.append(b);
    };
    mk('Rhino .3dm', () => this.export3dm());
    mk('glTF .glb', () => this.exportGlb());
    mk('DXF (R12)', () => this.exportDxf());
    mk('Buildings CSV', () => this.exportCsv('buildings'));
    mk('Shadow CSV', () => this.exportCsv('shadow-hours'));
    mk('Pedestrian wind CSV', () => this.exportCsv('wind-1.5m'));
    this.status = el('p', 'text-neutral-400');
    this.summary = el('div', 'flex flex-col gap-0.5 text-neutral-400');
    this.root.append(
      el('p', 'text-sm font-semibold text-neutral-100', 'Export to architectural workflow'),
      rRow,
      aRow,
      buttons,
      this.status,
      this.summary,
      el('p', 'text-neutral-500', 'Units are metres, Z up. The CRS and origin are written to the 3dm document strings and the DXF comments. CSVs include longitude and latitude and can go straight into Grasshopper. Only results already computed in the other tabs are exported.'),
    );
    host.append(this.root);
    this.radius.addEventListener('input', () => this.renderSummary());
    this.renderSummary();
  }

  model(): ExportModel {
    return collectExportModel(this.scene, { contextRadius: Math.max(0, Number(this.radius.value) || 0), absolute: this.absolute.checked });
  }

  renderSummary(): void {
    const m = this.model();
    this.summary.replaceChildren(
      ...m.layers.map((l) => el('p', '', `${l.name}: ${l.meshes.length ? `${l.meshes.length} meshes` : ''}${l.polylines.length ? ` ${l.polylines.length} lines` : ''}`)),
    );
  }

  private stem(): string {
    return (this.scene.loaded.entry.id || 'site').replace(/[^\w-]+/g, '_');
  }

  async export3dm(): Promise<Uint8Array> {
    const { to3dm } = await import('@/export/rhino');
    const bytes = await to3dm(this.model());
    download(`${this.stem()}.3dm`, bytes as Uint8Array<ArrayBuffer>, 'application/octet-stream');
    this.status.textContent = `Created ${this.stem()}.3dm (${(bytes.length / 1e6).toFixed(2)} MB)`;
    return bytes;
  }

  async exportGlb(): Promise<ArrayBuffer> {
    const { toGlb } = await import('@/export/gltf');
    const buf = await toGlb(this.model());
    download(`${this.stem()}.glb`, buf, 'model/gltf-binary');
    this.status.textContent = `Created ${this.stem()}.glb (${(buf.byteLength / 1e6).toFixed(2)} MB)`;
    return buf;
  }

  exportDxf(): string {
    const text = toDxf(this.model());
    download(`${this.stem()}.dxf`, text, 'application/dxf');
    this.status.textContent = `Created ${this.stem()}.dxf (${(text.length / 1e6).toFixed(2)} MB)`;
    return text;
  }

  exportCsv(name: string): string | null {
    const t = this.model().tables.find((x) => x.name === name);
    if (!t) {
      this.status.textContent = name === 'buildings' ? 'No building data' : 'No results yet: run the calculation in the corresponding tab first';
      return null;
    }
    const text = toCsv(t.header, t.rows);
    download(`${this.stem()}-${name}.csv`, text, 'text/csv');
    this.status.textContent = `Created ${this.stem()}-${name}.csv (${t.rows.length.toLocaleString('en-US')} rows)`;
    return text;
  }
}
