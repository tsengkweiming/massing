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
    rRow.append(el('span', 'text-neutral-400', '周邊建物半徑 m'), this.radius);
    this.absolute = el('input');
    this.absolute.type = 'checkbox';
    const aRow = el('label', 'flex items-center gap-2');
    aRow.append(this.absolute, el('span', '', '用平面直角座標（絕對座標，預設為資料包原點的局部座標）'));
    const buttons = el('div', 'grid grid-cols-2 gap-2');
    const mk = (label: string, fn: () => unknown) => {
      const b = el('button', BUTTON, label);
      b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        this.status.textContent = `${label}：產生中…`;
        try {
          await fn();
        } catch (e) {
          this.status.textContent = `${label} 失敗：${e instanceof Error ? e.message : String(e)}`;
        } finally {
          b.disabled = false;
        }
      });
      buttons.append(b);
    };
    mk('Rhino .3dm', () => this.export3dm());
    mk('glTF .glb', () => this.exportGlb());
    mk('DXF（R12）', () => this.exportDxf());
    mk('建物 CSV', () => this.exportCsv('buildings'));
    mk('日影 CSV', () => this.exportCsv('shadow-hours'));
    mk('行人風 CSV', () => this.exportCsv('wind-1.5m'));
    this.status = el('p', 'text-neutral-400');
    this.summary = el('div', 'flex flex-col gap-0.5 text-neutral-400');
    this.root.append(
      el('p', 'text-sm font-semibold text-neutral-100', '匯出到建築工作流'),
      rRow,
      aRow,
      buttons,
      this.status,
      this.summary,
      el('p', 'text-neutral-500', '單位公尺，Z 軸朝上。座標系與原點寫在 3dm 的文件字串、DXF 的註解。CSV 附經緯度，可直接進 Grasshopper。只會匯出其他分頁已經算好的結果。'),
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
      ...m.layers.map((l) => el('p', '', `${l.name}：${l.meshes.length ? `${l.meshes.length} 個網格` : ''}${l.polylines.length ? ` ${l.polylines.length} 條線` : ''}`)),
    );
  }

  private stem(): string {
    return (this.scene.loaded.entry.id || 'site').replace(/[^\w-]+/g, '_');
  }

  async export3dm(): Promise<Uint8Array> {
    const { to3dm } = await import('@/export/rhino');
    const bytes = await to3dm(this.model());
    download(`${this.stem()}.3dm`, bytes as Uint8Array<ArrayBuffer>, 'application/octet-stream');
    this.status.textContent = `已產生 ${this.stem()}.3dm（${(bytes.length / 1e6).toFixed(2)} MB）`;
    return bytes;
  }

  async exportGlb(): Promise<ArrayBuffer> {
    const { toGlb } = await import('@/export/gltf');
    const buf = await toGlb(this.model());
    download(`${this.stem()}.glb`, buf, 'model/gltf-binary');
    this.status.textContent = `已產生 ${this.stem()}.glb（${(buf.byteLength / 1e6).toFixed(2)} MB）`;
    return buf;
  }

  exportDxf(): string {
    const text = toDxf(this.model());
    download(`${this.stem()}.dxf`, text, 'application/dxf');
    this.status.textContent = `已產生 ${this.stem()}.dxf（${(text.length / 1e6).toFixed(2)} MB）`;
    return text;
  }

  exportCsv(name: string): string | null {
    const t = this.model().tables.find((x) => x.name === name);
    if (!t) {
      this.status.textContent = name === 'buildings' ? '沒有建物資料' : '還沒有計算結果：請先在對應分頁計算';
      return null;
    }
    const text = toCsv(t.header, t.rows);
    download(`${this.stem()}-${name}.csv`, text, 'text/csv');
    this.status.textContent = `已產生 ${this.stem()}-${name}.csv（${t.rows.length.toLocaleString('en-US')} 列）`;
    return text;
  }
}
