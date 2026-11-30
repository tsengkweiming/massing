/**
 * LOD1 preview of preprocessed building packs on the MapLibre map.
 *
 * Temporary verification view: it shows whether PLATEAU footprints line up
 * with the base map and carry plausible heights before the three.js scene
 * (src/scene/) exists. Footprints are converted back to lon/lat through
 * src/data/crs.ts, so a misaligned preview means a CRS bug.
 */

import type maplibregl from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import type { Feature, FeatureCollection, MultiPolygon, Position } from 'geojson';
import { fromProjected } from '@/data/crs';
import { type CoverageManifest, packFileUrl } from '@/data/coverage';
import { type BuildingPack, buildingRings, displayHeight, loadBuildingPack } from '@/data/plateau/pack';

const SOURCE = 'plateau-buildings';
const LAYER = 'plateau-buildings-3d';
export const PLATEAU_ATTRIBUTION = '出典：<a href="https://www.mlit.go.jp/plateau/" target="_blank" rel="noopener">国土交通省 Project PLATEAU</a>';

export interface PackPreviewStats {
  packs: number;
  buildings: number;
  failures: string[];
}

/** Convert one pack to GeoJSON with lon/lat footprints and a `height` property. */
export function packToGeoJson(pack: BuildingPack, usageLabels: Record<string, string> = {}): FeatureCollection {
  const features: Feature<MultiPolygon>[] = [];
  const { easting: e0, northing: n0 } = pack.origin;
  for (let i = 0; i < pack.count; i++) {
    const polygons: Position[][][] = [];
    for (const ring of buildingRings(pack, i)) {
      const coords: Position[] = [];
      for (let k = 0; k < ring.xz.length; k += 2) {
        coords.push(fromProjected(pack.crs, e0 + ring.xz[k], n0 - ring.xz[k + 1]));
      }
      if (coords.length < 3) continue;
      coords.push(coords[0]);
      // An exterior ring starts a polygon; following holes belong to it.
      if (!ring.hole || polygons.length === 0) polygons.push([coords]);
      else polygons[polygons.length - 1].push(coords);
    }
    if (polygons.length === 0) continue;
    const h = displayHeight(pack, i);
    const code = pack.usage[i];
    features.push({
      type: 'Feature',
      id: i,
      properties: {
        gmlId: pack.id(i),
        height: Number.isFinite(h) ? h : 3,
        heightKnown: Number.isFinite(h),
        usage: code ? (usageLabels[String(code)] ?? String(code)) : '',
        storeys: pack.storeysAbove[i],
      },
      geometry: { type: 'MultiPolygon', coordinates: polygons },
    });
  }
  return { type: 'FeatureCollection', features };
}

export class BuildingsLayer {
  private readonly map: maplibregl.Map;
  private loadedIds = new Set<string>();
  private collection: FeatureCollection = { type: 'FeatureCollection', features: [] };

  constructor(map: maplibregl.Map) {
    this.map = map;
    if (map.isStyleLoaded()) this.addLayer();
    else map.once('load', () => this.addLayer());
  }

  private addLayer(): void {
    const map = this.map;
    if (map.getSource(SOURCE)) return;
    map.addSource(SOURCE, { type: 'geojson', data: this.collection, attribution: PLATEAU_ATTRIBUTION });
    // Insert below the site outline so the selection stays visible.
    const before = map.getLayer('site-fill') ? 'site-fill' : undefined;
    map.addLayer(
      {
        id: LAYER,
        type: 'fill-extrusion',
        source: SOURCE,
        paint: {
          'fill-extrusion-color': ['case', ['get', 'heightKnown'], '#9aa5b1', '#d9a441'],
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.85,
        },
      },
      before,
    );
  }

  /** Load every pack in the manifest that has a buildings layer. */
  async loadFromManifest(manifest: CoverageManifest): Promise<PackPreviewStats> {
    const stats: PackPreviewStats = { packs: 0, buildings: 0, failures: [] };
    for (const entry of manifest.packs) {
      if (!entry.layers.buildings || this.loadedIds.has(entry.id)) continue;
      const binUrl = packFileUrl(entry, 'buildings.bin');
      const metaUrl = packFileUrl(entry, 'pack.json');
      if (!binUrl || !metaUrl) continue;
      try {
        type PackMeta = { usageLabels?: Record<string, string> };
        const [pack, meta] = await Promise.all([
          loadBuildingPack(binUrl),
          fetch(metaUrl).then((r): Promise<PackMeta> => (r.ok ? r.json() : Promise.resolve({}))),
        ]);
        const fc = packToGeoJson(pack, meta.usageLabels ?? {});
        this.collection = {
          type: 'FeatureCollection',
          features: [...this.collection.features, ...fc.features],
        };
        this.loadedIds.add(entry.id);
        stats.packs++;
        stats.buildings += fc.features.length;
      } catch (err) {
        stats.failures.push(`${entry.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    (this.map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(this.collection);
    return stats;
  }

  setVisible(visible: boolean): void {
    if (this.map.getLayer(LAYER)) this.map.setLayoutProperty(LAYER, 'visibility', visible ? 'visible' : 'none');
  }
}
