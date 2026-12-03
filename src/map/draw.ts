/**
 * Site drawing on the map: rectangle (drag), circle (drag radius), polygon
 * (click vertices). Draws the committed site and the in-progress draft as
 * GeoJSON layers and writes results to siteStore.
 *
 * Mouse only for now; touch drawing is a follow-up (todo.md §1).
 */

import type maplibregl from 'maplibre-gl';
import type { GeoJSONSource, MapMouseEvent } from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import { type LonLat, circleRing, distanceM, rectFromCorners } from './geometry';
import { type Site, type Tool, siteStore } from './store';

const SITE_SOURCE = 'site';
const DRAFT_SOURCE = 'site-draft';
/** Screen distance (px) within which a click closes the polygon on its first vertex. */
const CLOSE_PX = 10;
/** Clicks this close (px) to the previous vertex are ignored (double-click debris). */
const DUP_PX = 4;

const ACCENT = '#e8590c';

type Geo = FeatureCollection;

const empty = (): Geo => ({ type: 'FeatureCollection', features: [] });

function polygonFeature(ring: LonLat[]): Feature {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
  };
}

export class DrawController {
  private readonly map: maplibregl.Map;
  private tool: Tool = 'none';
  private dragStart: LonLat | null = null;
  private vertices: LonLat[] = [];
  private cursor: LonLat | null = null;
  /** Last pointer position during a drag, used when the button is released off the map. */
  private dragLast: LonLat | null = null;
  private readonly unsubscribe: () => void;

  constructor(map: maplibregl.Map) {
    this.map = map;
    map.on('load', () => this.addLayers());
    if (map.isStyleLoaded()) this.addLayers();

    map.on('mousedown', this.onMouseDown);
    map.on('mousemove', this.onMouseMove);
    map.on('click', this.onClick);
    map.on('dblclick', this.onDblClick);
    window.addEventListener('keydown', this.onKey);

    this.unsubscribe = siteStore.subscribe((s, prev) => {
      if (s.tool !== prev.tool) this.applyTool(s.tool);
      if (s.site !== prev.site) this.renderSite(s.site);
    });
  }

  dispose(): void {
    this.unsubscribe();
    this.map.off('mousedown', this.onMouseDown);
    this.map.off('mousemove', this.onMouseMove);
    this.map.off('click', this.onClick);
    this.map.off('dblclick', this.onDblClick);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('mouseup', this.onWindowMouseUp);
  }

  private addLayers(): void {
    const map = this.map;
    if (map.getSource(SITE_SOURCE)) return;
    map.addSource(SITE_SOURCE, { type: 'geojson', data: empty() });
    map.addSource(DRAFT_SOURCE, { type: 'geojson', data: empty() });
    map.addLayer({
      id: 'site-fill',
      type: 'fill',
      source: SITE_SOURCE,
      paint: { 'fill-color': ACCENT, 'fill-opacity': 0.12 },
    });
    map.addLayer({
      id: 'site-line',
      type: 'line',
      source: SITE_SOURCE,
      paint: { 'line-color': ACCENT, 'line-width': 2 },
    });
    map.addLayer({
      id: 'draft-fill',
      type: 'fill',
      source: DRAFT_SOURCE,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': ACCENT, 'fill-opacity': 0.08 },
    });
    map.addLayer({
      id: 'draft-line',
      type: 'line',
      source: DRAFT_SOURCE,
      filter: ['!=', ['geometry-type'], 'Point'],
      paint: { 'line-color': ACCENT, 'line-width': 1.5, 'line-dasharray': [2, 1.5] },
    });
    map.addLayer({
      id: 'draft-vertex',
      type: 'circle',
      source: DRAFT_SOURCE,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 4,
        'circle-color': '#fff',
        'circle-stroke-color': ACCENT,
        'circle-stroke-width': 2,
      },
    });
    this.renderSite(siteStore.getState().site);
  }

  private setData(source: string, data: Geo): void {
    (this.map.getSource(source) as GeoJSONSource | undefined)?.setData(data);
  }

  private renderSite(site: Site | null): void {
    this.setData(SITE_SOURCE, site ? { type: 'FeatureCollection', features: [polygonFeature(site.ring)] } : empty());
  }

  private applyTool(tool: Tool): void {
    this.tool = tool;
    this.resetDraft();
    const map = this.map;
    const canvas = map.getCanvas();
    if (tool === 'rect' || tool === 'circle') map.dragPan.disable();
    else map.dragPan.enable();
    if (tool === 'polygon') map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
    canvas.style.cursor = tool === 'none' ? '' : 'crosshair';
  }

  private resetDraft(): void {
    this.dragStart = null;
    this.dragLast = null;
    this.vertices = [];
    this.cursor = null;
    this.setData(DRAFT_SOURCE, empty());
  }

  private finish(site: Site): void {
    const st = siteStore.getState();
    st.setSite(site);
    st.setTool('none');
  }

  private cancel(): void {
    siteStore.getState().setTool('none');
  }

  private lngLat(e: MapMouseEvent): LonLat {
    return [e.lngLat.lng, e.lngLat.lat];
  }

  private onMouseDown = (e: MapMouseEvent): void => {
    if (this.tool !== 'rect' && this.tool !== 'circle') return;
    if (e.originalEvent.button !== 0) return;
    e.preventDefault();
    this.dragStart = this.lngLat(e);
    this.dragLast = this.dragStart;
    // Listen on window so releasing the button over the side panel still ends the drag.
    window.addEventListener('mouseup', this.onWindowMouseUp, { once: true });
  };

  private onMouseMove = (e: MapMouseEvent): void => {
    const p = this.lngLat(e);
    if (this.dragStart) this.dragLast = p;
    if (this.tool === 'rect' && this.dragStart) {
      this.setData(DRAFT_SOURCE, {
        type: 'FeatureCollection',
        features: [polygonFeature(rectFromCorners(this.dragStart, p))],
      });
    } else if (this.tool === 'circle' && this.dragStart) {
      const r = distanceM(this.dragStart, p);
      if (r < 1) return;
      this.setData(DRAFT_SOURCE, {
        type: 'FeatureCollection',
        features: [
          polygonFeature(circleRing(this.dragStart, r)),
          { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [this.dragStart, p] } },
          { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: this.dragStart } },
        ],
      });
      siteStore.getState().setHint(`Radius ${Math.round(r)} m`);
    } else if (this.tool === 'polygon' && this.vertices.length > 0) {
      this.cursor = p;
      this.renderPolygonDraft();
    }
  };

  private onWindowMouseUp = (e: MouseEvent): void => {
    if (!this.dragStart) return;
    const start = this.dragStart;
    // Prefer the release point when it is over the map; otherwise the last map position.
    const box = this.map.getContainer().getBoundingClientRect();
    const overMap =
      e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    const ll = overMap ? this.map.unproject([e.clientX - box.left, e.clientY - box.top]) : null;
    const end: LonLat = ll ? [ll.lng, ll.lat] : (this.dragLast ?? start);
    this.dragStart = null;
    this.dragLast = null;
    const a = this.map.project(start);
    const b = this.map.project(end);
    if (Math.hypot(a.x - b.x, a.y - b.y) < 5) {
      // A click, not a drag: keep the tool active and wait for a real drag.
      this.setData(DRAFT_SOURCE, empty());
      return;
    }
    if (this.tool === 'rect') {
      this.finish({ kind: 'rect', ring: rectFromCorners(start, end) });
    } else if (this.tool === 'circle') {
      const r = distanceM(start, end);
      this.finish({ kind: 'circle', ring: circleRing(start, r), radiusM: r });
    }
  };

  private onClick = (e: MapMouseEvent): void => {
    if (this.tool !== 'polygon') return;
    const p = this.lngLat(e);
    const px = e.point;
    const verts = this.vertices;
    if (verts.length > 0) {
      const last = this.map.project(verts[verts.length - 1]);
      if (Math.hypot(last.x - px.x, last.y - px.y) < DUP_PX) return;
    }
    if (verts.length >= 3) {
      const first = this.map.project(verts[0]);
      if (Math.hypot(first.x - px.x, first.y - px.y) < CLOSE_PX) {
        this.closePolygon();
        return;
      }
    }
    verts.push(p);
    this.renderPolygonDraft();
  };

  private onDblClick = (e: MapMouseEvent): void => {
    if (this.tool !== 'polygon') return;
    e.preventDefault();
    this.closePolygon();
  };

  private closePolygon(): void {
    if (this.vertices.length < 3) {
      siteStore.getState().setHint('A polygon needs at least 3 vertices');
      return;
    }
    this.finish({ kind: 'polygon', ring: [...this.vertices] });
  }

  private renderPolygonDraft(): void {
    const pts = this.cursor ? [...this.vertices, this.cursor] : this.vertices;
    const features: Feature[] = this.vertices.map((v) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: v },
    }));
    if (pts.length >= 3) features.unshift(polygonFeature(pts));
    else if (pts.length === 2) {
      features.unshift({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } });
    }
    this.setData(DRAFT_SOURCE, { type: 'FeatureCollection', features });
  }

  private onKey = (e: KeyboardEvent): void => {
    if (this.tool === 'none') return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if (e.key === 'Escape') {
      this.cancel();
    } else if (e.key === 'Backspace' && this.tool === 'polygon') {
      e.preventDefault();
      this.vertices.pop();
      this.renderPolygonDraft();
    } else if (e.key === 'Enter' && this.tool === 'polygon') {
      this.closePolygon();
    }
  };
}
