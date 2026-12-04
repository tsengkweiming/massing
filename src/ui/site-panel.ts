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
import type { EdgeSpec } from '@/zoning/jp/rules';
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
    name = `JGD2011 Japan Plane Rectangular CS ${roman[n - 6669]} (${code})`;
  } else if (code === 'EPSG:3826') name = 'TWD97 TM2 121° (EPSG:3826)';
  else if (code === 'EPSG:3825') name = 'TWD97 TM2 119° (EPSG:3825)';
  else name = 'Local TM centred on site (outside Japan/Taiwan)';
  if (country === 'JP' && approximate) name += ', estimated from location';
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
  /** Zoning edge settings per site, so closing and reopening the 3D view keeps them. */
  private readonly zoningEdges = new WeakMap<Site, EdgeSpec[]>();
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
      el('p', 'text-xs text-neutral-400', 'Pick a site in Japan or Taiwan. Massing, wind and shadow analysis build on it.'),
    );

    // Search
    const search = el('section', SECTION);
    search.append(el('h2', HEADING, 'Search'));
    this.searchInput = el(
      'input',
      'w-full rounded bg-neutral-800 px-3 py-2 text-sm placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-orange-600',
    );
    this.searchInput.type = 'search';
    this.searchInput.placeholder = 'Address, place name, or 35.6812, 139.7671';
    this.searchInput.setAttribute('aria-label', 'Search for an address, place name or coordinates');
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
    tools.append(el('h2', HEADING, 'Site selection'));
    const toolRow = el('div', 'flex flex-wrap gap-2');
    const toolDefs: [Tool, string][] = [
      ['rect', 'Rectangle'],
      ['circle', 'Circle'],
      ['polygon', 'Polygon'],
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
    const upload = el('label', `${BUTTON} cursor-pointer`, 'Upload GeoJSON/KML');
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
    siteSection.append(el('h2', HEADING, 'Site'));
    this.siteBox = el('div', 'flex flex-col gap-2 text-sm');
    siteSection.append(this.siteBox);

    // Data availability
    const dataSection = el('section', SECTION);
    dataSection.append(el('h2', HEADING, 'Data availability'));
    this.dataBox = el('div', 'flex flex-col gap-1.5 text-sm');
    this.previewBox = el('div', 'flex flex-col gap-1.5 text-xs text-neutral-400');
    dataSection.append(this.dataBox, this.previewBox);

    // Demo sites
    const demo = el('section', SECTION);
    demo.append(el('h2', HEADING, 'Demo sites'));
    for (const d of DEMO_SITES) {
      const b = el('button', 'rounded bg-teal-800 px-2.5 py-1.5 text-left text-sm text-white hover:bg-teal-700', d.label);
      b.type = 'button';
      b.addEventListener('click', () => this.loadDemo(d));
      demo.append(b, el('p', 'text-xs text-neutral-500', d.note));
    }

    // Footer
    const footer = el('div', 'mt-auto flex flex-col gap-1 text-xs text-neutral-500');
    footer.append(el('p', '', 'Place search: Photon (komoot), OpenStreetMap data, ODbL.'));
    const links = el('p', 'flex gap-3');
    for (const [href, label] of [
      ['?lbm', 'LBM 2D demo'],
      ['?verify', 'GPU verification'],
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
      siteStore.getState().setHint('This deployment does not include the data pack for the demo site');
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
          { id: 'zoning', label: 'Zoning' },
          { id: 'shadow', label: 'Shadow' },
          { id: 'design', label: 'Design' },
          { id: 'export', label: 'Export' },
          { id: 'wind', label: 'Wind' },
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
      const remembered = this.zoningEdges.get(site);
      const zoningPanel = new ZoningPanel(view, tabs.hosts['zoning']!, {
        ...(remembered ? { edges: remembered } : {}),
        onEdgesChange: (edges) => this.zoningEdges.set(site, edges),
      });
      if (this.pendingDemo) {
        const demo = this.pendingDemo;
        this.pendingDemo = null;
        void zoningPanel.applyPreset({ roads: demo.roads });
      } else if (remembered?.some((e) => e.kind === 'road')) {
        void zoningPanel.ready.then(() => zoningPanel.generate());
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
      siteStore.getState().setHint(`Failed to open 3D view: ${err instanceof Error ? err.message : String(err)}`);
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
        el('p', '', `LOD1 preview: ${st.packs} data pack${st.packs === 1 ? '' : 's'}, ${st.buildings.toLocaleString('en-US')} buildings. Yellow means unknown height (shown as 3 m).`),
      );
      const row = el('div', 'flex gap-2');
      const tilt = el('button', BUTTON, 'Tilt view');
      tilt.type = 'button';
      tilt.addEventListener('click', () => this.map.easeTo({ pitch: this.map.getPitch() > 1 ? 0 : 55, duration: 600 }));
      const toggle = el('button', BUTTON, 'Hide buildings');
      toggle.type = 'button';
      let visible = true;
      toggle.addEventListener('click', () => {
        visible = !visible;
        this.buildings.setVisible(visible);
        toggle.textContent = visible ? 'Hide buildings' : 'Show buildings';
      });
      row.append(tilt, toggle);
      this.previewBox.append(row);
    }
    for (const f of st.failures) this.previewBox.append(el('p', 'text-rose-400', `Failed to load data pack: ${f}`));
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
    this.searchStatus.textContent = 'Searching...';
    try {
      const c = this.map.getCenter();
      const results = await searchPlaces(q, { signal: abort.signal, near: [c.lng, c.lat] });
      if (abort.signal.aborted) return;
      this.renderResults(results);
      this.searchStatus.textContent = results.length === 0 ? 'No results in Japan or Taiwan' : '';
      if (jumpToFirst && results[0]) this.goTo(results[0]);
    } catch (err) {
      if (abort.signal.aborted) return;
      this.searchStatus.textContent = `Search failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private renderResults(results: SearchResult[]): void {
    this.searchResults.replaceChildren(
      ...results.map((r) => {
        const li = el('li');
        const b = el('button', 'w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800');
        b.type = 'button';
        b.append(el('div', 'text-sm text-neutral-200', r.label));
        const meta = [r.kind, r.detail].filter(Boolean).join(' - ');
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
      siteStore.getState().setHint(`Could not read ${f.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private renderSite(): void {
    const site = siteStore.getState().site;
    this.siteBox.replaceChildren();
    this.dataBox.replaceChildren();
    if (!site) {
      this.siteBox.append(el('p', 'text-neutral-500', 'No site selected. Draw one on the map with the tools above.'));
      this.dataBox.append(el('p', 'text-neutral-500', 'Shown once a site is selected.'));
      return;
    }

    const s = summarizeSite(site);
    const kindLabel = { rect: 'Rectangle', circle: 'Circle', polygon: 'Polygon', import: 'Imported' }[site.kind];
    const dl = el('dl', 'grid grid-cols-[auto_1fr] gap-x-3 gap-y-1');
    const row = (k: string, v: string) => dl.append(el('dt', 'text-neutral-500', k), el('dd', 'text-neutral-200', v));
    row('Shape', site.name ? `${kindLabel} (${site.name})` : kindLabel);
    row('Area', formatArea(s.areaM2));
    if (site.radiusM) row('Radius', `${Math.round(site.radiusM)} m`);
    row('Perimeter', `${Math.round(s.perimeterM).toLocaleString('en-US')} m`);
    row('Center', `${s.center[1].toFixed(5)}, ${s.center[0].toFixed(5)}`);
    row('Coordinate system', s.crsLabel);
    this.siteBox.append(dl);

    const badges = el('ul', 'flex flex-col gap-1');
    for (const l of checkAreaLimits(s.areaM2)) {
      const li = el('li', `text-xs ${l.ok ? 'text-emerald-400' : 'text-rose-400'}`);
      li.textContent = `${l.ok ? '✓' : '✗'} ${l.label}: max ${formatArea(l.maxM2)}${l.ok ? '' : `, exceeded (${l.reason})`}`;
      badges.append(li);
    }
    this.siteBox.append(badges);

    const warnings = [...(site.warnings ?? [])];
    if (s.selfIntersecting) warnings.push('Polygon intersects itself, so its area and later calculations are unreliable. Please redraw it.');
    for (const w of warnings) this.siteBox.append(el('p', 'text-xs text-amber-300', `⚠ ${w}`));

    const actions = el('div', 'flex gap-2');
    const clear = el('button', BUTTON, 'Clear');
    clear.type = 'button';
    clear.addEventListener('click', () => siteStore.getState().setSite(null));
    const dl2 = el('button', BUTTON, 'Download GeoJSON');
    dl2.type = 'button';
    dl2.addEventListener('click', () => downloadSite(site));
    actions.append(clear, dl2);
    const entry = this.manifest ? packForPoint(this.manifest.packs, s.center[0], s.center[1]) : null;
    const view3d = el('button', BUTTON, this.sceneView ? '3D view open' : '3D view');
    view3d.type = 'button';
    view3d.disabled = this.sceneOpening || this.sceneView !== null;
    if (!entry && !this.sceneView) view3d.textContent = this.sceneOpening ? 'Loading OSM buildings...' : '3D view (OSM)';
    view3d.title = entry ? `Show with ${entry.name}` : 'No preprocessed data pack here, so OpenStreetMap buildings are used instead (global layer, heights mostly estimated)';
    view3d.addEventListener('click', () => void this.openScene(site, entry));
    actions.append(view3d);
    this.siteBox.append(actions);

    // Data availability
    if (this.manifestError) {
      this.dataBox.append(el('p', 'text-rose-400', `Failed to load data manifest: ${this.manifestError}`));
      return;
    }
    if (!this.manifest) {
      this.dataBox.append(el('p', 'text-neutral-500', 'Loading data manifest...'));
      return;
    }
    const cov = evaluateCoverage(this.manifest, s.bbox);
    const statusText = { available: 'Available', partial: 'Partial', missing: 'None' } as const;
    const statusClass = { available: 'text-emerald-400', partial: 'text-amber-300', missing: 'text-neutral-500' } as const;
    for (const key of LAYER_KEYS) {
      const a = cov[key];
      const line = el('div', 'flex justify-between gap-3');
      line.append(el('span', 'text-neutral-300', LAYER_LABELS[key]), el('span', statusClass[a.status], statusText[a.status]));
      this.dataBox.append(line);
      for (const src of a.sources) {
        this.dataBox.append(el('p', 'text-xs text-neutral-500 pl-2', [src.source, src.license, src.note].filter(Boolean).join(' - ')));
      }
    }
    if (LAYER_KEYS.every((k) => cov[k].status === 'missing')) {
      this.dataBox.append(
        el(
          'p',
          'text-xs text-neutral-500',
          this.manifest.packs.length === 0
            ? 'No preprocessed data packs yet. The PLATEAU and Taiwan data pipelines are chapters 2 and 3 of the todo list.'
            : 'This area is not covered by any preprocessed data pack.',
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
