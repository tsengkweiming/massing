/**
 * Map application shell: side panel (search, drawing tools, site summary,
 * data availability) next to the MapLibre map.
 *
 * All text that comes from outside (search results, file names) is written
 * with textContent, never innerHTML.
 */

import type maplibregl from 'maplibre-gl';
import { createBaseMap, PRESET_VIEWS } from '@/map/base-map';
import { DrawController } from '@/map/draw';
import { BuildingsLayer, type PackPreviewStats } from '@/map/buildings-layer';
import { bboxOf, isSelfIntersecting, polygonArea, polygonPerimeter, ringCenter, ringToLocal } from '@/map/geometry';
import { parseSiteFile } from '@/map/import';
import { checkAreaLimits, formatArea } from '@/map/limits';
import { type SearchResult, searchPlaces } from '@/map/search';
import { type Site, type Tool, siteStore } from '@/map/store';
import { createSiteFrame } from '@/data/crs';
import { getPack, packForPoint } from '@/data/plateau/pack-cache';
import { DEMO_SITES, type DemoSite, demoById } from '@/ui/demo-sites';
import {
  type CoveragePack,
  type CoverageManifest,
  LAYER_KEYS,
  LAYER_LABELS,
  evaluateCoverage,
  loadCoverageManifest,
} from '@/data/coverage';

const SEARCH_DEBOUNCE_MS = 300;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SECTION = 'flex flex-col gap-2';
const HEADING = 'text-xs font-medium uppercase tracking-wider text-neutral-500';
const BUTTON =
  'px-2.5 py-1.5 rounded text-sm bg-neutral-800 hover:bg-neutral-700 text-neutral-200 ' +
  'aria-pressed:bg-orange-700 aria-pressed:text-white disabled:opacity-40';

interface SiteSummary {
  areaM2: number;
  perimeterM: number;
  center: [number, number];
  bbox: [number, number, number, number];
  crsLabel: string;
  selfIntersecting: boolean;
}

function crsLabel(code: string, approximate: boolean, country: string | null): string {
  const n = Number(code.split(':')[1]);
  let name: string;
  if (n >= 6669 && n <= 6687) {
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX'];
    name = `JGD2011 平面直角 ${roman[n - 6669]} 系（${code}）`;
  } else if (code === 'EPSG:3826') name = 'TWD97 TM2 121°（EPSG:3826）';
  else if (code === 'EPSG:3825') name = 'TWD97 TM2 119°（EPSG:3825）';
  else name = '基地中心局部 TM（範圍外）';
  if (country === 'JP' && approximate) name += '，依位置推定';
  return name;
}

export function summarizeSite(site: Site): SiteSummary {
  const center = ringCenter(site.ring);
  const frame = createSiteFrame(center[0], center[1]);
  const local = ringToLocal(frame, site.ring);
  const areaM2 = site.kind === 'circle' && site.radiusM ? Math.PI * site.radiusM ** 2 : polygonArea(local);
  return {
    areaM2,
    perimeterM: site.kind === 'circle' && site.radiusM ? 2 * Math.PI * site.radiusM : polygonPerimeter(local),
    center,
    bbox: bboxOf(site.ring),
    crsLabel: crsLabel(frame.crs, frame.approximate, frame.country),
    selfIntersecting: isSelfIntersecting(local),
  };
}

export class SiteApp {
  readonly map: maplibregl.Map;
  private readonly draw: DrawController;
  private readonly buildings: BuildingsLayer;
  private previewStats: PackPreviewStats | null = null;
  private readonly previewBox: HTMLElement;
  private readonly mapBox: HTMLElement;
  /** Open 3D view, if any. Typed loosely so the three.js chunk loads only on demand. */
  private sceneView: { dispose(): void; backend: string; onSiteCount: number } | null = null;
  private sceneOpening = false;
  /** Demo preset to apply once the 3D view is open. */
  private pendingDemo: DemoSite | null = null;
  private manifest: CoverageManifest | null = null;
  private manifestError: string | null = null;

  private readonly searchInput: HTMLInputElement;
  private readonly searchResults: HTMLElement;
  private readonly searchStatus: HTMLElement;
  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly hint: HTMLElement;
  private readonly siteBox: HTMLElement;
  private readonly dataBox: HTMLElement;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searchAbort: AbortController | null = null;

  constructor(root: HTMLElement) {
    root.replaceChildren();
    const shell = el('div', 'h-dvh w-full flex flex-col-reverse md:flex-row');
    const aside = el(
      'aside',
      'w-full md:w-80 shrink-0 h-[45dvh] md:h-full overflow-y-auto bg-neutral-900 border-t md:border-t-0 md:border-r border-neutral-800 p-4 flex flex-col gap-5',
    );
    const mapBox = el('div', 'flex-1 min-h-0 relative');
    this.mapBox = mapBox;
    shell.append(aside, mapBox);
    root.append(shell);

    // Header
    const header = el('div', 'flex flex-col gap-1');
    header.append(
      el('h1', 'text-lg font-semibold tracking-tight', 'massing'),
      el('p', 'text-xs text-neutral-400', '選一塊日本或台灣的基地。量體、風場、日影在後續章節接上。'),
    );

    // Search
    const search = el('section', SECTION);
    search.append(el('h2', HEADING, '搜尋'));
    this.searchInput = el(
      'input',
      'w-full rounded bg-neutral-800 px-3 py-2 text-sm placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-orange-600',
    );
    this.searchInput.type = 'search';
    this.searchInput.placeholder = '地址、地名，或 35.6812, 139.7671';
    this.searchInput.setAttribute('aria-label', '搜尋地址、地名或座標');
    this.searchStatus = el('p', 'text-xs text-neutral-500');
    this.searchResults = el('ul', 'flex flex-col');
    const presets = el('div', 'flex gap-2');
    for (const v of PRESET_VIEWS) {
      const b = el('button', BUTTON, v.label);
      b.type = 'button';
      b.addEventListener('click', () => this.map.flyTo({ center: v.center, zoom: v.zoom }));
      presets.append(b);
    }
    search.append(this.searchInput, this.searchStatus, this.searchResults, presets);

    // Tools
    const tools = el('section', SECTION);
    tools.append(el('h2', HEADING, '選區'));
    const toolRow = el('div', 'flex flex-wrap gap-2');
    const toolDefs: [Tool, string][] = [
      ['rect', '方形'],
      ['circle', '圓形'],
      ['polygon', '多邊形'],
    ];
    for (const [tool, label] of toolDefs) {
      const b = el('button', BUTTON, label);
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => {
        const st = siteStore.getState();
        st.setTool(st.tool === tool ? 'none' : tool);
      });
      this.toolButtons.set(tool, b);
      toolRow.append(b);
    }
    const upload = el('label', `${BUTTON} cursor-pointer`, '上傳 GeoJSON／KML');
    const file = el('input', 'sr-only');
    file.type = 'file';
    file.accept = '.geojson,.json,.kml,application/geo+json,application/vnd.google-earth.kml+xml';
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (f) void this.importFile(f);
      file.value = '';
    });
    upload.append(file);
    toolRow.append(upload);
    this.hint = el('p', 'text-xs text-orange-300 min-h-4');
    tools.append(toolRow, this.hint);

    // Site summary
    const siteSection = el('section', SECTION);
    siteSection.append(el('h2', HEADING, '基地'));
    this.siteBox = el('div', 'flex flex-col gap-2 text-sm');
    siteSection.append(this.siteBox);

    // Data availability
    const dataSection = el('section', SECTION);
    dataSection.append(el('h2', HEADING, '資料可用性'));
    this.dataBox = el('div', 'flex flex-col gap-1.5 text-sm');
    this.previewBox = el('div', 'flex flex-col gap-1.5 text-xs text-neutral-400');
    dataSection.append(this.dataBox, this.previewBox);

    // Demo sites
    const demo = el('section', SECTION);
    demo.append(el('h2', HEADING, '示範基地'));
    for (const d of DEMO_SITES) {
      const b = el('button', 'rounded bg-teal-800 px-2.5 py-1.5 text-left text-sm text-white hover:bg-teal-700', d.label);
      b.type = 'button';
      b.addEventListener('click', () => this.loadDemo(d));
      demo.append(b, el('p', 'text-xs text-neutral-500', d.note));
    }

    // Footer
    const footer = el('div', 'mt-auto flex flex-col gap-1 text-xs text-neutral-500');
    footer.append(el('p', '', '地名搜尋：Photon（komoot），OpenStreetMap 資料，ODbL。'));
    const links = el('p', 'flex gap-3');
    for (const [href, label] of [
      ['?lbm', 'LBM 2D demo'],
      ['?verify', 'GPU 驗證'],
    ] as const) {
      const a = el('a', 'underline hover:text-neutral-300', label);
      a.href = href;
      links.append(a);
    }
    footer.append(links);

    aside.append(header, demo, search, tools, siteSection, dataSection, footer);

    this.map = createBaseMap(mapBox);
    this.draw = new DrawController(this.map);
    this.buildings = new BuildingsLayer(this.map);

    this.searchInput.addEventListener('input', () => this.scheduleSearch());
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (this.searchTimer) clearTimeout(this.searchTimer);
        void this.runSearch(true);
      }
    });

    siteStore.subscribe((s, prev) => {
      if (s.tool !== prev.tool) this.renderTools();
      if (s.hint !== prev.hint) this.hint.textContent = s.hint ?? '';
      if (s.site !== prev.site) {
        this.closeScene();
        this.renderSite();
      }
    });
    this.renderTools();
    this.renderSite();

    loadCoverageManifest()
      .then(async (m) => {
        this.manifest = m;
        this.renderSite();
        this.previewStats = await this.buildings.loadFromManifest(m);
        this.renderPreview();
      })
      .catch((err: unknown) => {
        this.manifestError = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        this.renderSite();
        const d = demoById(new URLSearchParams(location.search).get('demo'));
        if (d) this.loadDemo(d);
      });
  }

  /** Draw a demo site, open the 3D view and build its envelope. */
  private loadDemo(d: DemoSite): void {
    siteStore.getState().setTool('none');
    const site: Site = { kind: 'rect', ring: d.ring, name: d.label };
    siteStore.getState().setSite(site);
    const b = bboxOf(d.ring);
    this.map.fitBounds(
      [
        [b[0], b[1]],
        [b[2], b[3]],
      ],
      { padding: 120, maxZoom: 18, duration: 0 },
    );
    const s = summarizeSite(site);
    const entry = this.manifest ? packForPoint(this.manifest.packs, s.center[0], s.center[1]) : null;
    if (!entry) {
      siteStore.getState().setHint('示範基地的資料包不在這個部署裡');
      return;
    }
    this.pendingDemo = d;
    void this.openScene(site, entry);
  }

  dispose(): void {
    this.draw.dispose();
    this.map.remove();
  }

  /** Open the 3D view on a preprocessed pack, or on the global OSM layer when `entry` is null. */
  private async openScene(site: Site, entry: CoveragePack | null): Promise<void> {
    if (this.sceneView || this.sceneOpening) return;
    this.sceneOpening = true;
    this.renderSite();
    try {
      const center = summarizeSite(site).center;
      const [{ SiteScene }, loaded] = await Promise.all([
        import('@/scene/site-scene'),
        entry ? getPack(entry) : import('@/data/global/global-site').then((m) => m.loadGlobalSite(center[0], center[1])),
      ]);
      if (siteStore.getState().site !== site) return; // site changed while loading
      const view = await SiteScene.create(this.mapBox, {
        loaded,
        siteRing: site.ring,
        onClose: () => this.closeScene(),
        // `?webgl` forces the WebGL2 fallback, to test it on WebGPU machines.
        forceWebGL: new URLSearchParams(location.search).has('webgl'),
      });
      this.sceneView = view;
      const [{ WindPanel }, { ZoningPanel }, { ShadowPanel }, { DesignPanel }, { SceneTabs }] = await Promise.all([
        import('@/ui/wind-panel'),
        import('@/ui/zoning-panel'),
        import('@/ui/shadow-panel'),
        import('@/ui/design-panel'),
        import('@/ui/scene-tabs'),
      ]);
      const { ExportPanel } = await import('@/ui/export-panel');
      const tabs = new SceneTabs(
        view,
        [
          { id: 'zoning', label: '法規量體' },
          { id: 'shadow', label: '日影' },
          { id: 'design', label: '設計' },
          { id: 'export', label: '匯出' },
          { id: 'wind', label: '行人風' },
        ],
        loaded.entry.country === 'JP' ? 'zoning' : 'wind',
      );
      const shadowPanel = new ShadowPanel(view, tabs.hosts['shadow']!);
      const designHost = tabs.hosts['design']!;
      // The design tab starts on first open so it does not hide the existing buildings before it is used.
      let designPanel: InstanceType<typeof DesignPanel> | null = null;
      const exportPanel = new ExportPanel(view, tabs.hosts['export']!);
      if (import.meta.env.DEV) (window as unknown as Record<string, unknown>)['__export'] = exportPanel;
      tabs.onShow = (id) => {
        if (id === 'export') exportPanel.renderSummary();
        if (id === 'design' && !designPanel) {
          designPanel = new DesignPanel(view, designHost, shadowPanel);
          if (import.meta.env.DEV) (window as unknown as Record<string, unknown>)['__design'] = designPanel;
        }
      };
      const windPanel = new WindPanel(view, tabs.hosts['wind']);
      const zoningPanel = new ZoningPanel(view, tabs.hosts['zoning']!);
      if (this.pendingDemo) {
        const demo = this.pendingDemo;
        this.pendingDemo = null;
        void zoningPanel.applyPreset({ roads: demo.roads });
      }
      if (import.meta.env.DEV) {
        (window as unknown as Record<string, unknown>)['__zoning'] = zoningPanel;
        (window as unknown as Record<string, unknown>)['__shadow'] = shadowPanel;
      }
      if (import.meta.env.DEV) {
        (window as unknown as Record<string, unknown>)['__scene'] = this.sceneView;
        (window as unknown as Record<string, unknown>)['__wind'] = windPanel;
      }
    } catch (err) {
      siteStore.getState().setHint(`3D 檢視開啟失敗：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.sceneOpening = false;
      this.renderSite();
    }
  }

  private closeScene(): void {
    if (!this.sceneView) return;
    this.sceneView.dispose();
    this.sceneView = null;
    if (import.meta.env.DEV) delete (window as unknown as Record<string, unknown>)['__scene'];
    this.renderSite();
  }

  /** Status and controls for the LOD1 preview of converted packs. */
  private renderPreview(): void {
    const st = this.previewStats;
    this.previewBox.replaceChildren();
    if (!st || (st.packs === 0 && st.failures.length === 0)) return;
    if (st.packs > 0) {
      this.previewBox.append(
        el('p', '', `LOD1 預覽：${st.packs} 個資料包、${st.buildings.toLocaleString('en-US')} 棟。黃色為高度不明（以 3 m 顯示）。`),
      );
      const row = el('div', 'flex gap-2');
      const tilt = el('button', BUTTON, '傾斜檢視');
      tilt.type = 'button';
      tilt.addEventListener('click', () => this.map.easeTo({ pitch: this.map.getPitch() > 1 ? 0 : 55, duration: 600 }));
      const toggle = el('button', BUTTON, '隱藏建物');
      toggle.type = 'button';
      let visible = true;
      toggle.addEventListener('click', () => {
        visible = !visible;
        this.buildings.setVisible(visible);
        toggle.textContent = visible ? '隱藏建物' : '顯示建物';
      });
      row.append(tilt, toggle);
      this.previewBox.append(row);
    }
    for (const f of st.failures) this.previewBox.append(el('p', 'text-rose-400', `資料包載入失敗：${f}`));
  }

  private renderTools(): void {
    const tool = siteStore.getState().tool;
    for (const [t, b] of this.toolButtons) b.setAttribute('aria-pressed', String(t === tool));
  }

  private scheduleSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.runSearch(false), SEARCH_DEBOUNCE_MS);
  }

  private async runSearch(jumpToFirst: boolean): Promise<void> {
    const q = this.searchInput.value;
    this.searchAbort?.abort();
    const abort = new AbortController();
    this.searchAbort = abort;
    if (q.trim().length === 0) {
      this.searchResults.replaceChildren();
      this.searchStatus.textContent = '';
      return;
    }
    this.searchStatus.textContent = '搜尋中…';
    try {
      const c = this.map.getCenter();
      const results = await searchPlaces(q, { signal: abort.signal, near: [c.lng, c.lat] });
      if (abort.signal.aborted) return;
      this.renderResults(results);
      this.searchStatus.textContent = results.length === 0 ? '日本／台灣範圍內沒有結果' : '';
      if (jumpToFirst && results[0]) this.goTo(results[0]);
    } catch (err) {
      if (abort.signal.aborted) return;
      this.searchStatus.textContent = `搜尋失敗：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private renderResults(results: SearchResult[]): void {
    this.searchResults.replaceChildren(
      ...results.map((r) => {
        const li = el('li');
        const b = el('button', 'w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800');
        b.type = 'button';
        b.append(el('div', 'text-sm text-neutral-200', r.label));
        const meta = [r.kind, r.detail].filter(Boolean).join('・');
        if (meta) b.append(el('div', 'text-xs text-neutral-500', meta));
        b.addEventListener('click', () => this.goTo(r));
        li.append(b);
        return li;
      }),
    );
  }

  private goTo(r: SearchResult): void {
    if (r.bbox && (r.bbox[2] - r.bbox[0] > 0.002 || r.bbox[3] - r.bbox[1] > 0.002)) {
      this.map.fitBounds(
        [
          [r.bbox[0], r.bbox[1]],
          [r.bbox[2], r.bbox[3]],
        ],
        { padding: 40, maxZoom: 17 },
      );
    } else {
      this.map.flyTo({ center: r.center, zoom: 17 });
    }
  }

  private async importFile(f: File): Promise<void> {
    try {
      const { ring, warnings } = parseSiteFile(f.name, await f.text());
      siteStore.getState().setSite({ kind: 'import', ring, name: f.name, warnings });
      siteStore.getState().setHint(null);
      const b = bboxOf(ring);
      this.map.fitBounds(
        [
          [b[0], b[1]],
          [b[2], b[3]],
        ],
        { padding: 60, maxZoom: 18 },
      );
    } catch (err) {
      siteStore.getState().setHint(`無法讀取 ${f.name}：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private renderSite(): void {
    const site = siteStore.getState().site;
    this.siteBox.replaceChildren();
    this.dataBox.replaceChildren();
    if (!site) {
      this.siteBox.append(el('p', 'text-neutral-500', '尚未選取。用上方工具在地圖上畫一塊基地。'));
      this.dataBox.append(el('p', 'text-neutral-500', '選取基地後顯示。'));
      return;
    }

    const s = summarizeSite(site);
    const kindLabel = { rect: '方形', circle: '圓形', polygon: '多邊形', import: '匯入' }[site.kind];
    const dl = el('dl', 'grid grid-cols-[auto_1fr] gap-x-3 gap-y-1');
    const row = (k: string, v: string) => dl.append(el('dt', 'text-neutral-500', k), el('dd', 'text-neutral-200', v));
    row('形狀', site.name ? `${kindLabel}（${site.name}）` : kindLabel);
    row('面積', formatArea(s.areaM2));
    if (site.radiusM) row('半徑', `${Math.round(site.radiusM)} m`);
    row('周長', `${Math.round(s.perimeterM).toLocaleString('en-US')} m`);
    row('中心', `${s.center[1].toFixed(5)}, ${s.center[0].toFixed(5)}`);
    row('座標系', s.crsLabel);
    this.siteBox.append(dl);

    const badges = el('ul', 'flex flex-col gap-1');
    for (const l of checkAreaLimits(s.areaM2)) {
      const li = el('li', `text-xs ${l.ok ? 'text-emerald-400' : 'text-rose-400'}`);
      li.textContent = `${l.ok ? '✓' : '✗'} ${l.label}：上限 ${formatArea(l.maxM2)}${l.ok ? '' : `，超出（${l.reason}）`}`;
      badges.append(li);
    }
    this.siteBox.append(badges);

    const warnings = [...(site.warnings ?? [])];
    if (s.selfIntersecting) warnings.push('多邊形自我交叉，面積與後續計算不可靠，請重畫');
    for (const w of warnings) this.siteBox.append(el('p', 'text-xs text-amber-300', `⚠ ${w}`));

    const actions = el('div', 'flex gap-2');
    const clear = el('button', BUTTON, '清除');
    clear.type = 'button';
    clear.addEventListener('click', () => siteStore.getState().setSite(null));
    const dl2 = el('button', BUTTON, '下載 GeoJSON');
    dl2.type = 'button';
    dl2.addEventListener('click', () => downloadSite(site));
    actions.append(clear, dl2);
    const entry = this.manifest ? packForPoint(this.manifest.packs, s.center[0], s.center[1]) : null;
    const view3d = el('button', BUTTON, this.sceneView ? '3D 檢視中' : '3D 檢視');
    view3d.type = 'button';
    view3d.disabled = this.sceneOpening || this.sceneView !== null;
    if (!entry && !this.sceneView) view3d.textContent = this.sceneOpening ? '讀取 OSM 建物…' : '3D 檢視（OSM）';
    view3d.title = entry ? `以 ${entry.name} 顯示` : '這裡沒有預處理資料包，改用 OpenStreetMap 建物（全球通用層，高度多為推估）';
    view3d.addEventListener('click', () => void this.openScene(site, entry));
    actions.append(view3d);
    this.siteBox.append(actions);

    // Data availability
    if (this.manifestError) {
      this.dataBox.append(el('p', 'text-rose-400', `資料清單讀取失敗：${this.manifestError}`));
      return;
    }
    if (!this.manifest) {
      this.dataBox.append(el('p', 'text-neutral-500', '讀取資料清單…'));
      return;
    }
    const cov = evaluateCoverage(this.manifest, s.bbox);
    const statusText = { available: '有', partial: '部分', missing: '無' } as const;
    const statusClass = { available: 'text-emerald-400', partial: 'text-amber-300', missing: 'text-neutral-500' } as const;
    for (const key of LAYER_KEYS) {
      const a = cov[key];
      const line = el('div', 'flex justify-between gap-3');
      line.append(el('span', 'text-neutral-300', LAYER_LABELS[key]), el('span', statusClass[a.status], statusText[a.status]));
      this.dataBox.append(line);
      for (const src of a.sources) {
        this.dataBox.append(el('p', 'text-xs text-neutral-500 pl-2', [src.source, src.license, src.note].filter(Boolean).join('・')));
      }
    }
    if (LAYER_KEYS.every((k) => cov[k].status === 'missing')) {
      this.dataBox.append(
        el(
          'p',
          'text-xs text-neutral-500',
          this.manifest.packs.length === 0
            ? '目前還沒有任何預處理資料包。PLATEAU 與台灣資料管線在 todo 第 2、3 章。'
            : '此區不在任何預處理資料包範圍內。',
        ),
      );
    }
  }
}

function downloadSite(site: Site): void {
  const fc = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { kind: site.kind, ...(site.radiusM ? { radius_m: site.radiusM } : {}) },
        geometry: { type: 'Polygon', coordinates: [[...site.ring, site.ring[0]]] },
      },
    ],
  };
  const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'site.geojson';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
